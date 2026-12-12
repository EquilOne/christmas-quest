// P-1550 (GH #40): host-audience events (bug reports, flagged entries,
// exhausted captain candidates) reach only a recipient that is logged in as
// the host. The shared recipient rule is the single gate for the in-app
// toasts, the unread badges, and push delivery, so it is locked here
// branch-for-branch against intendedRecipient.
//
// Runs via scripts/run-tests.mjs (esbuild + node's built-in test runner).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { intendedRecipient } from '../supabase/functions/_shared/notifications'
import type { NotificationEvent } from '../supabase/functions/_shared/notifications'

function event(overrides: Partial<NotificationEvent> = {}): NotificationEvent {
  return {
    id: 1,
    kind: 'host-alert',
    title: 'New bug report',
    body: 'Open Host setup to see the report.',
    route: 'scoreboard',
    audience: 'host',
    person_id: null,
    team_id: null,
    exclude_person_id: null,
    important: true,
    sticky: false,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  }
}

test('host-audience events go only to a host recipient', () => {
  const report = event()
  assert.equal(
    intendedRecipient(report, { personId: 'a', teamId: 't', isHost: false }),
    false,
    'a seated player never receives host alerts'
  )
  assert.equal(
    intendedRecipient(report, { personId: 'a', teamId: null, isHost: false }),
    false,
    'a pool player never receives host alerts'
  )
  assert.equal(
    intendedRecipient(report, { personId: 'a', teamId: 't', isHost: true }),
    true,
    'a logged-in host receives the alert'
  )
})

test('player-audience events never require the host', () => {
  const post = event({ kind: 'feed-post', audience: 'all', route: 'feed' })
  assert.equal(intendedRecipient(post, { personId: 'a', teamId: 't', isHost: false }), true)
  const pool = event({ kind: 'phase-change', audience: 'pool', route: 'draft' })
  assert.equal(intendedRecipient(pool, { personId: 'a', teamId: null, isHost: false }), true)
  assert.equal(intendedRecipient(pool, { personId: 'a', teamId: 't', isHost: false }), false)
  const seated = event({ kind: 'vote-open', audience: 'seated', route: 'feed' })
  assert.equal(intendedRecipient(seated, { personId: 'a', teamId: 't', isHost: false }), true)
})
