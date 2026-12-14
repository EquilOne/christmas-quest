// In-app video capture (P-1504): getUserMedia + MediaRecorder with a 60s
// capture cap (wall-clock stop), MP4-first mime selection, and a canvas
// re-encode for trimmed crops. Takes longer than 30s must be trimmed down
// before posting (mandatory trim); output feeds the existing tus upload path
// via submitEvidence unchanged. Pure helpers live here too for unit tests
// (tests/capture.test.ts); no module-level DOM access so the tests can bundle
// for node.
//
// MAX_CAPTURE_SECONDS (capture cap, 60s) is deliberately longer than the
// output cap: players can frame a longer take, then trim it. MAX_TRIM_SECONDS
// (output cap) mirrors MAX_VIDEO_SECONDS in ./media.ts (30s); the two stay
// hand-synced because this module is deliberately dependency-free.

// Capture cap: recording hard-stops here. 60s is 2x the output window — room
// to overshoot a moment and trim back — while a full 60s take at 2 Mbps stays
// ≈15 MB, well under the 50 MB upload gate, and the trim re-encode on a 60s
// source stays quick on mid-range phones (90s was rejected for both).
export const MAX_CAPTURE_SECONDS = 60
// Output cap: nothing longer than this may be posted. Hand-synced with
// MAX_VIDEO_SECONDS in ./media.ts (30s).
export const MAX_TRIM_SECONDS = 30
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
}

// Re-encode the cropped window [start, end] through canvas.captureStream +
// MediaRecorder at ≤720p, duration-bounded both by playback position and a
// wall-clock safety timer. Audio rides along from the element's own
// captureStream when available, else via WebAudio; hasAudio reports whether
// sound survived so the UI can warn (or refuse, when a trim is optional).
export async function trimVideo(file: Blob, start: number, end: number): Promise<TrimResult> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Trimming is not available in this browser.')
  }
  const mime = pickRecorderMime((t) => MediaRecorder.isTypeSupported(t))
  if (!mime) throw new Error('Trimming is not available in this browser.')

  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.playsInline = true
  video.preload = 'auto'
  video.src = url

  let audioCtx: AudioContext | null = null
  try {
    await loadMetadata(video)
    if (!video.videoWidth || !video.videoHeight) {
      throw new Error("Couldn't read that video — try a different one.")
    }
    // Even dimensions: h264/vp9 encoders reject odd widths.
    const scale = Math.min(1, REENCODE_MAX_EDGE / Math.max(video.videoWidth, video.videoHeight))
    const w = Math.max(2, Math.round(video.videoWidth * scale) & ~1)
    const h = Math.max(2, Math.round(video.videoHeight * scale) & ~1)

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(video, 0, 0, w, h)
    const stream = canvas.captureStream(30)

    let hasAudio = false
    const el = video as HTMLVideoElement & {
      captureStream?: () => MediaStream
      mozCaptureStream?: () => MediaStream
    }
    const elStream = el.captureStream?.() ?? el.mozCaptureStream?.()
    if (elStream && elStream.getAudioTracks().length > 0) {
      elStream.getAudioTracks().forEach((t) => stream.addTrack(t))
      hasAudio = true
    } else if (typeof AudioContext !== 'undefined') {
      try {
        audioCtx = new AudioContext()
        void audioCtx.resume().catch(() => undefined)
        const source = audioCtx.createMediaElementSource(video)
        const dest = audioCtx.createMediaStreamDestination()
        source.connect(dest)
        const track = dest.stream.getAudioTracks()[0]
        if (track) {
          stream.addTrack(track)
          hasAudio = true
        }
      } catch {
        // Video-only trim on this browser; hasAudio=false lets the UI warn.
      }
    }

    const recorder = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: REENCODE_VIDEO_BITS_PER_SECOND,
    })
    const chunks: BlobPart[] = []
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data)
    }
    let stopReject: (e: Error) => void = () => undefined
    const stopped = new Promise<Blob>((resolve, reject) => {
      stopReject = reject
      recorder.onstop = () => resolve(new Blob(chunks, { type: mime.split(';')[0] }))
      recorder.onerror = () => reject(new Error("Couldn't trim that video — try again."))
    })

    await seek(video, start)
    const budgetMs = Math.min(end - start, MAX_TRIM_SECONDS) * 1000
    const startedAt = performance.now()
    recorder.start(1000)

    let raf = 0
    let finished = false
    const safety = setTimeout(finish, Math.max(0, budgetMs - 30 - (performance.now() - startedAt)))
    function finish() {
      if (finished) return
      if (performance.now() - startedAt > budgetMs) {
        abort(new Error("Couldn't finish trimming in time — try a shorter clip."))
        return
      }
      finished = true
      video.pause()
      if (recorder.state !== 'inactive') recorder.stop()
    }
    function abort(e: Error) {
      if (finished) return
      finished = true
      video.pause()
      recorder.onstop = null
      if (recorder.state !== 'inactive') recorder.stop()
      stopReject(e)
    }
    let lastT = video.currentTime
    let lastChange = performance.now()
    function frame() {
      if (finished) return
      ctx.drawImage(video, 0, 0, w, h)
      const t = video.currentTime
      if (video.ended || t >= end - 0.03) {
        finish()
        return
      }
      const now = performance.now()
      if (t !== lastT) {
        lastT = t
        lastChange = now
      } else if (now - lastChange > 1500) {
        abort(new Error("Couldn't play that video for trimming — try re-recording."))
        return
      }
      raf = requestAnimationFrame(frame)
    }
    void video
      .play()
      .catch(() => abort(new Error("Couldn't play that video for trimming — try re-recording.")))
    raf = requestAnimationFrame(frame)
    try {
      const blob = await stopped
      return { blob, hasAudio }
    } finally {
      finished = true
      cancelAnimationFrame(raf)
      clearTimeout(safety)
    }
  } finally {
    URL.revokeObjectURL(url)
    audioCtx?.close().catch(() => undefined)
    video.removeAttribute('src')
    video.load()
  }
}

function loadMetadata(video: HTMLVideoElement, timeoutMs = 10000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => fail('Could not read that video — try a different one'),
      timeoutMs
    )
    function fail(msg: string) {
      cleanup()
      reject(new Error(msg))
    }
    function cleanup() {
      clearTimeout(timer)
      video.onloadedmetadata = null
      video.onerror = null
    }
    video.onloadedmetadata = () => {
      cleanup()
      resolve()
    }
    video.onerror = () => fail('Could not read that video — try a different one')
  })
}

// Seek, resolving even when the event never fires (quirked durations): the
// re-encode is wall-clock bounded anyway, a missed seek must not hang it.
function seek(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - time) < 0.01) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      video.onseeked = null
      resolve()
    }, 3000)
    video.onseeked = () => {
      clearTimeout(timer)
      video.onseeked = null
      resolve()
    }
    video.currentTime = time
  })
}
