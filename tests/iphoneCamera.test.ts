import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IPhoneCamera, isFullHd, cameraMessage } from '../src/lib/iphone-camera'

class Track {
  readyState = 'live'
  muted = false
  onended: (() => void) | null = null
  onmute: (() => void) | null = null
  onunmute: (() => void) | null = null
  constructor(
    public kind: string,
    public width = 1920,
    public height = 1080,
    public facing = 'environment'
  ) {}
  getSettings() {
    return { width: this.width, height: this.height, facingMode: this.facing }
  }
  stop() {
    this.readyState = 'ended'
  }
}

class Stream {
  constructor(public tracks: Track[]) {}
  getTracks() {
    return this.tracks
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === 'video')
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === 'audio')
  }
  addTrack(track: Track) {
    this.tracks.push(track)
  }
}

class Recorder {
  static instances: Recorder[] = []
  static isTypeSupported() {
    return true
  }
  state = 'inactive'
  mimeType = 'video/mp4'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(public stream: Stream) {
    Recorder.instances.push(this)
  }
  start() {
    this.state = 'recording'
  }
  stop() {
    this.state = 'inactive'
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['video'], { type: this.mimeType }) })
      this.onstop?.()
    })
  }
}

function setup(t: import('node:test').TestContext) {
  const originals = new Map<string, PropertyDescriptor | undefined>()
  const install = (name: string, value: unknown) => {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  }
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  })
  Recorder.instances = []
  const cameras: Track[] = []
  const microphone = new Track('audio')
  const outputVideo = new Track('video')
  const output = new Stream([outputVideo])
  const errors: string[] = []
  const results: Blob[] = []
  let request: (constraints: MediaStreamConstraints) => Promise<Stream> = async (constraints) => {
    if (constraints.audio) return new Stream([microphone])
    const facing = (constraints.video as MediaTrackConstraints)?.facingMode as { exact?: string }
    const track = new Track('video', 1920, 1080, facing?.exact)
    cameras.push(track)
    return new Stream([track])
  }
  let frame: (() => void) | undefined
  install('window', { isSecureContext: true })
  install('navigator', {
    mediaDevices: { getUserMedia: (constraints: MediaStreamConstraints) => request(constraints) },
  })
  install('MediaRecorder', Recorder)
  install('requestAnimationFrame', (callback: () => void) => {
    frame = callback
    return 1
  })
  install('cancelAnimationFrame', () => {})
  const video = {
    srcObject: null,
    videoWidth: 1920,
    videoHeight: 1080,
    readyState: 4,
    play: async () => {},
    requestVideoFrameCallback(callback: VideoFrameRequestCallback) {
      return setTimeout(
        () =>
          callback(performance.now(), {
            width: this.videoWidth,
            height: this.videoHeight,
          } as VideoFrameCallbackMetadata),
        20
      ) as unknown as number
    },
    cancelVideoFrameCallback(id: number) {
      clearTimeout(id)
    },
  }
  const canvas = {
    width: 300,
    height: 150,
    getContext: () => ({ fillStyle: '', fillRect() {}, drawImage() {} }),
    captureStream: () => output,
  }
  const camera = new IPhoneCamera(
    video as unknown as HTMLVideoElement,
    canvas as unknown as HTMLCanvasElement,
    (message) => errors.push(message),
    (blob) => results.push(blob)
  )
  return {
    camera,
    cameras,
    microphone,
    output,
    outputVideo,
    errors,
    results,
    video,
    setRequest: (next: typeof request) => (request = next),
    frame: () => frame?.(),
    install,
  }
}

test('full HD validation accepts either orientation and rejects low resolution or unknown settings', () => {
  assert.equal(isFullHd(1920, 1080), true)
  assert.equal(isFullHd(1080, 1920), true)
  assert.equal(isFullHd(1280, 720), false)
  assert.equal(isFullHd(undefined, 1080), false)
  assert.match(
    cameraMessage(new DOMException('denied', 'NotAllowedError')),
    /permission was denied/
  )
})

test('flips before and during one recorder without changing its video or microphone tracks', async (t) => {
  const h = setup(t)
  await h.camera.open()
  await h.camera.flip()
  assert.equal(h.cameras[0].readyState, 'ended')
  await h.camera.start()
  const recorder = Recorder.instances[0]
  assert.equal(Recorder.instances.length, 1)
  assert.deepEqual(recorder.stream.getTracks(), [h.outputVideo, h.microphone])
  await h.camera.flip()
  assert.equal(h.cameras[1].readyState, 'ended')
  assert.equal(h.microphone.readyState, 'live')
  assert.deepEqual(recorder.stream.getTracks(), [h.outputVideo, h.microphone])
  h.camera.stop()
  await Promise.resolve()
  assert.equal(h.results.length, 1)
  assert.equal(h.results[0].size, 5)
  assert.equal(h.cameras[2].readyState, 'ended')
  assert.equal(h.microphone.readyState, 'ended')
  assert.equal(h.outputVideo.readyState, 'ended')
  assert.deepEqual(h.errors, [])
})

