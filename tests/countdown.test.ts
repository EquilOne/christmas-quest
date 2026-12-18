// Unit tests for the floating pill's label state machine (src/lib/countdown.ts):
// including the fail-closed "Clock unavailable".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countdownLabel, type CountdownState } from '../src/lib/countdown'
import { DEFAULT_LIMITS } from '../src/lib/game'

const START = Date.parse('2026-12-23T18:00:00Z')
const MIN = 60_000

const state = (over: Partial<CountdownState> = {}): CountdownState => ({
  clockError: false,
  endedAt: null,
  resultsFinalisedAt: null,
  votesOpenAt: null,
  gameStart: START,
  minutes: 0,
  limits: DEFAULT_LIMITS,
  now: START,
  ...over,
})

test('clock unavailable wins over every other state (fail-closed)', () => {
  assert.equal(
    countdownLabel(state({ clockError: true, now: START + 10 * MIN, minutes: 10 })),
    'Clock unavailable'
  )
  // A failed read never renders a number, whatever else is known.
  assert.equal(
    countdownLabel(state({ clockError: true, endedAt: START + MIN })),
    'Clock unavailable'
  )
  assert.equal(countdownLabel(state({ clockError: true, gameStart: null })), 'Clock unavailable')
})

test('clock stop, voting and final results are distinct', () => {
  const stopped = state({ endedAt: START + 90 * MIN, minutes: 90 })
  assert.equal(countdownLabel(stopped), 'Submissions closed')
  assert.equal(countdownLabel({ ...stopped, votesOpenAt: START + 90 * MIN }), 'Voting is open')
  assert.equal(countdownLabel({ ...stopped, resultsFinalisedAt: START + 95 * MIN }), 'Game over')
})

test("game hasn't started", () => {
  assert.equal(countdownLabel(state({ gameStart: null, minutes: 0 })), "Game hasn't started")
})

test('starting soon', () => {
  assert.equal(countdownLabel(state({ now: START - 5 * MIN, minutes: 0 })), 'Starting soon')
  assert.equal(countdownLabel(state({ now: START - 1, minutes: 0 })), 'Starting soon')
})

test('counting down inside the soft limit', () => {
  // 10 minutes in, 90-minute hard stop: 80:00 left, no decay wording.
  assert.equal(countdownLabel(state({ now: START + 10 * MIN, minutes: 10 })), '80:00 left')
  assert.equal(countdownLabel(state({ now: START + 59 * MIN, minutes: 59 })), '31:00 left')
})

test('decaying from the soft limit to the hard stop', () => {
  assert.equal(
    countdownLabel(state({ now: START + 60 * MIN, minutes: 60 })),
    '30:00 left · points decaying'
  )
  assert.equal(
    countdownLabel(state({ now: START + 75 * MIN, minutes: 75 })),
    '15:00 left · points decaying'
  )
  // Host-set limits drive the wording, not the defaults.
  assert.equal(
    countdownLabel({
      ...state({ now: START + 15 * MIN, minutes: 15 }),
      limits: { soft: 10, hard: 20, maxPenalty: 50 },
    }),
    '5:00 left · points decaying'
  )
})

test("time's up at the hard stop", () => {
  assert.equal(countdownLabel(state({ now: START + 90 * MIN, minutes: 90 })), "Time's up")
  assert.equal(countdownLabel(state({ now: START + 200 * MIN, minutes: 200 })), "Time's up")
  // A 0 maxPenalty game still stops counting at its hard limit.
  assert.equal(
    countdownLabel({
      ...state({ now: START + 30 * MIN, minutes: 30 }),
      limits: { soft: 10, hard: 30, maxPenalty: 0 },
    }),
    "Time's up"
  )
})

test('test mode shows whole elapsed minutes and only ends on host stop', () => {
  const limits = { soft: 1, hard: 2, maxPenalty: 50, testMode: true }
  const running = state({ now: START + 12.5 * MIN, minutes: 12.5, limits })
  assert.equal(countdownLabel(running), 'Test mode · 12 min')
  assert.equal(
    countdownLabel({ ...running, endedAt: running.now, resultsFinalisedAt: running.now }),
    'Game over'
  )
})
