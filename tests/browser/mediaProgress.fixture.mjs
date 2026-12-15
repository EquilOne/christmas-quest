// Fixture probes for tests/browser/mediaProgress.browser.mjs. TaskDetail and
// StillCapture are mounted with media/capture/game stubs (see the harness
// plugin) so upload progress, cancel and camera behavior are observable
// without a backend.
import { mount, tick, unmount } from 'svelte'
import TaskDetail from '../../src/screens/TaskDetail.svelte'
import StillCapture from '../../src/screens/StillCapture.svelte'
import VideoCapture from '../../src/screens/VideoCapture.svelte'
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
      onbusy: (active, capturing) => busyLog.push({ active, capturing }),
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
  const [camera, photo, video] = target().querySelectorAll('input[type=file]')
  return { camera, photo, video }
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
    pick(inputs().video, videoFile())
    await waitFor(() => button('Submit') && !button('Submit').disabled, 'prepared video')
    const idle = uploadState()
    button('Submit').click()
    await waitFor(() => target().textContent.includes('Submitted!'), 'completed upload')
    const seen = states.map(({ value, percent }) => ({ value, percent }))
    return { idle, seen, during: states.at(-1), states, done: true, busyLog }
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
    return { idle, during }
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
    button('Choose different file').click()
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

async function mountStill(selfie, handlers) {
  return mount(StillCapture, {
    target: target(),
    props: {
      selfie,
      ondone: (blob) => handlers.done(blob),
      onclose: () => handlers.closed?.(),
      onchoose: () => handlers.chosen?.(),
      ondevice: () => handlers.device?.(),
    },
  })
}

export async function probeStillCamera() {
  window.__media.requests = []
  window.__media.tracks = []
  const delivered = []
  let closed = 0
  const back = await mountStill(false, {
    done: (blob) => delivered.push(blob),
    closed: () => closed++,
  })
  try {
    const capture = await waitFor(
      () => button('Capture photo') && !button('Capture photo').disabled && button('Capture photo'),
      'still camera ready'
    )
    capture.click()
    await waitFor(() => delivered.length > 0, 'captured photo')
    const photo = delivered[0]
    const preview = target().querySelector('video')
    const frame = await createImageBitmap(photo)
    const { width, height } = frame
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    context.drawImage(frame, 0, 0)
    frame.close()
    const tracksEnded = () => window.__media.tracks.every((t) => t.readyState === 'ended')
    const afterCapture = tracksEnded()
    button('Cancel camera').click()
    await sleep(20)
    return {
      request: window.__media.requests[0],
      type: photo.type,
      size: photo.size,
      width,
      height,
      fit: getComputedStyle(preview).objectFit,
      left: Array.from(context.getImageData(4, 4, 1, 1).data),
      right: Array.from(context.getImageData(width - 5, 4, 1, 1).data),
      afterCapture,
      tracksEnded: tracksEnded(),
      closed,
    }
  } finally {
    await unmount(back)
  }
}

export async function probeStillSelfieAndFallback() {
  window.__media.requests = []
  window.__media.tracks = []
  const events = []
  const selfie = await mountStill(true, {
    done: () => {},
    closed: () => events.push('closed'),
    chosen: () => events.push('chosen'),
    device: () => events.push('device'),
  })
  let label = null
  try {
    label = (await waitFor(() => button('Capture selfie'), 'selfie camera')).textContent.trim()
    await waitFor(() => window.__media.tracks.length, 'selfie stream')
    button('Cancel camera').click()
  } finally {
    await unmount(selfie)
  }
  window.__media.reject = true
  const fallback = await mountStill(false, {
    done: () => {},
    closed: () => events.push('closed'),
    chosen: () => events.push('chosen'),
    device: () => events.push('device'),
  })
  let status
  try {
    await waitFor(() => button('Use device camera'), 'camera error fallback')
    status = target().querySelector('[role=status]').textContent.trim()
    button('Use device camera').click()
  } finally {
    await unmount(fallback)
  }
  const after = await mountStill(false, {
    done: () => {},
    closed: () => events.push('closed'),
    chosen: () => events.push('chosen'),
    device: () => events.push('device'),
  })
  try {
    await waitFor(() => button('Choose from library'), 'fallback choose action')
    button('Choose from library').click()
    return { label, facing: window.__media.requests[0].video.facingMode, status, events }
  } finally {
    await unmount(after)
    window.__media.reject = false
  }
}

