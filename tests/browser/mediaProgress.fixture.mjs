// Fixture probes for tests/browser/mediaProgress.browser.mjs.
import { mount, tick, unmount } from 'svelte'
import TaskDetail from '../../src/screens/TaskDetail.svelte'
import VideoTrim from '../../src/screens/VideoTrim.svelte'
import { videoDurationSeconds } from '../../src/lib/media'
import { trimFilmstrip, trimVideo } from '../../src/lib/capture'
import { IPhoneCamera } from '../../src/lib/iphone-camera'
import { verifyRecordedBlob, verifyTrimmedBlob } from '../../src/lib/trim-media'
import { padWebM, trimFixture, understateWebMDuration } from './fixtures/trim-video.mjs'
// The stub media module registers its controls on the page global (the
// harness resolves it virtually, so it has no importable path).
const { calls, setScenario } = globalThis.__fixtureMedia

const target = () => document.querySelector('#fixture')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(read, label) {
  for (let i = 0; i < 300; i++) {
    const value = read()
    if (value) return value
    await sleep(10)
  }
  throw new Error(`timed out waiting for ${label}: ${target().textContent}`)
}

const button = (text) =>
  [...target().querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text))

function fakeSupabase() {
  const chain = () => {
    const query = {
      select: () => query,
      eq: () => query,
      or: () => query,
      order: () => query,
      range: async () => ({ data: [], error: null }),
      maybeSingle: async () => ({ data: null, error: null }),
    }
    return query
  }
  return {
    from: chain,
    rpc: async () => ({ data: null, error: null }),
    channel: () => {
      const channel = { on: () => channel, subscribe: () => channel }
      return channel
    },
    removeChannel: async () => {},
  }
}

const task = {
  id: 'task',
  title: 'Fixture task',
  description: '',
  category: 'sightings',
  difficulty: 'easy',
  points: 10,
  votable: false,
  first_team: false,
  is_return: false,
}

function mountDetail(busyLog = [], isReturn = false) {
  return mount(TaskDetail, {
    target: target(),
    props: {
      supabase: fakeSupabase(),
      team: { id: 'team', color: '#a61b1b', name: 'Red Team', join_code: 'RED' },
      task: { ...task, is_return: isReturn },
      personId: 'player',
      onclose: () => {},
      onreport: () => {},
      onbusy: (active, trimming) => busyLog.push({ active, trimming }),
    },
  })
}

