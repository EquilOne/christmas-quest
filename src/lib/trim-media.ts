import {
  BlobSource,
  BufferTarget,
  CanvasSink,
  Conversion,
  EncodedPacketSink,
  Input,
  MATROSKA,
  MP4,
  Mp4OutputFormat,
  Output,
  QTFF,
  WEBM,
  WebMOutputFormat,
} from 'mediabunny'
import { scaledVideoSize, type TrimOptions, type TrimRange, type TrimResult } from './capture'
import { MAX_VIDEO_BYTES, MAX_VIDEO_SECONDS } from './media'

const formats = [MP4, QTFF, WEBM, MATROSKA]

async function withInput<T>(
  file: Blob,
  signal: AbortSignal | undefined,
  read: (input: Input) => Promise<T>
): Promise<T> {
  signal?.throwIfAborted()
  const input = new Input({ source: new BlobSource(file), formats })
  const dispose = () => input.dispose()
  signal?.addEventListener('abort', dispose, { once: true })
  try {
    const value = await read(input)
    signal?.throwIfAborted()
    return value
  } finally {
    signal?.removeEventListener('abort', dispose)
    dispose()
  }
}

export function readFilmstrip(file: Blob, times: number[], signal: AbortSignal) {
  return withInput(file, signal, async (input) => {
    const track = await input.getPrimaryVideoTrack()
    if (!track || !(await track.canDecode())) throw new Error('Video decoder unavailable')
    const origin = Math.max(0, await input.getFirstTimestamp())
    const sink = new CanvasSink(track, { width: 80, height: 80, fit: 'cover', poolSize: 1 })
    const frames: string[] = []
    for await (const frame of sink.canvasesAtTimestamps(times.map((time) => time + origin))) {
      signal.throwIfAborted()
      if (!(frame?.canvas instanceof HTMLCanvasElement)) throw new Error('Frame unavailable')
      frames.push(frame.canvas.toDataURL('image/jpeg', 0.7))
    }
    return frames
  })
}

export function verifyTrimmedBlob(file: Blob, signal?: AbortSignal) {
  if (file.size === 0) throw new Error("Couldn't trim that video — try again.")
  if (file.size > MAX_VIDEO_BYTES) {
    throw new Error('Still over 50 MB after trimming — try a shorter clip.')
  }
  return withInput(file, signal, async (input) => {
    const video = await input.getPrimaryVideoTrack()
    if (!video || !(await new EncodedPacketSink(video).getFirstPacket())) {
      throw new Error('The trimmed clip has no video — try a different selection.')
    }
    const [duration, declaredDuration, width, height, audio] = await Promise.all([
      input.computeDuration(),
      input.getDurationFromMetadata(),
      video.getDisplayWidth(),
      video.getDisplayHeight(),
      input.getPrimaryAudioTrack(),
    ])
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error("Couldn't verify the trimmed clip — try again.")
    }
    if (Math.max(duration, declaredDuration ?? 0) > MAX_VIDEO_SECONDS) {
      throw new Error(
        `Still over ${MAX_VIDEO_SECONDS} seconds after trimming — try a shorter clip.`
      )
    }
    const size = scaledVideoSize(width, height)
    if (width !== size.width || height !== size.height) {
      throw new Error("Couldn't resize the trimmed clip — try re-recording.")
    }
    return !!audio && !!(await new EncodedPacketSink(audio).getFirstPacket())
  })
}

export function verifyVideoDuration(file: Blob, signal?: AbortSignal) {
  if (!file.size) throw new Error("Couldn't verify that video. Record it again.")
  return withInput(file, signal, async (input) => {
    const video = await input.getPrimaryVideoTrack()
    if (
      !video ||
      !(await video.getCodec()) ||
      !(await new EncodedPacketSink(video).getFirstPacket())
    ) {
      throw new Error("Couldn't verify that video format. Record it again.")
    }
    const [duration, declared] = await Promise.all([
      input.computeDuration(),
      input.getDurationFromMetadata(),
    ])
    const seconds = Math.max(duration, declared ?? 0)
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new Error("Couldn't verify that video's duration. Record it again.")
    }
    return seconds
  })
}

