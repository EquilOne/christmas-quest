import { fmtCountdown, type GameLimits } from './game'

// The floating pill's view: a pure state machine so every branch (including
// the fail-closed "Clock unavailable") is unit-testable without a DOM.
//
// `now` is only read to detect a scheduled future start; `minutes` is the
// caller's elapsed play time, so the pill always agrees with the
// rest of the clock code.
export interface CountdownState {
  /** A game_state read has failed: never invent a countdown (C21). */
  clockError: boolean
  endedAt: number | null
  resultsFinalisedAt: number | null
  votesOpenAt: number | null
  gameStart: number | null
  minutes: number
  limits: GameLimits
  now: number
}

export function countdownView(state: CountdownState): {
  label: string
  tone?: 'green' | 'yellow' | 'red'
} {
  const { clockError, endedAt, resultsFinalisedAt, votesOpenAt, gameStart, minutes, limits, now } =
    state
  if (clockError) return { label: 'Clock unavailable' }
  if (resultsFinalisedAt !== null) return { label: 'Game over' }
  if (votesOpenAt !== null) return { label: 'Voting is open' }
  if (endedAt !== null) return { label: 'Submissions closed' }
  if (gameStart === null) return { label: "Game hasn't started" }
  if (now < gameStart) return { label: 'Starting soon' }
  if (limits.testMode) return { label: `Test mode · ${Math.floor(minutes)} min` }
  if (minutes >= limits.hard) return { label: "Time's up" }
  if (minutes > limits.soft) {
    const overtime = fmtCountdown(limits.soft, minutes)
    return { label: `-${overtime === '0:00' ? '0:01' : overtime} · points decaying`, tone: 'red' }
  }
  return {
    label: `${fmtCountdown(minutes, limits.soft)} left`,
    tone: minutes < limits.soft * 0.75 ? 'green' : 'yellow',
  }
}

/** What the pill remembers between mounts (a task detail unmounts the shell):
 * returning shows the last known label instead of an empty pill. */
export type GameClockSnapshot = Pick<
  CountdownState,
  'gameStart' | 'endedAt' | 'resultsFinalisedAt' | 'votesOpenAt' | 'limits'
>
