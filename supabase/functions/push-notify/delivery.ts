// @deno-types="npm:@types/web-push@3.6.4"
import webpush from 'npm:web-push@3.6.7'
import {
  activeAlert,
  allowsAlert,
  intendedRecipient,
  type AlertLevel,
  type NotificationEvent,
} from '../_shared/notifications.ts'
import { pushEndpoint } from '../_shared/push-subscription.ts'

export interface Device {
  endpoint: string
  p256dh: string
  auth: string
  person_id: string
  is_host: boolean
  // #40: the sliding host-push authorization deadline. NULL is fail-closed.
  host_until: string | null
  level: AlertLevel
  people: { team_id: string | null }
}

export interface Vapid {
  subject: string
  publicKey: string
  privateKey: string
}

export async function deliver(
  events: NotificationEvent[],
  devices: Device[],
  vapid: Vapid,
  remove: (device: Device) => Promise<void>,
  send: typeof fetch = fetch
) {
  const now = Date.now()
  const jobs = devices.flatMap((device) => {
    if (!pushEndpoint(device.endpoint)) return []
    // #40: host-audience delivery requires a LIVE host code on the server
    // side too — the sliding deadline is renewed on every successful host
    // op and checked here, at send time. A NULL deadline (a row saved
    // without the code) is never authorized, and an expired one drops the
    // event even when the browser never woke to demote itself.
    const isHost =
      device.is_host === true && device.host_until != null && Date.parse(device.host_until) > now
    const recipient = {
      personId: device.person_id,
      teamId: device.people.team_id,
      isHost,
    }
    const byTag = new Map<string, NotificationEvent>()
    for (const event of events) {
      if (
        !activeAlert(event, now) ||
        !intendedRecipient(event, recipient) ||
        !allowsAlert(event, device.level)
      )
        continue
      const previous = byTag.get(event.kind)
      if (!previous || previous.id < event.id) byTag.set(event.kind, event)
    }
    return [...byTag.values()].map(async (event) => {
      const ttl =
        event.expires_at === 'infinity'
          ? 60
          : Math.min(180, Math.max(0, Math.floor((Date.parse(event.expires_at) - now) / 1_000)))
      const url = event.audience === 'host' ? '#/scoreboard?host=1' : `#/${event.route}`
      const details = webpush.generateRequestDetails(
        { endpoint: device.endpoint, keys: { auth: device.auth, p256dh: device.p256dh } },
        JSON.stringify({
          title: event.title,
          body: event.body,
          tag: event.kind,
          urgent: event.sticky || event.kind === 'captain-offer',
          url,
        }),
        {
          vapidDetails: vapid,
          TTL: ttl,
          urgency: event.important ? 'high' : 'normal',
          ...(event.kind.length <= 32 ? { topic: event.kind } : {}),
        }
      )
      const response = await send(details.endpoint, {
        method: details.method,
        headers: details.headers,
        body: new Uint8Array(details.body),
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      })
      await response.body?.cancel()
      if (response.status === 404 || response.status === 410) {
        await remove(device)
        return 'stale'
      }
      if (!response.ok) throw new Error(`Push service returned ${response.status}`)
      return 'sent'
    })
  })
  const outcomes = await Promise.allSettled(jobs)
  return {
    sent: outcomes.filter((result) => result.status === 'fulfilled' && result.value === 'sent')
      .length,
    stale: outcomes.filter((result) => result.status === 'fulfilled' && result.value === 'stale')
      .length,
    failed: outcomes.filter((result) => result.status === 'rejected').length,
  }
}
