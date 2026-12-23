import { pickRecorderMime } from './capture'
import { MAX_VIDEO_SECONDS } from './media'

type Facing = 'user' | 'environment'

export function isFullHd(width: number | undefined, height: number | undefined): boolean {
  return (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    Math.max(width!, height!) >= 1920 &&
    Math.min(width!, height!) >= 1080
  )
}

export function fullHdCrop(width: number, height: number, outWidth: number, outHeight: number) {
  if (![width, height, outWidth, outHeight].every((value) => Number.isFinite(value) && value > 0)) {
    return null
  }
  const ratio = outWidth / outHeight
  const cropWidth = Math.min(width, height * ratio)
  const cropHeight = Math.min(height, width / ratio)
  if (cropWidth + 0.01 < outWidth || cropHeight + 0.01 < outHeight) return null
  return {
    x: (width - cropWidth) / 2,
    y: (height - cropHeight) / 2,
    width: cropWidth,
    height: cropHeight,
  }
}

export function cameraMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return 'Camera or microphone permission was denied. Allow both in Safari settings and try again.'
  }
  if (error instanceof DOMException) {
    return 'Camera or microphone is unavailable. Close other camera apps, check permissions, and try again.'
  }
  return error instanceof Error ? error.message : 'Camera unavailable. Close it and try again.'
}

export class IPhoneCamera {
  private camera: MediaStream | null = null
  private microphone: MediaStream | null = null
  private output: MediaStream | null = null
  private recorder: MediaRecorder | null = null
  private chunks: Blob[] = []
  private generation = 0
  private disposed = false
  private switching = false
  private finishing = false
  private frame = 0
  private videoFrame = 0
  private lastFrameAt = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private muteTimers = new Map<MediaStreamTrack, ReturnType<typeof setTimeout>>()
  private started = 0
  private invalidSince = 0
  private facing: Facing = 'environment'

  constructor(
    private video: HTMLVideoElement,
    private canvas: HTMLCanvasElement,
    private onError: (message: string) => void,
    private onResult: (blob: Blob) => void
  ) {}

  diagnostics() {
    const settings = this.camera?.getVideoTracks()[0]?.getSettings()
    return {
      facing: this.facing,
      reportedFacing: settings?.facingMode ?? 'unknown',
      track: `${settings?.width ?? '?'}×${settings?.height ?? '?'}`,
      frames: `${this.video.videoWidth}×${this.video.videoHeight}`,
      output: this.output ? `${this.canvas.width}×${this.canvas.height}` : 'not started',
    }
  }

  private stopStream(stream: MediaStream | null) {
    stream?.getTracks().forEach((track) => {
      clearTimeout(this.muteTimers.get(track))
      this.muteTimers.delete(track)
      track.onended = null
      track.onmute = null
      track.onunmute = null
      track.stop()
    })
  }

  private watch(track: MediaStreamTrack, label: string) {
    track.onended = () => this.fail(`${label} was interrupted. Record again.`)
    track.onmute = () => {
      if (label === 'Microphone') return this.fail('Microphone was interrupted. Record again.')
      clearTimeout(this.muteTimers.get(track))
      this.muteTimers.set(
        track,
        setTimeout(() => {
          if (track.muted) this.fail(`${label} was interrupted. Record again.`)
        }, 1500)
      )
    }
    track.onunmute = () => clearTimeout(this.muteTimers.get(track))
  }

