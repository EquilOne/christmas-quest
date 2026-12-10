// VENDORED from src/lib/bonuses.ts — keep in sync.
// CANONICAL bonus logic (re-review #21) shared by the client scoreboard and
// Frostbyte's standings; task_ids semantics here are the ones the server's
// award-computed validation enforces (#10). Sync check: diff against
// src/lib/bonuses.ts; only import specifiers may differ (Deno needs explicit
// .ts extensions).
import type { Database } from '../../../src/lib/database.types.ts'
import type { GameLimits } from './game.ts'
import { DEFAULT_LIMITS, preciseTimestamp } from './game.ts'

export type BonusRow = Database['public']['Tables']['bonuses']['Row']
export type BonusAwardRow = Database['public']['Tables']['bonus_awards']['Row']
type TaskRow = Database['public']['Tables']['tasks']['Row']
type SubmissionRow = Database['public']['Tables']['submissions']['Row']

export function effectiveBonusAwards(awards: BonusAwardRow[]): BonusAwardRow[] {
  const currentVotes = new Map<string, BonusAwardRow>()
  const other: BonusAwardRow[] = []
  for (const award of awards) {
    if (award.superseded_at) continue
    if (!award.is_vote) {
      other.push(award)
      continue
    }
    const prior = currentVotes.get(award.bonus_id)
    if (!prior || preciseTimestamp(award.awarded_at) > preciseTimestamp(prior.awarded_at) ||
      (award.awarded_at === prior.awarded_at && award.id > prior.id)) currentVotes.set(award.bonus_id, award)
  }
  return [...other, ...currentVotes.values()]
}

export const CATEGORY_LABELS: Record<string, string> = {
  fetch: 'Fetch Quest',
  sightings: 'Sightings',
  challenges: 'Challenges',
}

export function categoryLabel(category: string): string {
  return Object.hasOwn(CATEGORY_LABELS, category) ? CATEGORY_LABELS[category] : category
}

function ts(value: string): number {
  const t = new Date(value).getTime()
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY
}

// Date truncates Postgres microseconds, so equal-ms timestamps compare equal.
// Postgres ISO strings share one format/offset, so the raw string is a total
// order — lexicographic comparison of the raw ISO string is exact; Date-based
// comparison is only for display. Never let a tie in ms decide ordering.
function rawBefore(a: string, b: string): boolean {
  return a < b
}

function rawAfter(a: string, b: string): boolean {
  return a > b
}

// A submission at/after the configured hard limit earns nothing: it scores 0
// base and must not contribute to sweep/first_team coverage either.
function earnsBonus(
  createdAt: string,
  gameStart: number | null | undefined,
  limits?: GameLimits | null,
): boolean {
  if (!gameStart) return true
  const at = preciseTimestamp(createdAt)
  if (!Number.isFinite(at)) return true
  const hard = (limits ?? DEFAULT_LIMITS).hard
  return at - gameStart < hard * 60000
}

// ---------------------------------------------------------------------------
// Earliest approved submission per (team, task) — the only one that scores.
// ---------------------------------------------------------------------------

export interface EarliestSub {
  teamId: string
  taskId: string
  sub: SubmissionRow
  at: number
}

export function earliestApproved(
  subs: SubmissionRow[],
  gameStart?: number | null,
  limits?: GameLimits | null,
  endedAt?: number | null,
): EarliestSub[] {
  const best = new Map<string, EarliestSub>()
  for (const s of subs) {
    if (s.status !== 'approved') continue
    if (!earnsBonus(s.created_at, gameStart, limits)) continue
    if (endedAt != null && ts(s.created_at) > endedAt) continue
    const at = ts(s.created_at)
    if (!Number.isFinite(at)) continue
    const key = `${s.team_id}:${s.task_id}`
    // Order purely on the full-precision raw ISO string — ms ties must not
    // decide (C16).
    const cur = best.get(key)
    if (!cur || rawBefore(s.created_at, cur.sub.created_at)) {
      best.set(key, { teamId: s.team_id, taskId: s.task_id, sub: s, at })
    }
  }
  return [...best.values()]
}

// ---------------------------------------------------------------------------
// Sweep bonuses. Locked formula: round(50 × tasks_in_category / total_tasks).
// bonuses.points does NOT apply — amount is always derived live. Any number of
// teams can sweep; the first team to cover the category gets 2×.
// ---------------------------------------------------------------------------

export function sweepBasePoints(tasksInCategory: number, totalTasks: number): number {
  if (totalTasks <= 0 || tasksInCategory <= 0) return 0
  return Math.round(50 * (tasksInCategory / totalTasks))
}

export interface SweepTeamLine {
  teamId: string
  points: number
  isFirst: boolean
  coveredAt: number
}

export interface SweepResult {
  bonusId: string | null
  name: string
  category: string
  tasksInCategory: number
  totalTasks: number
  basePoints: number
  teams: SweepTeamLine[]
}

