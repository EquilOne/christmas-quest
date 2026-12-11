// Unit tests for src/lib/routes.ts pure helpers (P-1509): hash parsing,
// hash construction, round-trips, and document titles. Run via
// scripts/run-tests.mjs (same esbuild + node approach as capture.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_ROUTE,
  PHASE_TITLES,
  isTaskId,
  parseHash,
  routeTitle,
  routeToHash,
  type AppRoute,
} from '../src/lib/routes'

test('empty hashes resolve to the default (tasks) view', () => {
  for (const hash of ['', '#', '#/', '#/?join=1']) {
    assert.deepEqual(parseHash(hash), DEFAULT_ROUTE, hash)
  }
})

test('every plain route parses', () => {
  for (const name of ['tasks', 'feed', 'map', 'scoreboard', 'team', 'draft'] as const) {
    assert.deepEqual(parseHash(`#/${name}`), { name }, name)
  }
})

test('task detail parses with the task id', () => {
  assert.deepEqual(parseHash('#/tasks/abc-123'), { name: 'task-detail', taskId: 'abc-123' })
})

test('task ids are URI-decoded and re-encoded on the way out', () => {
  const route = parseHash('#/tasks/with%20space%2Fslash')
  assert.deepEqual(route, { name: 'task-detail', taskId: 'with space/slash' })
  assert.equal(routeToHash(route as AppRoute), '#/tasks/with%20space%2Fslash')
})

test('every route round-trips through routeToHash', () => {
  const routes: AppRoute[] = [
    { name: 'tasks' },
    { name: 'feed' },
    { name: 'map' },
    { name: 'scoreboard' },
    { name: 'team' },
    { name: 'draft' },
    { name: 'task-detail', taskId: 'task-1' },
  ]
  for (const route of routes) {
    assert.deepEqual(parseHash(routeToHash(route)), route, route.name)
  }
})

test('plain routes build the documented hashes', () => {
  assert.equal(routeToHash({ name: 'tasks' }), '#/tasks')
  assert.equal(routeToHash({ name: 'feed' }), '#/feed')
  assert.equal(routeToHash({ name: 'map' }), '#/map')
  assert.equal(routeToHash({ name: 'scoreboard' }), '#/scoreboard')
  assert.equal(routeToHash({ name: 'team' }), '#/team')
  assert.equal(routeToHash({ name: 'draft' }), '#/draft')
  assert.equal(routeToHash({ name: 'task-detail', taskId: 'x' }), '#/tasks/x')
})

test('task ids are uuids (malformed ids are rejected before the query)', () => {
  assert.equal(isTaskId('aaaaaaaa-1111-4111-8111-111111111111'), true)
  assert.equal(isTaskId('AAAAAAAA-1111-4111-8111-111111111111'), true)
  for (const bad of [
    '',
    'abc-123',
    'not-a-uuid',
    'aaaaaaaa-1111-4111-8111',
    'aaaaaaaa-1111-4111-8111-11111111111g',
    'aaaaaaaa_1111_4111_8111_111111111111',
  ]) {
    assert.equal(isTaskId(bad), false, bad)
  }
})

test('invalid hashes return null (caller falls back to the default view)', () => {
  for (const hash of [
    '#/bogus',
    '#/tasks/extra/segments',
    'no-leading-slash',
    '#feed',
    '#/TASKs',
    '#/tasks/%zz', // bad escape -> decode fails -> invalid
  ]) {
    assert.equal(parseHash(hash), null, hash)
  }
})

test('a trailing slash and a query inside the hash are tolerated', () => {
  assert.deepEqual(parseHash('#/feed/'), { name: 'feed' })
  assert.deepEqual(parseHash('#/tasks?join=1'), { name: 'tasks' })
  assert.deepEqual(parseHash('#/tasks/id-1?x=1'), { name: 'task-detail', taskId: 'id-1' })
})

test('document titles name the view and the app', () => {
  assert.equal(routeTitle({ name: 'tasks' }), 'Tasks — Christmas Quest')
  assert.equal(routeTitle({ name: 'feed' }), 'Feed — Christmas Quest')
  assert.equal(routeTitle({ name: 'map' }), 'Map — Christmas Quest')
  assert.equal(routeTitle({ name: 'scoreboard' }), 'Scoreboard — Christmas Quest')
  assert.equal(routeTitle({ name: 'team' }), 'My team — Christmas Quest')
  assert.equal(routeTitle({ name: 'draft' }), 'Draft — Christmas Quest')
  assert.equal(
    routeTitle({ name: 'task-detail' }, 'Santa sighting'),
    'Santa sighting — Christmas Quest'
  )
  assert.equal(routeTitle({ name: 'task-detail' }), 'Task — Christmas Quest')
})

test('phase titles cover the phase-driven views', () => {
  assert.equal(PHASE_TITLES.welcome, 'Welcome — Christmas Quest')
  assert.equal(PHASE_TITLES.pool, 'Player pool — Christmas Quest')
  assert.equal(PHASE_TITLES.trivia, 'Trivia — Christmas Quest')
  assert.equal(PHASE_TITLES.offer, 'Captain offer — Christmas Quest')
  assert.equal(PHASE_TITLES.hostSetup, 'Host setup — Christmas Quest')
  assert.equal(PHASE_TITLES.loading, 'Loading — Christmas Quest')
  assert.equal(PHASE_TITLES.setup, 'Setup needed — Christmas Quest')
})
