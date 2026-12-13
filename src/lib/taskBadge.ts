import type { GameLimits } from './game'

export function taskBadgeState(
  finished: boolean,
  closed: boolean,
  gameStart: number | null,
  minutes: number,
  limits: GameLimits
): 'full' | 'decaying' | 'closed' {
  if (finished) return 'full'
  if (closed) return 'closed'
  return !limits.testMode && gameStart !== null && minutes >= limits.soft ? 'decaying' : 'full'
}