function pick(input, file) {
  const transfer = new DataTransfer()
  transfer.items.add(file)
  input.files = transfer.files
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function videoFile(name = 'clip.mp4') {
  return new File([new Uint8Array(1000)], name, { type: 'video/mp4' })
}

async function photoFile() {
  const canvas = document.createElement('canvas')
  const blob = await new Promise((resolve) => canvas.toBlob(resolve))
  return new File([blob], 'photo.png', { type: 'image/png' })
}

function inputs() {
  return {
    photo: target().querySelector('input[accept="image/*"]'),
    video: target().querySelector('input[accept="video/*"]'),
  }
}

function uploadState() {
  const slot = target().querySelector('.upload-slot')
  const progress = slot?.querySelector('progress')
  const cancel = target().querySelector('.btn-danger')
  const submit = target().querySelector('.btn-primary')
  return {
    slotHeight: slot?.getBoundingClientRect().height ?? null,
    cancelTop: cancel ? cancel.getBoundingClientRect().top + scrollY : null,
    stage: slot?.querySelector('[role=status]')?.textContent ?? null,
    barVisible: !!progress,
    indeterminate: progress ? !progress.hasAttribute('value') : null,
    value: progress?.value ?? null,
    percent: slot?.querySelector('.upload-progress span')?.textContent ?? null,
    cancelLabel: cancel?.textContent.trim() ?? null,
    cancelDisabled: cancel?.disabled ?? null,
    submitLabel: submit?.textContent.trim() ?? null,
  }
}

export async function probeVideoProgress() {
  const states = []
  setScenario(async (call) => {
    call.options.onTransferStart?.()
    for (const percent of [0, 25, 60, 100]) {
      call.options.onProgress?.((percent / 100) * 1000, 1000)
      await tick()
      states.push(uploadState())
    }
  })
  const busyLog = []
  const component = mountDetail(busyLog)
  try {
    await waitFor(() => inputs().video, 'video input')
    const source = await trimFixture()
    const file = new File([source], 'trim-fixture.webm', { type: source.type })
    pick(inputs().video, file)
    await waitFor(() => button('Submit') && !button('Submit').disabled, 'prepared video')
    const idle = uploadState()
    button('Submit').click()
    await waitFor(() => target().textContent.includes('Submitted!'), 'completed upload')
    const seen = states.map(({ value, percent }) => ({ value, percent }))
    return {
      idle,
      seen,
      during: states.at(-1),
      states,
      busyLog,
      done: calls.at(-1).evidence.kind === 'video' && calls.at(-1).evidence.file === file,
    }
  } finally {
    await unmount(component)
  }
}

export async function probePhotoIndeterminate() {
  const release = Promise.withResolvers()
  setScenario(async (call) => {
    call.options.onTransferStart?.()
    await release.promise
  })
  const component = mountDetail()
  try {
    await waitFor(() => inputs().photo, 'photo input')
    pick(inputs().photo, await photoFile())
    await waitFor(() => button('Submit') && !button('Submit').disabled, 'prepared photo')
    const idle = uploadState()
    button('Submit').click()
    await waitFor(() => uploadState().barVisible, 'photo bar')
    const during = uploadState()
    release.resolve()
    await waitFor(() => target().textContent.includes('Submitted!'), 'photo submitted')
    const { kind, file } = calls.at(-1).evidence
    return { idle, during, submittedJpeg: kind === 'image' && file.type === 'image/jpeg' }
  } finally {
    release.resolve()
    await unmount(component)
  }
}

export async function probeCancel() {
  setScenario(async (call) => {
    call.options.onTransferStart?.()
    call.options.onProgress?.(100, 1000)
    await new Promise((_, reject) => {
      call.options.signal.addEventListener('abort', () => reject(call.options.signal.reason), {
        once: true,
      })
    })
  })
  const busyLog = []
  const component = mountDetail(busyLog)
  try {
    await waitFor(() => inputs().video, 'video input')
    pick(inputs().video, videoFile())
    await waitFor(() => button('Submit') && !button('Submit').disabled, 'prepared video')
    button('Submit').click()
    await waitFor(() => uploadState().value === 10 && !uploadState().indeterminate, 'progress')
    const during = uploadState()
    button('Pause upload').click()
    await waitFor(() => button('Resume video upload'), 'resume button')
    const paused = {
      during,
      after: uploadState(),
      aborted: calls.at(-1).aborted(),
      busyLog: busyLog.at(-1),
      error: target().querySelector('.error-box')?.textContent ?? null,
    }
    const canceled = calls.at(-1)
    const retry = Promise.withResolvers()
    setScenario(async (call) => {
      call.options.onTransferStart?.()
      call.options.onProgress?.(400, 1000)
      canceled.options.onProgress?.(950, 1000)
      await retry.promise
      throw new Error('Fake network failure')
    })
    button('Resume video upload').click()
    let resumed
    try {
      await waitFor(() => uploadState().barVisible, 'resumed progress')
      resumed = uploadState()
    } finally {
      retry.resolve()
    }
    const failedError = await waitFor(
      () => target().querySelector('.error-box')?.textContent,
      'retry error'
    )
    const failed = uploadState()
    button('Record again').click()
    await waitFor(() => inputs().video, 'reset file input')
    return {
      ...paused,
      resumed,
      failed,
      failedError,
      reset: !target().querySelector('.upload-slot'),
    }
  } finally {
    await unmount(component)
  }
}

export async function probeUnmount() {
  setScenario(async (call) => {
    call.options.onTransferStart?.()
    call.options.onProgress?.(1000, 1000)
    await new Promise((_, reject) => {
      call.options.signal.addEventListener('abort', () => reject(call.options.signal.reason), {
        once: true,
      })
    })
  })
  const component = mountDetail()
  try {
    await waitFor(() => inputs().video, 'video input')
    pick(inputs().video, videoFile())
    await waitFor(() => button('Submit') && !button('Submit').disabled, 'prepared video')
    button('Submit').click()
    await waitFor(() => uploadState().value === 100, 'progress before unmount')
  } finally {
    await unmount(component)
  }
  return { aborted: calls.at(-1).aborted() }
}

export async function probeDetailPickers() {
  const original = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
  const results = []
  try {
    for (const [agent, isReturn, photoLabel, videoLabel] of [
      ['Mozilla/5.0 (Android 15; Mobile) Chrome/134.0', false, 'Take a photo', 'Record video'],
      [
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile Safari/605',
        true,
        'Take a selfie',
        'Record video',
      ],
      ['Mozilla/5.0 (X11; Linux x86_64) Firefox/136.0', false, 'Upload photo', 'Upload video'],
    ]) {
      Object.defineProperty(navigator, 'userAgent', { configurable: true, value: agent })
      const detail = mountDetail([], isReturn)
      try {
        const photoAction = await waitFor(() => button(photoLabel), photoLabel)
        const videoAction = button(videoLabel)
        const { photo, video } = inputs()
        const clicks = []
        for (const input of [photo, video].filter(Boolean)) {
          input.addEventListener('click', (event) => {
            event.preventDefault()
            clicks.push(input.accept)
          })
        }
        photoAction.click()
        ;(video ?? photo).dispatchEvent(new Event('cancel', { bubbles: true }))
        await tick()
        const recovered =
          target().textContent.includes('No evidence captured') && !videoAction.disabled
        const captures = [photo, video]
          .filter(Boolean)
          .map((input) => input.getAttribute('capture'))
        const inputCount = target().querySelectorAll('input[type=file]').length
        const actions = [...target().querySelectorAll('.detail .card button')].map((b) =>
          b.textContent.trim()
        )
        videoAction.click()
        await tick()
        let iphoneError = false
        let iphoneNoPicker = false
        let noPromptUntilOpen = false
        if (!video) {
          noPromptUntilOpen = window.inAppCameraRequests === 0
          ;(await waitFor(() => button('Open camera'), 'open camera')).click()
          await waitFor(() => button('Close and try again'), 'camera error')
          iphoneError = !!target().querySelector('[role=alert]')
          iphoneNoPicker = !target().querySelector('input[type=file]')
          button('Close and try again').click()
          await tick()
        }
        results.push({
          captures,
          inputs: inputCount,
          actions,
          clicks,
          recovered:
            recovered && (!video || !target().textContent.includes('No evidence captured')),
          iphoneError,
          iphoneNoPicker,
          noPromptUntilOpen,
          desktopHint: target().textContent.includes('Desktop uses a file picker'),
        })
      } finally {
        await unmount(detail)
      }
    }
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Android 15; Mobile) Firefox/136.0',
    })
    const firefox = mountDetail()
    try {
      await waitFor(() => target().textContent.includes('Firefox on Android'), 'Firefox recovery')
      return {
        results,
        inAppRequests: window.inAppCameraRequests,
        firefoxRecovery:
          !target().querySelector('input[type=file]') &&
          !!button('← Back to tasks') &&
          target().textContent.includes('Chrome and rejoin with the same name'),
      }
    } finally {
      await unmount(firefox)
    }
  } finally {
    if (original) Object.defineProperty(navigator, 'userAgent', original)
    else delete navigator.userAgent
  }
}

