import { preciseTimestamp } from './game'

// P-1529 quiz ballot (owner spec 2026-12-13, confirmed 2026-12-15).
//
// One ballot per player across every votable task, filled one set at a time
// and submitted once — final. This module is the pure half: which tasks are
// on the ballot, who the candidates are, what is still unpicked, and the
// request body. The server (public.submit_ballot) re-checks every rule; a
// drift here can only hide a set, never write an ineligible pick.
//
// Rules it mirrors:
//   * votes are open only after the host taps Open votes (game_state.
//     votes_open_at); nothing opens on its own at game end.
//   * a set exists for a votable task with a non-judged vote bonus and at
//     least one approved entry from another team (single entry included).
//   * one pick per task, no pick for your own team, and no skipping: every
//     set must be picked before the ballot submits.
//   * the game being over does not change the ballot; the tally still only
//     counts entries inside the game window.

export interface BallotBonusLike {
  id: string
  rule_type: string
  active: boolean
  config: unknown
}

export interface BallotTaskLike {
  id: string
  title: string
  votable?: boolean
}

export interface BallotSubmissionLike {
  id: string
  task_id: string
  team_id: string
  status: string
  /** Postgres timestamp; only read by the game-window filter. */
  created_at?: string | null
}

/**
 * The tally's game window (`award_vote_round`). An entry created at or after
 * the hard limit, or after the game ended, can never win — so the ballot does
 * not require a pick for it either.
 */
export interface BallotWindow {
  /** game_state.game_start, ms epoch (null = the clock never started). */
  start: number | null
  hardLimitMinutes: number
  /** game_state.ended_at, ms epoch. */
  endedAt: number | null
  /** Test mode ignores the hard limit, exactly like the tally. */
  testMode: boolean
}

/** True when an entry is inside the window the tally counts. */
export function inBallotWindow(
  createdAt: string | null | undefined,
  window: BallotWindow
): boolean {
  if (window.start === null) return false
  const at = createdAt ? preciseTimestamp(createdAt) : Number.NaN
  if (!Number.isFinite(at)) return false
  if (!window.testMode && at >= window.start + window.hardLimitMinutes * 60_000) return false
  return window.endedAt === null || at <= window.endedAt
}

export interface BallotSet<S extends BallotSubmissionLike = BallotSubmissionLike> {
  taskId: string
  taskTitle: string
  bonusId: string
  candidates: S[]
}

export interface BallotPick {
  bonusId: string
  submissionId: string
}

/** The task a vote bonus ballots on (`config.task_id`). */
export function ballotBonusTaskId(bonus: BallotBonusLike): string | null {
  const config = bonus.config as { task_id?: unknown } | null
  const taskId = config?.task_id
  return typeof taskId === 'string' ? taskId : null
}

function isPlayerVote(bonus: BallotBonusLike): boolean {
  const judged = (bonus.config as { judged?: unknown } | null)?.judged
  // Mirrors `b.config->>'judged' = 'true'` on the server.
  return bonus.rule_type === 'vote' && bonus.active && !(judged === true || judged === 'true')
}

/** The non-judged vote bonus for a task, if the host has one. */
export function ballotBonusForTask(
  bonuses: readonly BallotBonusLike[],
  taskId: string
): BallotBonusLike | null {
  return bonuses.find((b) => isPlayerVote(b) && ballotBonusTaskId(b) === taskId) ?? null
}

/**
 * Approved entries on a task the viewer may pick: another team's entry inside
 * the tally's window. A pool player has no team, so nothing is eligible — the
 * server refuses ballots from unseated people.
 */
export function ballotCandidates<T extends BallotSubmissionLike>(
  submissions: readonly T[],
  taskId: string,
  viewerTeamId: string | null,
  window?: BallotWindow | null
): T[] {
  if (!viewerTeamId) return []
  return submissions.filter(
    (s) =>
      s.task_id === taskId &&
      s.status === 'approved' &&
      s.team_id !== viewerTeamId &&
      (!window || inBallotWindow(s.created_at, window))
  )
}

export interface BallotSetsInput<T extends BallotSubmissionLike = BallotSubmissionLike> {
  tasks: readonly BallotTaskLike[]
  bonuses: readonly BallotBonusLike[]
  submissions: readonly T[]
  viewerTeamId: string | null
  /**
   * The tally's game window. Omitted/null skips the filter (the server still
   * bounds the tally and its required-pick check with the same rule).
   */
  window?: BallotWindow | null
}