/**
 * A team "covers" a category when every task in it has an approved submission.
 * The coverage moment is the latest of the team's earliest-approved-per-task
 * timestamps (the moment the last needed task landed). First team = earliest
 * coverage moment; exact-timestamp ties break on the covering submission's
 * earliest time, then team id, so exactly one team gets the 2×.
 */
export function evaluateSweeps(
  tasks: TaskRow[],
  subs: SubmissionRow[],
  bonuses: BonusRow[],
  gameStart?: number | null,
  limits?: GameLimits | null,
  endedAt?: number | null,
): SweepResult[] {
  const totalTasks = tasks.length
  if (totalTasks === 0) return []

  const byCategory = new Map<string, TaskRow[]>()
  for (const t of tasks) {
    const list = byCategory.get(t.category)
    if (list) list.push(t)
    else byCategory.set(t.category, [t])
  }

  const approved = earliestApproved(subs, gameStart, limits, endedAt)

  const results: SweepResult[] = []
  for (const [category, catTasks] of byCategory) {
    const taskIds = new Set(catTasks.map((t) => t.id))
    const perTeam = new Map<string, Map<string, EarliestSub>>()
    for (const e of approved) {
      if (!taskIds.has(e.taskId)) continue
      let m = perTeam.get(e.teamId)
      if (!m) {
        m = new Map()
        perTeam.set(e.teamId, m)
      }
      m.set(e.taskId, e)
    }

    const covered: {
      teamId: string
      coveredAt: number
      // Full-precision ISO string of the covering submission — the team's
      // LATEST earliest-per-task time, i.e. the moment the last needed task
      // landed. Compared lexicographically (C16): Date truncation to
      // milliseconds previously produced wrong winners on sub-ms ties, and
      // this field previously tracked the team's earliest covering time
      // instead of the latest one.
      coveringRaw: string
    }[] = []
    for (const [teamId, m] of perTeam) {
      if (m.size < catTasks.length) continue
      let coveredAt = 0
      let coveringRaw = ''
      for (const e of m.values()) {
        if (e.at > coveredAt) coveredAt = e.at
        // coveringRaw = max created_at across the team's earliest-per-task
        // submissions, compared at full precision.
        if (!coveringRaw || rawAfter(e.sub.created_at, coveringRaw)) {
          coveringRaw = e.sub.created_at
        }
      }
      covered.push({ teamId, coveredAt, coveringRaw })
    }
    if (covered.length === 0) continue

    covered.sort(
      (a, b) =>
        (rawBefore(a.coveringRaw, b.coveringRaw)
          ? -1
          : rawBefore(b.coveringRaw, a.coveringRaw)
            ? 1
            : 0) || a.teamId.localeCompare(b.teamId),
    )

    const base = sweepBasePoints(catTasks.length, totalTasks)
    const bonusRow = bonuses.find(
      (b) =>
        b.active &&
        b.rule_type === 'sweep_category' &&
        (b.config as { category?: unknown } | null)?.category === category,
    )

    if (!bonusRow) continue
    results.push({
      bonusId: bonusRow.id,
      name: bonusRow.name,
      category,
      tasksInCategory: catTasks.length,
      totalTasks,
      basePoints: base,
      teams: covered.map((c, i) => ({
        teamId: c.teamId,
        points: i === 0 ? base * 2 : base,
        isFirst: i === 0,
        coveredAt: c.coveredAt,
      })),
    })
  }
  return results
}

// ---------------------------------------------------------------------------
// first_team bonuses: config { n, task_ids? }. Points come from
// bonuses.points. Computed live for display — actual bonus_awards insertion is
// a host/edge-function op (RLS blocks anon inserts).
//
// Inactive bonuses (M32): active=false stops creating NEW projected points.
// Existing bonus_awards rows stay authoritative and keep displaying through
// awardLines regardless of the active flag.
//
// task_ids semantics (m16, CANONICAL — agreed with the server's award-computed
// validation, do not fork): each entry in task_ids contributes AT MOST ONE
// winner — the earliest team with an approved submission in that task that
// hasn't already won the bonus. Teams dedupe across entries, so a bonus with
// k entries has at most k winners, independent of config.n. When task_ids is
// omitted the whole task set is one pool with n winners, as before. The
// server (host-op validateAward) enforces the same per-entry cap.
// ---------------------------------------------------------------------------

export interface FirstTeamResult {
  bonusId: string
  name: string
  points: number
  n: number
  winners: { teamId: string; at: number; submissionId: string }[]
}