export async function probeVideoLimits() {
  const detail = mountDetail()
  try {
    const exact = await trimFixture({ frames: 600 })
    const exactFile = new File([padWebM(exact, 50 * 1024 * 1024)], 'trim-fixture.webm', {
      type: exact.type,
    })
    pick(await waitFor(() => inputs().video, 'video input'), exactFile)
    await waitFor(() => button('Submit') && !button('Submit').disabled, '60 second video')
    const acceptedUntrimmed = !button('Preview trimmed clip')
    setScenario(async () => {})
    button('Submit').click()
    await waitFor(() => button('Add another photo/video'), '60 second video submitted')
    const uploadedOriginal = calls.at(-1).evidence.file === exactFile
    button('Add another photo/video').click()
    const long = await trimFixture({ frames: 650 })
    pick(
      await waitFor(() => inputs().video, 'video input'),
      new File([long], 'trim-fixture.webm', { type: long.type })
    )
    const preview = await waitFor(() => button('Preview trimmed clip'), 'required trim')
    const discard = button('Discard clip')
    const firstError = target().querySelector('.error-box')?.textContent
    const rawBlocked = !button('Submit') && !!target().querySelector('.thumb-end')
    const gap = discard.getBoundingClientRect().top - preview.getBoundingClientRect().bottom
    const inViewport = [preview, discard].every((b) => {
      const { left, right } = b.getBoundingClientRect()
      return left >= 0 && right <= innerWidth
    })
    preview.click()
    const use = await waitFor(() => {
      const action = button('Use trimmed clip')
      return action && !action.disabled && action
    }, 'usable trimmed clip')
    use.click()
    await waitFor(() => button('Submit'), 'trimmed submission')
    setScenario(async () => {})
    button('Submit').click()
    await waitFor(() => button('Add another photo/video'), 'trimmed clip submitted')
    const trimmedDuration = await videoDurationSeconds(calls.at(-1).evidence.file)
    button('Add another photo/video').click()

    const large = new File([new Uint8Array(50 * 1024 * 1024 + 1)], 'large.mp4')
    pick(await waitFor(() => inputs().video, 'video retry'), large)
    await waitFor(() => button('Discard clip'), 'oversized clip rejected')
    const sizeBlocked = target().textContent.includes('over 50 MB') && !button('Submit')
    button('Discard clip').click()
    await waitFor(() => inputs().video, 'video input after discard')
    const spoofed = await understateWebMDuration(await trimFixture({ frames: 601, tail: 0.01 }))
    pick(inputs().video, new File([spoofed], 'trim-fixture.webm', { type: spoofed.type }))
    await waitFor(() => button('Discard clip'), 'underdeclared duration rejected')
    const underdeclaredBlocked =
      !button('Submit') && target().textContent.includes('trim it to 60s')
    button('Discard clip').click()
    await waitFor(() => inputs().video, 'video input after underdeclared clip')
    pick(inputs().video, new File([new Uint8Array(128)], 'broken.mov', { type: 'video/quicktime' }))
    await waitFor(
      () => target().textContent.includes("Couldn't verify that video's format or duration"),
      'unsupported video error'
    )
    const unsupportedBlocked = !button('Submit') && !button('Record video').disabled
    return {
      firstError,
      acceptedUntrimmed,
      uploadedOriginal,
      rawBlocked,
      trimmedDuration,
      sizeBlocked,
      underdeclaredBlocked,
      unsupportedBlocked,
      recovered: !button('Record video').disabled,
      gap,
      inViewport,
    }
  } finally {
    await unmount(detail)
  }
}

