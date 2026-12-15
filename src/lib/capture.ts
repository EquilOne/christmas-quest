import { MAX_VIDEO_BYTES, MAX_VIDEO_SECONDS, videoDurationSeconds } from './media'

// Capture cap: recording hard-stops here. 60s is 2x the output window — room
// to overshoot a moment and trim back — while a full 60s take at 2 Mbps stays
// ≈15 MB, well under the 50 MB upload gate, and the trim re-encode on a 60s
// source stays quick on mid-range phones (90s was rejected for both).
export const MAX_CAPTURE_SECONDS = 60
export const MAX_TRIM_SECONDS = MAX_VIDEO_SECONDS
export const CAPTURE_VIDEO_BITS_PER_SECOND = 2_000_000
export const REENCODE_VIDEO_BITS_PER_SECOND = 2_500_000
export const REENCODE_MAX_EDGE = 720
export const MIN_TRIM_SECONDS = 0.5

// MP4 first (iOS/Safari and most Android pipelines produce MP4, which Storage
// and the feed's <video> render handle cleanly), then webm fallbacks.
export const CAPTURE_MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=h264,aac',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

export type IsTypeSupported = (type: string) => boolean

export function pickRecorderMime(supported: IsTypeSupported): string | null {
  for (const candidate of CAPTURE_MIME_CANDIDATES) {
    try {
      if (supported(candidate)) return candidate
    } catch {
      // A probing implementation that throws counts as "not supported".
    }
  }
  return null
}

export interface TrimRange {
  start: number
  end: number
}

// Clamp a head/tail crop to the captured clip: bounds [0, duration], minimum
// window, and a window no longer than the 30s output cap (in-app takes up to
// 60s and fallback camera-app files of any length must be cropped to fit).
export function clampTrim(
  start: number,
  end: number,
  duration: number,
  maxSeconds = MAX_TRIM_SECONDS
): TrimRange | null {
  if (!Number.isFinite(duration) || duration <= MIN_TRIM_SECONDS) return null
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  let s = Math.min(Math.max(0, start), duration - MIN_TRIM_SECONDS)
  let e = Math.min(Math.max(0, end), duration)
  if (e < s) [s, e] = [e, s]
  if (e - s > maxSeconds) e = s + maxSeconds
  if (e - s < MIN_TRIM_SECONDS) e = Math.min(duration, s + MIN_TRIM_SECONDS)
  return { start: s, end: e }
}

// Mandatory-trim gate: a take may post untrimmed only when its whole
// duration fits the 30s output cap. Non-finite durations read as "no trim
// needed" — those takes never reach the review controls (they are routed to
// the fallback picker instead).
export function needsTrim(duration: number): boolean {
  return Number.isFinite(duration) && duration > MAX_TRIM_SECONDS
}

export function captureReviewBounds(elapsed: number, metadata: number | null) {
  return {
    duration: Math.min(MAX_CAPTURE_SECONDS, Math.max(elapsed, metadata ?? 0)),
    mustTrim: metadata === null || needsTrim(elapsed) || needsTrim(metadata),
  }
}

export type StopReason = 'manual' | 'limit' | 'background' | 'cancel'

export class CaptureUnsupportedError extends Error {
  constructor(message = 'In-app recording is not available in this browser.') {
    super(message)
    this.name = 'CaptureUnsupportedError'
  }
}

export function captureSupported(): boolean {
  if (typeof MediaRecorder === 'undefined') return false
  if (!navigator.mediaDevices?.getUserMedia) return false
  return pickRecorderMime((t) => MediaRecorder.isTypeSupported(t)) !== null
}

export function stillCaptureSupported(): boolean {
  return (
    typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function'
  )
}

export function needsInAppPhotoCamera(userAgent: string): boolean {
  return /\bAndroid\b/.test(userAgent) && /\bFirefox\//.test(userAgent)
}

