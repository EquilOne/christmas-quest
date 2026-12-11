// Unit tests for the #16 host-code store in src/lib/host.ts: the 1-hour
// sliding TTL in localStorage, the in-memory fallback, the refresh on a
// successful host op, and the 401 clear that re-gates the panel.
//
// The clock is injected through the optional `now` parameter every store
// function takes; localStorage is a fake installed on globalThis (the module
// reads it lazily and tolerates its absence in Node).
//
// Runs with the shared test runner: node scripts/run-tests.mjs tests/hostCode.test.ts
import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { clearHostCode, getHostCode, invoke, setHostCode, touchHostCode } from '../src/lib/host'

const HOUR = 60 * 60 * 1000
// invoke() reads the real clock, so the TTL arithmetic starts from now.
const T0 = Date.now()
const KEY = 'csh-host-code'

interface FakeStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  dump(): Map<string, string>
}

function installFakeStorage(): FakeStorage {
  const map = new Map<string, string>()
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    dump: () => new Map(map),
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

beforeEach(() => {
  clearHostCode()
})

afterEach(() => {
  clearHostCode()
  removeStorage()
})

test('setHostCode writes { code, expiresAt } one hour ahead and reads back', () => {
  const storage = installFakeStorage()
  setHostCode('fixture-host-code-123', T0)
  assert.equal(getHostCode(T0 + 1), 'fixture-host-code-123')
  const stored = JSON.parse(storage.dump().get(KEY) ?? 'null')
  assert.deepEqual(stored, { code: 'fixture-host-code-123', expiresAt: T0 + HOUR })
})

test('an expired entry reads null and removes the stored record', () => {
  const storage = installFakeStorage()
  setHostCode('fixture-host-code-123', T0)
  assert.equal(getHostCode(T0 + HOUR), null, 'the boundary is expired')
  assert.equal(storage.dump().has(KEY), false)
  assert.equal(getHostCode(T0), null, 'the removed code never comes back')
})

test('a stored entry from another tab is picked up while unexpired', () => {
  const storage = installFakeStorage()
  storage.setItem(KEY, JSON.stringify({ code: 'other-tab-code-123', expiresAt: T0 + 5_000 }))
  assert.equal(getHostCode(T0 + 4_999), 'other-tab-code-123')
})

test('a malformed or legacy record is ignored, never thrown on', () => {
  const storage = installFakeStorage()
  storage.setItem(KEY, 'fixture-host-code-123')
  assert.equal(getHostCode(T0), null)
  storage.setItem(KEY, JSON.stringify({ code: 7, expiresAt: 'soon' }))
  assert.equal(getHostCode(T0), null)
})

test('touchHostCode slides the window from the touch, not the set', () => {
  installFakeStorage()
  setHostCode('fixture-host-code-123', T0)
  touchHostCode(T0 + HOUR / 2)
  assert.equal(
    getHostCode(T0 + HOUR + HOUR / 2 - 1),
    'fixture-host-code-123',
    'still live 1.5h after the set'
  )
  assert.equal(getHostCode(T0 + HOUR * 2), null, 'expired 1h after the last touch')
})

test('touchHostCode is a no-op without a live code', () => {
  installFakeStorage()
  touchHostCode(T0)
  assert.equal(getHostCode(T0), null)
})

test('without storage the code still lives in memory for the tab', () => {
  removeStorage()
  setHostCode('fixture-host-code-123', T0)
  assert.equal(getHostCode(T0 + 1), 'fixture-host-code-123')
  assert.equal(getHostCode(T0 + HOUR + 1), null)
})

function fakeSupabase(response: unknown) {
  return {
    functions: {
      invoke: async () => response,
    },
  } as never
}

test('a successful host op refreshes the TTL', async () => {
  installFakeStorage()
  setHostCode('fixture-host-code-123', T0)
  await invoke(fakeSupabase({ data: { ok: true }, error: null }), 'ping', {}, undefined)
  assert.equal(getHostCode(T0 + HOUR + 1), 'fixture-host-code-123', 'the op slid the window')
})

test('a 401 host op clears the code so the panel re-gates', async () => {
  installFakeStorage()
  setHostCode('fixture-host-code-123', T0)
  const error = {
    message: 'Invalid host code',
    context: { status: 401, json: async () => ({ ok: false, error: 'Invalid host code' }) },
  }
  await assert.rejects(
    invoke(fakeSupabase({ data: null, error }), 'ping', {}),
    (e: { status?: number }) => e.status === 401
  )
  assert.equal(getHostCode(T0), null)
})

test('a non-401 failure keeps the code (a network blip must not re-lock)', async () => {
  installFakeStorage()
  setHostCode('fixture-host-code-123', T0)
  await assert.rejects(
    invoke(
      fakeSupabase({ data: null, error: { message: 'boom', context: { status: 500 } } }),
      'ping',
      {}
    )
  )
  assert.equal(getHostCode(T0 + 1), 'fixture-host-code-123')
})