export async function probeIPhoneRecorder() {
  const source = await trimFixture({ frames: 100, edge: true, audio: true })
  const oversizedBlob = padWebM(source, 50 * 1024 * 1024 + 1)
  const saved = []
  const set = (object, key, value) => {
    saved.push([object, key, Object.getOwnPropertyDescriptor(object, key)])
    Object.defineProperty(object, key, { configurable: true, writable: true, value })
  }
  const tracks = []
  const recorders = []
  let inStartClick = false
  let startInsideClick = false
  const requests = []
  const track = (kind, facing = 'environment') => {
    const value = {
      kind,
      readyState: 'live',
      muted: false,
      getSettings: () => ({ width: 1920, height: 1080, facingMode: facing }),
      stop() {
        this.readyState = 'ended'
      },
    }
    tracks.push(value)
    return value
  }
  const stream = (items) => ({
    tracks: items,
    getTracks() {
      return this.tracks
    },
    getVideoTracks() {
      return this.tracks.filter((item) => item.kind === 'video')
    },
    getAudioTracks() {
      return this.tracks.filter((item) => item.kind === 'audio')
    },
    addTrack(item) {
      this.tracks.push(item)
    },
  })
  class FakeRecorder {
    static isTypeSupported() {
      return true
    }
    constructor(output) {
      this.output = output
      this.mimeType = 'video/webm'
      this.state = 'inactive'
      recorders.push(this)
    }
    start() {
      startInsideClick = inStartClick
      this.state = 'recording'
    }
    stop() {
      this.state = 'inactive'
      queueMicrotask(() => {
        this.ondataavailable?.({ data: oversizedBlob })
        this.onstop?.()
      })
    }
  }
  set(navigator, 'userAgent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile Safari/605')
  set(navigator, 'mediaDevices', {
    getUserMedia: async (constraints) => {
      requests.push(constraints.audio ? 'audio' : 'video')
      return stream([
        track(constraints.audio ? 'audio' : 'video', constraints.video?.facingMode?.exact),
      ])
    },
  })
  set(globalThis, 'MediaRecorder', FakeRecorder)
  set(HTMLMediaElement.prototype, 'play', async () => {})
  set(HTMLMediaElement.prototype, 'srcObject', null)
  set(HTMLMediaElement.prototype, 'readyState', 4)
  set(HTMLVideoElement.prototype, 'videoWidth', 1920)
  set(HTMLVideoElement.prototype, 'videoHeight', 1080)
  set(HTMLVideoElement.prototype, 'requestVideoFrameCallback', (callback) =>
    setTimeout(() => callback(performance.now(), { width: 1920, height: 1080 }), 20)
  )
  set(HTMLVideoElement.prototype, 'cancelVideoFrameCallback', (id) => clearTimeout(id))
  set(HTMLCanvasElement.prototype, 'getContext', () => ({ fillRect() {}, drawImage() {} }))
  set(HTMLCanvasElement.prototype, 'captureStream', () => stream([track('video')]))
  const detail = mountDetail()
  try {
    ;(await waitFor(() => button('Record video'), 'record action')).click()
    ;(await waitFor(() => button('Open camera'), 'open camera')).click()
    ;(await waitFor(() => button('Flip camera'), 'camera ready')).click()
    await tick()
    const noEarlyMicrophone = !requests.includes('audio')
    ;(await waitFor(() => button('Enable microphone'), 'flipped camera ready')).click()
    await tick()
    const startAction = await waitFor(() => button('Start recording'), 'flipped camera ready')
    startAction.addEventListener(
      'click',
      () => {
        inStartClick = true
        queueMicrotask(() => (inStartClick = false))
      },
      { capture: true, once: true }
    )
    startAction.click()
    await tick()
    await waitFor(() => button('Stop recording'), 'recording')
    const recorder = recorders[0]
    const original = [...recorder.output.getTracks()]
    button('Flip camera').click()
    await tick()
    await waitFor(() => button('Stop recording'), 'recording after flip')
    const stable =
      recorders.length === 1 &&
      recorder.output.getTracks().every((item, index) => item === original[index]) &&
      original.some((item) => item.kind === 'audio' && item.readyState === 'live')
    button('Stop recording').click()
    await waitFor(() => button('Discard clip'), 'oversized recording trim')
    const oversizedBlocked =
      target().textContent.includes('over 50 MB') &&
      !target().querySelector('input[accept="video/*"]') &&
      !button('Submit')
    const cleaned = tracks.every((item) => item.readyState === 'ended')
    target()
      .querySelector('.thumb-start')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    await tick()
    button('Preview trimmed clip').click()
    const use = await waitFor(() => {
      const item = button('Use trimmed clip')
      return item && !item.disabled && item
    }, 'encoded oversized recording')
    use.click()
    await waitFor(() => button('Submit'), 'trimmed recording ready')
    const oversized = oversizedBlocked && !!button('Submit')
    return { stable, oversized, cleaned, startInsideClick, noEarlyMicrophone }
  } finally {
    await unmount(detail)
    for (const [object, key, descriptor] of saved.reverse()) {
      if (descriptor) Object.defineProperty(object, key, descriptor)
      else delete object[key]
    }
  }
}

