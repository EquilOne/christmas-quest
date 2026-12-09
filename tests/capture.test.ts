// Unit tests for src/lib/capture.ts pure helpers (P-1504): MP4-first
// MediaRecorder mime selection and trim-window clamping. Run via
// scripts/run-tests.mjs (same esbuild + node approach as bugReports.test.ts).
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_CAPTURE_SECONDS,
  MAX_TRIM_SECONDS,
  MIN_TRIM_SECONDS,
  pickRecorderMime,
  clampTrim,
  needsTrim,
  openCameraPreview,
  startCameraRecorder,
  type IsTypeSupported,
} from '../src/lib/capture'

const allSupported: IsTypeSupported = () => true
const noneSupported: IsTypeSupported = () => false
const byList = (...ok: string[]): IsTypeSupported => (t) => ok.includes(t)

test('mime selection prefers mp4 with codec hints', () => {
  assert.equal(pickRecorderMime(allSupported), 'video/mp4;codecs=avc1.42E01E,mp4a.40.2')
})

test('mime selection skips whole entries whose probe throws', () => {
  let first = true
  const flaky: IsTypeSupported = (t) => {
    if (first) {
      first = false
      throw new Error('probe exploded')
    }
    return t === 'video/webm'
  }
  assert.equal(pickRecorderMime(flaky), 'video/webm')
})

test('mime selection falls back mp4 variants → webm vp9 → vp8 → plain webm', () => {
  const mp4Generic = byList('video/mp4')
  assert.equal(pickRecorderMime(mp4Generic), 'video/mp4')
  const vp9 = byList('video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm')
  assert.equal(pickRecorderMime(vp9), 'video/webm;codecs=vp9,opus')
  const vp8 = byList('video/webm;codecs=vp8,opus', 'video/webm')
  assert.equal(pickRecorderMime(vp8), 'video/webm;codecs=vp8,opus')
  const plain = byList('video/webm')
  assert.equal(pickRecorderMime(plain), 'video/webm')
  assert.equal(pickRecorderMime(noneSupported), null)
})

test('clampTrim keeps the window inside the clip bounds', () => {
  assert.deepEqual(clampTrim(-5, 12, 20), { start: 0, end: 12 })
  assert.deepEqual(clampTrim(8, 25, 20), { start: 8, end: 20 })
})

test('clampTrim swaps a reversed selection', () => {
  assert.deepEqual(clampTrim(15, 3, 20), { start: 3, end: 15 })
})

test('clampTrim caps the window at maxSeconds for fallback camera files', () => {
  // A 2-minute camera-app recording: the crop must stay within 30s.
  const r = clampTrim(0, 120, 120)
  assert.deepEqual(r, { start: 0, end: MAX_TRIM_SECONDS })
  const slid = clampTrim(45, 45 + MAX_TRIM_SECONDS + 10, 120)
  assert.deepEqual(slid, { start: 45, end: 45 + MAX_TRIM_SECONDS })
})

test('clampTrim caps a full capture-cap take to the 30s output window', () => {
  // A 60s in-app take: the default crop is the first 30s, never 60s — the
  // capture cap and the output cap are different constants.
  const r = clampTrim(0, MAX_CAPTURE_SECONDS, MAX_CAPTURE_SECONDS)
  assert.deepEqual(r, { start: 0, end: MAX_TRIM_SECONDS })
})

test('clampTrim enforces a minimum window', () => {
  assert.equal(clampTrim(0, 0.1, 0.1), null)
  assert.equal(clampTrim(0, 0, NaN), null)
  const tiny = clampTrim(5, 5, 20)!
  assert.ok(tiny.end - tiny.start >= MIN_TRIM_SECONDS)
})

test('mandatory-trim gate blocks takes over the output cap', () => {
  // ≤30s posts untrimmed; anything longer (in-app takes up to 60s, camera-app
  // fallback files of any length) must be trimmed first.
  assert.equal(needsTrim(0), false)
  assert.equal(needsTrim(30), false)
  assert.equal(needsTrim(30.4), true)
  assert.equal(needsTrim(30.5), true)
  assert.equal(needsTrim(45), true)
  assert.equal(needsTrim(60), true)
  assert.equal(needsTrim(NaN), false)
})

test('capture cap is 60s and hand-syncs with the 30s output cap', () => {
  // The output cap mirrors MAX_VIDEO_SECONDS in ./media.ts (30s); the
  // capture cap is deliberately longer — takes over 30s must be trimmed
  // before posting, which is what makes the longer capture safe.
  assert.equal(MAX_TRIM_SECONDS, 30)
  assert.equal(MAX_CAPTURE_SECONDS, 60)
  assert.ok(MAX_CAPTURE_SECONDS > MAX_TRIM_SECONDS)
})

