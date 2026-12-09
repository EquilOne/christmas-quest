// Unit tests for src/lib/capture.ts pure helpers (P-1504): MP4-first
// MediaRecorder mime selection and trim-window clamping. Run via
// scripts/run-tests.mjs (same esbuild + node approach as bugReports.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_CAPTURE_SECONDS,
  MAX_TRIM_SECONDS,
  MIN_TRIM_SECONDS,
  pickRecorderMime,
  clampTrim,
  needsTrim,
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
