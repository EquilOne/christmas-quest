import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { NotificationEvent } from '../_shared/notifications.ts'
import { deliver, type Device } from './delivery.ts'

// P-1608: the Frostbyte watcher runs on this job's schedule. Keep driving it
// for a while after the end so the game-end reminder and the wrap-up can
// retry, then stop calling into narration until the next game.
const NARRATOR_AFTER_END_MS = 30 * 60_000
const NARRATOR_TIMEOUT_MS = 5_000

async function driveNarrator(admin: SupabaseClient, url: string, key: string): Promise<void> {
  try {
    const { data: clock } = await admin
      .from('game_state')
      .select('game_start, ended_at, results_finalised_at')
      .eq('id', 1)
      .maybeSingle()
    if (!clock?.game_start) return
    if (clock.ended_at && !clock.results_finalised_at) return
    if (
      clock.results_finalised_at &&
      Date.now() - Date.parse(clock.results_finalised_at) > NARRATOR_AFTER_END_MS
    )
      return
    const res = await fetch(`${url}/functions/v1/frostbyte`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tick: 'watch' }),
      signal: AbortSignal.timeout(NARRATOR_TIMEOUT_MS),
    })
    await res.body?.cancel()
  } catch {
    // Best effort: a slow or failed watcher call must never fail push
    // delivery, and the claim rows keep the next cycle safe.
  }
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return new Response(null, { status: 405 })
  const secret = Deno.env.get('PUSH_DISPATCH_SECRET')
  if (!secret || request.headers.get('x-push-dispatch-secret') !== secret)
    return new Response(null, { status: 401 })

  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) return Response.json({ error: 'Web Push is not configured' }, { status: 503 })

  const admin = createClient(url, key, { auth: { persistSession: false } })
  const { error: clockError } = await admin.rpc('refresh_game_notifications')
  if (clockError) return Response.json({ error: 'Could not refresh game alerts' }, { status: 500 })

  // P-1608: this job already wakes every 10 seconds and already reads the
  // clock, so it also drives the Frostbyte watcher. That is what lets the
  // deterministic reminders (soft/hard deadline, game end) fire with no host
  // panel open and no LLM key, and the LLM posts fire without a panel when a
  // key is configured. The watcher is idempotent, so the host panel's own
  // 30-second poll can race it harmlessly.
  await driveNarrator(admin, url, key)

  const subject = Deno.env.get('VAPID_SUBJECT')
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY')
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY')
  if (!subject || !publicKey || !privateKey)
    return Response.json({ error: 'Web Push is not configured' }, { status: 503 })

  const { data: devices, error: deviceError } = await admin
    .from('push_subscriptions')
    .select('endpoint, p256dh, auth, person_id, level, is_host, host_until, people!inner(team_id)')
    .returns<Device[]>()
  if (deviceError) return Response.json({ error: 'Could not read devices' }, { status: 500 })
  if (!devices.length) return Response.json({ sent: 0, stale: 0, failed: 0 })

  const { data: claimed, error: claimError } = await admin.rpc('claim_push_notifications')
  if (claimError || !Array.isArray(claimed))
    return Response.json({ error: 'Could not claim game alerts' }, { status: 500 })

  const result = await deliver(
    claimed as NotificationEvent[],
    devices,
    { subject, publicKey, privateKey },
    async (device) => {
      const { error } = await admin
        .from('push_subscriptions')
        .delete()
        .eq('endpoint', device.endpoint)
        .eq('person_id', device.person_id)
        .eq('auth', device.auth)
      if (error) throw new Error('Could not remove expired subscription')
    }
  )
  return Response.json(result, { status: result.failed ? 502 : 200 })
})