function fakeCamera(t: TestContext, failure?: 'constructor' | 'start') {
  const calls: string[] = []
  const tracks = ['camera', 'microphone'].map((name) => ({ stop: () => calls.push(`close:${name}`) }))
  const stream = { getTracks: () => tracks }
  const page = new EventTarget()
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const mediaDevices = { getUserMedia: async () => stream }
  let recorder: FakeRecorder | undefined

  class FakeRecorder {
    static isTypeSupported = allSupported
    onstop: (() => void) | null = null
    ondataavailable: ((e: { data: Blob }) => void) | null = null
    state = 'inactive'

    constructor() {
      calls.push('construct')
      if (failure === 'constructor') throw new Error('Raw constructor error')
      recorder = this
    }

    start(timeslice: number) {
      calls.push(`start:${timeslice}`)
      if (failure === 'start') throw new Error('Raw start error')
      this.state = 'recording'
    }

    stop() {
      calls.push('stop')
      this.state = 'inactive'
    }
  }

  for (const [target, key, value] of [
    [navigator, 'mediaDevices', mediaDevices],
    [globalThis, 'document', doc],
    [globalThis, 'window', page],
    [globalThis, 'MediaRecorder', FakeRecorder],
    // startCameraRecorder times everything on the monotonic clock; mock
    // timers can't tick performance.now, so pin it to the mocked Date clock
    // (only differences are read, so the epochs differing is irrelevant).
    [performance, 'now', () => Date.now()],
  ] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { configurable: true, value })
    t.after(() => {
      if (descriptor) Object.defineProperty(target, key, descriptor)
      else Reflect.deleteProperty(target, key)
    })
  }
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })

  return {
    calls,
    page,
    doc,
    flush() {
      recorder?.ondataavailable?.({ data: new Blob(['video']) })
      recorder?.onstop?.()
    },
  }
}

test('preview does not record or spend any of the capture budget', async (t) => {
  const { calls, flush } = fakeCamera(t)
  const camera = await openCameraPreview()
  const capMs = MAX_CAPTURE_SECONDS * 1000
  t.mock.timers.tick(capMs + 1000)
  assert.deepEqual(calls, [])

  const take = startCameraRecorder(camera)
  assert.deepEqual(calls, ['construct', 'start:1000'])
  assert.equal(take.elapsedSeconds, 0)
  t.mock.timers.tick(capMs - 1)
  assert.equal(take.stoppedFor, null)
  t.mock.timers.tick(1)
  assert.equal(take.stoppedFor, 'limit')
  assert.equal(take.elapsedSeconds, MAX_CAPTURE_SECONDS)
  flush()
  assert.equal(await (await take.done)?.text(), 'video')
  assert.deepEqual(calls.slice(2), ['stop', 'close:camera', 'close:microphone'])
})

for (const failure of ['constructor', 'start'] as const) {
  test(`a ${failure} failure releases the preview tracks`, async (t) => {
    const { calls } = fakeCamera(t, failure)
    const camera = await openCameraPreview()
    assert.throws(() => startCameraRecorder(camera), /^Error: Couldn't start recording/)
    assert.deepEqual(calls.slice(-2), ['close:camera', 'close:microphone'])
  })
}

test('cancelling after the hard stop releases tracks even if onstop never fires', async (t) => {
  const { calls } = fakeCamera(t)
  const take = startCameraRecorder(await openCameraPreview())
  t.mock.timers.tick(MAX_CAPTURE_SECONDS * 1000)
  assert.equal(take.stoppedFor, 'limit')
  take.cancel()
  assert.equal(await take.done, null)
  assert.equal(take.stoppedFor, 'limit')
  assert.deepEqual(calls.slice(2), ['stop', 'close:camera', 'close:microphone'])
})

test('a backward wall-clock jump cannot distort elapsed time or the hard stop', async (t) => {
  const { flush } = fakeCamera(t) // enables mock timers (Date + setTimeout)
  // Re-patch the harness clock stub with an independent monotonic counter
  // (the shape of the real performance.now), so mocked-Date jumps below
  // cannot move it — exactly the NTP scenario that mis-aged a take.
  let mono = 0
  const perfDescriptor = Object.getOwnPropertyDescriptor(performance, 'now')
  Object.defineProperty(performance, 'now', { configurable: true, value: () => mono })
  t.after(() => {
    if (perfDescriptor) Object.defineProperty(performance, 'now', perfDescriptor)
    else Reflect.deleteProperty(performance, 'now')
  })

  const take = startCameraRecorder(await openCameraPreview())
  t.mock.timers.tick(10000)
  mono += 10000
  assert.equal(take.elapsedSeconds, 10)
  // Wall clock jumps backward 5s mid-recording (NTP correction): pin the
  // mocked Date.now (which the old code read) 5s in its past.
  const mockedNow = Date.now
  const jumpDescriptor = Object.getOwnPropertyDescriptor(Date, 'now')
  Object.defineProperty(Date, 'now', { configurable: true, value: () => mockedNow() - 5000 })
  t.after(() => {
    if (jumpDescriptor) Object.defineProperty(Date, 'now', jumpDescriptor)
    else Reflect.deleteProperty(Date, 'now')
  })
  assert.equal(take.elapsedSeconds, 10) // unchanged under the monotonic clock
  mono += 50000
  t.mock.timers.tick(50000)
  assert.equal(take.stoppedFor, 'limit') // hard stop still lands at 60s
  assert.equal(take.elapsedSeconds, MAX_CAPTURE_SECONDS)
  flush()
  assert.equal(await (await take.done)?.text(), 'video')
})

for (const event of ['visibilitychange', 'pagehide'] as const) {
  test(`${event} stops recording and keeps the partial take`, async (t) => {
    const { page, doc, flush } = fakeCamera(t)
    const take = startCameraRecorder(await openCameraPreview())
    t.mock.timers.tick(2000)
    doc.visibilityState = 'hidden'
    const target = event === 'pagehide' ? page : doc
    target.dispatchEvent(new Event(event))
    t.mock.timers.tick(5000)
    flush()
    assert.equal(take.stoppedFor, 'background')
    assert.equal(take.elapsedSeconds, 2)
    assert.equal(await (await take.done)?.text(), 'video')
  })
}
