import type { AlertLevel } from '../../supabase/functions/_shared/notifications'
import { callFn, clearHostCode, getHostCode, hostCodeRemainingMs } from './host'
import type { Supabase } from './supabase'

const publicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY?.trim()

export function pushAvailability() {
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const standalone =
    matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone
  if (ios && !standalone) return 'install'
  if (!publicKey) return 'unconfigured'
  if (!isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window))
    return 'unsupported'
  return 'available'
}

export async function registerPushWorker() {
  await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
  return navigator.serviceWorker.ready
}

export function subscribeForPush(registration: ServiceWorkerRegistration) {
  if (!publicKey) throw new Error('Background alerts are not configured.')
  if (Notification.permission === 'denied')
    throw new Error('Allow notifications in your browser settings to use background alerts.')
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: publicKey,
  })
}

// P-1613: the prompt's Enable action. Browsers only honour a permission
// request made from a user gesture, so this is called from the click and never
// on first paint. Returns the subscription that is now active on this device.
export async function requestAndSubscribe(): Promise<PushSubscription> {
  if (!publicKey) throw new Error('Background alerts aren’t configured for this build.')
  if (typeof Notification === 'undefined')
    throw new Error('This browser can’t ask for notification permission.')
  const permission =
    Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
  if (permission !== 'granted')
    throw new Error('Alerts stay off until you allow notifications in your browser settings.')
  const registration = await registerPushWorker()
  return (await registration.pushManager.getSubscription()) ?? subscribeForPush(registration)
}

export async function savePush(
  supabase: Supabase,
  personId: string,
  subscription: PushSubscription,
  level: Exclude<AlertLevel, 'muted'>,
  host: boolean
) {
  await callFn(
    supabase,
    {
      action: 'save-push-subscription',
      personId,
      subscription: subscription.toJSON(),
      level,
      host,
      // #40: the server caps its host-push deadline at the client's REMAINING
      // login time, so enabling push late in the session can never outlive it.
      ...(host ? { ttlMs: hostCodeRemainingMs() ?? 0 } : {}),
    },
    { 'x-host-code': host ? (getHostCode() ?? '') : '' },
    10_000
  )
  recordLiveHostFlag(host)
}

export async function removePush(supabase: Supabase, personId: string, sub?: PushSubscription) {
  if (!('serviceWorker' in navigator)) return
  const registration = await navigator.serviceWorker.getRegistration()
  const subscription = sub ?? (await registration?.pushManager.getSubscription())
  if (!subscription) return
  await subscription.unsubscribe()
  await callFn(
    supabase,
    {
      action: 'remove-push-subscription',
      personId,
      endpoint: subscription.endpoint,
    },
    {},
    10_000
  ).catch(() => {})
}

// ---------------------------------------------------------------------------
// Host push lifecycle (#40). Host-audience events (bug reports, flagged
// entries, exhausted captain candidates) only reach devices saved WITH the
// host code — so the saved flag must follow the LIVE host state: the panel's
// Lock button and the one-hour code TTL end it, and a later host re-login
// arms it again. The user's opt-in (cq:host-push) is separate and survives
// every transition: it only says this device asked for host alerts, so the
// next host login re-arms them without reopening the settings dialog.
// ---------------------------------------------------------------------------

const HOST_PUSH_KEY = 'cq:host-push'
// Best-effort record of what the server last accepted for this browser. A
// failed or offline attempt keeps the old value; the next evaluation, online
// event, or visibility change retries the flip. No server read exists — the
// device-side record is what keeps reconciliation from re-sending on every
// screen change.
const HOST_PUSH_LIVE_KEY = 'cq:host-push-live'
// The alert level lives with the notifications store (cq:alert-level).
const LEVEL_KEY = 'cq:alert-level'

function readFlag(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeFlag(key: string, value: string | null): void {
  try {
    if (value == null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    return
  }
}

export function hostPushOptIn(personId: string): boolean {
  return readFlag(HOST_PUSH_KEY) === personId
}

export function setHostPushOptIn(personId: string | null): void {
  writeFlag(HOST_PUSH_KEY, personId)
}

function liveHostFlag(): boolean {
  return readFlag(HOST_PUSH_LIVE_KEY) === 'on'
}

function recordLiveHostFlag(on: boolean): void {
  writeFlag(HOST_PUSH_LIVE_KEY, on ? 'on' : 'off')
}

function savedLevel(): Exclude<AlertLevel, 'muted'> {
  return readFlag(LEVEL_KEY) === 'all' ? 'all' : 'important'
}

// A subscription lookup either answers or fails; a failure must never read
// as "no subscription" — Lock fails closed on it (#40).
type SubscriptionLookup = { ok: true; sub: PushSubscription | null } | { ok: false }

async function lookupSubscription(): Promise<SubscriptionLookup> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator))
    return { ok: true, sub: null }
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    return { ok: true, sub: (await registration?.pushManager.getSubscription()) ?? null }
  } catch {
    return { ok: false }
  }
}

