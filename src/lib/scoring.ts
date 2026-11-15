import { decayedPoints } from './game'
import {
  awardLines,
  earliestApproved,
  evaluateFirstTeam,
  evaluateSweeps,
  type BonusAwardRow,
  type BonusRow,
  type FirstTeamResult,
  type SweepResult,
} from './bonuses'
import type { Database } from './database.types'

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

  const taskById = new Map(input.tasks.map((t) => [t.id, t]))

  for (const e of earliestApproved(input.submissions)) {
    const task = taskById.get(e.taskId)
    const sc = scores.get(e.teamId)
    if (!task || !sc) continue
    const minutes =
      input.gameStart != null ? Math.max(0, (e.at - input.gameStart) / 60000) : null
    const points = decayedPoints(task.points, minutes ?? 0)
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

  const sweeps = evaluateSweeps(input.tasks, input.submissions, input.bonuses)
  for (const sweep of sweeps) {
    for (const line of sweep.teams) {
      const sc = scores.get(line.teamId)
      if (!sc) continue
      sc.bonusLines.push({
        name: sweep.name,
        points: line.points,
        source: 'sweep',
        detail: line.isFirst
          ? 'first sweep — 2×'
          : `sweep (${sweep.tasksInCategory}/${sweep.totalTasks} tasks)`,
      })
    }
  }

  // first_team awards computed from submissions are displayed only when no
  // bonus_awards rows exist for that bonus — once the host/edge-function path
  // has inserted real rows, those are authoritative (no double counting).
  const bonusIdsWithAwards = new Set(input.bonusAwards.map((a) => a.bonus_id))
  const firstTeams = evaluateFirstTeam(input.bonuses, input.submissions).filter(
    (ft) => !bonusIdsWithAwards.has(ft.bonusId),
  )
  for (const ft of firstTeams) {
    for (let i = 0; i < ft.winners.length; i++) {
      const w = ft.winners[i]
      const sc = scores.get(w.teamId)
      if (!sc) continue
      sc.bonusLines.push({
        name: ft.name,
        points: ft.points,
        source: 'first_team',
        detail: ft.n > 1 ? `first to submit — #${i + 1}` : 'first to submit',
      })
    }
  }

  for (const team of input.teams) {
    const sc = scores.get(team.id)
    if (!sc) continue
    for (const al of awardLines(input.bonuses, input.bonusAwards, team.id)) {
      sc.bonusLines.push({ name: al.name, points: al.points, source: 'award', detail: 'awarded' })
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
