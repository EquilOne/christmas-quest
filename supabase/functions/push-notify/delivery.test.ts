import { deepEqual, equal, notEqual } from 'node:assert/strict'
import { createECDH, randomBytes } from 'node:crypto'
import webpush from 'npm:web-push@3.6.7'
import type { NotificationEvent } from '../_shared/notifications.ts'
import { parsePushSubscription, pushEndpoint } from '../_shared/push-subscription.ts'
import { deliver, type Device } from './delivery.ts'

const key = createECDH('prime256v1')
key.generateKeys()
const p256dh = key.getPublicKey().toString('base64url')
const auth = randomBytes(16).toString('base64url')
const vapid = { ...webpush.generateVAPIDKeys(), subject: 'mailto:quest@example.org' }
const base = 'https://fcm.googleapis.com/fcm/send/'

function device(id: string, level: Device['level'] = 'important', team = 'red'): Device {
  return {
    endpoint: base + id,
    person_id: id,
    p256dh,
    auth,
    is_host: false,
    host_until: null,
    level,
    people: { team_id: team },
  }
}

function event(kind: string, fields: Partial<NotificationEvent> = {}): NotificationEvent {
  return {
    id: 1,
    kind,
    title: kind,
    body: 'Fixture alert',
    route: 'feed',
    audience: 'all',
    person_id: null,
    team_id: null,
    exclude_person_id: null,
    important: true,
    sticky: false,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 90_000).toISOString(),
    ...fields,
  }
}

Deno.test('push verifies provider endpoints and subscription encoding', () => {
  equal(pushEndpoint('https://web.push.apple.com/Qtest'), true)
  equal(pushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/Qtest'), true)
  equal(pushEndpoint('https://fcm.googleapis.com.example.org/Qtest'), false)
  equal(pushEndpoint('https://127.0.0.1/Qtest'), false)
  equal(pushEndpoint('https://user@fcm.googleapis.com/Qtest'), false)
  const endpoint = base + 'test'
  deepEqual(parsePushSubscription({ endpoint, keys: { p256dh, auth } }), { endpoint, p256dh, auth })
  equal(parsePushSubscription({ endpoint, keys: { p256dh: 'bad', auth } }), null)
})

Deno.test(
  'fan-out encrypts payloads, targets event audiences, and removes stale devices',
  async () => {
    const sent: string[] = []
    const removed: string[] = []
    const fake: typeof fetch = async (url, init) => {
      await Promise.resolve()
      const headers = new Headers(init?.headers)
      sent.push(`${String(url).slice(base.length)}:${headers.get('topic')}`)
      equal(init?.redirect, 'error')
      equal(headers.get('content-encoding'), 'aes128gcm')
      equal(headers.get('authorization')?.startsWith('vapid t='), true)
      equal(init?.body instanceof Uint8Array, true)
      notEqual((init?.body as Uint8Array).length, 0)
      const status = String(url).endsWith('stale') ? 410 : 201
      return new Response(null, { status })
    }
    const result = await deliver(
      [
        event('captain-offer', { person_id: 'a', expires_at: 'infinity', route: 'draft' }),
        event('draft-turn', { person_id: 'b', sticky: true, route: 'draft' }),
        event('feed-post', { important: false, exclude_person_id: 'a' }),
        event('feed-post', { id: 2, important: false, exclude_person_id: 'a' }),
        event('clock-warning', { team_id: 'red', sticky: true, route: 'tasks' }),
        event('bonus-award', { route: 'scoreboard' }),
        event('host-alert', { audience: 'host' }),
        event('expired', { expires_at: '2000-01-01T00:00:00Z' }),
      ],
      [device('a'), device('b', 'all', 'blue'), device('stale'), device('muted', 'muted')],
      vapid,
      async (device) => {
        removed.push(device.person_id)
        await Promise.resolve()
      },
      fake
    )
    deepEqual(sent.sort(), [
      'a:bonus-award',
      'a:captain-offer',
      'a:clock-warning',
      'b:bonus-award',
      'b:draft-turn',
      'b:feed-post',
      'stale:bonus-award',
      'stale:clock-warning',
    ])
    deepEqual(removed, ['stale', 'stale'])
    deepEqual(result, { sent: 6, stale: 2, failed: 0 })
  }
)

Deno.test('deadline pushes are important: important-only devices get every phase', async () => {
  const sent: string[] = []
  const fake: typeof fetch = async (url, init) => {
    const headers = new Headers(init?.headers)
    // P-1619: a deadline must buzz through an Important-only device.
    equal(headers.get('urgency'), 'high')
    sent.push(`${String(url).slice(base.length)}:${headers.get('topic')}`)
    return new Response(null, { status: 201 })
  }
  const phases = [
    { kind: 'deadline-warning', route: 'tasks' },
    { kind: 'decay-start', route: 'scoreboard' },
    { kind: 'hard-warning', route: 'tasks' },
    { kind: 'game-clock', route: 'scoreboard' },
  ]
  const result = await deliver(
    phases.map((phase, index) =>
      event(phase.kind, { id: index + 1, route: phase.route, audience: 'seated' })
    ),
    [device('player'), device('muted', 'muted')],
    vapid,
    async () => {},
    fake
  )
  deepEqual(sent.sort(), phases.map((phase) => `player:${phase.kind}`).sort())
  deepEqual(result, { sent: 4, stale: 0, failed: 0 })
})

Deno.test('host-only events follow the server-side host deadline (#40)', async () => {
  const sent: string[] = []
  const fake: typeof fetch = async (url) => {
    sent.push(String(url).slice(base.length))
    return new Response(null, { status: 201 })
  }
  const host = (id: string, hostUntil: string | null): Device => ({
    ...device(id),
    is_host: true,
    host_until: hostUntil,
  })
  const alert = event('host-alert', { audience: 'host', route: 'scoreboard' })
  const result = await deliver(
    [alert],
    [
      // Live authorization: renewed on the last successful host op.
      host('live', new Date(Date.now() + 60_000).toISOString()),
      // Expired: the sliding deadline lapsed, the browser never woke.
      host('expired', new Date(Date.now() - 60_000).toISOString()),
      // Legacy/saved-without-code row: fail closed, never authorized.
      host('null-until', null),
      // is_host without the deadline is the only combination dropped here;
      // a live deadline delivers the bug report alert.
      device('player'),
    ],
    vapid,
    async () => {},
    fake
  )
  deepEqual(sent, ['live'])
  deepEqual(result, { sent: 1, stale: 0, failed: 0 })
})
