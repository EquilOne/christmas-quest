// Unit tests for src/lib/map.ts (P-1512).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SubmissionRow, TaskRow, TeamRow } from '../src/lib/config'
import type { Supabase } from '../src/lib/supabase'
import {
  buildCheckIns,
  escapeHtml,
  pillMarkup,
  subscribeMap,
  teamInitial,
  type MapSnapshot,
} from '../src/lib/map'

const red: TeamRow = {
  id: 'team-red',
  color: '#a61b1b',
  name: null,
  join_code: 'RED1',
  captain_person_id: null,
  created_at: '2026-12-01T00:00:00Z',
}
const snow: TeamRow = {
  ...red,
  id: 'team-snow',
  color: '#e9d8a6',
  name: 'Snow Owls',
  join_code: 'SNW1',
}

const task = (id: string, title: string, category: string): TaskRow => ({
  id,
  title,
  category,
  description: '',
  difficulty: 'easy',
  points: 10,
  lat: null,
  lng: null,
  created_at: '2026-12-01T00:00:00Z',
})

function sub(over: Partial<SubmissionRow> & { id: string }): SubmissionRow {
  return {
    team_id: red.id,
    task_id: 'task-tree',
    person_id: 'person-1',
    person_name: 'Ada',
    status: 'approved',
    lat: 47.6,
    lng: -122.3,
    created_at: '2026-12-23T12:00:00Z',
    revision: 1,
    ...over,
  }
}

const snap: MapSnapshot = {
  teams: [red, snow],
  tasks: [
    task('task-tree', 'Find a tree', 'sightings'),
    task('task-dance', 'Dance <b>now</b>', 'challenges'),
  ],
  submissions: [
    sub({
      id: 'late',
      created_at: '2026-12-23T13:00:00Z',
      task_id: 'task-dance',
      team_id: snow.id,
      status: 'flagged',
    }),
    sub({ id: 'early', created_at: '2026-12-23T11:00:00Z' }),
    sub({ id: 'rejected', status: 'rejected' }),
    sub({ id: 'no-gps', lat: null, lng: null }),
    sub({
      id: 'orphan',
      team_id: 'team-gone',
      task_id: 'task-gone',
      created_at: '2026-12-23T12:30:00Z',
    }),
  ],
}

test('check-ins are approved or flagged submissions with GPS, oldest first', () => {
  const ids = buildCheckIns(snap).map((c) => c.id)
  assert.deepEqual(ids, ['early', 'orphan', 'late'])
})

test('check-in fields come from runtime team and task rows', () => {
  const late = buildCheckIns(snap).find((c) => c.id === 'late')!
  assert.equal(late.taskTitle, 'Dance <b>now</b>')
  assert.equal(late.category, 'challenges')
  assert.equal(late.teamName, 'Snow Owls')
  assert.equal(late.teamHex, '#e9d8a6')
  assert.equal(late.teamInitial, 'S')
  assert.equal(late.flagged, true)
  assert.equal(late.personName, 'Ada')
  assert.equal(late.lat, 47.6)
  assert.equal(late.lng, -122.3)
})

test('a check-in with missing team or task rows keeps generic labels', () => {
  const orphan = buildCheckIns(snap).find((c) => c.id === 'orphan')!
  assert.equal(orphan.taskTitle, 'Task')
  assert.equal(orphan.category, '')
  assert.equal(orphan.teamName, 'Team')
  assert.equal(orphan.teamHex, '#374151')
  assert.equal(orphan.teamInitial, '?')
  assert.equal(orphan.flagged, false)
})

test('coordinates arrive as PostgREST strings and are normalized', () => {
  const [only] = buildCheckIns({
    ...snap,
    submissions: [
      sub({ id: 'str', lat: '47.5' as unknown as number, lng: '-122.25' as unknown as number }),
    ],
  })
  assert.equal(only.lat, 47.5)
  assert.equal(only.lng, -122.25)
})

