// P-1571 client cache identity. The browser suite proves the rendered review;
// this pins the rule behind it — a cached review belongs to one person and one
// submitted attempt, never to a cycle (a restart reuses the cycle).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { triviaReviewKey } from '../src/lib/trivia'
import type { OnboardingAttempt } from '../src/lib/trivia'

const attempt = (over: Partial<OnboardingAttempt> = {}): OnboardingAttempt => ({
  startedAt: '2026-12-23T18:00:00.000Z',
  submittedAt: '2026-12-23T18:05:00.000Z',
  score: 7,
  total: 8,
  rank: null,
  ...over,
})

test('no submission means no review key', () => {
  assert.equal(triviaReviewKey('p1', null), null)
  assert.equal(triviaReviewKey(null, attempt()), null)
  assert.equal(triviaReviewKey('p1', attempt({ submittedAt: null })), null)
})

test('a restart on the same cycle yields a fresh key', () => {
  const first = triviaReviewKey('p1', attempt())
  const restart = triviaReviewKey(
    'p1',
    attempt({ startedAt: '2026-12-23T19:00:00.000Z', submittedAt: '2026-12-23T19:04:00.000Z' })
  )
  assert.notEqual(first, restart)
})

test('a resubmission and another player yield fresh keys', () => {
  const first = triviaReviewKey('p1', attempt())
  assert.notEqual(first, triviaReviewKey('p2', attempt()))
  assert.notEqual(
    first,
    triviaReviewKey('p1', attempt({ submittedAt: '2026-12-23T18:09:00.000Z' }))
  )
  assert.equal(first, triviaReviewKey('p1', attempt()))
})
