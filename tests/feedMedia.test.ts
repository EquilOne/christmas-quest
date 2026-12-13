// Unit tests for the feed's thread boundary (P-1529/P-1580): a host rejection
// is information, not a deletion, so rejected proof stays in the thread with a
// tag. A rejection also closes its (team, task) epoch — a replacement opens a
// standalone card, successive rejections close their own epochs, and the
// closed card's activity freezes at the rejection. Snapshot rows arrive in no
// guaranteed order, so epochs are assigned from a chronological pre-sort.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildThreads,
  mediaTagFor,
  threadKeyForSubmission,
  type FeedSnapshot,
  type FeedSubmission,
  type FeedThread,
  type MediaRow,
} from '../src/lib/feed'

const TEAM = '11111111-1111-4111-8111-111111111111'
const TASK = 'aaaaaaaa-1111-4111-8111-111111111111'
const TASK_B = 'bbbbbbbb-1111-4111-8111-111111111111'

const mediaRow = (id: string, submissionId: string, createdAt: string): MediaRow => ({
  id,
  submission_id: submissionId,
  type: 'image',
  storage_path: `shot-${id}.png`,
  created_at: createdAt,
})

const sub = (
  id: string,
  status: string,
  createdAt: string,
  media: MediaRow[] = [],
  taskId = TASK
): FeedSubmission => ({
  id,
  team_id: TEAM,
  task_id: taskId,
  person_id: '99999999-1111-4111-8111-111111111111',
  person_name: 'Pat',
  status,
  revision: 1,
  lat: null,
  lng: null,
  created_at: createdAt,
  media,
})

const task = (id: string) => ({
  id,
  title: `Task ${id.slice(0, 4)}`,
  category: 'challenges',
  difficulty: 'easy' as const,
  points: 10,
  description: '',
  lat: null,
  lng: null,
  first_team: false,
  is_return: false,
  created_at: '2026-12-01T00:00:00Z',
})

const snapshot = (submissions: FeedSubmission[]): FeedSnapshot => ({
  tasks: [task(TASK), task(TASK_B)],
  teams: [
    {
      id: TEAM,
      name: null,
      color: '#14532d',
      join_code: 'FIXT',
      captain_person_id: null,
      mascot_key: null,
      created_at: '2026-12-01T00:00:00Z',
    },
  ],
  submissions: submissions.map(({ media: _media, ...row }) => row),
  media: submissions.flatMap((s) => s.media),
  bonuses: [],
  awards: [],
  narratorPosts: [],
  narratorGameStart: null,
  endedAt: null,
})

const keys = (threads: FeedThread[]) => threads.map((t) => t.key)

test('rejected proof with media still reaches the thread', () => {
  const rejected = sub('sub-1', 'rejected', '2026-12-23T12:00:00Z', [
    mediaRow('m1', 'sub-1', '2026-12-23T12:00:01Z'),
  ])
  const threads = buildThreads(snapshot([rejected]))
  assert.equal(threads.length, 1)
  assert.equal(threads[0].submissions.length, 1)
  assert.equal(threads[0].submissions[0].media.length, 1)
  assert.equal(threads[0].closed, true)
})

test('rejections are tagged on the tile, everything else is not', () => {
  assert.equal(mediaTagFor('rejected'), 'Rejected')
  for (const status of ['approved', 'flagged', 'pending']) {
    assert.equal(mediaTagFor(status), null)
  }
})

test('buildThreads keeps rejected media grouped with its submission', () => {
  const rejected = sub('sub-1', 'rejected', '2026-12-23T12:00:00Z', [
    mediaRow('m1', 'sub-1', '2026-12-23T12:00:01Z'),
  ])
  const threads = buildThreads(snapshot([rejected]))
  assert.equal(threads.length, 1)
  assert.equal(threads[0].submissions[0].media[0].id, 'm1')
})

test('shuffled rows are pre-sorted: oldest submission and media first', () => {
  // Media order is not guaranteed either: hand each list over backwards.
  const s1 = sub('sub-a', 'approved', '2026-12-23T12:00:00Z', [
    mediaRow('m-first', 'sub-a', '2026-12-23T12:00:10Z'),
  ])
  const s2 = sub('sub-b', 'approved', '2026-12-23T12:04:00Z', [
    mediaRow('m-late', 'sub-b', '2026-12-23T12:04:30Z'),
    mediaRow('m-early', 'sub-b', '2026-12-23T12:04:10Z'),
  ])
  const s3 = sub('sub-c', 'approved', '2026-12-23T12:08:00Z')
  const threads = buildThreads(snapshot([s3, s1, s2]))
  assert.equal(threads.length, 1)
  assert.deepEqual(
    threads[0].submissions.map((s) => s.id),
    ['sub-a', 'sub-b', 'sub-c']
  )
  assert.deepEqual(
    threads[0].submissions[1].media.map((m) => m.id),
    ['m-early', 'm-late']
  )
  // A duplicate inside the open epoch is one card whose activity moves.
  assert.equal(threads[0].lastActivityAt, '2026-12-23T12:08:00Z')
})

