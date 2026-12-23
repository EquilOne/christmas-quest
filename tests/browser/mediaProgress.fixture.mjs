// Fixture probes for tests/browser/mediaProgress.browser.mjs.
import { mount, tick, unmount } from 'svelte'
import TaskDetail from '../../src/screens/TaskDetail.svelte'
import VideoTrim from '../../src/screens/VideoTrim.svelte'
import { videoDurationSeconds } from '../../src/lib/media'
import { trimFilmstrip, trimVideo } from '../../src/lib/capture'
import { verifyTrimmedBlob } from '../../src/lib/trim-media'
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
        for (const input of [photo, video]) {
          input.addEventListener('click', (event) => {
            event.preventDefault()
            clicks.push(input.accept)
          })
        }
        photoAction.click()
        video.dispatchEvent(new Event('cancel', { bubbles: true }))
        await tick()
        const recovered =
          target().textContent.includes('No evidence captured') && !videoAction.disabled
        videoAction.click()
        await tick()
        results.push({
          captures: [photo, video].map((input) => input.getAttribute('capture')),
          inputs: target().querySelectorAll('input[type=file]').length,
          actions: [...target().querySelectorAll('.detail .card button')].map((b) =>
            b.textContent.trim()
          ),
          clicks,
          recovered: recovered && !target().textContent.includes('No evidence captured'),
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
    return {
      firstError,
      acceptedUntrimmed,
      uploadedOriginal,
      rawBlocked,
      trimmedDuration,
      sizeBlocked,
      recovered: !button('Record video').disabled,
      gap,
      inViewport,
    }
  } finally {
    await unmount(detail)
  }
}

let trimEditor

export async function openTrimEditor({ long = false, hold = false } = {}) {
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
  trimEditor = mount(VideoTrim, {
    target: target(),
    props: {
      blob: source,
      duration: await videoDurationSeconds(source),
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
