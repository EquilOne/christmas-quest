// Unit tests for the floating pill's state machine (src/lib/countdown.ts):
// including the fail-closed "Clock unavailable".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countdownView, type CountdownState } from '../src/lib/countdown'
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
  const unavailable = { label: 'Clock unavailable' }
  assert.deepEqual(
    countdownView(state({ clockError: true, now: START + 10 * MIN, minutes: 10 })),
    unavailable
  )
  // A failed read never renders a number, whatever else is known.
  assert.deepEqual(countdownView(state({ clockError: true, endedAt: START + MIN })), unavailable)
  assert.deepEqual(countdownView(state({ clockError: true, gameStart: null })), unavailable)
})

test('clock stop, voting and final results are distinct', () => {
  const stopped = state({ endedAt: START + 90 * MIN, minutes: 90 })
  assert.deepEqual(countdownView(stopped), { label: 'Submissions closed' })
  assert.deepEqual(countdownView({ ...stopped, votesOpenAt: START + 90 * MIN }), {
    label: 'Voting is open',
  })
  assert.deepEqual(countdownView({ ...stopped, resultsFinalisedAt: START + 95 * MIN }), {
    label: 'Game over',
  })
})

test("game hasn't started", () => {
  assert.deepEqual(countdownView(state({ gameStart: null })), { label: "Game hasn't started" })
})

test('starting soon', () => {
  assert.deepEqual(countdownView(state({ now: START - 5 * MIN })), { label: 'Starting soon' })
  assert.deepEqual(countdownView(state({ now: START - 1 })), { label: 'Starting soon' })
})

test('soft countdown turns yellow at 75% elapsed and red only after zero', () => {
  const limits = { soft: 10, hard: 20, maxPenalty: 50 }
  const view = (seconds: number) =>
    countdownView(state({ now: START + seconds * 1000, minutes: seconds / 60, limits }))

  assert.deepEqual(view(0), { label: '10:00 left', tone: 'green' })
  assert.deepEqual(view(449), { label: '2:31 left', tone: 'green' })
  assert.deepEqual(view(450), { label: '2:30 left', tone: 'yellow' })
  assert.deepEqual(view(600), { label: '0:00 left', tone: 'yellow' })
  assert.deepEqual(view(600.001), { label: '-0:01 · points decaying', tone: 'red' })
  assert.deepEqual(view(601), { label: '-0:01 · points decaying', tone: 'red' })
  assert.deepEqual(view(735), { label: '-2:15 · points decaying', tone: 'red' })
  assert.deepEqual(view(1199), { label: '-9:59 · points decaying', tone: 'red' })
  assert.deepEqual(view(1200), { label: "Time's up" })
})

test("time's up at the hard stop", () => {
  const closed = { label: "Time's up" }
  assert.deepEqual(countdownView(state({ now: START + 90 * MIN, minutes: 90 })), closed)
  assert.deepEqual(countdownView(state({ now: START + 200 * MIN, minutes: 200 })), closed)
  // A 0 maxPenalty game still stops counting at its hard limit.
  assert.deepEqual(
    countdownView({
      ...state({ now: START + 30 * MIN, minutes: 30 }),
      limits: { soft: 10, hard: 30, maxPenalty: 0 },
    }),
    closed
  )
})

test('test mode has no tone or deadline and only ends on host stop', () => {
  const limits = { soft: 1, hard: 2, maxPenalty: 50, testMode: true }
  assert.deepEqual(countdownView(state({ limits })), { label: 'Test mode · 0 min' })
  assert.deepEqual(countdownView(state({ now: START + MIN, minutes: 1, limits })), {
    label: 'Test mode · 1 min',
  })
  const running = state({ now: START + 12.5 * MIN, minutes: 12.5, limits })
  assert.deepEqual(countdownView(running), { label: 'Test mode · 12 min' })
  assert.deepEqual(
    countdownView({ ...running, endedAt: running.now, resultsFinalisedAt: running.now }),
    { label: 'Game over' }
  )
})
