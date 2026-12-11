import { isOpenVoteBonus, type SubmissionLike, type VoteBonusLike } from './engagement'

// ---------------------------------------------------------------------------
// P-1529: the vote stack (gold card, carousel, ballot) may render only once
// the ballot would actually land. This mirrors public.vote_is_open(bonus)
// (supabase/migrations/20270110000002_vote_task_gate.sql) from feed data so
// the card needs no round trip:
//
//   * the task is votable and the bonus is an active player vote;
//   * at least two approved submissions exist on the bonus's task;
//   * every team in public.teams has an approved submission on that task, or
//     game_state.ended_at is set (the game is over; ballots on what was
//     entered stay valid).
//
// The server stays the authority: cast_bonus_vote re-checks the same rule and
// rejects with P17VG. A client drifting from this mirror can only ever HIDE a
// votable stack, never allow an ineligible ballot.
// ---------------------------------------------------------------------------

export interface VoteGateContext {
  votableTaskIds: ReadonlySet<string>
  submissions: readonly SubmissionLike[]
  /** The current team set (public.teams) — added/deleted teams open or close the gate. */
  teams: readonly { id: string }[]
  /** game_state.ended_at; null/absent means the game is still running. */
  endedAt: string | null
}

/** The task a vote bonus ballots on (`bonuses.config.task_id`). */
export function voteBonusTaskId(bonus: VoteBonusLike): string | null {
  const taskId = (bonus.config as { task_id?: unknown } | null)?.task_id
  return typeof taskId === 'string' ? taskId : null
}

/** Approved submissions on a task: the field the server counts. */
export function approvedEntriesOnTask<T extends SubmissionLike>(
  submissions: readonly T[],
  taskId: string
): T[] {
  return submissions.filter((s) => s.task_id === taskId && s.status === 'approved')
}

/**
 * Every team has an approved entry on the task, or the game has ended. An
 * empty team set passes, exactly like the server's `not exists (...)`.
 */
export function allTeamsEntered(
  approved: readonly SubmissionLike[],
  teams: readonly { id: string }[],
  endedAt: string | null
): boolean {
  if (endedAt != null) return true
  const entered = new Set(approved.map((s) => s.team_id))
  return teams.every((t) => entered.has(t.id))
}

/** Mirror of public.vote_is_open(bonus) from snapshot data. */
export function voteStackOpen(bonus: VoteBonusLike | null, ctx: VoteGateContext): boolean {
  if (!bonus || !isOpenVoteBonus(bonus)) return false
  const taskId = voteBonusTaskId(bonus)
  if (!taskId || !ctx.votableTaskIds.has(taskId)) return false
  const approved = approvedEntriesOnTask(ctx.submissions, taskId)
  if (approved.length < 2) return false
  return allTeamsEntered(approved, ctx.teams, ctx.endedAt)
}

/**
 * The vote bonus whose stack may render on this task, or null — in which case
 * the card renders as an ordinary thread with nothing locked or disabled.
 * Every open bonus on the task is gated, so a host running two of them still
 * gets a stack as soon as one would accept a ballot.
 */
export function voteStackForTask(
  bonuses: readonly VoteBonusLike[],
  taskId: string,
  ctx: VoteGateContext
): VoteBonusLike | null {
  return bonuses.find((b) => isOpenVoteBonus(b, taskId) && voteStackOpen(b, ctx)) ?? null
}
