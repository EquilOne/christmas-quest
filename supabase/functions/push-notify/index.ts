import { createClient } from 'npm:@supabase/supabase-js@2'
import type { NotificationEvent } from '../_shared/notifications.ts'
import { deliver, type Device } from './delivery.ts'

Deno.serve(async (request) => {
  if (request.method !== 'POST') return new Response(null, { status: 405 })
  const secret = Deno.env.get('PUSH_DISPATCH_SECRET')
  if (!secret || request.headers.get('x-push-dispatch-secret') !== secret)
    return new Response(null, { status: 401 })

  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const subject = Deno.env.get('VAPID_SUBJECT')
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY')
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY')
  if (!url || !key || !subject || !publicKey || !privateKey)
    return Response.json({ error: 'Web Push is not configured' }, { status: 503 })

  const admin = createClient(url, key, { auth: { persistSession: false } })
  const { error: clockError } = await admin.rpc('refresh_game_notifications')
  if (clockError) return Response.json({ error: 'Could not refresh game alerts' }, { status: 500 })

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
