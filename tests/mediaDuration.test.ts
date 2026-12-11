// P-1504: picked-file validation is best-effort. HTML can report a 29s WebM
// header for 32s of packets, or revise duration after the 250ms window.
// Container parsers were evaluated but not bundled due to size. In-app
// captures gate raw delivery on elapsed time as well as verified metadata.
// Real files (including the 29s header and the 30.2s@5fps streamed WebM) are
// covered by tests/browser/mediaDuration.browser.mjs; these tests use fakes.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_VIDEO_SECONDS,
  VideoDurationUnverifiedError,
  videoDurationSeconds,
} from '../src/lib/media'

const UNVERIFIED = "Video duration can't be verified — please re-record or pick a different clip"
const UNREADABLE = 'Could not read that video — try a different file'
const SETTLE_MS = 250

class FakeVideo {
  preload = ''
  duration = Number.NaN
  currentTime = 0
  seeking = false
  src = ''
  onloadedmetadata: (() => void) | null = null
  onseeking: (() => void) | null = null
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
  // nextVideo() pre-makes (and pre-configures) the element the next
  // createElement call must return; without one, createElement makes a fresh
  // fake itself — which is what back-to-back concurrent calls need.
  let queued: FakeVideo | null = null
  const docDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const urlDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: (tag: string) => {
        if (tag !== 'video') return undefined
        if (!queued) {
          queued = new FakeVideo()
          created.push(queued)
        }
        const v = queued
        queued = null
        return v
      },
    },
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
      queued = v
      return v
    },
    created,
    revoked,
  }
}

test('finite duration resolves after the quiescence window (lab: 30.018)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { nextVideo, revoked } = install(t)
  const v = nextVideo()
  v.duration = 30.018
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  t.mock.timers.tick(SETTLE_MS)
  assert.equal(await p, 30.018)
  assert.equal(v.currentTime, 0) // never seeks
  assert.equal(revoked.length, 1)
})

test('exact MP4 fast path (lab: exact-30s.mp4 → 30, equal to the cap)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { nextVideo } = install(t)
  const v = nextVideo()
  v.duration = 30
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  t.mock.timers.tick(SETTLE_MS)
  assert.equal(await p, 30)
  assert.equal(await p, MAX_VIDEO_SECONDS) // passes the strict > cap gate
})

test('a revision inside the window wins over the first estimate (simulated 29→32)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { nextVideo } = install(t)
  const v = nextVideo()
  v.duration = 29 // first finite read — interim, per the reviewer's simulation
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  t.mock.timers.tick(100)
  v.duration = 32 // revised estimate lands before quiescence
  v.durationchange()
  t.mock.timers.tick(SETTLE_MS)
  assert.equal(await p, 32)
})

test('a revision landing after the window slips through (documented residual)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { nextVideo } = install(t)
  const v = nextVideo()
  v.duration = 29
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  t.mock.timers.tick(SETTLE_MS)
  assert.equal(await p, 29) // best-effort gate: late revision not observed
  v.duration = 32
  v.durationchange() // late revision must not re-resolve or reject
  assert.equal(await p, 29)
})

test('29→Infinity invalidates the candidate and rejects if it stays non-finite', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { nextVideo } = install(t)
  const v = nextVideo()
  v.duration = 29
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  t.mock.timers.tick(100)
  v.duration = Number.POSITIVE_INFINITY
  v.durationchange()
  t.mock.timers.tick(SETTLE_MS - 1)
  assert.ok(v.onloadedmetadata)
  t.mock.timers.tick(1)
  await assert.rejects(p, VideoDurationUnverifiedError)
})

test('a finite read after a transient Infinity must settle from scratch', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const v = install(t).nextVideo()
  const p = videoDurationSeconds(new Blob(['x']))
  v.duration = 29
  v.loadedmetadata()
  t.mock.timers.tick(100)
  v.duration = Infinity
  v.durationchange()
  t.mock.timers.tick(100)
  v.duration = 32
  v.durationchange()
  t.mock.timers.tick(SETTLE_MS - 1)
  assert.ok(v.onloadedmetadata)
  t.mock.timers.tick(1)
  assert.equal(await p, 32)
})

test('settling rechecks duration even when the revision event has not arrived', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const v = install(t).nextVideo()
  const p = videoDurationSeconds(new Blob(['x']))
  v.duration = 20
  v.loadedmetadata()
  v.duration = 99
  t.mock.timers.tick(SETTLE_MS)
  assert.ok(v.onloadedmetadata)
  t.mock.timers.tick(SETTLE_MS)
  assert.equal(await p, 99)
})

test('streamed WebM Infinity at loadedmetadata → reject, no seek (lab fixtures)', async (t) => {
  const { nextVideo, revoked } = install(t)
  const v = nextVideo()
  v.duration = Number.POSITIVE_INFINITY
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  await assert.rejects(p, { message: UNVERIFIED })
  assert.equal(v.currentTime, 0) // deterministic rejection, no seek attempted
  assert.equal(revoked.length, 1)
})

