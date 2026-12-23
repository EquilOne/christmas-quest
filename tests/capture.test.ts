import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_TRIM_SECONDS,
  MIN_TRIM_SECONDS,
  REENCODE_VIDEO_BITS_PER_SECOND,
  pickRecorderMime,
  clampTrim,
  needsTrim,
  scaledVideoSize,
  trimFallbackError,
  trimFilmstrip,
  trimVideo,
  videoBitrateForSize,
  type IsTypeSupported,
} from '../src/lib/capture'
import { transcodeTrimRange, verifyTrimmedBlob } from '../src/lib/trim-media'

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

test('clampTrim caps the window at maxSeconds for camera files', () => {
  const r = clampTrim(0, 120, 120)
  assert.deepEqual(r, { start: 0, end: MAX_TRIM_SECONDS })
  assert.deepEqual(r, { start: 0, end: 60 })
  const slid = clampTrim(45, 45 + MAX_TRIM_SECONDS + 10, 120)
  assert.deepEqual(slid, { start: 45, end: 45 + MAX_TRIM_SECONDS })
})

test('clampTrim enforces a minimum window', () => {
  assert.equal(clampTrim(0, 0.1, 0.1), null)
  assert.equal(clampTrim(0, 0, NaN), null)
  const tiny = clampTrim(5, 5, 20)!
  assert.ok(tiny.end - tiny.start >= MIN_TRIM_SECONDS)
})

test('scaled video size fits the 1920px edge with even dimensions and a 2px floor', () => {
  assert.deepEqual(scaledVideoSize(160, 90), { width: 160, height: 90 })
  assert.deepEqual(scaledVideoSize(1281, 721), { width: 1280, height: 720 })
  assert.deepEqual(scaledVideoSize(721, 1281), { width: 720, height: 1280 })
  assert.deepEqual(scaledVideoSize(1000, 999), { width: 1000, height: 998 })
  assert.deepEqual(scaledVideoSize(1080, 608), { width: 1080, height: 608 })
  assert.deepEqual(scaledVideoSize(1920, 1080), { width: 1920, height: 1080 })
  assert.deepEqual(scaledVideoSize(1080, 1920), { width: 1080, height: 1920 })
  assert.deepEqual(scaledVideoSize(3840, 2160), { width: 1920, height: 1080 })
  assert.deepEqual(scaledVideoSize(2160, 3840), { width: 1080, height: 1920 })
  assert.deepEqual(scaledVideoSize(1, 1), { width: 2, height: 2 })
  assert.deepEqual(scaledVideoSize(3, 1), { width: 2, height: 2 })
})

test('trim bitrate targets 5 Mbps at 1080p and follows the output pixel curve', () => {
  assert.equal(REENCODE_VIDEO_BITS_PER_SECOND, 5_000_000)
  assert.equal(videoBitrateForSize(1920, 1080), 5_000_000)
  assert.equal(videoBitrateForSize(1280, 720), 2_314_177)
  assert.ok(Math.abs(videoBitrateForSize(1280, 720) - 2_300_000) < 50_000)
  assert.equal(videoBitrateForSize(1080, 1920), 5_000_000)
  assert.equal(videoBitrateForSize(1920, 58), 310_795)
  const uhd = scaledVideoSize(3840, 2160)
  assert.deepEqual(uhd, { width: 1920, height: 1080 })
  assert.equal(videoBitrateForSize(uhd.width, uhd.height), 5_000_000)
  assert.equal(Number.isInteger(videoBitrateForSize(2, 2)), true)
  assert.ok(videoBitrateForSize(2, 2) > 0)
})

test('a full 60s transcode window guards its end for audio padding', () => {
  assert.deepEqual(transcodeTrimRange(0, 60, 0), { start: 0, end: 59.9 })
  assert.deepEqual(transcodeTrimRange(0, 61, 0), { start: 0, end: 59.9 })
  assert.deepEqual(transcodeTrimRange(5, 65, 2.5), { start: 7.5, end: 67.4 })
  assert.deepEqual(transcodeTrimRange(0, 59.95, 0), { start: 0, end: 59.9 })
  assert.deepEqual(transcodeTrimRange(0, 59.8, 0), { start: 0, end: 59.8 })
})

test('fallback failures keep conversion limit errors', () => {
  const fallback = new Error("Couldn't read that video — try a different one.")
  const over50 = new Error('Still over 50 MB after trimming — try a shorter clip.')
  const over60 = new Error('Still over 60 seconds after trimming — try a shorter clip.')
  const codec = new Error('Video or audio codec unavailable for trimming')
  assert.equal(trimFallbackError(over50, fallback), over50)
  assert.equal(trimFallbackError(over60, fallback), over60)
  assert.equal(trimFallbackError(codec, fallback), fallback)
  assert.equal(trimFallbackError(undefined, fallback), fallback)
})

test('mandatory-trim gate blocks takes over the output cap', () => {
  assert.equal(needsTrim(0), false)
  assert.equal(needsTrim(30), false)
  assert.equal(needsTrim(30.4), false)
  assert.equal(needsTrim(45), false)
  assert.equal(needsTrim(60), false)
  assert.equal(needsTrim(60.01), true)
  assert.equal(needsTrim(NaN), false)
})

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
