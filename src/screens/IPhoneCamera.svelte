<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { IPhoneCamera, cameraMessage } from '../lib/iphone-camera'

  let { onclose, ondone }: { onclose: () => void; ondone: (blob: Blob) => void } = $props()

  let video: HTMLVideoElement
  let canvas: HTMLCanvasElement
  let camera: IPhoneCamera | undefined
  let phase = $state<
    | 'idle'
    | 'opening'
    | 'ready'
    | 'starting'
    | 'armed'
    | 'recording'
    | 'switching'
    | 'stopping'
    | 'error'
  >('idle')
  let error = $state('')
  let diagnostics = $state('')
  let elapsed = $state(0)
  let started = 0
  let alive = true
  let interval: ReturnType<typeof setInterval>

  function fail(message: string) {
    if (!alive) return
    error = message
    phase = 'error'
  }

  onMount(() => {
    camera = new IPhoneCamera(video, canvas, fail, (blob) => {
      if (alive) ondone(blob)
    })
    interval = setInterval(() => {
      if (!camera) return
      const info = camera.diagnostics()
      diagnostics = `${info.facing === 'user' ? 'Front' : 'Back'} camera (${info.reportedFacing}): track ${info.track}, frames ${info.frames}, output ${info.output}`
      if (phase === 'recording' || phase === 'switching') {
        elapsed = Math.min(60, Math.floor((performance.now() - started) / 1000))
      }
    }, 250)
    const hidden = () => {
      if (document.hidden)
        camera?.fail('Camera interrupted when the app went into the background. Record again.')
    }
    document.addEventListener('visibilitychange', hidden)
    return () => document.removeEventListener('visibilitychange', hidden)
  })

  function open() {
    phase = 'opening'
    void camera
      ?.open()
      .then(() => {
        if (alive && phase === 'opening') phase = 'ready'
      })
      .catch((e) => {
        camera?.cleanup()
        fail(cameraMessage(e))
      })
  }

  onDestroy(() => {
    alive = false
    clearInterval(interval)
    camera?.cleanup()
  })

  async function flip() {
    const previous = phase
    phase = 'switching'
    await camera?.flip()
    if (alive && phase === 'switching') phase = previous
  }

  async function prepare() {
    phase = 'starting'
    await camera?.prepare()
    if (alive && phase === 'starting') {
      phase = 'armed'
    }
  }

  function start() {
    if (camera?.start()) {
      started = performance.now()
      phase = 'recording'
    }
  }

  function stop() {
    phase = 'stopping'
    camera?.stop()
  }
</script>

<h2>Record video</h2>
<p class="muted">
  Prototype: keep this page open while recording. Camera orientation and sound require iPhone
  testing.
</p>
<video bind:this={video} autoplay muted playsinline aria-label="Camera preview"></video>
<canvas bind:this={canvas} hidden></canvas>
<p class="muted" role="status">{diagnostics}</p>
{#if phase === 'error'}
  <p class="error-box" role="alert">{error}</p>
{:else if phase === 'opening' || phase === 'starting'}
  <p role="status">Opening camera and microphone permissions may take a moment.</p>
{:else if phase === 'switching'}
  <p role="status">Switching camera. The previous frame is held in the recording.</p>
{:else if phase === 'stopping'}
  <p role="status">Finishing recording…</p>
{:else if phase === 'recording'}
  <p role="status">Recording: {elapsed} / 60 seconds</p>
{/if}
{#if phase === 'idle'}
  <button class="btn btn-primary" type="button" onclick={open}>Open camera</button>
{/if}
{#if phase === 'ready' || phase === 'armed' || phase === 'recording'}
  <button class="btn btn-secondary" type="button" onclick={flip}>Flip camera</button>
  {#if phase === 'ready'}
    <button class="btn btn-primary" type="button" onclick={prepare}>Enable microphone</button>
  {:else if phase === 'armed'}
    <button class="btn btn-primary" type="button" onclick={start}>Start recording</button>
  {:else}
    <button class="btn btn-primary" type="button" onclick={stop}>Stop recording</button>
  {/if}
{/if}
<button class="btn btn-secondary" type="button" onclick={onclose}>
  {phase === 'error' ? 'Close and try again' : 'Cancel recording'}
</button>

<style>
  video {
    display: block;
    width: 100%;
    max-height: 55vh;
    background: black;
    object-fit: contain;
  }
  button {
    min-height: 44px;
  }
</style>