test('Infinity surfacing via durationchange rejects too', async (t) => {
  const { nextVideo } = install(t)
  const v = nextVideo()
  const p = videoDurationSeconds(new Blob(['x']))
  v.duration = Number.POSITIVE_INFINITY
  v.durationchange() // durationchange fires before loadedmetadata in browsers
  await assert.rejects(p, VideoDurationUnverifiedError)
})

test('NaN duration rejects — finite check, not the old currentTime guard', async (t) => {
  const { nextVideo } = install(t)
  const viaDurationchange = nextVideo()
  const p1 = videoDurationSeconds(new Blob(['x']))
  viaDurationchange.duration = Number.NaN
  viaDurationchange.durationchange() // old guard `currentTime <= 0` missed NaN
  await assert.rejects(p1, { message: UNVERIFIED })

  const viaLoadedmetadata = nextVideo()
  const p2 = videoDurationSeconds(new Blob(['x']))
  viaLoadedmetadata.duration = Number.NaN
  viaLoadedmetadata.loadedmetadata()
  await assert.rejects(p2, { message: UNVERIFIED })
})

test('finite zero and negative durations reject', async (t) => {
  const { nextVideo } = install(t)
  for (const d of [0, -0.5]) {
    const v = nextVideo()
    v.duration = d
    const p = videoDurationSeconds(new Blob(['x']))
    v.loadedmetadata()
    await assert.rejects(p, { message: UNVERIFIED })
  }
})

test('interim durationchange during a UA seek is skipped; seeked re-arm settles it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { nextVideo, revoked } = install(t)
  const v = nextVideo()
  v.duration = Number.NaN
  v.seeking = true // UA-initiated seek in flight (the helper never seeks)
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata() // skipped while seeking — no reject, no candidate
  v.duration = 30.008
  v.seeking = false
  v.seeked() // single re-arm recovers the skipped read
  t.mock.timers.tick(SETTLE_MS)
  assert.equal(await p, 30.008)
  assert.equal(revoked.length, 1)
})

test('another seek during settling cancels the old window and re-arms with the revised duration', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { nextVideo } = install(t)
  const v = nextVideo()
  v.duration = Number.NaN
  v.seeking = true
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  v.duration = 20
  v.seeking = false
  v.seeked()
  t.mock.timers.tick(100)
  v.seeking = true
  v.onseeking?.()
  v.duration = 99
  v.durationchange()
  t.mock.timers.tick(SETTLE_MS)
  assert.ok(v.onloadedmetadata)
  v.seeking = false
  v.seeked()
  t.mock.timers.tick(SETTLE_MS - 1)
  assert.ok(v.onloadedmetadata)
  t.mock.timers.tick(1)
  assert.equal(await p, 99)
})

test('no metadata read at all hangs → bounded timeout rejects', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { nextVideo } = install(t)
  const v = nextVideo()
  const p = videoDurationSeconds(new Blob(['x']))
  t.mock.timers.tick(10000)
  await assert.rejects(p, { message: UNREADABLE })
  assert.equal(v.currentTime, 0)
})

test('duration revisions cannot extend the overall deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { nextVideo, revoked } = install(t)
  const v = nextVideo()
  const p = videoDurationSeconds(new Blob(['x']), 400)
  v.duration = 29
  v.loadedmetadata()
  t.mock.timers.tick(200)
  v.duration = 32
  v.durationchange()
  t.mock.timers.tick(200)
  await assert.rejects(p, { message: UNREADABLE })
  t.mock.timers.tick(SETTLE_MS)
  assert.deepEqual(revoked, ['blob:mock-1'])
})

test('malformed file keeps the media-error path (lab: magic-only/trunc-head/garbage)', async (t) => {
  const { nextVideo } = install(t)
  const v = nextVideo()
  const p = videoDurationSeconds(new Blob(['x']))
  v.error()
  await assert.rejects(p, { message: UNREADABLE })
})

test('late duplicate callbacks after settle are inert; URL revoked once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { nextVideo, revoked } = install(t)
  const v = nextVideo()
  v.duration = 30
  const p = videoDurationSeconds(new Blob(['x']))
  v.loadedmetadata()
  t.mock.timers.tick(SETTLE_MS)
  assert.equal(await p, 30)
  v.durationchange() // late duplicate
  v.loadedmetadata()
  v.seeked()
  v.error()
  await p // still resolved 30; no unhandled rejection
  assert.equal(revoked.length, 1)
})

test('concurrent calls get independent elements, handlers, and single revokes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { created, revoked } = install(t)
  const pa = videoDurationSeconds(new Blob(['x']))
  const pb = videoDurationSeconds(new Blob(['x']))
  const [a, b] = created
  a.duration = 29
  b.duration = Number.POSITIVE_INFINITY
  a.loadedmetadata()
  b.loadedmetadata()
  t.mock.timers.tick(SETTLE_MS)
  assert.equal(await pa, 29)
  await assert.rejects(pb, { message: UNVERIFIED })
  assert.deepEqual([...revoked].sort(), ['blob:mock-1', 'blob:mock-2'])
})