export function verifyRecordedBlob(file: Blob) {
  if (!file.size) throw new Error('The recording was empty. Record again.')
  return withInput(file, undefined, async (input) => {
    const [video, audio, duration, declared] = await Promise.all([
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack(),
      input.computeDuration(),
      input.getDurationFromMetadata(),
    ])
    if (!video || !audio)
      throw new Error('The recording is missing video or microphone audio. Record again.')
    const [width, height, videoPacket, audioPacket] = await Promise.all([
      video.getDisplayWidth(),
      video.getDisplayHeight(),
      new EncodedPacketSink(video).getFirstPacket(),
      new EncodedPacketSink(audio).getFirstPacket(),
    ])
    if (
      !videoPacket ||
      !audioPacket ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      Math.max(width, height) < 1920 ||
      Math.min(width, height) < 1080
    ) {
      throw new Error('The recording did not contain verified 1080p video and audio. Record again.')
    }
    const seconds = Math.max(duration, declared ?? 0)
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new Error('The recording duration could not be verified. Record again.')
    }
    return { duration: seconds, width, height }
  })
}

export function convertTrimmedVideo(
  file: Blob,
  { start, end }: TrimRange,
  { signal, onProgress }: TrimOptions
): Promise<TrimResult> {
  return withInput(file, signal, async (input) => {
    const [video, audio, inputFormat, first] = await Promise.all([
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack(),
      input.getFormat(),
      input.getFirstTimestamp(),
    ])
    if (!video) throw new Error('No video track to trim')
    const [width, height] = await Promise.all([video.getDisplayWidth(), video.getDisplayHeight()])
    const size = scaledVideoSize(width, height)
    const origin = Math.max(0, first)
    const mp4 = new Mp4OutputFormat()
    const webm = new WebMOutputFormat()
    const targets = inputFormat === WEBM || inputFormat === MATROSKA ? [webm, mp4] : [mp4, webm]
    let failure: unknown
    for (const format of targets) {
      signal?.throwIfAborted()
      onProgress?.(0)
      const target = new BufferTarget()
      const output = new Output({ format, target })
      let conversion: Conversion | undefined
      const cancel = () => {
        void conversion?.cancel().catch(() => undefined)
      }
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        conversion = await Conversion.init({
          input,
          output,
          tracks: 'primary',
          trim: { start: start + origin, end: end + origin },
          copy: { boundaryPolicy: 'shrink', boundaryTolerance: 0.08 },
          video:
            width === size.width && height === size.height
              ? {}
              : { ...size, fit: 'fill', allowTransformationMetadata: false },
        })
        signal?.throwIfAborted()
        if (
          !conversion.isValid ||
          !conversion.utilizedTracks.includes(video) ||
          conversion.discardedTracks.some(({ track }) => track === video || track === audio)
        ) {
          throw new Error('Video or audio codec unavailable for trimming')
        }
        conversion.onProgress = (progress) => {
          if (!signal?.aborted) onProgress?.(Math.min(progress, 0.99))
        }
        await conversion.execute()
        signal?.throwIfAborted()
        if (!target.buffer) throw new Error('No output from video conversion')
        const blob = new Blob([target.buffer], { type: format.mimeType })
        const hasAudio = await verifyTrimmedBlob(blob, signal)
        if (audio && !hasAudio) throw new Error('Audio missing from video conversion')
        return { blob, hasAudio, sourceHasAudio: !!audio }
      } catch (e) {
        signal?.throwIfAborted()
        failure = e
      } finally {
        signal?.removeEventListener('abort', cancel)
        if (conversion && conversion.state !== 'done' && conversion.state !== 'canceled') {
          await conversion.cancel().catch(() => undefined)
        }
      }
    }
    throw failure
  })
}
