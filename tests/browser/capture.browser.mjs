// Run through mediaDuration.browser.mjs: real VideoCapture, fake media boundaries.
import { mount, tick, unmount } from 'svelte'

let fixture

export const captureSupported = () => true
export const openCameraPreview = async () => ({ stream: new MediaStream(), close() {} })

export function startCameraRecorder() {
  const { raw, elapsed } = fixture
  const done = Promise.withResolvers()
  return {
    elapsedSeconds: elapsed,
    stoppedFor: 'manual',
    done: done.promise,
    stop: () => done.resolve(raw),
    cancel: () => done.resolve(null),
  }
}

export async function videoDurationSeconds(blob) {
  if (blob !== fixture.raw || fixture.metadata === null) throw new Error('Unverified duration')
  return fixture.metadata
}

export async function trimVideo(blob, start, end) {
  if (blob !== fixture.raw) throw new Error('Expected the recorded blob')
  fixture.trimRange = [start, end]
  return { blob: fixture.trimmed, hasAudio: false }
}

async function enabledButton(target, prefix) {
  for (let i = 0; i < 40; i++) {
    const button = [...target.querySelectorAll('button')].find((button) =>
      button.textContent.trim().startsWith(prefix)
    )
    if (button && !button.disabled) return button
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Missing enabled "${prefix}" button: ${target.textContent}`)
}

export async function probeCapture(elapsed, metadata) {
  const { default: VideoCapture } = await import('../../src/screens/VideoCapture.svelte')
  const response = await fetch('/fixtures/header29-actual32.webm')
  if (!response.ok) throw new Error('Capture fixture fetch failed')
  const raw = await response.blob()
  const trimmed = await (await fetch('/fixtures/finite-30s.mp4')).blob()
  fixture = { raw, trimmed, elapsed, metadata, trimRange: null }
  const delivered = []
  const target = document.querySelector('#capture-fixture')
  const component = mount(VideoCapture, {
    target,
    props: {
      ondone: (blob) =>
        delivered.push(blob === trimmed ? 'trimmed' : blob === raw ? 'raw' : 'unexpected'),
      onclose: () => {},
    },
  })
  try {
    const record = await enabledButton(target, 'Record (')
    record.click()
    const stop = await enabledButton(target, 'Stop')
    stop.click()
    const mustTrim = metadata === null || elapsed > 30 || metadata > 30
    const use = await enabledButton(target, mustTrim ? 'Preview trimmed clip' : 'Use this video')
    const rerecord = await enabledButton(target, '↺ Re-record')
    const capture = target.querySelector('.capture')
    const preview = capture.querySelector('video')
    if (preview.readyState < HTMLMediaElement.HAVE_METADATA) {
      await new Promise((resolve) =>
        preview.addEventListener('loadedmetadata', resolve, { once: true })
      )
    }
    const layout = {
      card: capture.getBoundingClientRect().toJSON(),
      use: use.getBoundingClientRect().toJSON(),
      rerecord: rerecord.getBoundingClientRect().toJSON(),
      scrollWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      fontSize: getComputedStyle(document.documentElement).fontSize,
    }
    use.click()
    if (mustTrim) (await enabledButton(target, 'Use trimmed clip')).click()
    await tick()
    return {
      delivered,
      trimRange: fixture.trimRange,
      error: target.querySelector('.error-box')?.textContent ?? null,
      layout,
    }
  } finally {
    await unmount(component)
  }
}
