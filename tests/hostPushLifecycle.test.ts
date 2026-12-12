// Unit tests for the #40 host-push lifecycle in src/lib/web-push.ts: the
// device's saved host flag follows the LIVE host code, so the panel's Lock,
// the one-hour TTL, and a stale-code re-gate demote the device, and a later
// host login re-arms it while the opt-in lasts. The opt-in marker
// (cq:host-push) records the user's choice and survives every transition.
//
// Runs with the shared test runner: node scripts/run-tests.mjs
// tests/hostPushLifecycle.test.ts
import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { clearHostCode, getHostCode, setHostCode } from '../src/lib/host'
import {
  confirmHostLogout,
  hostPushOptIn,
  savePush,
  setHostPushOptIn,
  syncHostPush,
  touchHostPush,
} from '../src/lib/web-push'

const HOUR = 60 * 60 * 1000
const T0 = Date.now()
const PERSON = 'a4000000-0000-0000-0000-000000000001'
const OTHER = 'a4000000-0000-0000-0000-000000000002'
const LIVE_KEY = 'cq:host-push-live'
const OPT_KEY = 'cq:host-push'
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/fixture'

interface FakeStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function installFakeStorage(): FakeStorage {
  const map = new Map<string, string>()
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  })
  return storage
}

function removeStorage(): void {
  Reflect.deleteProperty(globalThis, 'localStorage')
}

// A service worker lookup that THROWS must fail the Lock (#40) — it can
// never read as "no subscription" while an active server row may remain.
let navigatorDescriptor: PropertyDescriptor | undefined
function installFailingWorker(): void {
  navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      serviceWorker: {
        getRegistration: async () => {
          throw new Error('worker lookup failed')
        },
      },
    },
    configurable: true,
    writable: true,
  })
}

// The subscription the lifecycle needs for the server flip. Node has no
// service worker, so syncHostPush takes it directly.
const subscription = {
  endpoint: ENDPOINT,
  toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: 'k'.repeat(87), auth: 'a'.repeat(22) } }),
} as unknown as PushSubscription

interface Invoke {
  body: Record<string, unknown>
  headers: Record<string, string>
}

function fakeSupabase(response: unknown): { calls: Invoke[]; supabase: never } {
  const calls: Invoke[] = []
  const supabase = {
    functions: {
      invoke: async (_fn: string, options: { body: Record<string, unknown>; headers?: {} }) => {
        calls.push({ body: options.body, headers: options.headers ?? {} })
        return response
      },
    },
  } as never
  return { calls, supabase }
}

function liveFlag(): boolean {
  return localStorage.getItem(LIVE_KEY) === 'on'
}

function ok(cond: unknown, msg?: string): asserts cond {
  assert.ok(cond, msg)
}

// Simulates the code state N minutes into a one-hour login: the stored
// record expires in the given time (the clock stays real, so the remaining
// duration is exact for the test's lifetime).
function setHostCodeExpiresIn(ms: number): void {
  clearHostCode()
  localStorage.setItem(
    'csh-host-code',
    JSON.stringify({ code: 'fixture-host-code-123', expiresAt: Date.now() + ms })
  )
}

beforeEach(() => {
  clearHostCode()
  installFakeStorage()
})

afterEach(() => {
  clearHostCode()
  removeStorage()
  if (navigatorDescriptor) {
    Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
    navigatorDescriptor = undefined
  } else {
    Reflect.deleteProperty(globalThis, 'navigator')
  }
})

test('locking the host code demotes the device and keeps the opt-in', async () => {
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'on')
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })

  await syncHostPush(supabase, PERSON, false, subscription)

  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.action, 'save-push-subscription')
  assert.equal(calls[0].body.host, false)
  assert.equal(calls[0].body.personId, PERSON)
  assert.equal(calls[0].headers['x-host-code'], '')
  assert.equal(
    (calls[0].body.subscription as { endpoint: string }).endpoint,
    ENDPOINT,
    'the device flips its own saved endpoint'
  )
  assert.equal(liveFlag(), false, 'the server flag is believed off')
  assert.equal(hostPushOptIn(PERSON), true, 'the opt-in survives the demotion')
})

test('the one-hour TTL expiry demotes through the same host=false path', async () => {
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'on')
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })

  await syncHostPush(supabase, PERSON, false, subscription)

  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.host, false)
  assert.equal(hostPushOptIn(PERSON), true, 're-authentication can re-arm later')
})

test('a failed Lock demotion reports itself and keeps the flip pending', async () => {
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'on')
  const failing = fakeSupabase({ data: null, error: { message: 'network down' } })
  assert.equal(await syncHostPush(failing.supabase, PERSON, false, subscription), false)
  assert.equal(liveFlag(), true, 'a failed flip is not recorded as done')
  assert.equal(failing.calls.length, 1)

  // The next evaluation (visibility return, online event) retries and lands.
  const retry = fakeSupabase({ data: { ok: true }, error: null })
  assert.equal(await syncHostPush(retry.supabase, PERSON, false, subscription), true)
  assert.equal(retry.calls.length, 1)
  assert.equal(retry.calls[0].body.host, false)
  assert.equal(liveFlag(), false)
})