test('ties on created_at break deterministically by id', () => {
  const at = '2026-12-23T12:00:00Z'
  const threads = buildThreads(
    snapshot([sub('sub-b', 'approved', at), sub('sub-a', 'approved', at)])
  )
  assert.deepEqual(
    threads[0].submissions.map((s) => s.id),
    ['sub-a', 'sub-b']
  )
})

test('a rejection closes its epoch; the replacement starts a standalone card', () => {
  const rejected = sub('sub-rej', 'rejected', '2026-12-23T12:00:00Z', [
    mediaRow('m-rej', 'sub-rej', '2026-12-23T12:00:01Z'),
  ])
  const replacement = sub('sub-new', 'approved', '2026-12-23T12:05:00Z', [
    mediaRow('m-new', 'sub-new', '2026-12-23T12:05:01Z'),
  ])
  const rejectedAt = '2026-12-23T12:02:00Z'
  const threads = buildThreads(snapshot([replacement, rejected]), { 'sub-rej': rejectedAt })
  // Epoch 0 keeps the bare key; the replacement is its own epoch.
  assert.deepEqual(keys(threads), [`${TEAM}:${TASK}`, `${TEAM}:${TASK}:1`])
  assert.deepEqual(
    threads[0].submissions.map((s) => s.id),
    ['sub-rej']
  )
  assert.deepEqual(
    threads[1].submissions.map((s) => s.id),
    ['sub-new']
  )
  assert.equal(threads[0].closed, true)
  assert.equal(threads[1].closed, false)
  // The closed card freezes at rejection; later media does not move it.
  assert.equal(threads[0].lastActivityAt, rejectedAt)
  // Without a mapped rejection time the row's own timestamp is the fallback.
  const reloaded = buildThreads(snapshot([rejected, replacement]))
  assert.equal(reloaded[0].lastActivityAt, '2026-12-23T12:00:00Z')
})

test('successive rejections each close their own epoch', () => {
  const first = sub('sub-r1', 'rejected', '2026-12-23T12:00:00Z')
  const second = sub('sub-r2', 'rejected', '2026-12-23T12:05:00Z')
  const third = sub('sub-r3', 'rejected', '2026-12-23T12:09:00Z')
  const final = sub('sub-ok', 'approved', '2026-12-23T12:12:00Z')
  const threads = buildThreads(snapshot([final, second, first, third]), {
    'sub-r1': '2026-12-23T12:02:00Z',
    'sub-r2': '2026-12-23T12:07:00Z',
    'sub-r3': '2026-12-23T12:10:00Z',
  })
  assert.deepEqual(keys(threads), [
    `${TEAM}:${TASK}`,
    `${TEAM}:${TASK}:1`,
    `${TEAM}:${TASK}:2`,
    `${TEAM}:${TASK}:3`,
  ])
  assert.deepEqual(
    threads.map((t) => t.submissions.map((s) => s.id)),
    [['sub-r1'], ['sub-r2'], ['sub-r3'], ['sub-ok']]
  )
  assert.deepEqual(
    threads.map((t) => t.closed),
    [true, true, true, false]
  )
})

test('a duplicate on a second task is a different card', () => {
  const a = sub('sub-a', 'approved', '2026-12-23T12:00:00Z')
  const b = sub('sub-b', 'approved', '2026-12-23T12:05:00Z', [], TASK_B)
  assert.deepEqual(keys(buildThreads(snapshot([a, b]))), [`${TEAM}:${TASK}`, `${TEAM}:${TASK_B}`])
})

test('a realtime insert resolves to the epoch that owns the row', () => {
  const rejected = sub('sub-rej', 'rejected', '2026-12-23T12:00:00Z')
  const replacement = sub('sub-new', 'approved', '2026-12-23T12:05:00Z')
  const threads = buildThreads(snapshot([rejected, replacement]), {
    'sub-rej': '2026-12-23T12:02:00Z',
  })
  // The replacement must bump its own epoch, never the bare rejected key.
  assert.equal(threadKeyForSubmission(threads, 'sub-new'), `${TEAM}:${TASK}:1`)
  assert.equal(threadKeyForSubmission(threads, 'sub-rej'), `${TEAM}:${TASK}`)
  assert.equal(threadKeyForSubmission(threads, 'missing'), null)
})
