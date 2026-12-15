<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import {
    MAX_CAPTURE_SECONDS,
    MAX_TRIM_SECONDS,
    MIN_TRIM_SECONDS,
    captureReviewBounds,
    captureSupported,
    clampTrim,
    needsTrim,
    openCameraPreview,
    startCameraRecorder,
    trimFilmstrip,
    trimVideo,
    type CameraPreview,
    type CameraRecorder,
  } from '../lib/capture'
  import {
    MAX_VIDEO_BYTES,
    videoDurationSeconds,
    VideoDurationUnverifiedError,
    fmtSeconds,
  } from '../lib/media'
  import ApprovedIcon from '../lib/icons/ApprovedIcon.svelte'
  import MovieCameraDarkIcon from '../lib/icons/MovieCameraDarkIcon.svelte'
  import MovieCameraLightIcon from '../lib/icons/MovieCameraLightIcon.svelte'
  import RecordDarkIcon from '../lib/icons/RecordDarkIcon.svelte'
  import RecordLightIcon from '../lib/icons/RecordLightIcon.svelte'
  import ScissorsDarkIcon from '../lib/icons/ScissorsDarkIcon.svelte'
  import ScissorsLightIcon from '../lib/icons/ScissorsLightIcon.svelte'
  import StopDarkIcon from '../lib/icons/StopDarkIcon.svelte'
  import StopLightIcon from '../lib/icons/StopLightIcon.svelte'
  import TrimSlider from './TrimSlider.svelte'

  let {
    ondone,
    onclose,
  }: {
    ondone: (blob: Blob) => void
    onclose: () => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const MovieCameraIcon = $derived(darkScheme.current ? MovieCameraDarkIcon : MovieCameraLightIcon)
  const RecordIcon = $derived(darkScheme.current ? RecordDarkIcon : RecordLightIcon)
  const ScissorsIcon = $derived(darkScheme.current ? ScissorsDarkIcon : ScissorsLightIcon)
  const StopIcon = $derived(darkScheme.current ? StopDarkIcon : StopLightIcon)

  type Phase =
    'starting' | 'ready' | 'recording' | 'review' | 'processing' | 'encoded' | 'error' | 'fallback'

  const canCapture = captureSupported()
  let alive = true
  let cameraRequest = 0
  let phase = $state<Phase>(canCapture ? 'starting' : 'fallback')
  let error = $state<string | null>(null)
  let camera = $state.raw<CameraPreview | null>(null)
  let rec = $state.raw<CameraRecorder | null>(null)
  let remaining = $state(MAX_CAPTURE_SECONDS)
  let blob = $state<Blob | null>(null)
  let blobUrl = $state<string | null>(null)
  let duration = $state(0)
  let captureRequiresTrim = $state(false)
  let trim = $state({ start: 0, end: 0 })
  let editing = $state(false)
  let frames = $state.raw<string[]>([])
  let filmstrip: AbortController | undefined
  let metadataRead: AbortController | undefined
  let encoding: AbortController | undefined
  let progress = $state(0)
  let encoded = $state.raw<Blob | null>(null)
  let encodedUrl = $state<string | null>(null)
  let encodedReady = $state(false)
  let audioLost = $state(false)
  let preview = $state<HTMLVideoElement | null>(null)
  let previewFrame = 0
  let pendingSeek: number | undefined
  let reading = $state(false)
  let camEl = $state<HTMLVideoElement | null>(null)
  let pickInput = $state<HTMLInputElement | null>(null)

  const mustTrim = $derived(captureRequiresTrim || needsTrim(duration))
  const trimmed = $derived(mustTrim || trim.start > 0 || trim.end < duration)
  const ringPct = $derived(((MAX_CAPTURE_SECONDS - remaining) / MAX_CAPTURE_SECONDS) * 100)
  const ringColor = $derived(remaining < 5 ? 'var(--red)' : 'var(--green)')
  const frameTimes = $derived(Array.from({ length: 10 }, (_, i) => ((i + 0.5) * duration) / 10))

  function openTrim() {
    if (!blob || editing) return
    editing = true
    seekPreview(trim.start)
    filmstrip?.abort()
    const request = new AbortController()
    filmstrip = request
    void trimFilmstrip(blob, frameTimes, request.signal)
      .then((images) => {
        if (!request.signal.aborted) frames = images
      })
      .catch(() => undefined)
  }

  function closeTrim() {
    editing = false
    filmstrip?.abort()
    frames = []
    trim = { start: 0, end: duration }
    error = null
  }

  function seekPreview(time: number) {
    pendingSeek = time
    if (!preview) return
    preview.pause()
    if (!preview.readyState) return
    preview.currentTime = time
    pendingSeek = undefined
  }

  function changeTrim(range: typeof trim, edge: keyof typeof trim) {
    trim = range
    seekPreview(range[edge])
  }

  function enforceLoop() {
    if (!editing || !preview || preview.paused || preview.seeking) return
    if (preview.currentTime < trim.start || preview.currentTime >= trim.end) {
      preview.currentTime = trim.start
    }
  }

  function stopLoop() {
    cancelAnimationFrame(previewFrame)
    previewFrame = 0
  }

  function loopFrame() {
    enforceLoop()
    previewFrame = editing && preview && !preview.paused ? requestAnimationFrame(loopFrame) : 0
  }

  function startLoop() {
    stopLoop()
    loopFrame()
  }

  function repeatPreview() {
    if (!editing || !preview) return
    preview.currentTime = trim.start
    void preview.play().catch(() => undefined)
  }

  $effect(() => {
    const el = camEl
    const stream = camera?.stream
    if (!el || !stream) return
    el.srcObject = stream
    return () => {
      el.srcObject = null
    }
  })

  $effect(() => {
    const tracks = camera?.stream.getTracks()
    if (!tracks) return
    for (const track of tracks) track.addEventListener('ended', pausePreview)
    return () => {
      for (const track of tracks) track.removeEventListener('ended', pausePreview)
    }
  })

  onMount(() => {
    const onVisibilityChange = () => {
      if (document.hidden) pausePreview()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', pausePreview)
    if (canCapture) void openCamera()
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', pausePreview)
    }
  })

  onDestroy(() => {
    alive = false
    teardown()
  })

  // Revoke the object URL whenever it changes or the screen unmounts.
  $effect(() => {
    const url = blobUrl
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  })

  $effect(() => {
    const url = encodedUrl
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  })

  function teardown() {
    metadataRead?.abort()
    filmstrip?.abort()
    encoding?.abort()
    stopLoop()
    editing = false
    frames = []
    pendingSeek = undefined
    encoded = null
    encodedUrl = null
    if (rec) rec.cancel()
    else camera?.close()
    rec = null
    camera = null
    blob = null
    blobUrl = null
  }

  // Screen exit: drop the recorder synchronously so a pending recording await
  // can never promote a cancelled take to review.
  function cancelCapture() {
    alive = false
    teardown()
    onclose()
  }

  function cameraErrorMessage(e: unknown): string {
    const name = e instanceof DOMException ? e.name : ''
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return 'Camera access was blocked. Allow camera access in your browser settings, or use the camera app option below.'
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      return 'No usable camera was found on this device.'
    }
    return "Couldn't start the camera — try again, or use the camera app option below."
  }

  function pausePreview() {
    if (phase !== 'ready' && phase !== 'starting') return
    cameraRequest++
    fail('Camera paused. Try the camera again when you’re ready.')
  }

  async function openCamera() {
    const request = ++cameraRequest
    error = null
    phase = 'starting'
    if (document.hidden) {
      pausePreview()
      return
    }
    try {
      const preview = await openCameraPreview()
      if (!alive || request !== cameraRequest) {
        preview.close()
        return
      }
      camera = preview
      if (
        document.hidden ||
        preview.stream.getTracks().some((track) => track.readyState === 'ended')
      ) {
        pausePreview()
        return
      }
      phase = 'ready'
    } catch (e) {
      if (!alive || request !== cameraRequest) return
      if (e instanceof Error && e.name === 'CaptureUnsupportedError') {
        phase = 'fallback'
        return
      }
      error = cameraErrorMessage(e)
      phase = 'error'
    }
  }

  async function beginRecording() {
    if (!camera || phase !== 'ready') return
    if (document.hidden) {
      pausePreview()
      return
    }
    error = null
    let current: CameraRecorder
    try {
      current = startCameraRecorder(camera)
    } catch (e) {
      camera = null
      fail(e instanceof Error ? e.message : 'Recording failed — try again.')
      return
    }
    rec = current
    phase = 'recording'
    const updateRemaining = () => {
      remaining = Math.max(0, Math.ceil(MAX_CAPTURE_SECONDS - current.elapsedSeconds))
    }
    updateRemaining()
    const ticker = setInterval(updateRemaining, 100)
    let backstop: ReturnType<typeof setTimeout> | undefined
    let result: Blob | null
    try {
      result = await Promise.race([
        current.done,
        new Promise<never>((_, reject) => {
          backstop = setTimeout(
            () => reject(new Error("Recording didn't finish — try again.")),
            (MAX_CAPTURE_SECONDS + 10) * 1000
          )
        }),
      ])
    } catch (e) {
      if (alive) fail(e instanceof Error ? e.message : 'Recording failed — try again.')
      return
    } finally {
      clearTimeout(backstop)
      clearInterval(ticker)
    }
    if (!alive || !result) return
    if (current.stoppedFor === 'background' && current.elapsedSeconds < 1) {
      fail('Recording was interrupted — try again.')
      return
    }
    if (result.size === 0) {
      fail('Nothing was captured — try again.')
      return
    }
    rec = null
    camera = null
    await openReview(result, current.elapsedSeconds)
  }

  function fail(msg: string) {
    teardown()
    error = msg
    phase = 'error'
  }

  async function openReview(raw: Blob, capturedElapsed: number) {
    error = null
    blob = raw
    blobUrl = URL.createObjectURL(raw)
    phase = 'review'
    reading = true
    const request = new AbortController()
    metadataRead = request
    const metadata = await videoDurationSeconds(raw, undefined, request.signal).catch(() => null)
    if (!alive || request.signal.aborted) return
    const bounds = captureReviewBounds(capturedElapsed, metadata)
    captureRequiresTrim = bounds.mustTrim
    prepareReview(bounds.duration)
  }

  function prepareReview(seconds: number) {
    duration = seconds
    reading = false
    trim = clampTrim(0, seconds, seconds) ?? { start: 0, end: Math.min(seconds, MAX_TRIM_SECONDS) }
    if (mustTrim || (blob && blob.size > MAX_VIDEO_BYTES)) openTrim()
  }

  async function onPick(e: Event) {
    const input = e.target as HTMLInputElement
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    error = null
    captureRequiresTrim = false
    reading = true
    phase = 'review'
    blob = f
    blobUrl = URL.createObjectURL(f)
    const request = new AbortController()
    metadataRead = request
    try {
      const d = await videoDurationSeconds(f, undefined, request.signal)
      if (!alive || request.signal.aborted) return
      prepareReview(d)
    } catch (e) {
      if (!alive || request.signal.aborted) return
      teardown()
      reading = false
      error =
        e instanceof VideoDurationUnverifiedError
          ? e.message
          : "Couldn't read that video — try a different one."
      phase = 'fallback'
    }
  }

  async function useClip() {
    if (!blob || reading || phase !== 'review') return
    if (!trimmed) {
      if (blob.size > MAX_VIDEO_BYTES) {
        error = 'That video is over 50 MB — trim it shorter and retry.'
        return
      }
      finish(blob)
      return
    }
    error = null
    progress = 0
    stopLoop()
    preview?.pause()
    phase = 'processing'
    const request = new AbortController()
    encoding = request
    try {
      const result = await trimVideo(blob, trim.start, trim.end, {
        signal: request.signal,
        onProgress: (fraction) => {
          if (!request.signal.aborted) progress = Math.round(fraction * 100)
        },
      })
      if (!alive || request.signal.aborted) return
      audioLost = !result.hasAudio && result.sourceHasAudio !== false
      if (audioLost && !mustTrim) {
        phase = 'review'
        error =
          "This browser can't keep sound while trimming. Post the full video instead, or re-record."
        return
      }
      encodedReady = false
      encoded = result.blob
      encodedUrl = URL.createObjectURL(result.blob)
      phase = 'encoded'
    } catch (e) {
      if (!alive || request.signal.aborted) return
      phase = 'review'
      error = e instanceof Error ? e.message : "Couldn't trim that video — try again."
    } finally {
      if (encoding === request) encoding = undefined
    }
  }

  function editTrim() {
    encoding?.abort()
    encoded = null
    encodedUrl = null
    pendingSeek = trim.start
    error = null
    phase = 'review'
  }

  function encodedError() {
    encodedReady = false
    error = "Couldn't play the trimmed clip — edit the trim or re-record."
  }

  function checkEncodedPreview(video: HTMLVideoElement) {
    if (!video.videoWidth || (Number.isFinite(video.duration) && needsTrim(video.duration))) {
      encodedError()
    } else {
      encodedReady = true
    }
  }

  function finish(b: Blob) {
    const deliver = b
    teardown()
    ondone(deliver)
  }

  function rerecord() {
    teardown()
    error = null
    if (canCapture) void openCamera()
    else phase = 'fallback'
  }