export async function captureStill(facingMode: 'user' | 'environment', signal: AbortSignal) {
  signal.throwIfAborted()
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: facingMode }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  })
  function close() {
    signal.removeEventListener('abort', close)
    for (const track of stream.getTracks()) track.stop()
  }
  if (signal.aborted) {
    close()
    signal.throwIfAborted()
  }
  signal.addEventListener('abort', close, { once: true })

  async function snapshot(video: HTMLVideoElement): Promise<Blob> {
    signal.throwIfAborted()
    const canvas = document.createElement('canvas')
    try {
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const context = canvas.getContext('2d')
      if (!context || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        throw new Error('Camera frame unavailable.')
      }
      context.drawImage(video, 0, 0)
    } finally {
      close()
    }
    const photo = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))
    signal.throwIfAborted()
    if (!photo) throw new Error('Could not capture a photo.')
    return photo
  }

  return { stream, snapshot }
}

export interface CameraPreview {
  stream: MediaStream
  mime: string
  close: () => void
}

export interface CameraRecorder {
  stop: (reason: StopReason) => void
  cancel: () => void
  readonly stoppedFor: StopReason | null
  readonly elapsedSeconds: number
  done: Promise<Blob | null>
}

export async function openCameraPreview(): Promise<CameraPreview> {
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new CaptureUnsupportedError()
  }
  const mime = pickRecorderMime((t) => MediaRecorder.isTypeSupported(t))
  if (!mime) throw new CaptureUnsupportedError()

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: true,
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1080 },
      height: { ideal: 1080 },
    },
  })

  return { stream, mime, close: () => stream.getTracks().forEach((track) => track.stop()) }
}

export function startCameraRecorder(camera: CameraPreview): CameraRecorder {
  const { stream, mime } = camera
  // Monotonic clock only: Date.now() steps backward on NTP corrections, which
  // under-counted elapsed time (a 31.54s take displayed as 27s and passed the
  // trim gates). performance.now() is immune.
  const startedAt = performance.now()
  let recorder: MediaRecorder
  try {
    recorder = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: CAPTURE_VIDEO_BITS_PER_SECOND,
    })
    recorder.start(1000)
  } catch {
    camera.close()
    throw new Error("Couldn't start recording — try again.")
  }

  const chunks: BlobPart[] = []
  let stoppedFor: StopReason | null = null
  let stoppedAt: number | null = null
  let finished = false

  const hardStop = setTimeout(
    () => stop('limit'),
    Math.max(0, MAX_CAPTURE_SECONDS * 1000 - (performance.now() - startedAt))
  )
  const onBackground = () => {
    if (document.visibilityState === 'hidden') stop('background')
  }
  const onPageHide = () => stop('background')

  function clearStopTriggers() {
    clearTimeout(hardStop)
    document.removeEventListener('visibilitychange', onBackground)
    window.removeEventListener('pagehide', onPageHide)
  }

  let settle!: (result: Blob | Error | null) => void
  const done = new Promise<Blob | null>((resolve, reject) => {
    settle = (result) => {
      finished = true
      stoppedAt ??= performance.now()
      clearStopTriggers()
      recorder.ondataavailable = null
      recorder.onstop = null
      recorder.onerror = null
      camera.close()
      if (result instanceof Error) reject(result)
      else resolve(result)
    }
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data)
    }
    recorder.onstop = () => settle(new Blob(chunks, { type: mime.split(';')[0] }))
    recorder.onerror = () => settle(new Error('Recording failed — try again.'))
  })
  document.addEventListener('visibilitychange', onBackground)
  window.addEventListener('pagehide', onPageHide)

  function stop(reason: StopReason) {
    if (finished) return
    if (!stoppedFor) {
      stoppedFor = reason
      stoppedAt = performance.now()
      clearStopTriggers()
      try {
        if (recorder.state !== 'inactive') recorder.stop()
      } catch {
        settle(reason === 'cancel' ? null : new Error("Couldn't stop recording — try again."))
        return
      }
    }
    if (reason === 'cancel') settle(null)
  }

  return {
    stop,
    cancel: () => stop('cancel'),
    get stoppedFor() {
      return stoppedFor
    },
    get elapsedSeconds() {
      return Math.min(
        MAX_CAPTURE_SECONDS,
        Math.max(0, ((stoppedAt ?? performance.now()) - startedAt) / 1000)
      )
    },
    done,
  }
}

export interface TrimResult {
  blob: Blob
  hasAudio: boolean
  sourceHasAudio?: boolean
}

export interface TrimOptions {
  signal?: AbortSignal
  onProgress?: (fraction: number) => void
}

