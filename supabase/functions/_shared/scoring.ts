// VENDORED from src/lib/scoring.ts — keep in sync.
// This is the CANONICAL scoring logic (re-review #21): the client scoreboard
// and Frostbyte's standings must produce identical numbers, so the client's
// module is vendored here instead of a hand-ported copy drifting. Sync check:
// diff against src/lib/scoring.ts; only import specifiers may differ (Deno
// needs explicit .ts extensions). Voided awards and microsecond-precision
// ordering are handled by the same code the client runs.
import { decayedPoints, effectiveMinutes, type GameLimits } from './game.ts'
import {
  awardLines,
  earliestApproved,
  evaluateFirstTeam,
  evaluateSweeps,
  type BonusAwardRow,
  type BonusRow,
  type FirstTeamResult,
  type SweepResult,
} from './bonuses.ts'
import type { Database } from './database.types.ts'

export type TaskRow = Database['public']['Tables']['tasks']['Row']
export type TeamRow = Database['public']['Tables']['teams']['Row']
export type SubmissionRow = Database['public']['Tables']['submissions']['Row']

export type { BonusRow, BonusAwardRow, SweepResult, FirstTeamResult }

export interface TaskScoreLine {
  taskId: string
  title: string
  category: string
  fullPoints: number
  points: number
  minutes: number | null
  at: number
}

export interface BonusScoreLine {
  name: string
  points: number
  source: 'sweep' | 'first_team' | 'award'
  detail: string
  voided?: boolean
}

export interface TeamScore {
  teamId: string
  base: number
  taskLines: TaskScoreLine[]
  bonusLines: BonusScoreLine[]
  bonusTotal: number
  total: number
}

export interface ScoreboardData {
  scores: TeamScore[]
  sweeps: SweepResult[]
  firstTeams: FirstTeamResult[]
}

export interface ScoreInput {
  teams: TeamRow[]
  tasks: TaskRow[]
  submissions: SubmissionRow[]
  bonuses: BonusRow[]
  bonusAwards: BonusAwardRow[]
  gameStart: number | null
  /** Host "End game" timestamp; decay and eligibility stop here (C13). */
  endedAt?: number | null
  /** Host-configurable time limits; defaults to 60/90 for legacy rows. */
  limits?: GameLimits | null
}

/**
 * Live scoreboard computation. Score = decay-adjusted points from the earliest
 * approved submission per (team, task) + sweep bonuses (derived from the locked
 * formula, never bonuses.points) + first_team bonuses computed from
 * submissions + stored bonus_awards rows. Recompute from scratch on any
 * realtime change — bonuses added mid-game apply retroactively for free.
 */