export async function currentPushEndpoint(): Promise<string | null> {
  const lookup = await lookupSubscription()
  return lookup.ok ? (lookup.sub?.endpoint ?? null) : null
}

export interface HostPushSyncArgs {
  supabase: Supabase
  personId: string
  host: boolean
  // Explicit Lock forces a confirmed server round-trip regardless of the
  // device-side markers (they can both be lost while a server subscription
  // remains); lifecycle paths keep the cheap shortcut.
  force?: boolean
}

// The LAST requested state that has not been confirmed yet — the retry hook
// re-runs it on the next online/visibility event.
let pendingHostPushSync: HostPushSyncArgs | null = null

function flushHostPushSync(): void {
  const args = pendingHostPushSync
  if (!args) return
  void syncHostPush(args.supabase, args.personId, args.host, undefined, args.force)
}

if (typeof window !== 'undefined') {
  // Failed and offline demotions self-heal: the pending flip re-runs when
  // connectivity or the tab returns.
  window.addEventListener('online', flushHostPushSync)
  window.addEventListener('visibilitychange', flushHostPushSync)
}

// Delivered host events want the LIVE state: opted in AND host right now.
// Returns true when the desired state is confirmed (or there was nothing to
// do) and false when a save or lookup failed — Lock surfaces that with an
// actionable error instead of silently leaving the server flag behind.
async function applyHostPush(
  args: HostPushSyncArgs,
  subscription?: PushSubscription | null
): Promise<boolean> {
  pendingHostPushSync = args
  const optedIn = hostPushOptIn(args.personId)
  const wanted = args.host && optedIn
  // Arming may trust a confirmed cache hit. DEMOTING never does: the cache
  // can be stale or reset, and Lock must be confirmed by the server whenever
  // the device could still be a host device (#40).
  if (wanted && wanted === liveHostFlag()) {
    pendingHostPushSync = null
    return true
  }
  // Lifecycle demotions may take the cheap shortcut when BOTH markers are
  // absent. Explicit Lock does not: it forces the confirmed lookup and
  // server demotion (#40).
  if (!args.force && !args.host && !optedIn && !liveHostFlag()) {
    pendingHostPushSync = null
    return true
  }
  const lookup =
    subscription != null ? { ok: true as const, sub: subscription } : await lookupSubscription()
  if (!lookup.ok) return false // lookup error: fail closed, keep the login
  // Without a subscription nothing can deliver on this device, so there is
  // nothing to confirm; the record self-heals when one appears.
  if (!lookup.sub) {
    pendingHostPushSync = null
    return true
  }
  try {
    await savePush(args.supabase, args.personId, lookup.sub, savedLevel(), wanted)
    pendingHostPushSync = null
    return true
  } catch {
    return false // offline or failed: pendingHostPushSync drives the retry
  }
}

// Requests serialize: a state change landing while a prior save is in flight
// queues behind it instead of racing it, and the last requested state wins
// because every save is a full upsert. Without the queue a Lock demote and a
// re-login arm could interleave and lose the newest state.
let hostPushQueueTail: Promise<boolean> = Promise.resolve(true)

export function syncHostPush(
  supabase: Supabase,
  personId: string,
  host: boolean,
  subscription?: PushSubscription | null,
  force = false
): Promise<boolean> {
  const run = hostPushQueueTail.then(() =>
    applyHostPush({ supabase, personId, host, force }, subscription)
  )
  hostPushQueueTail = run.then(
    () => true,
    () => false
  )
  return run
}

// #40: Lock is confirmed-first. The host code survives until the server
// CONFIRMS the demotion — a subscribed host is logged in until the device
// has verifiably stopped receiving host-only alerts. The demotion is forced:
// neither the opt-in nor the flag cache can stand in for the server's
// answer. On failure the caller keeps the code (and the panel unlocked) with
// an actionable retry; on success the code is cleared here.
export async function confirmHostLogout(
  supabase: Supabase,
  personId: string,
  subscription?: PushSubscription | null
): Promise<boolean> {
  const confirmed = await syncHostPush(supabase, personId, false, subscription, true)
  if (!confirmed) return false
  clearHostCode()
  return true
}

// #40: the server-side host-push deadline slides with the client's code —
// every successful host op renews THIS device's deadline, so host-audience
// delivery expires server-side exactly when the client code does, even if
// this browser never calls again. Other devices keep expiring on their own.
export async function touchHostPush(
  supabase: Supabase,
  personId: string,
  endpoint?: string | null
): Promise<void> {
  const target = endpoint ?? (await currentPushEndpoint())
  if (!target) return // nothing subscribed on this device
  await callFn(
    supabase,
    {
      action: 'touch-host-push',
      personId,
      endpoint: target,
      // #40: the slide is capped at the client's remaining login time, so a
      // delayed touch can never outlast it.
      ttlMs: hostCodeRemainingMs() ?? 0,
    },
    { 'x-host-code': getHostCode() ?? '' },
    10_000
  )
}