test('a state change landing mid-flight queues behind it and still wins', async () => {
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'on')
  const calls: Invoke[] = []
  let release: (() => void) | null = null
  const gate = new Promise<void>((resolve) => (release = resolve))
  const supabase = {
    functions: {
      invoke: async (_fn: string, options: { body: Record<string, unknown>; headers?: {} }) => {
        calls.push({ body: options.body, headers: options.headers ?? {} })
        if (calls.length === 1) await gate // the Lock demote hangs mid-flight
        return { data: { ok: true }, error: null }
      },
    },
  } as never
  // Lock fires, then a re-login lands while the demote is still in flight.
  const lock = syncHostPush(supabase, PERSON, false, subscription)
  const relogin = syncHostPush(supabase, PERSON, true, subscription)
  release?.()
  assert.equal(await lock, true)
  assert.equal(await relogin, true)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].body.host, false)
  assert.equal(calls[1].body.host, true, 'the newest state wins the last save')
  assert.equal(liveFlag(), true, 'the queued re-arm is not lost by the in-flight demote')
})

test('touch-host-push slides the deadline for this device only', async () => {
  setHostCode('fixture-host-code-123', T0)
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })
  await touchHostPush(supabase, PERSON, ENDPOINT)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.action, 'touch-host-push')
  assert.equal(calls[0].body.personId, PERSON)
  assert.equal(calls[0].body.endpoint, ENDPOINT)
  assert.equal(calls[0].headers['x-host-code'], 'fixture-host-code-123')
  ok(Number(calls[0].body.ttlMs) > 50 * 60_000, 'a fresh code reports ~an hour left')
})

// #40 (hole 1): the server deadline is capped at the code's REMAINING time —
// enabling push 50 minutes into a one-hour login reports ~10 minutes, never a
// fresh hour.
test('a late host save reports the remaining login time, not a fresh hour', async () => {
  setHostCodeExpiresIn(10 * 60_000) // 50 minutes into the login
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })
  await savePush(supabase, PERSON, subscription, 'important', true)
  assert.equal(calls.length, 1)
  const ttlMs = Number(calls[0].body.ttlMs)
  ok(ttlMs > 9.5 * 60_000 && ttlMs <= 10 * 60_000, `ttlMs ${ttlMs} ≈ 10 min, not an hour`)
})

test('a delayed touch reports the remaining login time, not a fresh hour', async () => {
  setHostCodeExpiresIn(10 * 60_000)
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })
  await touchHostPush(supabase, PERSON, ENDPOINT)
  assert.equal(calls.length, 1)
  const ttlMs = Number(calls[0].body.ttlMs)
  ok(ttlMs > 9.5 * 60_000 && ttlMs <= 10 * 60_000, `ttlMs ${ttlMs} ≈ 10 min, not an hour`)
})

test('a save without a live code reports zero time (fail closed)', async () => {
  // The record is expired: the server must stamp an immediately-expired
  // deadline rather than trusting a login that no longer exists.
  localStorage.setItem(
    'csh-host-code',
    JSON.stringify({ code: 'fixture-host-code-123', expiresAt: T0 - 1 })
  )
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })
  await savePush(supabase, PERSON, subscription, 'important', true)
  assert.equal(calls.length, 1)
  assert.equal(Number(calls[0].body.ttlMs), 0)
})

test('without a subscription nothing is sent and Lock can proceed', async () => {
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'on')
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })

  // Nothing can deliver on this device, so there is nothing to confirm.
  assert.equal(await syncHostPush(supabase, PERSON, false, null), true)
  assert.equal(calls.length, 0, 'no server call without a live subscription')
  assert.equal(liveFlag(), true, 'the record self-heals when a subscription appears')
})

test('Lock forces the confirmed demotion when both markers are absent', async () => {
  // A full device-side wipe: no opt-in marker, no flag cache — the server may
  // still hold an active host subscription with a live deadline (#40).
  setHostCode('fixture-host-code-123', T0)
  const save = fakeSupabase({ data: { ok: true }, error: null })

  assert.equal(await confirmHostLogout(save.supabase, PERSON, subscription), true)
  assert.equal(save.calls.length, 1, 'Lock never trusts either device-side marker')
  assert.equal(save.calls[0].body.host, false)
  assert.equal(getHostCode(), null, 'cleared only after the server confirmed')
  assert.equal(liveFlag(), false)
})

test('the lifecycle path keeps the cheap shortcut when both markers are absent', async () => {
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })

  assert.equal(await syncHostPush(supabase, PERSON, false, subscription), true)
  assert.equal(calls.length, 0, 'ambient syncs skip the round-trip for already-off devices')
  assert.equal(liveFlag(), false)
})