let trimEditor

export async function openTrimEditor({
  long = false,
  hold = false,
  requireAudio = false,
  dropAudio = false,
} = {}) {
  const source = await trimFixture({ frames: long ? 610 : 60, audio: !long })
  const state = { delivered: [], attempts: [] }
  globalThis.__trimCase = state
  if (hold) {
    state.encode = (blob, start, end, options) => {
      const gate = Promise.withResolvers()
      state.attempts.push({ gate, options })
      options.onProgress(0.25)
      return gate.promise
    }
  }
  if (dropAudio) {
    state.encode = async (blob) => ({ blob, hasAudio: false, sourceHasAudio: true })
  }
  trimEditor = mount(VideoTrim, {
    target: target(),
    props: {
      blob: source,
      duration: await videoDurationSeconds(source),
      requireAudio,
      ondone: (blob) => state.delivered.push(blob),
      onclose: () => {},
    },
  })
  await tick()
}

export async function closeTrimEditor() {
  if (trimEditor) await unmount(trimEditor)
  trimEditor = undefined
  delete globalThis.__trimCase
}

export function trimEvents() {
  const { delivered, attempts } = globalThis.__trimCase
  return {
    delivered: delivered.length,
    aborted: attempts.map(({ options }) => options.signal.aborted),
  }
}

export async function resolveTrimAttempt(index, { frames = 10 } = {}) {
  const { gate, options } = globalThis.__trimCase.attempts[index]
  // Deliberately simulate a late progress notification and a successful stale
  // completion, even though the component has already aborted that request.
  options.onProgress(0.9)
  gate.resolve({
    blob: await trimFixture({ frames }),
    hasAudio: false,
    sourceHasAudio: false,
  })
  await tick()
}

export async function trimHash(blob = globalThis.__trimCase.delivered[0]) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())))
}

