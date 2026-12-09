// Regression tests for src/lib/media.ts videoDurationSeconds (P-1504): the
// seek-to-end fallback for picked files whose streamed-WebM metadata reports
// a non-finite duration. Expectations are pinned to the ffprobe-verified lab
// fixtures in /tmp/opencode/p1504-duration-lab (overlap-30s010-streamed.webm
// → 30.001 via fallback; seekable 30.018; exact-30s.mp4 → 30; malformed files
// → media error).
//
// These tests exercise the helper's branching logic against a fake <video>
// element. Real demuxer behavior — Chromium decoding the lab fixtures, the
// ~10ms last-keyframe under-read, the ≤~100ms fallback latency on the 60s
// fixture, truncated-mid reporting its partial length — stays a device/lab
// gate verified with the lab's CDP harness, not here.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_VIDEO_SECONDS, videoDurationSeconds } from '../src/lib/media'

class FakeVideo {
  preload = ''
  duration = Number.NaN
  currentTime = 0
  src = ''
  onloadedmetadata: (() => void) | null = null
  onseeked: (() => void) | null = null
  ondurationchange: (() => void) | null = null
  onerror: (() => void) | null = null
  loadedmetadata = () => this.onloadedmetadata?.()
  seeked = () => this.onseeked?.()
  durationchange = () => this.ondurationchange?.()
  error = () => this.onerror?.()
}

function install(t: TestContext) {
  const created: FakeVideo[] = []
  const revoked: string[] = []
  let blobCount = 0
  const docDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const urlDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: (tag: string) => (tag === 'video' ? created.at(-1) : undefined) },
  })
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: () => `blob:mock-${++blobCount}`,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: (u: string) => revoked.push(u),
  })
  t.after(() => {
    if (docDescriptor) Object.defineProperty(globalThis, 'document', docDescriptor)
    else Reflect.deleteProperty(globalThis, 'document')
    for (const [d, k] of [
      [urlDescriptor, 'createObjectURL'],
      [revokeDescriptor, 'revokeObjectURL'],
    ] as const) {
      if (d) Object.defineProperty(URL, k, d)
      else Reflect.deleteProperty(URL, k)
    }
  })
  return {
    nextVideo() {
      const v = new FakeVideo()
      created.push(v)
      return v
    },
    revoked,
  }
}

test('finite duration fast path — seekable WebM reading (lab: 30.018)', async (t) => {
  const { nextVideo, revoked } = install(t)
  const v = nextVideo()
  v.duration = 30.018
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  assert.equal(await p, 30.018)
  assert.equal(v.currentTime, 0) // no seek for finite metadata
  assert.equal(revoked.length, 1)
})

test('exact MP4 fast path (lab: exact-30s.mp4 → 30, equal to the cap)', async (t) => {
  const { nextVideo } = install(t)
  const v = nextVideo()
  v.duration = 30
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  assert.equal(await p, 30)
  assert.equal(await p, MAX_VIDEO_SECONDS) // passes the strict > cap gate
})

test('streamed WebM Infinity → seek-to-end fallback (lab: 30.001, was an error before)', async (t) => {
  const { nextVideo, revoked } = install(t)
  const v = nextVideo()
  v.duration = Number.POSITIVE_INFINITY
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  assert.equal(v.currentTime, 1e101) // classic seek past the end
  v.duration = 30.001 // demuxer discovered the real length
  v.seeked()
  assert.equal(await p, 30.001)
  assert.equal(revoked.length, 1)
})

test('durationchange path resolves when seeked never fires', async (t) => {
  const { nextVideo } = install(t)
  const v = nextVideo()
  v.duration = Number.POSITIVE_INFINITY
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  // durationchange before the seek processed (currentTime still 0) must not
  // resolve — mirrors the lab's proven guard.
  v.duration = Number.POSITIVE_INFINITY
  v.durationchange()
  v.currentTime = 30.001
  v.duration = 30.001
  v.durationchange()
  assert.equal(await p, 30.001)
})

test('fallback hang rejects on the bounded timeout', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { nextVideo } = install(t)
  const v = nextVideo()
  v.duration = Number.POSITIVE_INFINITY
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  t.mock.timers.tick(10000)
  await assert.rejects(p, { message: 'Could not read that video — try a different file' })
})

test('malformed file keeps the media-error path (lab: magic-only/trunc-head/garbage)', async (t) => {
  const { nextVideo } = install(t)
  const v = nextVideo()
  const p = videoDurationSeconds(new Blob(['x']))
  v.error()
  await assert.rejects(p, { message: 'Could not read that video — try a different file' })
})

test('finite non-positive duration still errors', async (t) => {
  const { nextVideo } = install(t)
  const v = nextVideo()
  v.duration = 0
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  await assert.rejects(p, { message: 'Could not read that video — try a different file' })
})