test('a failed Lock keeps the host code until the demotion confirms', async () => {
  setHostCode('fixture-host-code-123', T0)
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'on')
  const failing = fakeSupabase({ data: null, error: { message: 'network down' } })

  assert.equal(await confirmHostLogout(failing.supabase, PERSON, subscription), false)
  assert.equal(
    getHostCode(),
    'fixture-host-code-123',
    'the host stays logged in while the device may still receive host alerts'
  )
  assert.equal(liveFlag(), true, 'the server flag was never confirmed off')
})

test('a confirmed Lock clears the host code', async () => {
  setHostCode('fixture-host-code-123', T0)
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'on')
  const okSave = fakeSupabase({ data: { ok: true }, error: null })

  assert.equal(await confirmHostLogout(okSave.supabase, PERSON, subscription), true)
  assert.equal(getHostCode(), null, 'the code is gone only after the server confirmed')
  assert.equal(liveFlag(), false)
  assert.equal(okSave.calls.length, 1, 'the demote round-trips even with the cache confirming')
})

// #40 (hole 2): a reset or stale flag cache must never stand in for the
// server's answer — Lock still confirms the demotion while subscribed.
test('a reset or stale flag cache still confirms the demotion with the server', async () => {
  setHostCode('fixture-host-code-123', T0)
  setHostPushOptIn(PERSON)
  localStorage.removeItem(LIVE_KEY) // cache gone entirely
  const save = fakeSupabase({ data: { ok: true }, error: null })

  assert.equal(await confirmHostLogout(save.supabase, PERSON, subscription), true)
  assert.equal(save.calls.length, 1, 'the demote round-trips without a cached answer')
  assert.equal(save.calls[0].body.host, false)
  assert.equal(getHostCode(), null, 'cleared only after the server confirmed')
  assert.equal(liveFlag(), false)
})

// #40 (hole 2): a subscription LOOKUP error must fail the Lock — it can never
// read as "no subscription" while an active server subscription may remain.
test('a subscription lookup failure fails the Lock and keeps the code', async () => {
  setHostCode('fixture-host-code-123', T0)
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'on')
  installFailingWorker()
  const untouched = fakeSupabase({ data: { ok: true }, error: null })

  assert.equal(await confirmHostLogout(untouched.supabase, PERSON), false)
  assert.equal(untouched.calls.length, 0, 'no blind demote on a lookup error')
  assert.equal(getHostCode(), 'fixture-host-code-123', 'the host stays logged in')
  assert.equal(liveFlag(), true)
})

test('Lock with nothing pending still clears the code', async () => {
  setHostCode('fixture-host-code-123', T0)
  const ok = fakeSupabase({ data: { ok: true }, error: null })

  assert.equal(await confirmHostLogout(ok.supabase, PERSON), true)
  assert.equal(getHostCode(), null)
})

test('Lock without a subscription proceeds because nothing can deliver', async () => {
  setHostCode('fixture-host-code-123', T0)
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'on')
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })

  assert.equal(await confirmHostLogout(supabase, PERSON), true)
  assert.equal(calls.length, 0)
  assert.equal(getHostCode(), null)
})

test('a host re-login arms the device again while the opt-in lasts', async () => {
  setHostCode('fixture-host-code-123', T0)
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'off')
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })

  await syncHostPush(supabase, PERSON, true, subscription)

  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.host, true)
  assert.equal(calls[0].headers['x-host-code'], 'fixture-host-code-123')
  assert.equal(liveFlag(), true)
  assert.equal(hostPushOptIn(PERSON), true)
})

test('a person that never opted in cannot arm host push', async () => {
  setHostCode('fixture-host-code-123', T0)
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'on')
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })

  // A session switch on the host's phone: the device was registered as host
  // under the old person, and the new person never opted in — the device
  // must leave host delivery even with the code still present.
  await syncHostPush(supabase, OTHER, true, subscription)

  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.host, false)
  assert.equal(calls[0].body.personId, OTHER)
  assert.equal(liveFlag(), false)
})

test('an opted-in demote confirms with the server even when the flag says off', async () => {
  setHostPushOptIn(PERSON)
  localStorage.setItem(LIVE_KEY, 'off')
  const { calls, supabase } = fakeSupabase({ data: { ok: true }, error: null })

  await syncHostPush(supabase, PERSON, false, subscription)

  assert.equal(calls.length, 1, 'a stale off flag does not stand in for the server')
  assert.equal(calls[0].body.host, false)
  assert.equal(liveFlag(), false)
})

test('the settings dialog records the live flag through savePush', async () => {
  setHostCode('fixture-host-code-123', T0)
  const { supabase } = fakeSupabase({ data: { ok: true }, error: null })

  await savePush(supabase, PERSON, subscription, 'all', true)
  assert.equal(liveFlag(), true)
  assert.equal(hostPushOptIn(PERSON), false, 'the opt-in stays with the dialog')

  // The dialog turns the opt-in off on the user's choice, not the save.
  setHostPushOptIn(PERSON)
  await savePush(supabase, PERSON, subscription, 'all', false)
  assert.equal(liveFlag(), false)
  assert.equal(hostPushOptIn(PERSON), true, 'savePush never touches the opt-in')

  setHostPushOptIn(null)
  assert.equal(hostPushOptIn(PERSON), false)
})
