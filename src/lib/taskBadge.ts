import { earliestApproved } from './bonuses'
import type { SubmissionRow, TaskRow } from './config'
import { decayedPoints, effectiveMinutes, type GameLimits } from './game'

export function completedTaskPoints(
  tasks: TaskRow[],
  teamSubmissions: SubmissionRow[],
  gameStart: number | null,
  limits: GameLimits,
  endedAt: number | null
): Map<string, number> {
  const fullPoints = new Map(tasks.map((task) => [task.id, task.points]))
  const completed = new Map<string, number>()
  for (const { taskId, at } of earliestApproved(teamSubmissions, gameStart, limits, endedAt)) {
    const full = fullPoints.get(taskId)
    if (full === undefined) continue
    const points = decayedPoints(full, effectiveMinutes(gameStart, endedAt, at), limits)
    if (points > 0) completed.set(taskId, points)
  }
  return completed
}

export function taskBadgeState(
  earnedPoints: number | undefined,
  closed: boolean,
  gameStart: number | null,
  minutes: number,
  limits: GameLimits
): 'approved' | 'full' | 'decaying' | 'closed' {
  if ((earnedPoints ?? 0) > 0) return 'approved'
  if (closed) return 'closed'
  return !limits.testMode && gameStart !== null && minutes >= limits.soft ? 'decaying' : 'full'
}
