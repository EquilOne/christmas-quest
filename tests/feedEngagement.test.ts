// Unit tests for src/lib/engagement.ts (P-1515): like-state building, reaction
// tallies, comment ordering, and body validation. The vote rules moved to the
// quiz ballot (P-1529) and are pinned in tests/ballot.test.ts. The host-op
// wrappers need a live Edge Function, so they are covered by
// tests/browser/feed-engagement.browser.mjs instead.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HostOpError } from '../src/lib/host'
import {
  buildEmojiReactionState,
  buildLikeState,
  commentCodePoints,
  friendlyEngagementError,
  isValidCommentBody,
  sortCommentsOldestFirst,
  toCommentViews,
  topReactions,
  withMyReaction,
  type CommentRow,
  type EmojiReactionRow,
  type ReactionRow,
} from '../src/lib/engagement'

const RED = '11111111-4321-4321-4321-432143214321'

const reaction = (submission_id: string, person_id: string): ReactionRow => ({
  id: `${submission_id}:${person_id}`,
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

// P-1551: post emoji reactions. buildEmojiReactionState / topReactions /
// withMyReaction model one reaction per person per post, ordered count desc
// then first-created.
const emojiRow = (
  submission_id: string,
  person_id: string,
  emoji: string,
  created_at: string
): EmojiReactionRow => ({
  id: `${submission_id}:${person_id}`,
  submission_id,
  person_id,
  emoji,
  created_at,
})

test('buildEmojiReactionState: per-emoji tallies, viewer emoji, and the earliest stamp', () => {
  const me = 'person-me'
  const { tallies, mine } = buildEmojiReactionState(
    [
      emojiRow('s1', me, '🔥', '2026-12-23T12:00:05Z'),
      emojiRow('s1', 'person-other', '🔥', '2026-12-23T12:00:01Z'),
      emojiRow('s1', 'person-third', '🎉', '2026-12-23T12:00:03Z'),
      emojiRow('s2', 'person-other', '❤️', '2026-12-23T12:00:02Z'),
    ],
    me
  )
  assert.deepEqual(tallies.get('s1'), [
    { emoji: '🔥', count: 2, firstAt: '2026-12-23T12:00:01Z' },
    { emoji: '🎉', count: 1, firstAt: '2026-12-23T12:00:03Z' },
  ])
  assert.equal(tallies.get('s2')?.length, 1)
  assert.equal(mine.get('s1'), '🔥')
  assert.equal(mine.has('s2'), false)
  assert.equal(buildEmojiReactionState([], me).tallies.size, 0)
})

test('topReactions: count order first, ties by the earliest reaction, top 3 only', () => {
  const tallies = [
    { emoji: '😮', count: 1, firstAt: '2026-12-23T12:00:09Z' },
    { emoji: '🎉', count: 1, firstAt: '2026-12-23T12:00:02Z' },
    { emoji: '🔥', count: 3, firstAt: '2026-12-23T12:00:07Z' },
    { emoji: '👍', count: 2, firstAt: '2026-12-23T12:00:04Z' },
    { emoji: '👏', count: 1, firstAt: '2026-12-23T12:00:05Z' },
  ]
  assert.deepEqual(
    topReactions(tallies).map((t) => t.emoji),
    ['🔥', '👍', '🎉']
  )
  assert.equal(topReactions(tallies, 1).length, 1)
  // Never mutates the input order.
  assert.deepEqual(
    tallies.map((t) => t.emoji),
    ['😮', '🎉', '🔥', '👍', '👏']
  )
  // Counts from the RPC carry no firstAt: equal counts keep their given order.
  assert.deepEqual(
    topReactions([
      { emoji: '👍', count: 1 },
      { emoji: '🔥', count: 1 },
    ]).map((t) => t.emoji),
    ['👍', '🔥']
  )
})

test('withMyReaction: adds, bumps, switches, and toggles the viewer tally off', () => {
  const start = [{ emoji: '🎉', count: 2, firstAt: '2026-12-23T12:00:01Z' }]
  const at = '2026-12-23T12:05:00Z'
  // A new reaction adds a tally.
  const added = withMyReaction(start, undefined, '🔥', at)
  assert.deepEqual(
    added.map((t) => [t.emoji, t.count]),
    [
      ['🎉', 2],
      ['🔥', 1],
    ]
  )
  assert.equal(added[1].firstAt, at)
  // Switching removes my old tally and bumps the new one.
  assert.deepEqual(
    withMyReaction(added, '🔥', '🎉', at).map((t) => [t.emoji, t.count]),
    [['🎉', 3]]
  )
  // Someone else on the same emoji just bumps the existing tally.
  assert.deepEqual(
    withMyReaction(added, '🎉', '🔥', at).map((t) => [t.emoji, t.count]),
    [
      ['🔥', 2],
      ['🎉', 1],
    ]
  )
  // Picking my current emoji again is the toggle off: no zero-count tally.
  assert.deepEqual(
    withMyReaction(start, '🎉', undefined, at).map((t) => [t.emoji, t.count]),
    [['🎉', 1]]
  )
  assert.deepEqual(
    withMyReaction([{ emoji: '🔥', count: 1, firstAt: at }], '🔥', undefined, at),
    []
  )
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

test('toCommentViews: author names and live team ids resolve, unknowns fall back', () => {
  const views = toCommentViews(
    [
      comment('c1', '2026-12-23T12:01:00Z', 'person-a'),
      comment('c2', '2026-12-23T12:02:00Z', 'person-b'),
      comment('c3', '2026-12-23T12:03:00Z', 'person-c'),
    ],
    new Map([
      ['person-a', { name: 'Ada', teamId: RED }],
      ['person-b', { name: 'Bo', teamId: null }],
    ])
  )
  assert.equal(views[0].authorName, 'Ada')
  assert.equal(views[0].authorTeamId, RED)
  assert.equal(views[1].authorName, 'Bo')
  assert.equal(views[1].authorTeamId, null)
  assert.equal(views[2].authorName, 'A player')
  assert.equal(views[2].authorTeamId, null)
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
