<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import {
    MAX_CAPTURE_SECONDS,
    MAX_TRIM_SECONDS,
    captureReviewBounds,
    captureSupported,
    clampTrim,
    needsTrim,
    openCameraPreview,
    startCameraRecorder,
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

  type Phase = 'starting' | 'ready' | 'recording' | 'review' | 'processing' | 'error' | 'fallback'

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
  let reading = $state(false)
  let camEl = $state<HTMLVideoElement | null>(null)
  let pickInput = $state<HTMLInputElement | null>(null)

  // "Trimmed" routes delivery through the re-encode: mandatory takes
  // (unverified metadata or over the 30s cap) always re-encode — their clamped
  // window is the structural ≤30s guarantee — and short takes post raw unless
  // the player moved a handle.
  const trimmed = $derived(
    captureRequiresTrim || needsTrim(duration) || trim.start > 0.05 || trim.end < duration - 0.05
  )
  // Output cap: a take longer than 30s (in-app 60s max, or a camera-app
  // fallback file) cannot post untrimmed.
  const mustTrim = $derived(captureRequiresTrim || needsTrim(duration))
  // Guard only: the clamped trim state makes this unreachable, but a >30s
  // window must never post silently if the clamp above ever regresses.
  const blocked = $derived(mustTrim && !trimmed)
  const ringPct = $derived(((MAX_CAPTURE_SECONDS - remaining) / MAX_CAPTURE_SECONDS) * 100)
  const ringColor = $derived(remaining < 5 ? 'var(--red)' : 'var(--green)')
  // Kept-region highlight on the shared bar: percent offsets inside the drawn
  // track (width aligns with the thumbs' travel, see the styles below).
  const kept = $derived(
    duration > 0
      ? {
          left: (trim.start / duration) * 100,
          width: Math.max(0, ((trim.end - trim.start) / duration) * 100),
        }
      : { left: 0, width: 0 }
  )

  // One bar, two handles: a dragged start handle pins at the end handle, and
  // a dragged end handle clamps back to the 30s output window (clampTrim) —
  // nothing the UI does can select a clip longer than the cap.
  function dragStart(v: number) {
    const r = clampTrim(Math.min(v, trim.end), trim.end, duration)
    if (r) trim = r
  }

  function dragEnd(v: number) {
    const r = clampTrim(trim.start, Math.max(v, trim.start), duration)
    if (r) trim = r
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

  function teardown() {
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
    const metadata = await videoDurationSeconds(raw).catch(() => null)
    if (!alive) return
    const bounds = captureReviewBounds(capturedElapsed, metadata)
    duration = bounds.duration
    captureRequiresTrim = bounds.mustTrim
    reading = false
    trim = clampTrim(0, duration, duration) ?? {
      start: 0,
      end: Math.min(duration, MAX_TRIM_SECONDS),
    }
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
    try {
      const d = await videoDurationSeconds(f)
      if (!alive) return
      duration = d
      reading = false
      trim = clampTrim(0, d, d) ?? { start: 0, end: Math.min(d, MAX_TRIM_SECONDS) }
    } catch (e) {
      if (!alive) return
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
    // Mandatory trim: a take over 30s can only leave through the trim path.
    if (blocked) {
      error = `Trim to ${MAX_TRIM_SECONDS}s to post`
      return
    }
    if (!trimmed) {
      if (blob.size > MAX_VIDEO_BYTES) {
        error = 'That video is over 50 MB — trim it shorter and retry.'
        return
      }
      finish(blob)
      return
    }
    error = null
    phase = 'processing'
    try {
      const result = await trimVideo(blob, trim.start, trim.end)
      if (!alive) return
      if (result.blob.size === 0) throw new Error("Couldn't trim that video — try again.")
      if (result.blob.size > MAX_VIDEO_BYTES) {
        phase = 'review'
        error = 'Still over 50 MB after trimming — try a shorter clip.'
        return
      }
      if (!result.hasAudio && !mustTrim) {
        phase = 'review'
        error =
          "This browser can't keep sound while trimming. Post the full video instead, or re-record."
        return
      }
      // Last resort when a trim is the only way to fit the 30s cap: a silent
      // clip beats a rejected one.
      finish(result.blob)
    } catch (e) {
      if (!alive) return
      phase = 'review'
      error = e instanceof Error ? e.message : "Couldn't trim that video — try again."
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
      <video class="preview" src={blobUrl} controls playsinline></video>
      <div class="trim-bar">
        <div class="track" aria-hidden="true">
          <div class="kept" style:left="{kept.left}%" style:width="{kept.width}%"></div>
        </div>
        <input
          class="thumb-start"
          type="range"
          min="0"
          max={duration}
          step="0.1"
          value={trim.start}
          aria-label="Clip start time"
          oninput={(e) => dragStart(Number((e.currentTarget as HTMLInputElement).value))}
        />
        <input
          class="thumb-end"
          type="range"
          min="0"
          max={duration}
          step="0.1"
          value={trim.end}
          aria-label="Clip end time"
          oninput={(e) => dragEnd(Number((e.currentTarget as HTMLInputElement).value))}
        />
      </div>
      <p class="muted tiny trim-note">
        Clip: {fmtSeconds(trim.start)} → {fmtSeconds(trim.end)} ({fmtSeconds(trim.end - trim.start)} of
        {fmtSeconds(duration)})
      </p>
      {#if mustTrim}
        <p class="muted tiny">Drag the handles to keep {MAX_TRIM_SECONDS}s or less.</p>
      {/if}
      {#if blob && blob.size > MAX_VIDEO_BYTES && !trimmed && !blocked}
        <p class="error-box">That video is over 50 MB — trim it shorter and retry.</p>
      {/if}
      {#if blocked}
        <p class="error-box">Trim to {MAX_TRIM_SECONDS}s to post</p>
      {/if}
      <button class="btn btn-primary" type="button" onclick={useClip} disabled={blocked}>
        {#if trimmed}
          <ScissorsIcon /> Use trimmed clip ({fmtSeconds(trim.end - trim.start)})
        {:else}
          <ApprovedIcon /> Use this video
        {/if}
      </button>
      <button class="btn btn-secondary" type="button" onclick={rerecord}>↺ Re-record</button>
    {/if}
  {:else if phase === 'processing'}
    <p class="muted" style="text-align:center">Processing trimmed clip…</p>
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

  .trim-bar {
    position: relative;
    height: var(--target-size);
  }

  /* Drawn track: inset by half the thumb width so the kept-region percentages
     line up with the thumb centers on the same geometry. */
  .track {
    position: absolute;
    left: 16px;
    right: 16px;
    top: 50%;
    height: 8px;
    transform: translateY(-50%);
    border-radius: 999px;
    background: var(--border);
  }

  .kept {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 999px;
    background: var(--green);
  }

  /* Both handles share one bar: the inputs span it but only their thumbs
     accept pointers. Start wins when the handles overlap — drag it away to
     reach the end handle. */
  .trim-bar input[type='range'] {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    appearance: none;
    -webkit-appearance: none;
    background: transparent;
    pointer-events: none;
  }

  .trim-bar .thumb-start {
    z-index: 3;
  }

  .trim-bar .thumb-end {
    z-index: 2;
  }

  .trim-bar input::-webkit-slider-runnable-track {
    height: 8px;
    background: transparent;
  }

  .trim-bar input::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    pointer-events: auto;
    width: 32px;
    height: 32px;
    margin-top: -12px;
    border-radius: 50%;
    background: var(--green);
    border: 3px solid var(--card);
    box-shadow: var(--shadow-md);
    cursor: grab;
  }

  .trim-bar input::-moz-range-track {
    height: 8px;
    background: transparent;
  }

  .trim-bar input::-moz-range-thumb {
    pointer-events: auto;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    background: var(--green);
    border: 3px solid var(--card);
    box-shadow: var(--shadow-md);
    cursor: grab;
  }

  .trim-bar input:disabled::-webkit-slider-thumb {
    background: var(--disabled-bg);
    cursor: default;
  }

  .trim-bar input:disabled::-moz-range-thumb {
    background: var(--disabled-bg);
    cursor: default;
  }

  .trim-note {
    margin: 0;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
</style>
