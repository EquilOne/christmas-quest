<script lang="ts">
  import { onMount } from 'svelte'
  import { captureStill } from '../lib/capture'

  let {
    selfie,
    ondone,
    onclose,
    onchoose,
    ondevice,
  }: {
    selfie: boolean
    ondone: (photo: Blob) => void
    onclose: () => void
    onchoose: () => void
    ondevice: () => void
  } = $props()

  const camera = new AbortController()
  let heading: HTMLHeadingElement
  let video: HTMLVideoElement
  let session: Awaited<ReturnType<typeof captureStill>>
  let phase = $state<'opening' | 'ready' | 'saving' | 'error'>('opening')

  function fail() {
    if (camera.signal.aborted) return
    camera.abort()
    video.srcObject = null
    phase = 'error'
  }

  onMount(() => {
    const preview = video
    heading.focus()
    void captureStill(selfie ? 'user' : 'environment', camera.signal)
      .then(async (opened) => {
        if (camera.signal.aborted) return
        session = opened
        for (const track of opened.stream.getTracks()) {
          track.addEventListener('ended', fail, { signal: camera.signal })
        }
        preview.srcObject = opened.stream
        await preview.play()
        if (!camera.signal.aborted) phase = 'ready'
      })
      .catch(fail)
    return () => {
      camera.abort()
      preview.srcObject = null
    }
  })

  async function snap() {
    if (phase !== 'ready') return
    phase = 'saving'
    try {
      const photo = await session.snapshot(video)
      if (!camera.signal.aborted) ondone(photo)
    } catch {
      fail()
    }
  }

  function leave(action: () => void) {
    camera.abort()
    action()
  }
</script>

<h2 bind:this={heading} tabindex="-1">{selfie ? 'Selfie camera' : 'Photo camera'}</h2>
<video bind:this={video} muted playsinline aria-hidden="true" hidden={phase === 'error'}></video>
<p class="muted" role="status">
  {#if phase === 'opening'}Opening camera…{/if}
  {#if phase === 'saving'}Capturing photo…{/if}
  {#if phase === 'error'}Camera unavailable. Try your device camera or choose a photo.{/if}
</p>
{#if phase === 'error'}
  <button class="btn btn-secondary" type="button" onclick={() => leave(ondevice)}>
    Use device camera
  </button>
{:else}
  <button class="btn btn-primary" type="button" disabled={phase !== 'ready'} onclick={snap}>
    {selfie ? 'Capture selfie' : 'Capture photo'}
  </button>
{/if}
<button class="btn btn-secondary" type="button" onclick={() => leave(onchoose)}>
  Choose from library
</button>
<button class="btn btn-danger" type="button" onclick={() => leave(onclose)}>Cancel camera</button>

<style>
  h2,
  p {
    margin: 0;
    text-align: center;
  }

  p {
    min-block-size: 1.5em;
  }

  video {
    width: 100%;
    max-height: 40dvh;
    aspect-ratio: 4 / 3;
    object-fit: contain;
    border-radius: 12px;
    background: #000;
  }
</style>