export async function probeDetailPickers() {
  const gecko = 'Mozilla/5.0 (Android 15; Mobile; rv:136.0) Gecko/136.0 Firefox/136.0'
  const chrome =
    'Mozilla/5.0 (Linux; Android 15; K) AppleWebKit/537.36 Chrome/134.0 Mobile Safari/537.36'
  const ua = (value) => Object.defineProperty(navigator, 'userAgent', { configurable: true, value })
  const facing = []
  const types = []
  async function still(isReturn) {
    const detail = mountDetail([], isReturn)
    try {
      const take = await waitFor(() => button(isReturn ? 'Take a selfie' : 'Take a photo'), 'Take')
      take.click()
      const label = isReturn ? 'Capture selfie' : 'Capture photo'
      const capture = await waitFor(() => {
        const action = button(label)
        return action && !action.disabled && action
      }, label)
      capture.click()
      const photo = await waitFor(() => target().querySelector('.preview img'), 'photo preview')
      facing.push(window.__media.requests.at(-1).video.facingMode.ideal)
      types.push((await (await fetch(photo.src)).blob()).type)
      return photo.src
    } finally {
      await unmount(detail)
    }
  }
  function expectInput(input) {
    const result = { clicked: false, capture: input.getAttribute('capture') }
    input.addEventListener(
      'click',
      (event) => {
        event.preventDefault()
        result.clicked = true
      },
      { once: true }
    )
    return result
  }
  const original = navigator.userAgent
  try {
    ua(gecko)
    const back = await still(false)
    const selfie = await still(true)
    const native = []
    for (const [agent, isReturn] of [
      [chrome, false],
      [`${chrome} EdgA/134.0`, true],
      [gecko, false],
    ]) {
      ua(agent)
      window.__media.noCamera = agent === gecko
      const detail = mountDetail([], isReturn)
      try {
        await waitFor(() => inputs().camera, 'camera picker')
        const picker = expectInput(inputs().camera)
        button(isReturn ? 'Take a selfie' : 'Take a photo').click()
        native.push(picker.clicked && picker.capture)
      } finally {
        await unmount(detail)
      }
    }
    window.__media.noCamera = false
    const detail = mountDetail()
    try {
      const take = await waitFor(() => button('Take a photo'), 'Firefox Take')
      window.__media.reject = true
      take.click()
      const device = await waitFor(() => button('Use device camera'), 'device fallback')
      const fallback = expectInput(inputs().camera)
      device.click()
      const choose = await waitFor(() => button('Choose a photo'), 'Choose a photo')
      const picker = expectInput(inputs().photo)
      choose.click()
      pick(inputs().photo, await photoFile())
      await waitFor(() => target().querySelector('.preview img'), 'picked photo preview')
      button('Choose different file').click()
      const appVideo = await waitFor(() => button('Pick a video'), 'Pick a video')
      const video = expectInput(inputs().video)
      appVideo.click()
      pick(inputs().video, videoFile('long.mp4'))
      const longRejected = !!(await waitFor(
        () => target().textContent.includes('trim'),
        'duration rejection'
      ))
      pick(inputs().video, new File([new Uint8Array(50 * 1024 * 1024 + 1)], 'large.mp4'))
      const largeRejected = !!(await waitFor(
        () => target().textContent.includes('over 50 MB'),
        'size rejection'
      ))
      pick(inputs().video, videoFile())
      await waitFor(() => target().querySelector('.preview video'), 'picked video preview')
      return {
        back,
        selfie,
        facing,
        types,
        native,
        longRejected,
        largeRejected,
        library:
          picker.clicked &&
          picker.capture === null &&
          fallback.clicked &&
          fallback.capture === 'environment',
        clip: video.clicked && video.capture === null,
      }
    } finally {
      await unmount(detail)
    }
  } finally {
    ua(original)
    window.__media.noCamera = false
    window.__media.reject = false
  }
}