export function scaledVideoSize(width: number, height: number) {
  const scale = Math.min(1, REENCODE_MAX_EDGE / Math.max(width, height))
  return {
    width: Math.max(2, Math.round(width * scale) & ~1),
    height: Math.max(2, Math.round(height * scale) & ~1),
  }
}

export async function trimVideo(
  file: Blob,
  start: number,
  end: number,
  options: TrimOptions = {}
): Promise<TrimResult> {
  const { signal, onProgress } = options
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    throw new Error('Choose a valid clip to trim.')
  }
  end = Math.min(end, start + MAX_TRIM_SECONDS)
  signal?.throwIfAborted()
  const media = await import('./trim-media').catch(() => null)
  try {
    if (media) return await media.convertTrimmedVideo(file, { start, end }, options)
  } catch {
    signal?.throwIfAborted()
  }
  signal?.throwIfAborted()
  onProgress?.(0)
  const result = await recordTrim(file, start, end, options)
  if (media) {
    const hasAudio = await media.verifyTrimmedBlob(result.blob, signal)
    return {
      blob: result.blob,
      hasAudio: result.hasAudio && hasAudio,
      sourceHasAudio: result.sourceHasAudio,
    }
  }
  if (!result.blob.size || result.blob.size > MAX_VIDEO_BYTES) {
    throw new Error("Couldn't trim that video within 50 MB — try a shorter clip.")
  }
  if ((await videoDurationSeconds(result.blob, undefined, signal)) > MAX_TRIM_SECONDS) {
    throw new Error('Still over 30 seconds after trimming — try a shorter clip.')
  }
  return result
}

export async function trimFilmstrip(file: Blob, times: number[], signal: AbortSignal) {
  signal.throwIfAborted()
  try {
    const { readFilmstrip } = await import('./trim-media')
    const frames = await readFilmstrip(file, times, signal)
    if (frames.length === times.length) return frames
  } catch {
    signal.throwIfAborted()
  }
  return withScratchVideo(file, signal, async (video) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 80
    const ctx = canvas.getContext('2d')!
    const edge = Math.min(video.videoWidth, video.videoHeight)
    const frames: string[] = []
    for (const time of times) {
      await seek(video, time, signal)
      ctx.drawImage(
        video,
        (video.videoWidth - edge) / 2,
        (video.videoHeight - edge) / 2,
        edge,
        edge,
        0,
        0,
        80,
        80
      )
      frames.push(canvas.toDataURL('image/jpeg', 0.7))
    }
    return frames
  })
}