test('microphone denial and failed camera flip discard the session and release tracks', async (t) => {
  const h = setup(t)
  await h.camera.open()
  h.setRequest(async () => {
    throw new DOMException('denied', 'NotAllowedError')
  })
  await h.camera.start()
  assert.match(h.errors[0], /permission was denied/)
  assert.equal(h.cameras[0].readyState, 'ended')
  assert.equal(Recorder.instances.length, 0)
})

test('flip failure while recording stops recorder and microphone without a result', async (t) => {
  const h = setup(t)
  await h.camera.open()
  await h.camera.start()
  h.setRequest(async () => {
    throw new DOMException('unavailable', 'NotFoundError')
  })
  await h.camera.flip()
  await Promise.resolve()
  assert.match(h.errors[0], /unavailable/)
  assert.equal(Recorder.instances[0].state, 'inactive')
  assert.equal(h.microphone.readyState, 'ended')
  assert.equal(h.results.length, 0)
})

test('camera flip rejects a track that reports the wrong facing mode', async (t) => {
  const h = setup(t)
  await h.camera.open()
  await h.camera.start()
  let now = 0
  h.install('performance', { now: () => (now += 200) })
  const wrong = new Track('video', 1920, 1080, 'environment')
  h.setRequest(async () => new Stream([wrong]))
  await h.camera.flip()
  assert.match(h.errors[0], /verify the selected camera/)
  assert.equal(wrong.readyState, 'ended')
  assert.equal(h.microphone.readyState, 'ended')
  assert.equal(h.results.length, 0)
})

test('cancel while camera permission is pending stops the late stream', async (t) => {
  const h = setup(t)
  const pending = Promise.withResolvers<Stream>()
  h.setRequest(() => pending.promise)
  const opening = h.camera.open()
  h.camera.cleanup()
  const track = new Track('video')
  pending.resolve(new Stream([track]))
  await assert.rejects(opening, { name: 'AbortError' })
  assert.equal(track.readyState, 'ended')
  assert.equal(h.results.length, 0)
})

test('repeated flip is ignored and cancellation releases a late camera during recording', async (t) => {
  const h = setup(t)
  await h.camera.open()
  await h.camera.start()
  const pending = Promise.withResolvers<Stream>()
  let requests = 0
  h.setRequest(() => {
    requests++
    return pending.promise
  })
  const flip = h.camera.flip()
  await h.camera.flip()
  assert.equal(requests, 1)
  h.camera.cleanup()
  const late = new Track('video')
  pending.resolve(new Stream([late]))
  await flip
  assert.equal(late.readyState, 'ended')
  assert.equal(h.microphone.readyState, 'ended')
  assert.equal(Recorder.instances[0].state, 'inactive')
  assert.equal(h.results.length, 0)
})

test('low resolution camera is rejected and stopped after frame settings settle', async (t) => {
  const h = setup(t)
  let now = 0
  h.install('performance', { now: () => (now += 1000) })
  const low = new Track('video', 1280, 720)
  h.video.videoWidth = 1280
  h.video.videoHeight = 720
  h.setRequest(async () => new Stream([low]))
  await assert.rejects(h.camera.open(), /verified 1080p/)
  assert.equal(low.readyState, 'ended')
  assert.equal(Recorder.instances.length, 0)
})

test('low resolution frames are rejected even when the track reports full HD', async (t) => {
  const h = setup(t)
  let now = 0
  let frames = 0
  h.install('performance', { now: () => (now += 200) })
  h.video.requestVideoFrameCallback = (callback) =>
    setTimeout(() => {
      frames++
      callback(performance.now(), { width: 1280, height: 720 } as VideoFrameCallbackMetadata)
    }, 10) as unknown as number
  await assert.rejects(h.camera.open(), /verified 1080p/)
  assert.ok(frames >= 2)
  assert.equal(h.cameras[0].readyState, 'ended')
  assert.equal(Recorder.instances.length, 0)
})

test('an ended microphone discards an active recording', async (t) => {
  const h = setup(t)
  await h.camera.open()
  await h.camera.start()
  h.microphone.onended?.()
  await Promise.resolve()
  assert.match(h.errors[0], /Microphone was interrupted/)
  assert.equal(Recorder.instances[0].state, 'inactive')
  assert.equal(h.results.length, 0)
})

test('unexpected recorder stop discards the session', async (t) => {
  const h = setup(t)
  await h.camera.open()
  await h.camera.start()
  Recorder.instances[0].stop()
  await Promise.resolve()
  assert.match(h.errors[0], /stopped unexpectedly/)
  assert.equal(h.microphone.readyState, 'ended')
  assert.equal(h.results.length, 0)
})

test('elapsed 60 second boundary stops the recorder', async (t) => {
  const h = setup(t)
  await h.camera.open()
  await h.camera.start()
  const now = performance.now()
  h.install('performance', { now: () => now + 60_000 })
  h.frame()
  await Promise.resolve()
  assert.equal(Recorder.instances[0].state, 'inactive')
  assert.equal(h.results.length, 1)
})
