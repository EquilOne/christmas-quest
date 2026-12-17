// Stable per-player trivia option order (game integrity: a fixed first-option
// click must not be a reliable perfect score) plus the checked-in seed's
// answer-index distribution. Scoring matches option VALUES, so these tests
// only pin presentation order and the seed's option permutation.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import triviaJson from '../config/trivia.json'
import { shuffleTriviaOptions } from '../src/lib/triviaShuffle'

const OPTIONS = ['A silk hat', 'A scarf', 'A carrot', 'A broom']
const PERSON = 'aaaaaaaa-0000-0000-0000-000000000001'
const QUESTION = '22222222-2222-4222-8222-222222222201'
const people = [
  PERSON,
  'aaaaaaaa-0000-0000-0000-000000000002',
  'aaaaaaaa-0000-0000-0000-000000000003',
  'bbbbbbbb-0000-0000-0000-000000000004',
  'cccccccc-0000-0000-0000-000000000005',
]
const questions = Array.from(
  { length: 12 },
  (_, i) => `22222222-2222-4222-8222-2222222222${String(i + 1).padStart(2, '0')}`
)

const normalized = (value: string | number): string => String(value).trim().toLowerCase()

test('the same player and question always get the same order', () => {
  const first = shuffleTriviaOptions(OPTIONS, PERSON, QUESTION)
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(shuffleTriviaOptions(OPTIONS, PERSON, QUESTION), first)
  }
})

test('different players can get different orders for the same question', () => {
  const orders = new Set(
    people.map((personId) => shuffleTriviaOptions(OPTIONS, personId, QUESTION).join('|'))
  )
  assert.ok(orders.size > 1, 'the order must not be identical for every player')
})

test('a shuffle is a permutation that never drops or duplicates an option', () => {
  for (const personId of people) {
    for (const questionId of questions) {
      const shuffled = shuffleTriviaOptions(OPTIONS, personId, questionId)
      assert.equal(shuffled.length, OPTIONS.length)
      assert.equal(new Set(shuffled).size, shuffled.length, 'no duplicate options')
      assert.deepEqual([...shuffled].sort(), [...OPTIONS].sort())
    }
  }
})

test('number options are shuffled by value without changing their type', () => {
  const shuffled = shuffleTriviaOptions([1, 2, 3, 4], PERSON, QUESTION)
  assert.deepEqual(
    [...shuffled].sort((a, b) => a - b),
    [1, 2, 3, 4]
  )
  assert.ok(shuffled.every((value) => typeof value === 'number'))
})

test('the checked-in trivia spreads the correct answer across all four indices', () => {
  const counts = [0, 0, 0, 0]
  for (const question of triviaJson.questions) {
    const index = question.options.findIndex(
      (option) => normalized(option) === normalized(question.answer)
    )
    assert.ok(index >= 0, `question ${question.ordinal} has its answer among the options`)
    counts[index] += 1
  }
  assert.deepEqual(counts, [3, 3, 3, 3], `answer index counts: ${counts.join(',')}`)
})
