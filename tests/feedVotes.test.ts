// Unit tests for src/lib/feedVotes.ts (feed redesign): which submissions a
// vote card can ballot, which slides they contribute, and which slide is
// current. Feed.svelte owns the scroll container and the cast-vote call, so
// the browser suite covers the rest (tests/browser/feed-engagement.browser.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildVoteSlides,
  clampSlideIndex,
  currentSubmissionId,
  slideIndexFromScroll,
  voteCandidates,
  type VoteSlideMedia,
} from '../src/lib/feedVotes'
import type { SubmissionLike, VoteBonusLike } from '../src/lib/engagement'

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

const sub = (id: string, over: Partial<SubmissionLike> = {}): SubmissionLike => ({
  id,
  task_id: TASK_A,
  team_id: SNOW,
  status: 'approved',
  ...over,
})

const photo = (id: string): VoteSlideMedia => ({ id, type: 'photo' })
const video = (id: string): VoteSlideMedia => ({ id, type: 'video' })

test('voteCandidates: only approved rival-team rows on an open vote task', () => {
  const rows = [
    sub('approved-rival'),
    sub('own-team', { team_id: RED }),
    sub('pending', { status: 'pending' }),
    sub('flagged', { status: 'flagged' }),
  ]
  assert.deepEqual(
    voteCandidates(rows, bonus(), RED).map((s) => s.id),
    ['approved-rival']
  )
  // No open bonus → no ballot at all, so the card falls back to Like.
  assert.deepEqual(voteCandidates(rows, null, RED), [])
  assert.deepEqual(voteCandidates(rows, bonus({ active: false }), RED), [])
  assert.deepEqual(voteCandidates(rows, bonus({ config: { task_id: TASK_B } }), RED), [])
  // A judged vote is closed even while the row is still active.
  assert.deepEqual(
    voteCandidates(rows, bonus({ config: { task_id: TASK_A, judged: true } }), RED),
    []
  )
  // A pool player (no team) never gets a ballot.
  assert.deepEqual(voteCandidates(rows, bonus(), null), [])
})

test('buildVoteSlides: every photo/video of every candidate, in order', () => {
  const slides = buildVoteSlides([
    { id: 'sub-a', media: [photo('a1'), photo('a2')] },
    { id: 'sub-b', media: [video('b1')] },
    { id: 'sub-c', media: [] },
  ])
  assert.deepEqual(
    slides.map((s) => [s.submissionId, s.media.id]),
    [
      ['sub-a', 'a1'],
      ['sub-a', 'a2'],
      ['sub-b', 'b1'],
    ]
  )
  assert.deepEqual(buildVoteSlides([]), [])
  // Unknown media types are not votable evidence.
  assert.deepEqual(buildVoteSlides([{ id: 'sub-d', media: [{ id: 'x', type: 'audio' }] }]), [])
})

test('clampSlideIndex: rounds and clamps into the slide range', () => {
  assert.equal(clampSlideIndex(0, 3), 0)
  assert.equal(clampSlideIndex(2, 3), 2)
  assert.equal(clampSlideIndex(5, 3), 2)
  assert.equal(clampSlideIndex(-4, 3), 0)
  assert.equal(clampSlideIndex(1.6, 3), 2)
  assert.equal(clampSlideIndex(Number.NaN, 3), 0)
  assert.equal(clampSlideIndex(1, 0), 0)
})

test('slideIndexFromScroll: nearest slide for a full-width track', () => {
  // 300px slides: a partial swipe rounds to the nearest one.
  assert.equal(slideIndexFromScroll(0, 300, 3), 0)
  assert.equal(slideIndexFromScroll(120, 300, 3), 0)
  assert.equal(slideIndexFromScroll(160, 300, 3), 1)
  assert.equal(slideIndexFromScroll(600, 300, 3), 2)
  // Overscroll (iOS rubber band) never points past the last slide.
  assert.equal(slideIndexFromScroll(900, 300, 3), 2)
  // A zero-width track (hidden card) reports the first slide.
  assert.equal(slideIndexFromScroll(0, 0, 3), 0)
})

test('currentSubmissionId: the ballot target follows the displayed slide', () => {
  const slides = buildVoteSlides([
    { id: 'sub-a', media: [photo('a1')] },
    { id: 'sub-b', media: [photo('b1'), photo('b2')] },
  ])
  assert.equal(currentSubmissionId(slides, 0), 'sub-a')
  // Two slides of the same submission both ballot for it.
  assert.equal(currentSubmissionId(slides, 1), 'sub-b')
  assert.equal(currentSubmissionId(slides, 2), 'sub-b')
  // Out-of-range indexes clamp instead of returning undefined.
  assert.equal(currentSubmissionId(slides, 9), 'sub-b')
  assert.equal(currentSubmissionId([], 0), null)
})