export async function probeVideoSpacing() {
  const pairs = []
  const record = (first, second) => {
    const a = button(first).getBoundingClientRect()
    const b = button(second).getBoundingClientRect()
    pairs.push({
      gap: b.top - a.bottom,
      within: [a, b].every(({ left, right }) => left >= 0 && right <= innerWidth),
    })
  }
  let delivered
  const open = () =>
    mount(VideoCapture, {
      target: target(),
      props: { ondone: (blob) => (delivered = blob), onclose: () => {} },
    })
  window.__media.recording = 'ready'
  const capture = open()
  try {
    const start = await waitFor(() => button('Record (up to'), 'record button')
    start.click()
    const stop = await waitFor(() => button('Stop'), 'stop button')
    stop.click()
    await waitFor(() => button('Use this video'), 'review buttons')
    record('Use this video', '↺ Re-record')
    button('Trim video').click()
    const startThumb = await waitFor(() => target().querySelector('.thumb-start'), 'start slider')
    startThumb.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    await waitFor(() => button('Preview trimmed clip'), 'trimmed review button')
    record('Preview trimmed clip', '↺ Re-record')
  } finally {
    await unmount(capture)
  }
  window.__media.recording = 'error'
  const error = open()
  try {
    await waitFor(() => button('Try camera again'), 'camera error')
    record('Try camera again', 'Open camera / choose video')
  } finally {
    await unmount(error)
  }
  window.__media.recording = 'unsupported'
  const fallback = open()
  try {
    await waitFor(() => button('Open camera / choose video'), 'video fallback')
    const input = target().querySelector('input[type=file]')
    let clicked = false
    input.addEventListener('click', (event) => {
      event.preventDefault()
      clicked = true
    })
    button('Open camera / choose video').click()
    const file = videoFile()
    pick(input, file)
    const use = await waitFor(() => button('Use this video'), 'fallback review')
    record('Use this video', '↺ Re-record')
    use.click()
    return {
      pairs,
      clip: clicked && delivered === file,
      width: innerWidth,
      font: getComputedStyle(document.documentElement).fontSize,
    }
  } finally {
    await unmount(fallback)
  }
}

let trimEditor

export async function openTrimEditor({ long = false, hold = false } = {}) {
  const source = await trimFixture({ frames: long ? 310 : 60, audio: !long })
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
  window.__media.recording = 'unsupported'
  trimEditor = mount(VideoCapture, {
    target: target(),
    props: { ondone: (blob) => state.delivered.push(blob), onclose: () => {} },
  })
  await tick()
  pick(
    target().querySelector('input[type=file]'),
    new File([source], 'trim-fixture.webm', {
      type: source.type,
    })
  )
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
    trimFixture({ frames: 310 }),
  ])
  return withoutCodecs(async () => {
    const result = await trimVideo(file, 2, 4)
    const frames = await trimFilmstrip(file, [1, 3, 5], new AbortController().signal)
    const capped = await trimVideo(long, 0, 31)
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
    trimFixture({ frames: 300 }),
    trimFixture({ frames: 301, tail: 0.01 }),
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

  // Inject deterministic recorder output instead of recording for 30 seconds
  // or trying to generate fifty MiB at a particular browser's target bitrate.
  // The real scratch video/canvas, recorder selection, and final verifier run.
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
  // Chromium has real VP8/Opus encoders, so a >720p source must transcode and
  // resize inside Mediabunny. A MediaRecorder instance would mean the
  // conversion path bailed out and the fallback answered instead.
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
