import {
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedVideoPacketSource,
  Output,
  WebMOutputFormat,
} from 'mediabunny'

// Real independent VP8 keyframes, generated with
// ffmpeg -f lavfi -i color=COLOR:s=SIZE -frames:v 1 -c:v libvpx -pix_fmt yuv420p -f ivf -
// and stripped of the 44-byte IVF headers. Remux in memory: no ffmpeg or
// browser encoder is needed to create inputs, even in the no-WebCodecs tests.
const red =
  'MAYAnQEqoABaAABHCIWFiIWEiAICAnWqA/gD+gIGypPghqqTXcQ6qk13EOqpNdxDqqTXcQ6qk13EGAD+/W7z/+OZNzDE/45t//FhPA4oyP/xUQA='
const green =
  'MAYAnQEqoABaAABHCIWFiIWEiAICAnWqA/gD+gIGypPghqqTXcQ6qk13EOqpNdxDqqTXcQ6qk13EGAD+8XIP/yQevJ5+f+SEf/2Z5t/8mX/2WwA='
const blue =
  '8AUAnQEqoABaAABHCIWFiIWEiAICAnWqA/gCBpoT4Iaqk13EOqpNdxDqqTXcQ6qk13EOqpNdxBgA/v9NEv/8WFfxYV/FhX/xYV/8/M7txfzmAA=='
const wideBlue =
  '0BYAnQEqsARIAABHCIWFiIWEiAICAnWqA/gCBoaE9waBZJ9r25snOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOGQA/v9NEv/8WFfxYV/FhX/xYV/8/M7txfzmAA=='
const edgeBlue =
  '8BQAnQEqOARIAABHCIWFiIWEiAICAnWqA/gCBoaE9waBZJ9r25snOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOGQA/v9NEv/8WFfxYV/FhX/xYV/8/M7txfzmAA=='

export async function trimFixture({
  frames = 60,
  wide = false,
  edge = false,
  audio = false,
  tail = 0.1,
} = {}) {
  const target = new BufferTarget()
  const output = new Output({ target, format: new WebMOutputFormat() })
  const video = new EncodedVideoPacketSource('vp8')
  const sound = audio ? new EncodedAudioPacketSource('opus') : undefined
  output.addVideoTrack(video)
  if (sound) output.addAudioTrack(sound)
  await output.start()

  const colors = [red, green, blue, wideBlue, edgeBlue].map((frame) =>
    Uint8Array.from(atob(frame), (c) => c.charCodeAt(0))
  )
  const silence = Uint8Array.of(0xf8, 0xff, 0xfe) // 20 ms Opus comfort-noise packet
  for (let i = 0; i < frames; i++) {
    const color = colors[wide ? 3 : edge ? 4 : i < 20 ? 0 : i < 40 ? 1 : 2]
    await video.add(new EncodedPacket(color, 'key', i / 10, i === frames - 1 ? tail : 0.1), {
      decoderConfig: {
        codec: 'vp8',
        codedWidth: wide ? 1200 : edge ? 1080 : 160,
        codedHeight: wide || edge ? 72 : 90,
      },
    })
    for (let j = 0; sound && j < 5; j++) {
      await sound.add(new EncodedPacket(silence, 'key', (i * 5 + j) / 50, 0.02), {
        decoderConfig: { codec: 'opus', sampleRate: 48000, numberOfChannels: 1 },
      })
    }
  }
  await output.finalize()
  return new Blob([target.buffer], { type: 'video/webm' })
}

export async function understateWebMDuration(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const info = bytes.subarray(0, 4096)
  const view = new DataView(bytes.buffer)
  const offset = info.findIndex((value, i) => {
    if (value !== 0x44 || info[i + 1] !== 0x89 || info[i + 2] !== 0x88 || i + 11 > info.length)
      return false
    const declared = view.getFloat64(i + 3)
    return declared > 60_000 && declared < 60_100
  })
  if (offset < 0) throw new Error('Expected a WebM Duration element just over 60 seconds')
  view.setFloat64(offset + 3, 60_000)
  return new Blob([bytes], { type: blob.type })
}

export function padWebM(blob, size) {
  // A valid trailing EBML Void pads the file without changing any media.
  const length = size - blob.size - 5
  const header = Uint8Array.of(0xec, 0x10 | (length >>> 24), length >>> 16, length >>> 8, length)
  const mib = new Blob([new Uint8Array(1024 * 1024)])
  const full = Math.floor(length / mib.size)
  return new Blob([blob, header, ...Array(full).fill(mib), mib.slice(0, length % mib.size)], {
    type: blob.type,
  })
}
