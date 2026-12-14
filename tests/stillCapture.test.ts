// Unit tests for the in-app still camera (GH #54): a video-only
// getUserMedia request with the task's facing hint, its own support check
// independent of MediaRecorder, and stream cleanup on cancel or a late
// permission grant. Run via scripts/run-tests.mjs.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { captureStill, stillCaptureSupported } from '../src/lib/capture'

function track() {
  let stopped = 0
  return {
    stop: () => stopped++,
    get stopped() {
      return stopped
    },
  }
}

function stream(...tracks: ReturnType<typeof track>[]) {
  return { getTracks: () => tracks } as unknown as MediaStream
}

function install(
  t: TestContext,
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>
) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const requested: MediaStreamConstraints[] = []
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: (constraints: MediaStreamConstraints) => {
          requested.push(constraints)
          return getUserMedia(constraints)
        },
      },
    },
  })
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor)
    else Reflect.deleteProperty(globalThis, 'navigator')
  })
  return requested
}

test('still capture asks for video only with the requested facing hint', async (t) => {
  const tracks = [track()]
  const requested = install(t, async () => stream(...tracks))
  const controller = new AbortController()
  const { snapshot } = await captureStill('user', controller.signal)
  const other = new AbortController()
  await captureStill('environment', other.signal)
  assert.deepEqual(
    requested.map(({ audio, video }) => ({
      audio,
      facingMode: (video as MediaTrackConstraints).facingMode,
    })),
    [
      { audio: false, facingMode: { ideal: 'user' } },
      { audio: false, facingMode: { ideal: 'environment' } },
    ]
  )
  controller.abort()
  assert.equal(tracks[0].stopped, 1, 'abort stops every stream track')
  await assert.rejects(snapshot({} as HTMLVideoElement), { name: 'AbortError' })
  other.abort()
  assert.equal(tracks[0].stopped, 2)
})

test('canceling while the permission prompt is open stops the late stream', async (t) => {
  const tracks = [track(), track()]
  const permission = Promise.withResolvers<MediaStream>()
  install(t, () => permission.promise)
  const controller = new AbortController()
  const opening = captureStill('environment', controller.signal)
  controller.abort()
  permission.resolve(stream(...tracks))
  await assert.rejects(opening, { name: 'AbortError' })
  assert.deepEqual(
    tracks.map((t) => t.stopped),
    [1, 1]
  )
})

test('support is getUserMedia only, independent of MediaRecorder', (t) => {
  install(t, async () => stream())
  assert.equal(stillCaptureSupported(), true)
  Object.defineProperty(globalThis.navigator, 'mediaDevices', {
    configurable: true,
    value: undefined,
  })
  assert.equal(stillCaptureSupported(), false)
})