async function withoutCodecs(run, recorder) {
  const globals = ['VideoEncoder', 'VideoDecoder', 'AudioEncoder', 'AudioDecoder', 'MediaRecorder']
  const descriptors = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key))
  for (const key of globals) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: key === 'MediaRecorder' ? recorder : undefined,
    })
  }
  try {
    return await run()
  } finally {
    globals.forEach((key, i) => {
      if (descriptors[i]) Object.defineProperty(globalThis, key, descriptors[i])
      else delete globalThis[key]
    })
  }
}

async function playbackMetadata(blob) {
  const video = document.createElement('video')
  const url = URL.createObjectURL(blob)
  try {
    const loaded = new Promise((resolve, reject) => {
      video.onloadeddata = resolve
      video.onerror = () => reject(new Error(video.error.message))
    })
    video.src = url
    await loaded
    return { width: video.videoWidth, height: video.videoHeight, duration: video.duration }
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

async function decodedAudioLevels(blob) {
  const context = new AudioContext()
  try {
    const buffer = await context.decodeAudioData(await blob.arrayBuffer())
    const data = buffer.getChannelData(0)
    const rms = (from, to) => {
      let sum = 0
      const start = Math.floor(data.length * from)
      const end = Math.floor(data.length * to)
      for (let i = start; i < end; i++) sum += data[i] * data[i]
      return Math.sqrt(sum / (end - start))
    }
    return [rms(0.1, 0.4), rms(0.6, 0.9)]
  } finally {
    await context.close()
  }
}

async function syntheticToneVideo() {
  const context = new AudioContext()
  const oscillator = context.createOscillator()
  const gain = context.createGain()
  const audio = context.createMediaStreamDestination()
  gain.gain.value = 0.25
  oscillator.frequency.value = 440
  oscillator.connect(gain).connect(audio)
  const canvas = document.createElement('canvas')
  canvas.width = 2400
  canvas.height = 72
  const ctx = canvas.getContext('2d')
  const stream = canvas.captureStream(15)
  stream.addTrack(audio.stream.getAudioTracks()[0])
  const chunks = []
  const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus' })
  const stopped = new Promise((resolve, reject) => {
    recorder.ondataavailable = (event) => chunks.push(event.data)
    recorder.onerror = reject
    recorder.onstop = resolve
  })
  let n = 0
  const paint = () => {
    ctx.fillStyle = n++ % 2 ? 'red' : 'blue'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  let timer
  try {
    await context.resume()
    paint()
    timer = setInterval(paint, 70)
    oscillator.start()
    recorder.start()
    await sleep(1800)
    recorder.stop()
    await stopped
    return new Blob(chunks, { type: recorder.mimeType })
  } finally {
    clearInterval(timer)
    if (recorder.state !== 'inactive') recorder.stop()
    oscillator.stop()
    stream.getTracks().forEach((track) => track.stop())
    await context.close()
  }
}

export async function probeAudibleTrimFallback() {
  const source = await syntheticToneVideo()
  const proto = HTMLMediaElement.prototype
  const descriptors = ['captureStream', 'mozCaptureStream'].map((key) =>
    Object.getOwnPropertyDescriptor(proto, key)
  )
  for (const key of ['captureStream', 'mozCaptureStream']) {
    Object.defineProperty(proto, key, { configurable: true, value: undefined })
  }
  try {
    const recorder = MediaRecorder
    const result = await withoutCodecs(() => trimVideo(source, 0.2, 1.2), recorder)
    return {
      source: await decodedAudioLevels(source),
      output: await decodedAudioLevels(result.blob),
    }
  } finally {
    for (const [index, key] of ['captureStream', 'mozCaptureStream'].entries()) {
      if (descriptors[index]) Object.defineProperty(proto, key, descriptors[index])
      else delete proto[key]
    }
  }
}

export async function probeTrimSizeErrorWithoutRecorder() {
  const source = await trimFixture({ frames: 10, packetBytes: 50 * 1024 * 1024 + 1024 })
  return withoutCodecs(async () => {
    const failure = (options) =>
      trimVideo(source, 0, 1, options).then(
        () => null,
        (error) => error.message
      )
    return [await failure({}), await failure({ requireAudio: true })]
  })
}

export async function probeSyntheticCameraSwitch() {
  const original = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
  const context = new AudioContext()
  const oscillator = context.createOscillator()
  const gain = context.createGain()
  const audio = context.createMediaStreamDestination()
  gain.gain.value = 0.25
  oscillator.frequency.value = 440
  oscillator.connect(gain).connect(audio)
  const sources = {}
  for (const facing of ['user', 'environment']) {
    const canvas = document.createElement('canvas')
    canvas.width = 1920
    canvas.height = 1080
    sources[facing] = canvas
  }
  let count = 0
  const paint = () => {
    count++
    for (const [facing, canvas] of Object.entries(sources)) {
      const ctx = canvas.getContext('2d')
      const bright = count % 2 ? 240 : 200
      ctx.fillStyle = facing === 'user' ? `rgb(10,10,${bright})` : `rgb(${bright},10,10)`
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
  }
  const input = document.createElement('video')
  input.muted = true
  input.playsInline = true
  input.autoplay = true
  input.style.width = '64px'
  const output = document.createElement('canvas')
  target().append(input, output)
  let resolveResult
  let rejectResult
  const result = new Promise((resolve, reject) => {
    resolveResult = resolve
    rejectResult = reject
  })
  result.catch(() => {})
  const camera = new IPhoneCamera(
    input,
    output,
    (message) => rejectResult(new Error(message)),
    resolveResult
  )
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: async (constraints) => {
        if (constraints.audio) return audio.stream
        const facing = constraints.video.facingMode.exact
        const stream = sources[facing].captureStream(15)
        const track = stream.getVideoTracks()[0]
        Object.defineProperty(track, 'getSettings', {
          value: () => ({ width: 1920, height: 1080, facingMode: facing }),
        })
        return stream
      },
    },
  })
  paint()
  const timer = setInterval(paint, 70)
  let url
  const playback = document.createElement('video')
  try {
    await context.resume()
    oscillator.start()
    await camera.open()
    await camera.prepare()
    if (!camera.start()) throw new Error('Synthetic recorder did not start')
    await sleep(800)
    await camera.flip()
    await sleep(800)
    camera.stop()
    const blob = await result
    const details = await verifyRecordedBlob(blob)
    const levels = await decodedAudioLevels(blob)
    url = URL.createObjectURL(blob)
    playback.muted = true
    playback.src = url
    await new Promise((resolve, reject) => {
      playback.onloadeddata = resolve
      playback.onerror = () => reject(new Error('Synthetic recording did not play'))
    })
    const frame = async (time) => {
      await new Promise((resolve, reject) => {
        playback.onseeked = resolve
        playback.onerror = () => reject(new Error('Synthetic recording did not seek'))
        playback.currentTime = time
      })
      const sample = document.createElement('canvas')
      sample.width = sample.height = 1
      const ctx = sample.getContext('2d')
      ctx.drawImage(playback, 0, 0, 1, 1)
      return [...ctx.getImageData(0, 0, 1, 1).data]
    }
    return {
      before: await frame(0.25),
      after: await frame(details.duration - 0.25),
      levels,
      duration: details.duration,
    }
  } finally {
    clearInterval(timer)
    camera.cleanup()
    oscillator.stop()
    audio.stream.getTracks().forEach((track) => track.stop())
    await context.close()
    playback.removeAttribute('src')
    playback.load()
    if (url) URL.revokeObjectURL(url)
    input.remove()
    output.remove()
    if (original) Object.defineProperty(navigator, 'mediaDevices', original)
    else delete navigator.mediaDevices
  }
}

export async function probeCopyWithoutCodecs() {
  const [file, long] = await Promise.all([
    trimFixture({ audio: true }),
    trimFixture({ frames: 610 }),
  ])
  return withoutCodecs(async () => {
    const result = await trimVideo(file, 2, 4)
    const frames = await trimFilmstrip(file, [1, 3, 5], new AbortController().signal)
    const capped = await trimVideo(long, 0, 61)
    const edge = await trimVideo(await trimFixture({ edge: true, frames: 20 }), 0, 1)
    const controller = new AbortController()
    const reason = new DOMException('Stop packet copy', 'AbortError')
    let progressAfterAbort = 0
    let aborted
    // Abort on the first reported progress, with a timed fallback so a trim
    // that finishes before reporting progress still deterministically ends
    // cancelled rather than resolved.
    const fallback = setTimeout(() => controller.abort(reason), 100)
    try {
      aborted = await trimVideo(long, 0, 30, {
        signal: controller.signal,
        onProgress(progress) {
          if (controller.signal.aborted) progressAfterAbort++
          else if (progress > 0) controller.abort(reason)
        },
      }).then(
        () => false,
        (error) => error === reason
      )
    } finally {
      clearTimeout(fallback)
    }
    return {
      playback: await playbackMetadata(result.blob),
      audio: [result.sourceHasAudio, result.hasAudio],
      frames: frames.length,
      distinctFrames: new Set(frames).size,
      capped: (await playbackMetadata(capped.blob)).duration,
      edge: await playbackMetadata(edge.blob),
      aborted,
      progressAfterAbort,
    }
  })
}

export async function probeRecorderWithoutCodecs() {
  const source = await trimFixture({ wide: true, audio: true, frames: 30 })
  const instances = []
  class TrackingRecorder extends MediaRecorder {
    constructor(stream, options) {
      super(stream, options)
      instances.push(this)
    }
  }
  return withoutCodecs(async () => {
    const completed = await trimVideo(source, 0, 1.2)
    const requiredAudioError = await trimVideo(source, 0, 1.2, { requireAudio: true }).then(
      () => null,
      (error) => error.message
    )
    const controller = new AbortController()
    const reason = new DOMException('Stop encoding', 'AbortError')
    let sawProgress = false
    let progressAfterAbort = 0
    const aborted = await trimVideo(source, 0, 2, {
      signal: controller.signal,
      onProgress(progress) {
        if (controller.signal.aborted) progressAfterAbort++
        else if (progress > 0) {
          sawProgress = true
          controller.abort(reason)
        }
      },
    }).then(
      () => false,
      (error) => error === reason
    )
    // Let any already queued animation work run before checking for late progress.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return {
      playback: await playbackMetadata(completed.blob),
      hasAudio: completed.hasAudio,
      sourceHasAudio: completed.sourceHasAudio,
      requiredAudioError,
      aborted,
      sawProgress,
      progressAfterAbort,
      recorders: instances.length,
      cleaned: instances.every(
        (recorder) =>
          recorder.state === 'inactive' &&
          recorder.stream.getTracks().every((track) => track.readyState === 'ended')
      ),
    }
  }, TrackingRecorder)
}