async function recordTrim(
  file: Blob,
  start: number,
  end: number,
  { signal, onProgress }: TrimOptions
): Promise<TrimResult> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Trimming is not available in this browser.')
  }
  const mime = pickRecorderMime((t) => MediaRecorder.isTypeSupported(t))
  if (!mime) throw new Error('Trimming is not available in this browser.')

  return withScratchVideo(file, signal, async (video) => {
    await seek(video, start, signal)
    const { width, height } = scaledVideoSize(video.videoWidth, video.videoHeight)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(video, 0, 0, width, height)
    const stream = canvas.captureStream(30)

    let elStream: MediaStream | undefined
    let audioCtx: AudioContext | undefined
    // Whether the source itself carries sound, as the recorder could observe
    // it. Silent sources report false, so the caller never mistakes "there was
    // no audio to keep" for "audio was lost".
    let sourceHasAudio = false
    try {
      const el = video as HTMLVideoElement & {
        captureStream?: () => MediaStream
        mozCaptureStream?: () => MediaStream
      }
      try {
        elStream = el.captureStream?.() ?? el.mozCaptureStream?.()
        const audioTracks = elStream?.getAudioTracks() ?? []
        sourceHasAudio = audioTracks.length > 0
        for (const track of audioTracks) stream.addTrack(track)
      } catch {
        elStream = undefined
      }
      if (!stream.getAudioTracks().length && typeof AudioContext !== 'undefined') {
        try {
          audioCtx = new AudioContext()
          void audioCtx.resume().catch(() => undefined)
          const source = audioCtx.createMediaElementSource(video)
          const dest = audioCtx.createMediaStreamDestination()
          source.connect(dest)
          const track = dest.stream.getAudioTracks()[0]
          if (track) stream.addTrack(track)
        } catch {
          video.muted = true
        }
      }

      const recorder = new MediaRecorder(stream, {
        mimeType: mime,
        videoBitsPerSecond: REENCODE_VIDEO_BITS_PER_SECOND,
      })
      const chunks: BlobPart[] = []
      const budgetMs = (end - start) * 1000
      const playbackError = new Error("Couldn't play that video for trimming — try re-recording.")
      let raf = 0
      let safety: ReturnType<typeof setTimeout> | undefined
      let backstop: ReturnType<typeof setTimeout> | undefined
      let abort = () => {}
      try {
        return await new Promise<TrimResult>((resolve, reject) => {
          abort = () => reject(signal?.reason)
          signal?.addEventListener('abort', abort, { once: true })
          recorder.ondataavailable = (e) => {
            if (e.data.size) chunks.push(e.data)
          }
          recorder.onerror = () => reject(new Error("Couldn't trim that video — try again."))
          recorder.onstop = () =>
            resolve({
              blob: new Blob(chunks, { type: (recorder.mimeType || mime).split(';')[0] }),
              hasAudio:
                stream.getAudioTracks().length > 0 && (!audioCtx || audioCtx.state === 'running'),
              sourceHasAudio,
            })
          let stopping = false
          const stop = () => {
            if (stopping) return
            stopping = true
            video.pause()
            if (recorder.state !== 'inactive') recorder.stop()
          }
          let lastTime = video.currentTime
          let lastChange = performance.now()
          const frame = () => {
            if (stopping) return
            const time = video.currentTime
            if (video.ended || time >= end) return stop()
            if (time !== lastTime) {
              lastTime = time
              lastChange = performance.now()
            } else if (performance.now() - lastChange > 1500) {
              return reject(playbackError)
            }
            try {
              ctx.drawImage(video, 0, 0, width, height)
              onProgress?.(Math.max(0, Math.min(0.99, (time - start) / (end - start))))
              raf = requestAnimationFrame(frame)
            } catch (e) {
              reject(e)
            }
          }
          signal?.throwIfAborted()
          recorder.start(1000)
          safety = setTimeout(stop, Math.max(0, budgetMs - 65))
          backstop = setTimeout(() => reject(playbackError), budgetMs + 3000)
          void video.play().catch(() => reject(playbackError))
          raf = requestAnimationFrame(frame)
        })
      } finally {
        signal?.removeEventListener('abort', abort)
        cancelAnimationFrame(raf)
        clearTimeout(safety)
        clearTimeout(backstop)
        recorder.ondataavailable = recorder.onerror = recorder.onstop = null
        if (recorder.state !== 'inactive') recorder.stop()
      }
    } finally {
      for (const track of stream.getTracks()) track.stop()
      for (const track of elStream?.getVideoTracks() ?? []) track.stop()
      void audioCtx?.close().catch(() => undefined)
    }
  })
}

async function withScratchVideo<T>(
  file: Blob,
  signal: AbortSignal | undefined,
  read: (video: HTMLVideoElement) => Promise<T>
): Promise<T> {
  signal?.throwIfAborted()
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.playsInline = true
  video.preload = 'auto'
  video.muted = true
  try {
    await waitForVideo(video, 'loadeddata', 10000, signal, () => (video.src = url))
    if (!video.videoWidth || !video.videoHeight) throw new Error('No video frames available')
    return await read(video)
  } finally {
    video.pause()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

async function seek(video: HTMLVideoElement, time: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (!video.seeking && Math.abs(video.currentTime - time) < 0.001) return
  await waitForVideo(video, 'seeked', 3000, signal, () => (video.currentTime = time))
}

function waitForVideo(
  video: HTMLVideoElement,
  event: 'loadeddata' | 'seeked',
  timeout: number,
  signal: AbortSignal | undefined,
  start: () => void
): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(fail, timeout)
    function done(error?: unknown) {
      clearTimeout(timer)
      video.removeEventListener(event, ready)
      video.removeEventListener('error', fail)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve()
    }
    const ready = () => done()
    const abort = () => done(signal?.reason)
    function fail() {
      done(new Error("Couldn't read that video — try a different one."))
    }
    video.addEventListener(event, ready, { once: true })
    video.addEventListener('error', fail, { once: true })
    signal?.addEventListener('abort', abort, { once: true })
    try {
      start()
    } catch (e) {
      done(e)
    }
  })
}
