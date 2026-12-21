// VENDORED from src/lib/scoring.ts — keep in sync.
// This is the CANONICAL scoring logic (re-review #21): the client scoreboard
// and Frostbyte's standings must produce identical numbers, so the client's
// module is vendored here instead of a hand-ported copy drifting. Sync check:
// diff against src/lib/scoring.ts; only import specifiers may differ (Deno
// needs explicit .ts extensions). Voided awards and microsecond-precision
// ordering are handled by the same code the client runs.
import { decayedPoints, effectiveMinutes, teamLatePenalty, type GameLimits } from './game.ts'
import {
  awardLines,
  effectiveBonusAwards,
  earliestApproved,
  evaluateSweeps,
  type BonusAwardRow,
  type BonusRow,
  type SweepResult,
} from './bonuses.ts'
import type { Database } from '../../../src/lib/database.types.ts'

export type TaskRow = Database['public']['Tables']['tasks']['Row']
export type TeamRow = Database['public']['Tables']['teams']['Row']
export type SubmissionRow = Database['public']['Tables']['submissions']['Row']

export type { BonusRow, BonusAwardRow, SweepResult }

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
  source: 'sweep' | 'first_mover' | 'award'
  detail: string
  voided?: boolean
}

export interface TeamScore {
  teamId: string
  base: number
  taskLines: TaskScoreLine[]
  bonusLines: BonusScoreLine[]
  bonusTotal: number
  /** Quadratic return-to-start penalty (derived live, never stored). */
  latePenalty: number
  total: number
}

export interface ScoreboardData {
  scores: TeamScore[]
  sweeps: SweepResult[]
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
  /** Evaluation instant for the accruing return penalty (defaults to now). */
  now?: number
}

/** First-mover award: 20% of the task's full points, rounded. */
export function firstMoverPoints(taskPoints: number): number {
  return Math.round(0.2 * taskPoints)
}

/**
 * Live scoreboard computation. Score = decay-adjusted points from the earliest
 * approved submission per (team, task) + sweep bonuses (derived from the locked
 * formula, never bonuses.points) + the per-task first-mover award (P-1527
 * task toggle — the ONLY first-team mechanism; first_team bonus rows were
 * retired in P-1528) + stored bonus_awards rows. Recompute from scratch on any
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
      latePenalty: 0,
      total: 0,
    })
  }

  const limits = input.limits ?? null
  const endedAt = input.endedAt ?? null
  const awards = effectiveBonusAwards(input.bonusAwards)
  const taskById = new Map(input.tasks.map((t) => [t.id, t]))

  const approved = earliestApproved(input.submissions, input.gameStart, limits, endedAt)
  for (const e of approved) {
    const task = taskById.get(e.taskId)
    const sc = scores.get(e.teamId)
    if (!task || !sc) continue
    const minutes =
      input.gameStart != null ? effectiveMinutes(input.gameStart, endedAt, e.at) : null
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
    endedAt
  )
  for (const sweep of sweeps) {
    for (const line of sweep.teams) {
      const sc = scores.get(line.teamId)
      if (!sc) continue
      // A stored bonus_awards row is authoritative — the same (bonus, team)
      // pair must count exactly once, always at the locked formula amount
      // (never bonuses.points), so awardLines skips 'awarded' sweep rows (a
      // voided or deactivated sweep still renders at 0 pts) and the computed
      // line just marks itself as awarded.
      const hasRow =
        sweep.bonusId != null &&
        awards.some((a) => a.bonus_id === sweep.bonusId && a.team_id === line.teamId)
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

  const revalidate = { submissions: input.submissions, gameStart: input.gameStart, limits, endedAt }

  for (const team of input.teams) {
    const sc = scores.get(team.id)
    if (!sc) continue
    for (const al of awardLines(input.bonuses, awards, team.id, revalidate)) {
      sc.bonusLines.push({
        name: al.name,
        points: al.points,
        source: 'award',
        detail:
          al.status === 'deactivated'
            ? 'bonus deactivated'
            : al.status === 'voided'
              ? 'voided — submission no longer counts'
              : 'awarded',
        voided: al.status !== 'awarded',
      })
    }
  }

  // First-mover (P-1527): 20% of full points to the first team with an
  // APPROVED submission on a first_team task — computed from the same
  // earliest-approved set as the base score, so a flagged/rejected
  // submission never wins it.
  const firstByTask = new Map<string, { teamId: string; at: number }>()
  for (const e of approved) {
    const task = taskById.get(e.taskId)
    if (!task || !task.first_team) continue
    const cur = firstByTask.get(e.taskId)
    if (!cur || e.at < cur.at) firstByTask.set(e.taskId, { teamId: e.teamId, at: e.at })
  }
  for (const [taskId, win] of firstByTask) {
    const task = taskById.get(taskId)
    const sc = scores.get(win.teamId)
    if (!task || !sc) continue
    // L6: a first approved submission at/after the hard stop is worth 0, so
    // it cannot be "first" anything — no award for a dead task.
    const winMinutes =
      input.gameStart != null ? effectiveMinutes(input.gameStart, endedAt, win.at) : 0
    if (decayedPoints(task.points, winMinutes, limits ?? undefined) <= 0) continue
    sc.bonusLines.push({
      name: `First team — ${task.title}`,
      points: firstMoverPoints(task.points),
      source: 'first_mover',
      detail: 'first approved submission',
    })
  }

  // Return-to-start penalty (P-1527): quadratic and derived live. A team
  // that completed the return task stops the clock at its return minute;
  // everyone else accrues until now (frozen at ended_at behind
  // effectiveMinutes).
  const returnTaskIds = new Set(input.tasks.filter((t) => t.is_return).map((t) => t.id))
  const returnAt = new Map<string, number>()
  for (const e of approved) {
    if (!returnTaskIds.has(e.taskId)) continue
    const cur = returnAt.get(e.teamId)
    if (cur == null || e.at < cur) returnAt.set(e.teamId, e.at)
  }
  const evalAt = input.now ?? Date.now()
  for (const sc of scores.values()) {
    const atReturn = returnAt.get(sc.teamId)
    // No return task configured = nothing can stop the clock, so there is no
    // penalty to apply (a game without the mechanic must not lose points).
    if (input.gameStart == null || returnTaskIds.size === 0) {
      sc.latePenalty = 0
    } else if (atReturn != null) {
      sc.latePenalty = teamLatePenalty(
        effectiveMinutes(input.gameStart, endedAt, atReturn),
        limits ?? undefined
      )
    } else {
      sc.latePenalty = teamLatePenalty(
        effectiveMinutes(input.gameStart, endedAt, evalAt),
        limits ?? undefined
      )
    }
    sc.bonusTotal = sc.bonusLines.reduce((sum, l) => sum + l.points, 0)
    sc.total = sc.base + sc.bonusTotal - sc.latePenalty
  }

  return { scores: [...scores.values()], sweeps }
}

export function rankScores(scores: TeamScore[]): TeamScore[] {
  return [...scores].sort(
    (a, b) => b.total - a.total || b.base - a.base || a.teamId.localeCompare(b.teamId)
  )
}
