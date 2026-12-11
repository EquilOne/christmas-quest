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

async function click(target, prefix) {
  for (let i = 0; i < 40; i++) {
    const button = [...target.querySelectorAll('button')].find((button) =>
      button.textContent.trim().startsWith(prefix)
    )
    if (button && !button.disabled) {
      button.click()
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Missing enabled "${prefix}" button: ${target.textContent}`)
}

export async function probeCapture(elapsed, metadata) {
  const { default: VideoCapture } = await import('../../src/screens/VideoCapture.svelte')
  const raw = new Blob(['original capture'], { type: 'video/webm' })
  const trimmed = new Blob(['trimmed capture'], { type: 'video/webm' })
  fixture = { raw, trimmed, elapsed, metadata, trimRange: null }
  const delivered = []
  const target = document.createElement('div')
  document.body.append(target)
  const component = mount(VideoCapture, {
    target,
    props: {
      ondone: (blob) =>
        delivered.push(blob === trimmed ? 'trimmed' : blob === raw ? 'raw' : 'unexpected'),
      onclose: () => {},
    },
  })
  try {
    await click(target, 'Record (')
    await click(target, 'Stop')
    await click(target, 'Use ')
    await tick()
    return {
      delivered,
      trimRange: fixture.trimRange,
      error: target.querySelector('.error-box')?.textContent ?? null,
    }
  } finally {
    await unmount(component)
    target.remove()
  }
}
