import { MAX_VIDEO_BYTES, MAX_VIDEO_SECONDS, videoDurationSeconds } from './media'

export const MAX_TRIM_SECONDS = MAX_VIDEO_SECONDS
export const REENCODE_VIDEO_BITS_PER_SECOND = 5_000_000
export const REENCODE_MAX_EDGE = 1920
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

// Clamp a head/tail crop to the captured clip and the upload duration limit.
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

export function setTrimEdge(
  range: TrimRange,
  edge: keyof TrimRange,
  value: number,
  duration: number,
  maxSeconds = MAX_TRIM_SECONDS
): TrimRange | null {
  if (!Number.isFinite(duration) || duration <= MIN_TRIM_SECONDS) return null
  if (!Number.isFinite(value)) return null
  let { start, end } = range
  if (edge === 'end') {
    if (value > start + maxSeconds && start + maxSeconds <= duration) {
      start = Math.min(Math.max(0, value - maxSeconds), Math.max(0, duration - maxSeconds))
      end = Math.min(duration, start + maxSeconds)
    } else {
      end = Math.max(start + MIN_TRIM_SECONDS, Math.min(duration, value))
    }
  } else if (value < end - maxSeconds && end >= maxSeconds) {
    start = Math.max(0, Math.min(duration - maxSeconds, value))
    end = Math.min(duration, start + maxSeconds)
  } else {
    start = Math.max(0, Math.min(end - MIN_TRIM_SECONDS, value))
  }
  return clampTrim(start, end, duration, maxSeconds)
}

export function trimBounds(range: TrimRange, duration: number, maxSeconds = MAX_TRIM_SECONDS) {
  const atMax = range.end - range.start >= maxSeconds - 1e-6
  return {
    start: {
      min: atMax ? 0 : Math.max(0, range.end - maxSeconds),
      max: range.end - MIN_TRIM_SECONDS,
    },
    end: {
      min: range.start + MIN_TRIM_SECONDS,
      max: atMax ? duration : Math.min(duration, range.start + maxSeconds),
    },
  }
}

export function needsTrim(duration: number): boolean {
  return Number.isFinite(duration) && duration > MAX_TRIM_SECONDS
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

// Output-size bitrate on Mediabunny's 0.95 pixel curve; 1920×1080 targets the 5 Mbps anchor.
export function videoBitrateForSize(width: number, height: number) {
  return Math.round(
    REENCODE_VIDEO_BITS_PER_SECOND * Math.pow((width * height) / (1920 * 1080), 0.95)
  )
}

const TRIM_LIMIT_FAILURE = new RegExp(`over (?:50 MB|${MAX_VIDEO_SECONDS} seconds)`)

export function trimFallbackError(conversionFailure: unknown, fallbackFailure: unknown) {
  return conversionFailure instanceof Error && TRIM_LIMIT_FAILURE.test(conversionFailure.message)
    ? conversionFailure
    : fallbackFailure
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
  let conversionFailure: unknown
  try {
    if (media) return await media.convertTrimmedVideo(file, { start, end }, options)
  } catch (error) {
    signal?.throwIfAborted()
    conversionFailure = error
  }
  signal?.throwIfAborted()
  onProgress?.(0)
  let result: TrimResult
  try {
    result = await recordTrim(file, start, end, options)
  } catch (error) {
    signal?.throwIfAborted()
    throw trimFallbackError(conversionFailure, error)
  }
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
    throw new Error(`Still over ${MAX_TRIM_SECONDS} seconds after trimming — try a shorter clip.`)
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
      } catch {
        elStream = undefined
      }
      if (typeof AudioContext === 'undefined') {
        throw new Error("Can't keep sound while trimming in this browser. Try a shorter video.")
      }
      try {
        audioCtx = new AudioContext()
        const source = audioCtx.createMediaElementSource(video)
        const dest = audioCtx.createMediaStreamDestination()
        source.connect(dest)
        let resumeTimer: ReturnType<typeof setTimeout> | undefined
        let abort = () => {}
        try {
          await Promise.race([
            audioCtx.resume(),
            new Promise<never>((_, reject) => {
              abort = () => reject(signal?.reason)
              signal?.addEventListener('abort', abort, { once: true })
              resumeTimer = setTimeout(
                () => reject(new Error("Can't keep sound while trimming.")),
                3000
              )
            }),
          ])
          signal?.throwIfAborted()
        } finally {
          clearTimeout(resumeTimer)
          signal?.removeEventListener('abort', abort)
        }
        if (audioCtx.state !== 'running') throw new Error('Audio unavailable.')
        const track = dest.stream.getAudioTracks()[0]
        if (!track) throw new Error('Audio unavailable.')
        stream.addTrack(track)
        video.muted = false
      } catch {
        signal?.throwIfAborted()
        throw new Error("Can't keep sound while trimming. Try a shorter video.")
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
      for (const track of elStream?.getTracks() ?? []) track.stop()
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