export async function probeRecorderSilentSource() {
  const source = await trimFixture({ wide: true, frames: 12 })
  class TrackingRecorder extends MediaRecorder {}
  return withoutCodecs(async () => {
    const result = await trimVideo(source, 0, 1)
    return { hasAudio: result.hasAudio, sourceHasAudio: result.sourceHasAudio }
  }, TrackingRecorder)
}

export async function probeTrimOutputLimits() {
  const [exact, overDuration, wide] = await Promise.all([
    trimFixture({ frames: 600 }),
    trimFixture({ frames: 601, tail: 0.01 }),
    trimFixture({ wide: true, frames: 20 }),
  ])
  const limit = 50 * 1024 * 1024
  const overSize = padWebM(exact, limit + 1)
  const failure = (run) =>
    Promise.resolve()
      .then(run)
      .then(
        () => null,
        (error) => error.message
      )
  const atLimits = await verifyTrimmedBlob(padWebM(exact, limit))
  const durationError = await failure(() => verifyTrimmedBlob(overDuration))
  const sizeError = await failure(() => verifyTrimmedBlob(overSize))
  const underdeclared = await understateWebMDuration(overDuration)
  const underdeclaredError = await failure(() => verifyTrimmedBlob(underdeclared))

  let data
  let recorderStarts = 0
  class OutputRecorder {
    static isTypeSupported = MediaRecorder.isTypeSupported.bind(MediaRecorder)
    state = 'inactive'
    mimeType = 'video/webm'
    start() {
      this.state = 'recording'
      recorderStarts++
    }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data })
      this.onstop?.()
    }
  }
  return withoutCodecs(async () => {
    data = underdeclared
    const fallbackDurationError = await failure(() => trimVideo(wide, 0, 0.5))
    data = overSize
    const fallbackSizeError = await failure(() => trimVideo(wide, 0, 0.5))
    return {
      atLimits,
      durationError,
      underdeclaredError,
      sizeError,
      fallbackDurationError,
      fallbackSizeError,
      recorderStarts,
    }
  }, OutputRecorder)
}

export async function probeWebCodecsResize() {
  const source = await trimFixture({ wide: true, audio: true, frames: 20 })
  const recorder = globalThis.MediaRecorder
  let constructions = 0
  class TrackingRecorder extends recorder {
    constructor(stream, options) {
      super(stream, options)
      constructions++
    }
  }
  Object.defineProperty(globalThis, 'MediaRecorder', {
    configurable: true,
    value: TrackingRecorder,
  })
  try {
    const result = await trimVideo(source, 0, 1)
    return {
      ...(await playbackMetadata(result.blob)),
      hasAudio: result.hasAudio,
      constructions,
    }
  } finally {
    Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: recorder })
  }
}
