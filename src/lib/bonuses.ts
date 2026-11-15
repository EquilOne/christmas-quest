import type { Database } from './database.types'

export type BonusRow = Database['public']['Tables']['bonuses']['Row']
export type BonusAwardRow = Database['public']['Tables']['bonus_awards']['Row']
type TaskRow = Database['public']['Tables']['tasks']['Row']
type SubmissionRow = Database['public']['Tables']['submissions']['Row']

export const CATEGORY_LABELS: Record<string, string> = {
  fetch: 'Fetch Quest',
  landmark: 'Landmarks',
  action: 'Actions',
}

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category
}

function ts(value: string): number {
  const t = new Date(value).getTime()
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY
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

export function earliestApproved(subs: SubmissionRow[]): EarliestSub[] {
  const best = new Map<string, EarliestSub>()
  for (const s of subs) {
    if (s.status !== 'approved') continue
    const at = ts(s.created_at)
    if (!Number.isFinite(at)) continue
    const key = `${s.team_id}:${s.task_id}`
    const cur = best.get(key)
    if (!cur || at < cur.at) {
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
): SweepResult[] {
  const totalTasks = tasks.length
  if (totalTasks === 0) return []

  const byCategory = new Map<string, TaskRow[]>()
  for (const t of tasks) {
    const list = byCategory.get(t.category)
    if (list) list.push(t)
    else byCategory.set(t.category, [t])
  }

  const approved = earliestApproved(subs)

  const results: SweepResult[] = []
  for (const [category, catTasks] of byCategory) {
    const taskIds = new Set(catTasks.map((t) => t.id))
    const perTeam = new Map<string, Map<string, number>>()
    for (const e of approved) {
      if (!taskIds.has(e.taskId)) continue
      let m = perTeam.get(e.teamId)
      if (!m) {
        m = new Map()
        perTeam.set(e.teamId, m)
      }
      m.set(e.taskId, e.at)
    }

    const covered: { teamId: string; coveredAt: number; coveringEarliest: number }[] = []
    for (const [teamId, m] of perTeam) {
      if (m.size < catTasks.length) continue
      let coveredAt = 0
      let coveringEarliest = Number.POSITIVE_INFINITY
      for (const at of m.values()) {
        if (at > coveredAt) coveredAt = at
        if (at < coveringEarliest) coveringEarliest = at
      }
      covered.push({ teamId, coveredAt, coveringEarliest })
    }
    if (covered.length === 0) continue

    covered.sort(
      (a, b) =>
        a.coveredAt - b.coveredAt ||
        a.coveringEarliest - b.coveringEarliest ||
        a.teamId.localeCompare(b.teamId),
    )

    const base = sweepBasePoints(catTasks.length, totalTasks)
    const bonusRow = bonuses.find(
      (b) =>
        b.active &&
        b.rule_type === 'sweep_category' &&
        (b.config as { category?: unknown } | null)?.category === category,
    )

    results.push({
      bonusId: bonusRow?.id ?? null,
      name: bonusRow?.name ?? `${categoryLabel(category)} Sweep`,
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
// first_team bonuses: config { n, task_ids? }. First n distinct teams with an
// approved submission in the task set (all tasks when task_ids is omitted).
// Points come from bonuses.points. Computed live for display — actual
// bonus_awards insertion is a host/edge-function op (RLS blocks anon inserts).
// ---------------------------------------------------------------------------

export interface FirstTeamResult {
  bonusId: string
  name: string
  points: number
  n: number
  winners: { teamId: string; at: number; submissionId: string }[]
}

export function evaluateFirstTeam(bonuses: BonusRow[], subs: SubmissionRow[]): FirstTeamResult[] {
  const approved = subs
    .filter((s) => s.status === 'approved' && Number.isFinite(ts(s.created_at)))
    .sort((a, b) => ts(a.created_at) - ts(b.created_at) || a.id.localeCompare(b.id))

  const results: FirstTeamResult[] = []
  for (const b of bonuses) {
    if (!b.active || b.rule_type !== 'first_team') continue
    const cfg = b.config as { n?: unknown; task_ids?: unknown } | null
    const nRaw = Number(cfg?.n ?? 1)
    const n = Number.isFinite(nRaw) && nRaw >= 1 ? Math.floor(nRaw) : 1
    const taskIds = Array.isArray(cfg?.task_ids) ? new Set(cfg!.task_ids as string[]) : null

    const winners: FirstTeamResult['winners'] = []
    const seenTeams = new Set<string>()
    for (const s of approved) {
      if (taskIds && !taskIds.has(s.task_id)) continue
      if (seenTeams.has(s.team_id)) continue
      seenTeams.add(s.team_id)
      winners.push({ teamId: s.team_id, at: ts(s.created_at), submissionId: s.id })
      if (winners.length >= n) break
    }
    results.push({ bonusId: b.id, name: b.name, points: b.points, n, winners })
  }
  return results
}

// ---------------------------------------------------------------------------
// Stored bonus_awards rows (manual / vote / first_team inserted by the host
// path). Points come from the referenced bonuses row; the award itself is
// authoritative regardless of the bonus's active flag.
// ---------------------------------------------------------------------------

export interface AwardLine {
  bonusId: string
  name: string
  points: number
  awardedAt: number
}

export function awardLines(
  bonuses: BonusRow[],
  awards: BonusAwardRow[],
  teamId: string,
): AwardLine[] {
  const byId = new Map(bonuses.map((b) => [b.id, b]))
  const lines: AwardLine[] = []
  for (const a of awards) {
    if (a.team_id !== teamId) continue
    const b = byId.get(a.bonus_id)
    if (!b) continue
    lines.push({ bonusId: b.id, name: b.name, points: b.points, awardedAt: ts(a.awarded_at) })
  }
  return lines.sort((a, b) => a.awardedAt - b.awardedAt)
}
