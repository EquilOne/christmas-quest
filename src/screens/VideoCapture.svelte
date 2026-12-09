<script lang="ts">
  import { onDestroy } from 'svelte'
  import {
    MAX_CAPTURE_SECONDS,
    MAX_TRIM_SECONDS,
    MIN_TRIM_SECONDS,
    captureSupported,
    clampTrim,
    needsTrim,
    startCameraRecorder,
    trimVideo,
    type CameraRecorder,
  } from '../lib/capture'
  import { MAX_VIDEO_BYTES, videoDurationSeconds, fmtSeconds } from '../lib/media'

  let {
    ondone,
    onclose,
  }: {
    ondone: (blob: Blob) => void
    onclose: () => void
  } = $props()

  type Phase = 'starting' | 'ready' | 'recording' | 'review' | 'processing' | 'error' | 'fallback'

  const canCapture = captureSupported()
  let alive = true
  let phase = $state<Phase>(canCapture ? 'starting' : 'fallback')
  let error = $state<string | null>(null)
  // $state.raw: MediaStream/MediaRecorder objects must not be proxied.
  let rec = $state.raw<CameraRecorder | null>(null)
  let remaining = $state(MAX_CAPTURE_SECONDS)
  let blob = $state<Blob | null>(null)
  let blobUrl = $state<string | null>(null)
  let duration = $state(0)
  let trim = $state({ start: 0, end: 0 })
  let reading = $state(false)
  let camEl = $state<HTMLVideoElement | null>(null)
  let pickInput = $state<HTMLInputElement | null>(null)

  const trimmed = $derived(trim.start > 0.05 || trim.end < duration - 0.05)
  // Output cap: a take longer than 30s (in-app 60s max, or a camera-app
  // fallback file) cannot post untrimmed.
  const mustTrim = $derived(needsTrim(duration))
  const blocked = $derived(mustTrim && !trimmed)
  const ringPct = $derived(((MAX_CAPTURE_SECONDS - remaining) / MAX_CAPTURE_SECONDS) * 100)
  const ringColor = $derived(remaining < 5 ? 'var(--red)' : 'var(--green)')

  $effect(() => {
    const stream = rec?.stream
    if (camEl && stream) camEl.srcObject = stream
  })

  $effect(() => {
    if (canCapture) void openCamera()
    return () => teardown()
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
    rec?.cancel()
    rec = null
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

  async function openCamera() {
    if (rec) return
    error = null
    phase = 'starting'
    try {
      const started = await startCameraRecorder()
      if (!alive) {
        started.cancel()
        return
      }
      rec = started
      phase = 'ready'
    } catch (e) {
      if (!alive) return
      if (e instanceof Error && e.name === 'CaptureUnsupportedError') {
        phase = 'fallback'
        return
      }
      error = cameraErrorMessage(e)
      phase = 'error'
    }
  }

  async function beginRecording() {
    const current = rec
    if (!current || phase !== 'ready') return
    error = null
    phase = 'recording'
    remaining = MAX_CAPTURE_SECONDS
    // Display ticker only: the 60s capture-cap stop lives in the recorder.
    const timer = setInterval(() => {
      remaining = Math.max(0, Math.ceil(MAX_CAPTURE_SECONDS - current.elapsedSeconds))
    }, 100)
    try {
      const result = await Promise.race([
        current.done.then((b) => ({ blob: b as Blob | null, reason: current.stoppedFor })),
        new Promise<{ blob: null; reason: 'timeout' }>((resolve) =>
          setTimeout(() => resolve({ blob: null, reason: 'timeout' }), (MAX_CAPTURE_SECONDS + 10) * 1000),
        ),
      ])
      if (!alive || phase !== 'recording') return // cancelled or unmounted mid-wait
      if (result.reason === 'cancel') return
      if (!result.blob || result.blob.size === 0) {
        fail('Nothing was captured — try again.')
        return
      }
      // Lock/background mid-record: keep what was captured if it is usable,
      // else prompt re-record — never a stuck spinner.
      if (result.reason === 'background' && current.elapsedSeconds < 1) {
        fail('Recording was interrupted — try again.')
        return
      }
      remaining = MAX_CAPTURE_SECONDS
      await openReview(result.blob, 'captured', current.elapsedSeconds)
    } catch (e) {
      if (alive) fail(e instanceof Error ? e.message : 'Recording failed — try again.')
    } finally {
      clearInterval(timer)
    }
  }

  function fail(msg: string) {
    teardown()
    error = msg
    phase = 'error'
  }

  async function openReview(raw: Blob, source: 'captured' | 'picked', capturedElapsed?: number) {
    error = null
    blob = raw
    blobUrl = URL.createObjectURL(raw)
    phase = 'review'
    reading = true
    try {
      const d = await videoDurationSeconds(raw)
      if (!alive) return
      // Captured takes are hard-stopped at the 60s capture cap; quirked
      // metadata can only over-report, never under-report the real bound.
      duration = source === 'captured' ? Math.min(d, MAX_CAPTURE_SECONDS) : d
    } catch {
      if (!alive) return
      if (source === 'picked') {
        // No duration means no trustworthy scrubber bounds.
        teardown()
        error = "Couldn't read that video — try a different one."
        phase = 'fallback'
        reading = false
        return
      }
      // iOS recorder metadata can defeat duration parsing on valid files
      // (moov atom placement). Fall back to the recorder's wall-clock elapsed
      // time, bounded by the capture cap — real-time capture matches the
      // encoded length, so the scrubber bounds stay trustworthy.
      duration = Math.min(capturedElapsed ?? MAX_CAPTURE_SECONDS, MAX_CAPTURE_SECONDS)
    }
    reading = false
    trim = clampTrim(0, duration, duration) ?? { start: 0, end: Math.min(duration, MAX_TRIM_SECONDS) }
  }

  async function onPick(e: Event) {
    const input = e.target as HTMLInputElement
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    error = null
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
    } catch {
      if (!alive) return
      teardown()
      reading = false
      error = "Couldn't read that video — try a different one."
      phase = 'fallback'
    }
  }

  function applyTrim(start: number, end: number) {
    const r = clampTrim(start, end, duration)
    if (r) trim = r
  }

  async function useClip() {
    if (!blob) return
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
      if (result.blob.size > MAX_VIDEO_BYTES) {
        phase = 'review'
        error = 'Still over 50 MB after trimming — try a shorter clip.'
        return
      }
      if (!result.hasAudio && !mustTrim) {
        phase = 'review'
        error = "This browser can't keep sound while trimming. Post the full video instead, or re-record."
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
    remaining = MAX_CAPTURE_SECONDS
    if (canCapture) void openCamera()
    else phase = 'fallback'
  }
</script>

<div class="card capture">
  <div class="capture-head">
    <h2>🎥 Record video</h2>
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
      <button class="btn btn-primary" type="button" onclick={beginRecording}>⏺ Record (up to {MAX_CAPTURE_SECONDS}s)</button>
      <p class="muted tiny">Recording stops at {MAX_CAPTURE_SECONDS}s — clips longer than {MAX_TRIM_SECONDS}s must be trimmed before posting.</p>
    {:else}
      <button class="btn btn-danger" type="button" onclick={() => rec?.stop('manual')}>■ Stop</button>
    {/if}
  {:else if phase === 'review'}
    {#if reading}
      <p class="muted" style="text-align:center">Reading video…</p>
    {:else}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video class="preview" src={blobUrl} controls playsinline></video>
      <div class="trim-row">
        <label class="trim-label" for="trim-start">Start</label>
        <input
          id="trim-start"
          type="range"
          min="0"
          max={Math.max(0, duration - MIN_TRIM_SECONDS)}
          step="0.1"
          value={trim.start}
          aria-label="Clip start time"
          oninput={(e) => applyTrim(Number((e.currentTarget as HTMLInputElement).value), trim.end)}
        />
        <label class="trim-label" for="trim-end">End</label>
        <input
          id="trim-end"
          type="range"
          min={Math.min(MIN_TRIM_SECONDS, duration)}
          max={duration}
          step="0.1"
          value={trim.end}
          aria-label="Clip end time"
          oninput={(e) => applyTrim(trim.start, Number((e.currentTarget as HTMLInputElement).value))}
        />
      </div>
      <p class="muted tiny trim-note">
        Clip: {fmtSeconds(trim.start)} → {fmtSeconds(trim.end)} ({fmtSeconds(trim.end - trim.start)} of {fmtSeconds(duration)})
      </p>
      {#if mustTrim}
        <p class="muted tiny">This video is {fmtSeconds(duration)} long — trim it to {MAX_TRIM_SECONDS}s or less to post. Drag the sliders to pick the part you want.</p>
      {/if}
      {#if blob && blob.size > MAX_VIDEO_BYTES && !trimmed && !blocked}
        <p class="error-box">That video is over 50 MB — trim it shorter and retry.</p>
      {/if}
      {#if blocked}
        <p class="error-box">Trim to {MAX_TRIM_SECONDS}s to post</p>
      {/if}
      <button class="btn btn-primary" type="button" onclick={useClip} disabled={blocked}>
        {trimmed ? `✂ Use trimmed clip (${fmtSeconds(trim.end - trim.start)})` : '✓ Use this video'}
      </button>
      <button class="btn btn-secondary" type="button" onclick={rerecord}>↺ Re-record</button>
    {/if}
  {:else if phase === 'processing'}
    <p class="muted" style="text-align:center">Processing trimmed clip…</p>
  {:else if phase === 'fallback'}
    <p class="muted">In-app recording isn't available in this browser. Record with your camera app, then pick the video here — clips longer than {MAX_TRIM_SECONDS}s get trimmed before posting.</p>
    <button class="btn btn-primary" type="button" onclick={() => pickInput!.click()}>🎥 Open camera / choose video</button>
    <input bind:this={pickInput} type="file" accept="video/*" capture="environment" hidden onchange={onPick} />
  {:else if phase === 'error'}
    {#if error}<p class="error-box">{error}</p>{/if}
    <button class="btn btn-secondary" type="button" onclick={() => void openCamera()}>Try camera again</button>
    <button class="btn btn-primary" type="button" onclick={() => pickInput!.click()}>🎥 Use camera app instead</button>
    <input bind:this={pickInput} type="file" accept="video/*" capture="environment" hidden onchange={onPick} />
  {/if}

  {#if error && phase !== 'error'}
    <p class="error-box">{error}</p>
  {/if}
  <p class="muted tiny">📍 Your location is captured on submit to pin your check-in on the map.</p>
</div>

<style>
  .capture {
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
    background: conic-gradient(var(--ring-color, var(--green)) calc(var(--p) * 1%), var(--card-soft) 0);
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

  .trim-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .trim-label {
    font-size: 0.85rem;
    font-weight: 700;
    color: var(--muted);
  }

  .trim-row input[type='range'] {
    flex: 1 1 8rem;
    min-height: var(--target-size);
    accent-color: var(--green);
  }

  .trim-note {
    margin: 0;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
</style>