</script>

<div class="card capture">
  <div class="capture-head">
    <h2><MovieCameraIcon /> Record video</h2>
    <button class="btn btn-secondary btn-sm" type="button" onclick={cancelCapture}>Cancel</button>
  </div>

  {#if phase === 'starting'}
    <p class="muted" style="text-align:center">Starting camera…</p>
  {:else if phase === 'ready' || phase === 'recording'}
    <div class="live-wrap">
      <!-- svelte-ignore a11y_media_has_caption -->
      <video class="live" bind:this={camEl} autoplay muted playsinline></video>
      {#if phase === 'recording'}
        <div
          class="ring"
          style:--p={ringPct}
          style:--ring-color={ringColor}
          role="timer"
          aria-label="Recording timer: {remaining} seconds remaining"
        >
          <div class="ring-inner">{fmtSeconds(remaining)}</div>
        </div>
      {/if}
    </div>
    {#if phase === 'ready'}
      <button class="btn btn-primary" type="button" onclick={beginRecording}>
        <RecordIcon /> Record (up to {MAX_CAPTURE_SECONDS}s)
      </button>
      <p class="muted tiny">Trim clips over {MAX_TRIM_SECONDS}s.</p>
    {:else}
      <button class="btn btn-danger" type="button" onclick={() => rec?.stop('manual')}>
        <StopIcon /> Stop
      </button>
    {/if}
  {:else if phase === 'review'}
    {#if reading}
      <p class="muted" style="text-align:center">Reading video…</p>
    {:else}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video
        class="preview"
        data-preview="source"
        src={blobUrl}
        bind:this={preview}
        controls
        playsinline
        onloadedmetadata={() => {
          if (pendingSeek !== undefined) seekPreview(pendingSeek)
        }}
        onplay={startLoop}
        onpause={stopLoop}
        ontimeupdate={enforceLoop}
        onended={repeatPreview}
      ></video>
      {#if editing && duration > MIN_TRIM_SECONDS}
        <div class="trim-tools">
          <div class="filmstrip" role="group" aria-label="Clip thumbnails">
            {#each frames as frame, i (i)}
              <button
                type="button"
                data-time={frameTimes[i]}
                aria-label="Seek to {frameTimes[i].toFixed(1)} seconds"
                onclick={() => seekPreview(frameTimes[i])}
              >
                <img src={frame} alt="" width="80" height="80" />
              </button>
            {/each}
          </div>
          <TrimSlider {duration} range={trim} onchange={changeTrim} />
          <p class="muted tiny trim-note">
            Clip: {trim.start.toFixed(1)}s to {trim.end.toFixed(1)}s ({(
              trim.end - trim.start
            ).toFixed(1)}s of {duration.toFixed(1)}s)
          </p>
        </div>
      {/if}
      {#if mustTrim}
        <p class="muted tiny">Drag the handles to keep {MAX_TRIM_SECONDS}s or less.</p>
      {/if}
      {#if blob && blob.size > MAX_VIDEO_BYTES && !trimmed}
        <p class="error-box">That video is over 50 MB — trim it shorter and retry.</p>
      {/if}
      {#if !mustTrim && duration > MIN_TRIM_SECONDS}
        {#if editing}
          <button class="btn btn-secondary" type="button" onclick={closeTrim}>Clear trim</button>
        {:else}
          <button class="btn btn-secondary" type="button" onclick={openTrim}>
            <ScissorsIcon /> Trim video
          </button>
        {/if}
      {/if}
      <button class="btn btn-primary" type="button" onclick={useClip}>
        {#if trimmed}
          <ScissorsIcon /> Preview trimmed clip
        {:else}
          <ApprovedIcon /> Use this video
        {/if}
      </button>
      <button class="btn btn-secondary" type="button" onclick={rerecord}>↺ Re-record</button>
    {/if}
  {:else if phase === 'processing'}
    <label class="trim-progress">
      Processing trimmed clip… {progress}%
      <progress max="100" value={progress}></progress>
    </label>
    <button class="btn btn-secondary" type="button" onclick={editTrim}>Cancel trim</button>
  {:else if phase === 'encoded'}
    <!-- svelte-ignore a11y_media_has_caption -->
    <video
      class="preview"
      data-preview="encoded"
      src={encodedUrl}
      controls
      playsinline
      onloadedmetadata={(e) => checkEncodedPreview(e.currentTarget)}
      ondurationchange={(e) => {
        if (encodedReady && needsTrim(e.currentTarget.duration)) encodedError()
      }}
      onerror={encodedError}
    ></video>
    {#if audioLost}
      <p class="muted tiny">This browser couldn't keep sound in the trimmed clip.</p>
    {/if}
    <button
      class="btn btn-primary"
      type="button"
      disabled={!encodedReady}
      onclick={() => {
        if (encodedReady && encoded) finish(encoded)
      }}
    >
      <ApprovedIcon /> Use trimmed clip
    </button>
    <button class="btn btn-secondary" type="button" onclick={editTrim}>Edit trim</button>
    <button class="btn btn-secondary" type="button" onclick={rerecord}>↺ Re-record</button>
  {:else if phase === 'fallback'}
    <p class="muted">In-app recording unavailable; use your camera instead.</p>
    <button class="btn btn-primary" type="button" onclick={() => pickInput!.click()}>
      <MovieCameraIcon /> Open camera / choose video
    </button>
    <input bind:this={pickInput} type="file" accept="video/*" hidden onchange={onPick} />
  {:else if phase === 'error'}
    {#if error}<p class="error-box">{error}</p>{/if}
    <button class="btn btn-secondary" type="button" onclick={() => void openCamera()}>
      Try camera again
    </button>
    <button class="btn btn-primary" type="button" onclick={() => pickInput!.click()}>
      <MovieCameraIcon /> Open camera / choose video
    </button>
    <input bind:this={pickInput} type="file" accept="video/*" hidden onchange={onPick} />
  {/if}

  {#if error && phase !== 'error'}
    <p class="error-box">{error}</p>
  {/if}
</div>

<style>
  .capture {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }

  .capture-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }

  .capture-head h2 {
    margin: 0;
    font-size: 1.05rem;
  }

  .live,
  .preview {
    width: 100%;
    max-height: 50dvh;
    border-radius: 12px;
    background: #000;
    object-fit: contain;
    aspect-ratio: 3 / 4;
    max-inline-size: 100%;
    block-size: auto;
  }

  .preview {
    aspect-ratio: auto;
    max-height: 40dvh;
  }

  .live-wrap {
    position: relative;
  }

  .ring {
    --p: 0;
    position: absolute;
    right: 10px;
    bottom: 10px;
    width: 76px;
    height: 76px;
    border-radius: 50%;
    background: conic-gradient(
      var(--ring-color, var(--green)) calc(var(--p) * 1%),
      var(--card-soft) 0
    );
    display: grid;
    place-items: center;
    box-shadow: var(--shadow-md);
  }

  .ring-inner {
    width: 60px;
    height: 60px;
    border-radius: 50%;
    background: var(--card);
    display: grid;
    place-items: center;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    font-size: 0.95rem;
  }

  .filmstrip {
    display: grid;
    grid-template-columns: repeat(10, minmax(0, 1fr));
    min-height: var(--target-size);
    margin-inline: 22px;
    background: var(--card-soft);
    border-radius: 6px;
  }

  .filmstrip button {
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
  }

  .filmstrip button:focus-visible {
    z-index: 1;
    outline: 2px solid var(--text);
  }

  .filmstrip img {
    display: block;
    width: 100%;
    height: var(--target-size);
    object-fit: cover;
  }

  .trim-progress {
    display: grid;
    gap: 6px;
    text-align: center;
  }

  .trim-progress progress {
    width: 100%;
  }

  .trim-note {
    margin: 0;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
</style>
