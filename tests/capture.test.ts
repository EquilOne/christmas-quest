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
  captureReviewBounds,
  openCameraPreview,
  scaledVideoSize,
  startCameraRecorder,
  trimFilmstrip,
  trimVideo,
  type IsTypeSupported,
} from '../src/lib/capture'
import { verifyTrimmedBlob } from '../src/lib/trim-media'

const allSupported: IsTypeSupported = () => true
const noneSupported: IsTypeSupported = () => false
const byList =
  (...ok: string[]): IsTypeSupported =>
  (t) =>
    ok.includes(t)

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

test('scaled video size fits the 720px edge with even dimensions and a 2px floor', () => {
  assert.deepEqual(scaledVideoSize(160, 90), { width: 160, height: 90 })
  assert.deepEqual(scaledVideoSize(1281, 721), { width: 720, height: 404 })
  assert.deepEqual(scaledVideoSize(721, 1281), { width: 404, height: 720 })
  assert.deepEqual(scaledVideoSize(1000, 999), { width: 720, height: 718 })
  assert.deepEqual(scaledVideoSize(1, 1), { width: 2, height: 2 })
  assert.deepEqual(scaledVideoSize(3, 1), { width: 2, height: 2 })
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

test('raw captures require elapsed time and verified metadata at or below the output cap', () => {
  assert.deepEqual(captureReviewBounds(32, 29), { duration: 32, mustTrim: true })
  assert.deepEqual(captureReviewBounds(30.01, 29), { duration: 30.01, mustTrim: true })
  assert.deepEqual(captureReviewBounds(29, 32), { duration: 32, mustTrim: true })
  assert.deepEqual(captureReviewBounds(29, null), { duration: 29, mustTrim: true })
  assert.deepEqual(captureReviewBounds(30, 30), { duration: 30, mustTrim: false })
  assert.deepEqual(captureReviewBounds(60, 61), { duration: 60, mustTrim: true })
  assert.deepEqual(clampTrim(0, 32, captureReviewBounds(32, 29).duration), { start: 0, end: 30 })
})

function fakeCamera(t: TestContext, failure?: 'constructor' | 'start', startupMs = 0) {
  const calls: string[] = []
  const tracks = ['camera', 'microphone'].map((name) => ({
    stop: () => calls.push(`close:${name}`),
  }))
  const stream = { getTracks: () => tracks }
  const page = new EventTarget()
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const mediaDevices = { getUserMedia: async () => stream }
  let recorder: FakeRecorder | undefined
  let monotonic = 45_000
  let wall = 1_700_000_000_000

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
      monotonic += startupMs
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
    [performance, 'now', () => monotonic],
    [Date, 'now', () => wall],
  ] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { configurable: true, value })
    t.after(() => {
      if (descriptor) Object.defineProperty(target, key, descriptor)
      else Reflect.deleteProperty(target, key)
    })
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })

  return {
    calls,
    page,
    doc,
    advance(ms: number) {
      monotonic += ms
      wall += ms
      t.mock.timers.tick(ms)
    },
    adjustWall(ms: number) {
      wall += ms
    },
    flush() {
      if (recorder) recorder.state = 'inactive'
      recorder?.ondataavailable?.({ data: new Blob(['video']) })
      recorder?.onstop?.()
    },
  }
}

test('preview does not record or spend any of the capture budget', async (t) => {
  const { calls, flush, advance } = fakeCamera(t)
  const camera = await openCameraPreview()
  const capMs = MAX_CAPTURE_SECONDS * 1000
  advance(capMs + 1000)
  assert.deepEqual(calls, [])

  const take = startCameraRecorder(camera)
  assert.deepEqual(calls, ['construct', 'start:1000'])
  assert.equal(take.elapsedSeconds, 0)
  advance(capMs - 1)
  assert.equal(take.stoppedFor, null)
  advance(1)
  assert.equal(take.stoppedFor, 'limit')
  assert.equal(take.elapsedSeconds, MAX_CAPTURE_SECONDS)
  flush()
  assert.equal(await (await take.done)?.text(), 'video')
  assert.deepEqual(calls.slice(2), ['stop', 'close:camera', 'close:microphone'])
})