export function evaluateFirstTeam(
  bonuses: BonusRow[],
  subs: SubmissionRow[],
  gameStart?: number | null,
  limits?: GameLimits | null,
  endedAt?: number | null,
): FirstTeamResult[] {
  const approved = subs
    .map((sub) => ({ sub, at: preciseTimestamp(sub.created_at) }))
    .filter(({ sub, at }) => sub.status === 'approved' && Number.isFinite(at) &&
      gameStart != null && at < gameStart + (limits ?? DEFAULT_LIMITS).hard * 60_000 &&
      (endedAt == null || at <= endedAt))
    .sort((a, b) => a.at - b.at || (a.sub.id < b.sub.id ? -1 : a.sub.id > b.sub.id ? 1 : 0))

  const results: FirstTeamResult[] = []
  for (const b of bonuses) {
    if (b.rule_type !== 'first_team') continue
    // M32: an inactive bonus stops projecting new winners live. Rows already
    // persisted remain authoritative and display via awardLines.
    if (!b.active) continue
    const cfg = b.config as { n?: unknown; task_ids?: unknown } | null
    const nRaw = typeof cfg?.n === 'number' && !Number.isNaN(cfg.n) ? cfg.n : 1
    const taskIds = (Array.isArray(cfg?.task_ids) ? cfg.task_ids : [])
      .filter((id): id is string => typeof id === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
      .map((id) => id.toLowerCase())
    // Effective winner count (#10): with task_ids the cap is per ENTRY (one
    // winner per entry, teams dedupe across entries), not config.n — the
    // display logic keys off this same number, so a task_ids bonus with one
    // entry still shows "first to submit", never a phantom rank.
    const n = taskIds.length || Math.min(2147483647, Math.max(1, Math.floor(nRaw)))

    const winners: FirstTeamResult['winners'] = []
    const seenTeams = new Set<string>()
    if (taskIds?.length) {
      // One winner per task_ids entry (m16): the earliest team (that hasn't
      // already won the bonus) with an approved submission in each listed
      // task. Teams dedupe across entries.
      for (const taskId of taskIds) {
        const winner = approved.find(({ sub }) => sub.task_id === taskId && !seenTeams.has(sub.team_id))
        if (!winner) continue
        seenTeams.add(winner.sub.team_id)
        winners.push({
          teamId: winner.sub.team_id,
          at: winner.at,
          submissionId: winner.sub.id,
        })
      }
    } else {
      for (const { sub: s, at } of approved) {
        if (seenTeams.has(s.team_id)) continue
        seenTeams.add(s.team_id)
        winners.push({ teamId: s.team_id, at, submissionId: s.id })
        if (winners.length >= n) break
      }
    }
    results.push({ bonusId: b.id, name: b.name, points: b.points, n, winners })
  }
  return results
}

// ---------------------------------------------------------------------------
// Stored bonus_awards rows (manual / vote / first_team inserted by the host
// path). Points come from the referenced bonuses row — except sweeps, whose
// amount is always the live formula. C11: eligibility is REVALIDATED live —
// when the underlying submission is no longer approved or now sits at/after
// the configured hard limit, the award displays 0 pts with a "voided" note
// instead of its original amount.
// ---------------------------------------------------------------------------

export interface AwardLine {
  bonusId: string
  name: string
  points: number
  awardedAt: number
  /** True when the underlying submission is no longer eligible (C11). */
  voided: boolean
}

export interface AwardRevalidation {
  endedAt?: number | null
  winnerKeys?: Set<string>
  submissions?: SubmissionRow[]
  gameStart?: number | null
  limits?: GameLimits | null
}

export function awardLines(
  bonuses: BonusRow[],
  awards: BonusAwardRow[],
  teamId: string,
  revalidate?: AwardRevalidation,
): AwardLine[] {
  const byId = new Map(bonuses.map((b) => [b.id, b]))
  const subById = revalidate?.submissions
    ? new Map(revalidate.submissions.map((s) => [s.id, s]))
    : null
  const lines: AwardLine[] = []
  for (const a of awards) {
    if (a.team_id !== teamId || a.superseded_at) continue
    const b = byId.get(a.bonus_id)
    if (!b) continue

    // Re-derive eligibility from the referenced submission (C11). Awards with
    // no submission attached (pure manual) stay authoritative.
    let voided = b.rule_type === 'first_team' && revalidate?.winnerKeys != null &&
      !revalidate.winnerKeys.has(`${b.id}:${teamId}:${a.submission_id}`)
    const sub = subById && a.submission_id ? (subById.get(a.submission_id) ?? null) : null
    if (a.submission_id && subById && !sub) voided = true
    if (sub) {
      if (sub.status !== 'approved' || sub.team_id !== teamId ||
        (revalidate?.endedAt != null && preciseTimestamp(sub.created_at) > revalidate.endedAt)) voided = true
      else if (!earnsBonus(sub.created_at, revalidate?.gameStart, revalidate?.limits))
        voided = true
    }

    // Sweep awards render through the live sweep computation (formula amounts),
    // never through bonuses.points — otherwise the board counts them twice.
    // The live computation re-validates eligibility, so an eligible sweep row
    // never renders here; a VOIDED one renders as a 0-pts note (the live line
    // disappears, the award history must still show why).
    if (b.rule_type === 'sweep_category') {
      if (voided) {
        lines.push({
          bonusId: b.id,
          name: b.name,
          points: 0,
          awardedAt: ts(a.awarded_at),
          voided: true,
        })
      }
      continue
    }
    lines.push({
      bonusId: b.id,
      name: b.name,
      points: voided ? 0 : b.points,
      awardedAt: ts(a.awarded_at),
      voided,
    })
  }
  return lines.sort((a, b) => a.awardedAt - b.awardedAt)
}
