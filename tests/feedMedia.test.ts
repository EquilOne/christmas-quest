// Unit tests for the feed's thread media predicate (P-1529): a host
// rejection is information, not a deletion, so rejected proof stays in the
// thread with a tag instead of being filtered out of the media cluster.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildThreads,
  mediaTagFor,
  threadedSubmissions,
  type FeedSnapshot,
  type FeedSubmission,
  type MediaRow,
} from '../src/lib/feed'

const TEAM = '11111111-1111-4111-8111-111111111111'
const TASK = 'aaaaaaaa-1111-4111-8111-111111111111'

const mediaRow = (id: string, submissionId: string): MediaRow => ({
  id,
  submission_id: submissionId,
  type: 'photo',
  storage_path: `shot-${id}.png`,
  created_at: '2026-12-23T12:00:00Z',
})

const sub = (id: string, status: string, media: MediaRow[]): FeedSubmission => ({
  id,
  team_id: TEAM,
  task_id: TASK,
  person_id: '99999999-1111-4111-8111-111111111111',
  person_name: 'Pat',
  status,
  revision: 1,
  lat: null,
  lng: null,
  created_at: `2026-12-23T12:0${id.slice(-1)}:00Z`,
  media,
})

test('rejected proof with media still reaches the thread', () => {
  const rejected = sub('sub-1', 'rejected', [mediaRow('m1', 'sub-1')])
  const approved = sub('sub-2', 'approved', [mediaRow('m2', 'sub-2')])
  const notext = sub('sub-3', 'approved', [])
  assert.deepEqual(
    threadedSubmissions([rejected, approved, notext]).map((s) => s.id),
    ['sub-1', 'sub-2']
  )
  // A thread whose only media is rejected still renders.
  assert.equal(threadedSubmissions([rejected]).length, 1)
})

test('rejections are tagged on the tile, everything else is not', () => {
  assert.equal(mediaTagFor('rejected'), 'Rejected')
  for (const status of ['approved', 'flagged', 'pending']) {
    assert.equal(mediaTagFor(status), null)
  }
})

test('buildThreads keeps rejected media grouped with its submission', () => {
  const snapshot: FeedSnapshot = {
    tasks: [
      {
        id: TASK,
        title: 'Find the Santa',
        category: 'challenges',
        difficulty: 'easy',
        points: 10,
        description: '',
        lat: null,
        lng: null,
        first_team: false,
        is_return: false,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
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
    submissions: [
      {
        id: 'sub-1',
        team_id: TEAM,
        task_id: TASK,
        person_id: 'p1',
        person_name: 'Pat',
        status: 'rejected',
        revision: 1,
        lat: null,
        lng: null,
        created_at: '2026-12-23T12:00:00Z',
      },
    ],
    media: [mediaRow('m1', 'sub-1')],
    bonuses: [],
    awards: [],
    narratorPosts: [],
    narratorGameStart: null,
    endedAt: null,
  }
  const threads = buildThreads(snapshot)
  assert.equal(threads.length, 1)
  assert.equal(threads[0].submissions.length, 1)
  assert.equal(threads[0].submissions[0].media.length, 1)
  assert.equal(threadedSubmissions(threads[0].submissions).length, 1)
})