test('hard-stop scheduling subtracts startup time on the monotonic epoch', async (t) => {
  const { advance, flush } = fakeCamera(t, undefined, 400)
  const take = startCameraRecorder(await openCameraPreview())
  advance(59_599)
  assert.equal(take.elapsedSeconds, 59.999)
  assert.equal(take.stoppedFor, null)
  advance(1)
  assert.equal(take.stoppedFor, 'limit')
  assert.equal(take.elapsedSeconds, MAX_CAPTURE_SECONDS)
  flush()
  await take.done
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
  const { calls, advance } = fakeCamera(t)
  const take = startCameraRecorder(await openCameraPreview())
  advance(MAX_CAPTURE_SECONDS * 1000)
  assert.equal(take.stoppedFor, 'limit')
  take.cancel()
  assert.equal(await take.done, null)
  assert.equal(take.stoppedFor, 'limit')
  assert.deepEqual(calls.slice(2), ['stop', 'close:camera', 'close:microphone'])
})

test('a backward wall-clock jump cannot make a 31.54s take eligible for raw delivery', async (t) => {
  const { advance, adjustWall, flush } = fakeCamera(t)
  const take = startCameraRecorder(await openCameraPreview())
  advance(10_000)
  adjustWall(-4540)
  assert.equal(take.elapsedSeconds, 10)
  advance(21_540)
  take.stop('manual')
  advance(1000)
  flush()
  assert.equal(await (await take.done)?.text(), 'video')
  assert.equal(take.elapsedSeconds, 31.54)
  assert.deepEqual(captureReviewBounds(take.elapsedSeconds, 29), {
    duration: 31.54,
    mustTrim: true,
  })
})

test('spontaneous recorder stop freezes elapsed time on the monotonic epoch', async (t) => {
  const { calls, advance, adjustWall, flush } = fakeCamera(t)
  const take = startCameraRecorder(await openCameraPreview())
  advance(32_000)
  adjustWall(-5000)
  flush()
  advance(60_000)
  assert.equal(take.elapsedSeconds, 32)
  assert.equal(take.stoppedFor, null)
  assert.equal(await (await take.done)?.text(), 'video')
  assert.deepEqual(calls.slice(2), ['close:camera', 'close:microphone'])
})

for (const event of ['visibilitychange', 'pagehide'] as const) {
  test(`${event} stops recording and keeps the partial take`, async (t) => {
    const { page, doc, flush, advance } = fakeCamera(t)
    const take = startCameraRecorder(await openCameraPreview())
    advance(2000)
    doc.visibilityState = 'hidden'
    const target = event === 'pagehide' ? page : doc
    target.dispatchEvent(new Event(event))
    advance(5000)
    flush()
    assert.equal(take.stoppedFor, 'background')
    assert.equal(take.elapsedSeconds, 2)
    assert.equal(await (await take.done)?.text(), 'video')
  })
}

test('trimVideo rejects invalid endpoints before attempting media I/O', async () => {
  const file = new Blob(['not a video'])
  for (const [start, end] of [
    [-1, 2],
    [2, 2],
    [2, 1],
    [NaN, 2],
    [0, Infinity],
  ]) {
    await assert.rejects(trimVideo(file, start, end), /Choose a valid clip to trim/)
  }
})

test('pre-aborted trim and filmstrip reject with the signal reason and report no progress', async () => {
  const file = new Blob(['not a video'])
  const reason = new DOMException('Edit was cancelled', 'AbortError')
  const signal = AbortSignal.abort(reason)
  const progress: number[] = []
  await assert.rejects(
    trimVideo(file, 0, 1, { signal, onProgress: (value) => progress.push(value) }),
    (error) => error === reason
  )
  await assert.rejects(trimFilmstrip(file, [0.5], signal), (error) => error === reason)
  assert.deepEqual(progress, [])
})

test('output validation rejects empty data and a blob one byte over 50 MiB', async () => {
  const mib = new Blob([new Uint8Array(1024 * 1024)])
  const oversized = new Blob([...Array(50).fill(mib), 'x'], { type: 'video/webm' })
  await assert.rejects(async () => verifyTrimmedBlob(new Blob()), /Couldn't trim that video/)
  await assert.rejects(async () => verifyTrimmedBlob(oversized), /over 50 MB/)
})