/** The sets on this player's ballot, in task order. Empty when nothing is pickable. */
export function buildBallotSets<T extends BallotSubmissionLike>(
  input: BallotSetsInput<T>
): BallotSet<T>[] {
  if (!input.viewerTeamId) return []
  const sets: BallotSet<T>[] = []
  for (const task of input.tasks) {
    if (!task.votable) continue
    const bonus = ballotBonusForTask(input.bonuses, task.id)
    if (!bonus) continue
    const candidates = ballotCandidates(
      input.submissions,
      task.id,
      input.viewerTeamId,
      input.window
    )
    if (candidates.length === 0) continue
    sets.push({ taskId: task.id, taskTitle: task.title, bonusId: bonus.id, candidates })
  }
  return sets
}

/** Picks are keyed by task id in the UI; the request maps them back to bonuses. */
export type BallotPicks = Readonly<Record<string, string>>

export function isSetPicked(set: BallotSet, picks: BallotPicks): boolean {
  const picked = picks[set.taskId]
  return Boolean(picked) && set.candidates.some((c) => c.id === picked)
}

export interface BallotProgress {
  picked: number
  total: number
  complete: boolean
  missing: string[]
}

/** How much of the ballot is filled, and which task titles are still empty. */
export function ballotProgress(sets: readonly BallotSet[], picks: BallotPicks): BallotProgress {
  const missing = sets.filter((s) => !isSetPicked(s, picks)).map((s) => s.taskTitle)
  const picked = sets.length - missing.length
  return { picked, total: sets.length, complete: sets.length > 0 && missing.length === 0, missing }
}

/** The exact request body for a complete ballot. Throws if a set is unpicked. */
export function ballotRequestPicks(sets: readonly BallotSet[], picks: BallotPicks): BallotPick[] {
  const body: BallotPick[] = []
  for (const set of sets) {
    const submissionId = picks[set.taskId]
    if (!submissionId || !set.candidates.some((c) => c.id === submissionId)) {
      throw new Error(`No pick for ${set.taskTitle}`)
    }
    body.push({ bonusId: set.bonusId, submissionId })
  }
  return body
}

export type BallotState =
  | { kind: 'closed' } // host has not opened votes (or has closed them again)
  | { kind: 'unseated' } // player has no team yet: nothing is pickable
  | { kind: 'submitted' } // this player's ballot is already final
  | { kind: 'empty' } // open, seated, nothing to pick
  | { kind: 'ready' } // open, seated, sets to fill

/**
 * The one decision the UI branches on. `votesOpenAt` is
 * game_state.votes_open_at (null = closed); `hasBallot` is the player's final
 * ballot row.
 */
export function ballotState(input: {
  votesOpenAt: number | null
  viewerTeamId: string | null
  hasBallot: boolean
  setCount: number
}): BallotState {
  if (input.votesOpenAt === null) return { kind: 'closed' }
  if (!input.viewerTeamId) return { kind: 'unseated' }
  if (input.hasBallot) return { kind: 'submitted' }
  if (input.setCount === 0) return { kind: 'empty' }
  return { kind: 'ready' }
}

/**
 * Which set the player is filling. `anchor` is the task id they were on: the
 * host can close a bonus (or a candidate gets flagged) while the ballot is
 * open, so the sets shrink underneath them. Their own set is kept while it
 * exists; otherwise the ballot falls to the first still-unpicked set, then to
 * the first — never to an index past the end, so a `ready` ballot always has
 * a current set.
 */
export function ballotStep(
  sets: readonly BallotSet[],
  picks: BallotPicks,
  anchor: string | null
): number {
  if (sets.length === 0) return 0
  if (anchor !== null) {
    const found = sets.findIndex((s) => s.taskId === anchor)
    if (found >= 0) return found
  }
  const unpicked = sets.findIndex((s) => !isSetPicked(s, picks))
  return unpicked >= 0 ? unpicked : 0
}

/**
 * The set the player was on that closed under them, if any — the screen says
 * so instead of silently landing somewhere else.
 */
export function ballotClosedSet(
  sets: readonly BallotSet[],
  anchor: string | null,
  anchorTitle: string | null
): string | null {
  if (anchor === null || anchorTitle === null) return null
  if (sets.length === 0) return null
  return sets.some((s) => s.taskId === anchor) ? null : anchorTitle
}
