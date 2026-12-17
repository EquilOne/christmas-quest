// Unit tests for the P-1613 opt-in memory in src/lib/pushPrompt.ts: an answer
// is remembered per player for the current game, a pre-game answer is carried
// into the clock start so the prompt never re-asks mid-game, a NEW game asks
// again, and clearing the session forgets the answer.
//
// Runs with the shared test runner: node scripts/run-tests.mjs
// tests/pushPrompt.test.ts
import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  carryPushPrompt,
  clearPushPrompt,
  pushPromptGame,
  pushPromptRecord,
  pushPromptWanted,
  setPushPromptChoice,
} from '../src/lib/pushPrompt'

const PERSON = 'b1000000-0000-0000-0000-000000000001'
const OTHER = 'b1000000-0000-0000-0000-000000000002'
const START = 1_766_500_000_000
const NEXT_GAME = START + 24 * 60 * 60 * 1000

interface FakeStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

let storage: FakeStorage

function installFakeStorage(): FakeStorage {
  const map = new Map<string, string>()
  const fake = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: fake,
    configurable: true,
    writable: true,
  })
  return fake
}

beforeEach(() => {
  storage = installFakeStorage()
})

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'localStorage')
})

test('an unanswered player is prompted', () => {
  assert.equal(pushPromptWanted(PERSON, null), true)
  assert.equal(pushPromptWanted(PERSON, START), true)
})

test('a decline is remembered for the same game only', () => {
  setPushPromptChoice(PERSON, START, 'declined')
  assert.equal(pushPromptWanted(PERSON, START), false)
  assert.equal(pushPromptWanted(PERSON, NEXT_GAME), true)
})

test('an enable is remembered, and is per player', () => {
  setPushPromptChoice(PERSON, START, 'enabled')
  assert.equal(pushPromptWanted(PERSON, START), false)
  assert.equal(pushPromptWanted(OTHER, START), true)
  assert.deepEqual(pushPromptRecord(PERSON), { game: String(START), choice: 'enabled' })
})

test('a pre-game answer covers the start of the game it preceded', () => {
  setPushPromptChoice(PERSON, null, 'declined')
  assert.equal(pushPromptWanted(PERSON, START), false)
  // The carry rewrites it against the start, so a restart (a new game) asks.
  carryPushPrompt(PERSON, START)
  assert.equal(pushPromptWanted(PERSON, NEXT_GAME), true)
  // Back to the pool after a reset: the started game's answer does not cover it.
  assert.equal(pushPromptWanted(PERSON, null), true)
})

test('carrying rewrites a pre-game answer against the started game', () => {
  setPushPromptChoice(PERSON, null, 'declined')
  carryPushPrompt(PERSON, START)
  assert.deepEqual(pushPromptRecord(PERSON), { game: String(START), choice: 'declined' })
  // Idempotent: a later game start never inherits the old answer.
  carryPushPrompt(PERSON, NEXT_GAME)
  assert.deepEqual(pushPromptRecord(PERSON), { game: String(START), choice: 'declined' })
  assert.equal(pushPromptWanted(PERSON, NEXT_GAME), true)
})

test('a reset (clock cleared) asks again in the pool', () => {
  setPushPromptChoice(PERSON, START, 'declined')
  assert.equal(pushPromptWanted(PERSON, null), true)
})

test('clearing the session forgets the answer', () => {
  setPushPromptChoice(PERSON, START, 'enabled')
  clearPushPrompt(PERSON)
  assert.equal(pushPromptRecord(PERSON), null)
  assert.equal(pushPromptWanted(PERSON, START), true)
})

test('a malformed record is ignored instead of blocking the prompt', () => {
  storage.setItem(`cq:push-prompt:${PERSON}`, 'garbage')
  assert.equal(pushPromptRecord(PERSON), null)
  assert.equal(pushPromptWanted(PERSON, START), true)
})

test('missing storage never throws', () => {
  Reflect.deleteProperty(globalThis, 'localStorage')
  assert.equal(pushPromptWanted(PERSON, START), true)
  assert.equal(pushPromptRecord(PERSON), null)
  assert.doesNotThrow(() => setPushPromptChoice(PERSON, START, 'declined'))
  assert.doesNotThrow(() => clearPushPrompt(PERSON))
  assert.doesNotThrow(() => carryPushPrompt(PERSON, START))
})

test('the game key is the clock start, or the pre-game slot', () => {
  assert.equal(pushPromptGame(null), 'pre')
  assert.equal(pushPromptGame(START), String(START))
})
