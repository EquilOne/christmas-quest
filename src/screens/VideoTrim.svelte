<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import {
    MAX_TRIM_SECONDS,
    MIN_TRIM_SECONDS,
    clampTrim,
    needsTrim,
    trimFilmstrip,
    trimVideo,
  } from '../lib/capture'
  import { MAX_VIDEO_BYTES } from '../lib/media'
  import ApprovedIcon from '../lib/icons/ApprovedIcon.svelte'
  import ScissorsDarkIcon from '../lib/icons/ScissorsDarkIcon.svelte'
  import ScissorsLightIcon from '../lib/icons/ScissorsLightIcon.svelte'
  import TrimSlider from './TrimSlider.svelte'

  let {
    blob,
    duration,
    requireAudio = false,
    ondone,
    onclose,
  }: {
    blob: Blob
    duration: number
    requireAudio?: boolean
    ondone: (blob: Blob) => void
    onclose: () => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const ScissorsIcon = $derived(darkScheme.current ? ScissorsDarkIcon : ScissorsLightIcon)

  let alive = true
  let phase = $state<'review' | 'processing' | 'encoded'>('review')
  let error = $state<string | null>(null)
  let blobUrl = $state<string | null>(null)
  let trim = $state({ start: 0, end: 0 })
  let editing = $state(false)
  let frames = $state.raw<string[]>([])
  let filmstrip: AbortController | undefined
  let encoding: AbortController | undefined
  let progress = $state(0)
  let encoded = $state.raw<Blob | null>(null)
  let encodedUrl = $state<string | null>(null)
  let encodedReady = $state(false)
  let audioLost = $state(false)
  let preview = $state<HTMLVideoElement | null>(null)
  let previewFrame = 0
  let pendingSeek: number | undefined
  let heading: HTMLHeadingElement

  const mustTrim = $derived(needsTrim(duration) || blob.size > MAX_VIDEO_BYTES)
  const trimmed = $derived(trim.start > 0 || trim.end < duration)
  const frameTimes = $derived(Array.from({ length: 10 }, (_, i) => ((i + 0.5) * duration) / 10))

  function openTrim() {
    if (editing) return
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

  onMount(() => {
    heading.focus()
    blobUrl = URL.createObjectURL(blob)
    trim = clampTrim(0, duration, duration) ?? { start: 0, end: duration }
    openTrim()
  })

  onDestroy(() => {
    alive = false
    filmstrip?.abort()
    encoding?.abort()
    stopLoop()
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

  async function useClip() {
    if (phase !== 'review') return
    if (!trimmed) {
      if (!mustTrim) ondone(blob)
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
        requireAudio,
        onProgress: (fraction) => {
          if (!request.signal.aborted) progress = Math.round(fraction * 100)
        },
      })
      if (!alive || request.signal.aborted) return
      audioLost = !result.hasAudio && result.sourceHasAudio !== false
      if (requireAudio && !result.hasAudio) {
        phase = 'review'
        error =
          "This browser couldn't keep microphone audio while trimming. Try a shorter recording."
        return
      }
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
</script>

<div class="trim-editor">
  <h2 bind:this={heading} tabindex="-1">Trim video</h2>

  {#if phase === 'review'}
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
      <p class="muted tiny">
        Drag the handles to keep a clip within {MAX_TRIM_SECONDS}s and 50 MB.
      </p>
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
    <button class="btn btn-primary" type="button" disabled={mustTrim && !trimmed} onclick={useClip}>
      {#if trimmed || mustTrim}
        <ScissorsIcon /> Preview trimmed clip
      {:else}
        <ApprovedIcon /> Use this video
      {/if}
    </button>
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
        if (encodedReady && encoded) ondone(encoded)
      }}
    >
      <ApprovedIcon /> Use trimmed clip
    </button>
    <button class="btn btn-secondary" type="button" onclick={editTrim}>Edit trim</button>
  {/if}
  <button class="btn btn-secondary" type="button" onclick={onclose}>
    {mustTrim ? 'Discard clip' : 'Back to video'}
  </button>
  {#if error}
    <p class="error-box">{error}</p>
  {/if}
</div>

<style>
  .trim-editor {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }

  h2 {
    margin: 0;
    font-size: 1.05rem;
  }

  .preview {
    width: 100%;
    max-height: 40dvh;
    border-radius: 12px;
    background: #000;
    object-fit: contain;
    max-inline-size: 100%;
    block-size: auto;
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