  private async acquire(facing: Facing) {
    const generation = ++this.generation
    this.switching = true
    this.stopStream(this.camera)
    this.camera = null
    this.video.srcObject = null
    let stream: MediaStream | null = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { exact: facing },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      })
      if (this.disposed || generation !== this.generation) throw new DOMException('', 'AbortError')
      const track = stream.getVideoTracks()[0]
      if (!track) throw new Error('Camera did not provide a video track. Try again.')
      this.camera = stream
      this.video.srcObject = stream
      await this.video.play()
      await this.waitForFullHd(track, generation, facing)
      if (this.disposed || generation !== this.generation) throw new DOMException('', 'AbortError')
      if (
        this.recorder?.state === 'recording' &&
        !fullHdCrop(
          this.video.videoWidth,
          this.video.videoHeight,
          this.canvas.width,
          this.canvas.height
        )
      ) {
        throw new Error(
          'Camera orientation changed. Keep the phone in one orientation and record again.'
        )
      }
      this.watch(track, 'Camera')
      this.facing = facing
      this.switching = false
      this.monitorFrames(generation)
    } catch (error) {
      this.stopStream(stream)
      if (this.camera === stream) this.camera = null
      if (generation === this.generation) this.switching = false
      throw error
    }
  }

  private monitorFrames(generation: number) {
    this.video.cancelVideoFrameCallback(this.videoFrame)
    this.lastFrameAt = performance.now()
    const observe: VideoFrameRequestCallback = (_now, metadata) => {
      if (this.disposed || generation !== this.generation) return
      if (!isFullHd(metadata.width, metadata.height)) {
        this.fail('Camera frames dropped below 1080p. Record again.')
        return
      }
      this.lastFrameAt = performance.now()
      this.videoFrame = this.video.requestVideoFrameCallback(observe)
    }
    this.videoFrame = this.video.requestVideoFrameCallback(observe)
  }

  private async waitForFullHd(track: MediaStreamTrack, generation: number, facing: Facing) {
    if (
      typeof this.video.requestVideoFrameCallback !== 'function' ||
      typeof this.video.cancelVideoFrameCallback !== 'function'
    ) {
      throw new Error('This browser cannot verify camera frames. Try Safari on a supported iPhone.')
    }
    const deadline = performance.now() + 8000
    let validSince = 0
    let frames = 0
    let frameAt = 0
    let frameValid = false
    let callback = 0
    const observe: VideoFrameRequestCallback = (_now, metadata) => {
      if (this.disposed || generation !== this.generation) return
      frames++
      frameAt = performance.now()
      frameValid = isFullHd(metadata.width, metadata.height)
      callback = this.video.requestVideoFrameCallback(observe)
    }
    callback = this.video.requestVideoFrameCallback(observe)
    try {
      while (!this.disposed && generation === this.generation && performance.now() < deadline) {
        const settings = track.getSettings()
        const valid =
          track.readyState === 'live' &&
          settings.facingMode === facing &&
          frames >= 2 &&
          frameValid &&
          performance.now() - frameAt < 500 &&
          this.video.readyState >= 2 &&
          isFullHd(settings.width, settings.height) &&
          isFullHd(this.video.videoWidth, this.video.videoHeight)
        if (valid) {
          validSince ||= performance.now()
          if (performance.now() - validSince >= 300) return
        } else validSince = 0
        await new Promise<void>((resolve) => setTimeout(resolve, 50))
      }
      if (this.disposed || generation !== this.generation) throw new DOMException('', 'AbortError')
      if (track.getSettings().facingMode !== facing) {
        throw new Error('Could not verify the selected camera. Try Safari or another iPhone.')
      }
      throw new Error(
        'This camera did not provide verified 1080p video. Close and try another device.'
      )
    } finally {
      this.video.cancelVideoFrameCallback(callback)
    }
  }

  async open() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        'Camera requires a secure HTTPS connection. Open this page over HTTPS and try again.'
      )
    }
    if (typeof MediaRecorder === 'undefined' || typeof this.canvas.captureStream !== 'function') {
      throw new Error(
        'Video recording is unavailable in this browser. Try Safari on a supported iPhone.'
      )
    }
    await this.acquire(this.facing)
  }

  async flip() {
    if (this.switching || this.finishing || this.disposed) return
    try {
      await this.acquire(this.facing === 'user' ? 'environment' : 'user')
      if (this.microphone && this.recorder?.state === 'inactive') this.prepareRecorder()
    } catch (error) {
      if (!this.disposed) this.fail(cameraMessage(error))
    }
  }

  async prepare() {
    if (this.disposed || this.switching || this.microphone || !this.camera) return
    const generation = this.generation
    let mic: MediaStream | null = null
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      if (this.disposed || generation !== this.generation) throw new DOMException('', 'AbortError')
      const audio = mic.getAudioTracks()[0]
      if (!audio || audio.readyState !== 'live' || audio.muted)
        throw new Error('Microphone unavailable. Try again.')
      this.microphone = mic
      this.watch(audio, 'Microphone')
      this.prepareRecorder()
    } catch (error) {
      this.stopStream(mic)
      if (!this.disposed) this.fail(cameraMessage(error))
    }
  }

  private prepareRecorder() {
    const audio = this.microphone?.getAudioTracks()[0]
    if (!audio || audio.readyState !== 'live' || audio.muted) {
      throw new Error('Microphone unavailable. Try again.')
    }
    cancelAnimationFrame(this.frame)
    if (this.output) {
      for (const track of this.output.getVideoTracks()) {
        clearTimeout(this.muteTimers.get(track))
        this.muteTimers.delete(track)
        track.onended = null
        track.onmute = null
        track.onunmute = null
        track.stop()
      }
    }
    let mime: string | null = null
    try {
      if (MediaRecorder.isTypeSupported('video/mp4')) mime = 'video/mp4'
    } catch {
      mime = null
    }
    mime ??= pickRecorderMime((type) => MediaRecorder.isTypeSupported(type))
    if (!mime) throw new Error('No supported video recording format is available in this browser.')
    const settings = this.camera?.getVideoTracks()[0]?.getSettings()
    if (settings?.facingMode !== this.facing || !isFullHd(settings?.width, settings?.height)) {
      throw new Error('Could not verify the selected 1080p camera. Record again.')
    }
    const scale = Math.min(1, 1920 / Math.max(this.video.videoWidth, this.video.videoHeight))
    this.canvas.width = Math.floor((this.video.videoWidth * scale) / 2) * 2
    this.canvas.height = Math.floor((this.video.videoHeight * scale) / 2) * 2
    if (!isFullHd(this.canvas.width, this.canvas.height)) {
      throw new Error('This camera did not provide verified 1080p video. Record again.')
    }
    this.draw()
    if (this.disposed) throw new DOMException('', 'AbortError')
    this.output = this.canvas.captureStream(30)
    if (!this.output.getVideoTracks().length)
      throw new Error('Canvas video capture is unavailable.')
    this.watch(this.output.getVideoTracks()[0], 'Canvas video')
    this.output.addTrack(audio)
    const recorder = new MediaRecorder(this.output, { mimeType: mime })
    this.recorder = recorder
    this.chunks = []
    recorder.ondataavailable = (event) => {
      if (event.data.size) this.chunks.push(event.data)
    }
    recorder.onerror = () => this.fail('Video recording failed. Record again.')
    recorder.onstop = () => {
      if (this.disposed) return
      if (!this.finishing) return this.fail('Video recording stopped unexpectedly. Record again.')
      if (audio.muted || audio.readyState !== 'live') {
        return this.fail('Microphone was interrupted. Record again.')
      }
      const blob = new Blob(this.chunks, { type: (recorder.mimeType || mime).split(';')[0] })
      this.cleanup()
      if (!blob.size) this.onError('The recording was empty. Record again.')
      else this.onResult(blob)
    }
  }

  start(): boolean {
    if (this.disposed || this.switching || !this.recorder || this.recorder.state !== 'inactive')
      return false
    const audio = this.microphone?.getAudioTracks()[0]
    if (!audio || audio.muted || audio.readyState !== 'live') {
      this.fail('Microphone was interrupted. Record again.')
      return false
    }
    if (performance.now() - this.lastFrameAt > 2000) {
      this.fail('Camera frames stopped. Close and record again.')
      return false
    }
    try {
      this.started = performance.now()
      this.recorder.start()
      this.timer = setTimeout(() => this.stop(), MAX_VIDEO_SECONDS * 1000 - 250)
      return true
    } catch (error) {
      this.fail(cameraMessage(error))
      return false
    }
  }

  private draw = () => {
    if (this.disposed) return
    if (!this.switching && this.camera) {
      const track = this.camera.getVideoTracks()[0]
      const settings = track?.getSettings()
      const valid =
        track?.readyState === 'live' &&
        settings?.facingMode === this.facing &&
        isFullHd(settings?.width, settings?.height) &&
        isFullHd(this.video.videoWidth, this.video.videoHeight)
      if (valid) {
        this.invalidSince = 0
        if (this.recorder?.state === 'recording' && performance.now() - this.lastFrameAt > 2000) {
          return this.fail('Camera frames stopped. Close and record again.')
        }
        const ctx = this.canvas.getContext('2d')
        if (!ctx) return this.fail('Canvas recording is unavailable. Record again.')
        const crop = fullHdCrop(
          this.video.videoWidth,
          this.video.videoHeight,
          this.canvas.width,
          this.canvas.height
        )
        if (!crop)
          return this.fail(
            'Camera orientation changed. Keep the phone in one orientation and record again.'
          )
        try {
          ctx.drawImage(
            this.video,
            crop.x,
            crop.y,
            crop.width,
            crop.height,
            0,
            0,
            this.canvas.width,
            this.canvas.height
          )
        } catch {
          return this.fail('Camera frame could not be recorded. Record again.')
        }
      } else {
        this.invalidSince ||= performance.now()
        if (performance.now() - this.invalidSince > 1500) {
          return this.fail('Camera facing or resolution changed. Record again.')
        }
      }
    }
    if (
      this.recorder?.state === 'recording' &&
      performance.now() - this.started >= MAX_VIDEO_SECONDS * 1000
    )
      this.stop()
    this.frame = requestAnimationFrame(this.draw)
  }

  stop() {
    if (!this.recorder || this.finishing || this.disposed) return
    if (this.switching) return this.fail('Camera switch did not finish. Record again.')
    const audio = this.microphone?.getAudioTracks()[0]
    if (!audio || audio.muted || audio.readyState !== 'live')
      return this.fail('Microphone was interrupted. Record again.')
    if (performance.now() - this.lastFrameAt > 2000)
      return this.fail('Camera frames stopped. Close and record again.')
    const track = this.camera?.getVideoTracks()[0]
    const settings = track?.getSettings()
    if (
      track?.readyState !== 'live' ||
      settings?.facingMode !== this.facing ||
      !isFullHd(settings?.width, settings?.height) ||
      !isFullHd(this.video.videoWidth, this.video.videoHeight) ||
      !fullHdCrop(
        this.video.videoWidth,
        this.video.videoHeight,
        this.canvas.width,
        this.canvas.height
      )
    ) {
      return this.fail('Camera orientation or resolution changed. Record again.')
    }
    this.finishing = true
    clearTimeout(this.timer)
    if (this.recorder.state !== 'inactive') {
      this.recorder.stop()
      this.timer = setTimeout(() => this.fail('Could not finish recording. Record again.'), 10_000)
    } else this.fail('Video recording stopped unexpectedly. Record again.')
  }

  fail(message: string) {
    if (this.disposed) return
    this.cleanup()
    this.onError(message)
  }

  cleanup() {
    if (this.disposed) return
    this.disposed = true
    this.generation++
    clearTimeout(this.timer)
    for (const timer of this.muteTimers.values()) clearTimeout(timer)
    this.muteTimers.clear()
    cancelAnimationFrame(this.frame)
    if (typeof this.video.cancelVideoFrameCallback === 'function') {
      this.video.cancelVideoFrameCallback(this.videoFrame)
    }
    if (this.recorder) {
      this.recorder.onstop = null
      this.recorder.onerror = null
      this.recorder.ondataavailable = null
      if (this.recorder.state !== 'inactive') this.recorder.stop()
    }
    this.stopStream(this.camera)
    this.stopStream(this.microphone)
    this.stopStream(this.output)
    this.video.srcObject = null
  }
}
