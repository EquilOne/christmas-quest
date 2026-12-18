import { fmtCountdown, type GameLimits } from './game'

// The floating pill's label: a pure state machine so every branch (including
// the fail-closed "Clock unavailable") is unit-testable without a DOM.
//
// `now` is only read to detect a scheduled future start; `minutes` is the
// caller's elapsed play time, so the label always agrees with the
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

export function countdownLabel(state: CountdownState): string {
  const { clockError, endedAt, resultsFinalisedAt, votesOpenAt, gameStart, minutes, limits, now } =
    state
  if (clockError) return 'Clock unavailable'
  if (resultsFinalisedAt !== null) return 'Game over'
  if (votesOpenAt !== null) return 'Voting is open'
  if (endedAt !== null) return 'Submissions closed'
  if (gameStart === null) return "Game hasn't started"
  if (now < gameStart) return 'Starting soon'
  if (limits.testMode) return `Test mode · ${Math.floor(minutes)} min`
  if (minutes >= limits.hard) return "Time's up"
  const left = `${fmtCountdown(minutes, limits.hard)} left`
  return minutes >= limits.soft ? `${left} · points decaying` : left
}

/** What the pill remembers between mounts (a task detail unmounts the shell):
 * returning shows the last known label instead of an empty pill. */
export type GameClockSnapshot = Pick<
  CountdownState,
  'gameStart' | 'endedAt' | 'resultsFinalisedAt' | 'votesOpenAt' | 'limits'
>