test('teamInitial prefers a custom name, then the color name, then a placeholder', () => {
  assert.equal(teamInitial(snow), 'S')
  assert.equal(teamInitial(red), 'H')
  assert.equal(teamInitial({ ...red, color: '#123456' }), '?')
  assert.equal(teamInitial({ ...red, name: '  ', color: '' }), 'T')
  assert.equal(teamInitial({ ...red, name: '3 Wise', color: '' }), 'W')
  assert.equal(teamInitial(undefined), '?')
})

test('escapeHtml neutralizes markup in every interpolated position', () => {
  assert.equal(
    escapeHtml(`<img src=x onerror="a">&'`),
    '&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;'
  )
})

test('pill markup is a native button with escaped label, id and state', () => {
  const late = buildCheckIns(snap).find((c) => c.id === 'late')!
  const html = pillMarkup(late)
  assert.match(html, /^<button type="button" class="map-pill is-flagged" data-check-in="late"/)
  assert.match(html, /aria-expanded="false"/)
  assert.match(html, /aria-label="Snow Owls: Dance &lt;b&gt;now&lt;\/b&gt; \(flagged\)"/)
  assert.match(html, /data-pill-icon/)
  assert.match(html, /style="--team:#e9d8a6;--team-ink:#1c1917"/)
  assert.doesNotMatch(html, /<b>/)
})

test('pill markup for an approved check-in carries no flagged class', () => {
  const early = buildCheckIns(snap).find((c) => c.id === 'early')!
  assert.doesNotMatch(pillMarkup(early), /is-flagged/)
})

test('own-team check-ins carry a visible marker and an accessible label', () => {
  const own = buildCheckIns(snap, red.id).find((c) => c.id === 'early')!
  assert.equal(own.isOwn, true)
  const html = pillMarkup(own)
  assert.match(html, /class="map-pill is-own"/)
  assert.match(html, /aria-label="Your team, Team Holly: Find a tree"/)
  assert.match(html, /class="map-pill-own" aria-hidden="true">You</)
  // A null viewer team matches nothing.
  assert.equal(
    buildCheckIns(snap).every((c) => c.isOwn === false),
    true
  )
  const rival = buildCheckIns(snap, red.id).find((c) => c.id === 'late')!
  assert.equal(rival.isOwn, false)
  assert.doesNotMatch(pillMarkup(rival), /is-own|map-pill-own/)
})

test('map realtime subscribes to submissions, teams and tasks', () => {
  const calls: { type: string; filter: Record<string, string>; handler: unknown }[] = []
  let statusHandler: ((status: string) => void) | undefined
  let removed = 0
  const channel = {
    on(type: string, filter: Record<string, string>, handler: unknown) {
      calls.push({ type, filter, handler })
      return channel
    },
    subscribe(cb: (status: string) => void) {
      statusHandler = cb
      return channel
    },
  }
  const fake = {
    channel: (name: string) => {
      assert.equal(name, 'map')
      return channel
    },
    removeChannel: () => {
      removed += 1
      return Promise.resolve('ok')
    },
  }
  let resyncs = 0
  const online: boolean[] = []
  const unsubscribe = subscribeMap(fake as unknown as Supabase, {
    onResync: () => (resyncs += 1),
    onConnected: (c) => online.push(c),
  })
  assert.deepEqual(
    calls.map((c) => [c.type, c.filter.table, c.filter.event, c.filter.schema]),
    [
      ['postgres_changes', 'submissions', '*', 'public'],
      ['postgres_changes', 'teams', '*', 'public'],
      ['postgres_changes', 'tasks', '*', 'public'],
    ]
  )
  for (const c of calls) assert.equal(c.handler, calls[0].handler)
  statusHandler?.('SUBSCRIBED')
  assert.equal(resyncs, 1)
  assert.deepEqual(online, [true])
  statusHandler?.('CHANNEL_ERROR')
  assert.deepEqual(online, [true, false])
  unsubscribe()
  assert.equal(removed, 1)
})
