// Unit tests for src/lib/engagement.ts (P-1515): the pure vote-vs-like
// eligibility rules, like-state building, comment ordering, and body
// validation. The host-op wrappers need a live Edge Function, so they are
// covered by tests/browser/feed-engagement.browser.mjs instead.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HostOpError } from '../src/lib/host'
import {
  buildLikeState,
  commentCodePoints,
  friendlyEngagementError,
  isValidCommentBody,
  isVoteEligible,
  sortCommentsOldestFirst,
  toCommentViews,
  voteBonusForSubmission,
  type CommentRow,
  type ReactionRow,
  type SubmissionLike,
  type VoteBonusLike,
} from '../src/lib/engagement'

const RED = '11111111-4321-4321-4321-432143214321'
const SNOW = '22222222-4321-4321-4321-432143214321'
const TASK_A = 'aaaaaaaa-0000-4000-8000-000000000001'
const TASK_B = 'bbbbbbbb-0000-4000-8000-000000000002'

const bonus = (over: Partial<VoteBonusLike> = {}): VoteBonusLike => ({
  id: 'bonus-1',
  rule_type: 'vote',
  active: true,
  config: { task_id: TASK_A },
  ...over,
})

const sub = (over: Partial<SubmissionLike> = {}): SubmissionLike => ({
  id: 'sub-1',
  task_id: TASK_A,
  team_id: SNOW,
  status: 'approved',
  ...over,
})

test('voteBonusForSubmission: open non-judged vote bonus on the task wins', () => {
  const found = voteBonusForSubmission([bonus()], sub())
  assert.equal(found?.id, 'bonus-1')
})

test('voteBonusForSubmission: judged / inactive / wrong-task / wrong-rule bonuses are skipped', () => {
  assert.equal(
    voteBonusForSubmission([bonus({ config: { task_id: TASK_A, judged: true } })], sub()),
    null
  )
  assert.equal(
    voteBonusForSubmission([bonus({ config: { task_id: TASK_A, judged: 'true' } })], sub()),
    null
  )
  assert.equal(voteBonusForSubmission([bonus({ active: false })], sub()), null)
  assert.equal(voteBonusForSubmission([bonus({ config: { task_id: TASK_B } })], sub()), null)
  assert.equal(voteBonusForSubmission([bonus({ rule_type: 'manual' })], sub()), null)
  assert.equal(voteBonusForSubmission([bonus({ config: null })], sub()), null)
  // judged: false is open, like the server's `->>'judged' = 'true'` check.
  assert.equal(
    voteBonusForSubmission([bonus({ config: { task_id: TASK_A, judged: false } })], sub())?.id,
    'bonus-1'
  )
})

test('isVoteEligible: approved + rival team qualifies; everything else falls back to Like', () => {
  const b = bonus()
  assert.equal(isVoteEligible(b, sub(), RED), true)
  assert.equal(isVoteEligible(b, sub({ team_id: RED }), RED), false) // own team
  assert.equal(isVoteEligible(b, sub({ status: 'pending' }), RED), false)
  assert.equal(isVoteEligible(b, sub({ status: 'flagged' }), RED), false)
  assert.equal(isVoteEligible(b, sub({ status: 'rejected' }), RED), false)
  assert.equal(isVoteEligible(b, sub(), null), false) // pool player, no team
  assert.equal(isVoteEligible(null, sub(), RED), false)
})

test('voteBonusForSubmission: the first matching open bonus wins (server accepts any)', () => {
  const first = bonus({ id: 'first' })
  const second = bonus({ id: 'second' })
  assert.equal(voteBonusForSubmission([first, second], sub())?.id, 'first')
  // A closed/judged first entry is skipped in favour of the next open one.
  assert.equal(
    voteBonusForSubmission(
      [bonus({ id: 'judged', config: { task_id: TASK_A, judged: true } }), second],
      sub()
    )?.id,
    'second'
  )
  assert.equal(
    voteBonusForSubmission([bonus({ id: 'off', active: false }), second], sub())?.id,
    'second'
  )
})

const reaction = (submission_id: string, person_id: string): ReactionRow => ({
  id: `${submission_id}-${person_id}`,
  submission_id,
  person_id,
  created_at: '2026-12-23T12:00:00Z',
})

test("buildLikeState: counts every reaction and marks only the viewer's likes", () => {
  const me = 'person-me'
  const { counts, liked } = buildLikeState(
    [reaction('s1', me), reaction('s1', 'person-other'), reaction('s2', 'person-other')],
    me
  )
  assert.equal(counts.get('s1'), 2)
  assert.equal(counts.get('s2'), 1)
  assert.deepEqual([...liked], ['s1'])
  assert.deepEqual(buildLikeState([], me).counts.size, 0)
})

const comment = (id: string, created_at: string, person_id = 'person-me'): CommentRow => ({
  id,
  submission_id: 's1',
  person_id,
  body: `body ${id}`,
  created_at,
})

test('sortCommentsOldestFirst: thread order without mutating the input', () => {
  const input = [comment('c2', '2026-12-23T12:02:00Z'), comment('c1', '2026-12-23T12:01:00Z')]
  const sorted = sortCommentsOldestFirst(input)
  assert.deepEqual(
    sorted.map((c) => c.id),
    ['c1', 'c2']
  )
  assert.equal(input[0].id, 'c2')
})

test('isValidCommentBody: 1–500 code points after trimming', () => {
  assert.equal(isValidCommentBody(' hi '), true)
  assert.equal(isValidCommentBody(''), false)
  assert.equal(isValidCommentBody('   '), false)
  assert.equal(isValidCommentBody('x'.repeat(500)), true)
  assert.equal(isValidCommentBody('x'.repeat(501)), false)
  // Code points, not UTF-16 units: 500 emoji = 1000 UTF-16 code units.
  assert.equal(isValidCommentBody('😀'.repeat(500)), true)
  assert.equal(isValidCommentBody('😀'.repeat(501)), false)
  assert.equal(commentCodePoints('😀'), 1)
})

test('toCommentViews: author names resolve, unknown authors get the fallback label', () => {
  const views = toCommentViews(
    [
      comment('c1', '2026-12-23T12:01:00Z', 'person-a'),
      comment('c2', '2026-12-23T12:02:00Z', 'person-b'),
    ],
    new Map([['person-a', 'Ada']])
  )
  assert.equal(views[0].authorName, 'Ada')
  assert.equal(views[1].authorName, 'A player')
})

test('friendlyEngagementError: 429 keeps the server retry hint, others fall back', () => {
  assert.equal(
    friendlyEngagementError(
      new HostOpError('Too many likes — try again in a minute.', 429),
      'Fallback'
    ),
    'Too many likes — try again in a minute.'
  )
  assert.equal(
    friendlyEngagementError(new HostOpError('Submission not found', 404), 'Fallback'),
    'Submission not found'
  )
  assert.equal(friendlyEngagementError(new Error('boom'), 'Fallback'), 'Fallback')
  assert.equal(friendlyEngagementError(null, 'Fallback'), 'Fallback')
})