export function computeScoreboard(input: ScoreInput): ScoreboardData {
  const scores = new Map<string, TeamScore>()
  for (const t of input.teams) {
    scores.set(t.id, {
      teamId: t.id,
      base: 0,
      taskLines: [],
      bonusLines: [],
      bonusTotal: 0,
      total: 0,
    })
  }

  const limits = input.limits ?? null
  const endedAt = input.endedAt ?? null
  const taskById = new Map(input.tasks.map((t) => [t.id, t]))

  for (const e of earliestApproved(input.submissions, input.gameStart, limits, endedAt)) {
    const task = taskById.get(e.taskId)
    const sc = scores.get(e.teamId)
    if (!task || !sc) continue
    const minutes =
      input.gameStart != null
        ? effectiveMinutes(input.gameStart, endedAt, e.at)
        : null
    const points = decayedPoints(task.points, minutes ?? 0, limits ?? undefined)
    sc.taskLines.push({
      taskId: e.taskId,
      title: task.title,
      category: task.category,
      fullPoints: task.points,
      points,
      minutes,
      at: e.at,
    })
    sc.base += points
  }
  for (const sc of scores.values()) {
    sc.taskLines.sort((a, b) => a.at - b.at)
  }

  const sweeps = evaluateSweeps(
    input.tasks,
    input.submissions,
    input.bonuses,
    input.gameStart,
    limits,
    endedAt,
  )
  for (const sweep of sweeps) {
    for (const line of sweep.teams) {
      const sc = scores.get(line.teamId)
      if (!sc) continue
      // A stored bonus_awards row is authoritative — the same (bonus, team)
      // pair must count exactly once, always at the locked formula amount
      // (never bonuses.points), so awardLines skips sweep rows entirely and
      // the computed line just marks itself as awarded.
      const hasRow =
        sweep.bonusId != null &&
        input.bonusAwards.some((a) => a.bonus_id === sweep.bonusId && a.team_id === line.teamId)
      sc.bonusLines.push({
        name: sweep.name,
        points: line.points,
        source: 'sweep',
        detail: hasRow
          ? 'awarded'
          : line.isFirst
            ? 'first sweep — 2×'
            : `sweep (${sweep.tasksInCategory}/${sweep.totalTasks} tasks)`,
      })
    }
  }

  // first_team: reconcile computed winners with persisted rows per
  // (bonus, team) — persisting one winner of n=2 must not suppress the other,
  // and deactivating the bonus must not erase the computed projection.
  const revalidate = {
    submissions: input.submissions,
    gameStart: input.gameStart,
    limits,
  }
  const awardedPairs = new Set(
    input.bonusAwards.map((a) => `${a.bonus_id}:${a.team_id}`),
  )
  const evaluatedFirst = evaluateFirstTeam(
    input.bonuses,
    input.submissions,
    input.gameStart,
    limits,
    endedAt,
  )
  // C11: stored awards whose underlying submission is no longer eligible show
  // as voided and stop suppressing the recomputed live winner for that pair.
  const voidedPairs = new Set<string>()
  for (const team of input.teams) {
    for (const al of awardLines(input.bonuses, input.bonusAwards, team.id, revalidate)) {
      if (al.voided) voidedPairs.add(`${al.bonusId}:${team.id}`)
    }
  }
  for (const p of voidedPairs) awardedPairs.delete(p)
  const firstTeams = evaluatedFirst.map((ft) => ({
    ...ft,
    winners: ft.winners.filter((w) => !awardedPairs.has(`${ft.bonusId}:${w.teamId}`)),
  }))
  for (const ft of firstTeams) {
    if (ft.winners.length === 0) continue
    const full = evaluatedFirst.find((r) => r.bonusId === ft.bonusId)!
    for (const w of ft.winners) {
      const sc = scores.get(w.teamId)
      if (!sc) continue
      // Rank label uses the winner's position in the FULL ordering, persisted
      // or not — the second of two winners is "#2" even when #1 has a row.
      const rank = full.winners.findIndex((x) => x.teamId === w.teamId)
      sc.bonusLines.push({
        name: ft.name,
        points: ft.points,
        source: 'first_team',
        detail: ft.n > 1 ? `first to submit — #${rank + 1}` : 'first to submit',
      })
    }
  }

  for (const team of input.teams) {
    const sc = scores.get(team.id)
    if (!sc) continue
    for (const al of awardLines(input.bonuses, input.bonusAwards, team.id, revalidate)) {
      sc.bonusLines.push({
        name: al.name,
        points: al.points,
        source: 'award',
        detail: al.voided ? 'voided — submission no longer counts' : 'awarded',
        voided: al.voided,
      })
    }
  }

  for (const sc of scores.values()) {
    sc.bonusTotal = sc.bonusLines.reduce((sum, l) => sum + l.points, 0)
    sc.total = sc.base + sc.bonusTotal
  }

  return { scores: [...scores.values()], sweeps, firstTeams }
}

export function rankScores(scores: TeamScore[]): TeamScore[] {
  return [...scores].sort(
    (a, b) => b.total - a.total || b.base - a.base || a.teamId.localeCompare(b.teamId),
  )
}
