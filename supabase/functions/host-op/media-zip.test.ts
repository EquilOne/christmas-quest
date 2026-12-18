// Unit tests for supabase/functions/host-op/media-zip.ts (P-1611): the whole
// archived folder leaves as ONE zip, streamed a chunk at a time.
// Run: deno test -A supabase/functions/host-op/media-zip.test.ts
//
// The stream is read back with fflate's own unzip, so the test fails on a
// corrupt central directory or a wrong CRC, not just on a wrong byte count.
// What it cannot prove (no storage service in the suite): that storage serves
// the object bytes — the edge integration test's storage stub covers that.
import { unzipSync } from 'npm:fflate@0.8.2'
import {
  isArchiveFolder,
  mediaZipFilename,
  planMediaZip,
  zipArchive,
  type ArchiveReadPort,
} from './media-zip.ts'
import type { MediaBucket, StorageEntry } from './media-archive.ts'

function ok(cond: unknown, msg?: string): asserts cond {
  if (!cond) throw new Error(msg ?? 'assertion failed')
}

function eq<T>(actual: T, expected: T, msg?: string): void {
  if (actual !== expected)
    throw new Error(`${msg ?? 'eq failed'}: actual=${String(actual)} expected=${String(expected)}`)
}

function deq<T>(actual: T[], expected: T[], msg?: string): void {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${msg ?? 'deq failed'}: actual=${a} expected=${b}`)
}

const FOLDER = 'archive/2026-12-23T0130Z'
const PHOTO_ID = '11111111-1111-4111-8111-111111111111'
const COLLIDING_ID = '11111111-2222-4111-8111-111111111111'
const VIDEO_ID = '22222222-2222-4222-8222-222222222222'
const BROKEN_ID = '33333333-3333-4333-8333-333333333333'

interface FakeObject {
  bucket: MediaBucket
  path: string
  bytes: Uint8Array
  contentType: string
}

// In-memory buckets: folders are derived from object paths, like storage's
// list (a folder entry is a name with no id). `unreadable` objects list but
// refuse to be read, which is the partial-failure path.
function fakePort(objects: FakeObject[], unreadable: string[] = []) {
  const reads: string[] = []
  function children(bucket: MediaBucket, prefix: string): StorageEntry[] {
    const entries = new Map<string, StorageEntry>()
    for (const object of objects) {
      if (object.bucket !== bucket) continue
      if (prefix && !object.path.startsWith(`${prefix}/`)) continue
      const rest = prefix ? object.path.slice(prefix.length + 1) : object.path
      const slash = rest.indexOf('/')
      if (slash === -1) {
        entries.set(rest, {
          name: rest,
          id: `id-${rest}`,
          metadata: { size: object.bytes.length, mimetype: object.contentType },
        })
      } else {
        const folder = rest.slice(0, slash)
        entries.set(folder, { name: folder, id: null, metadata: null })
      }
    }
    return [...entries.values()]
  }
  const port: ArchiveReadPort = {
    async listPage(bucket, prefix, offset, limit) {
      return children(bucket, prefix).slice(offset, offset + limit)
    },
    async move() {
      throw new Error('the zip never moves a blob')
    },
    async read(bucket, path) {
      reads.push(`${bucket}:${path}`)
      if (unreadable.includes(path)) throw new Error('storage returned HTTP 404')
      const object = objects.find((o) => o.bucket === bucket && o.path === path)
      if (!object) throw new Error(`no such object ${path}`)
      return object.bytes
    },
  }
  return { port, reads }
}

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

function joined(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function sampleObjects(): FakeObject[] {
  return [
    {
      bucket: 'images',
      path: `${FOLDER}/evidence/${PHOTO_ID}/photo.jpg`,
      bytes: bytes('jpeg-bytes'),
      contentType: 'image/jpeg',
    },
    {
      bucket: 'media',
      path: `${FOLDER}/evidence/${VIDEO_ID}/video`,
      bytes: bytes('webm-bytes'),
      contentType: 'video/webm',
    },
  ]
}

Deno.test('media-zip: the whole folder leaves as one streamed zip', async () => {
  const { port, reads } = fakePort(sampleObjects())
  const plan = await planMediaZip(port, FOLDER)
  eq(plan.filename, 'christmas-quest-media-2026-12-23T0130Z.zip')
  eq(plan.files.length, 2)
  eq(plan.failed.length, 0)

  const chunks = await collect(zipArchive(port, plan))
  ok(chunks.length > 1, 'the zip is chunked, not buffered into one blob')
  const zip = joined(chunks)
  eq(new TextDecoder().decode(zip.slice(0, 4)), 'PK\x03\x04', 'local file header first')
  eq(new DataView(zip.buffer).getUint16(8, true), 0, 'entries use STORE')
  ok(
    zip.slice(-22, -18).every((byte, index) => byte === [0x50, 0x4b, 0x05, 0x06][index]),
    'end of central directory last'
  )

  const entries = unzipSync(zip)
  deq(Object.keys(entries).sort(), ['photo-11111111.jpg', 'video-22222222.webm'])
  eq(new TextDecoder().decode(entries['photo-11111111.jpg']), 'jpeg-bytes')
  eq(new TextDecoder().decode(entries['video-22222222.webm']), 'webm-bytes')
  eq(reads.length, 2, 'one read per object')
})

Deno.test('media-zip: flat names keep colliding evidence and reserve the report name', async () => {
  const [photo, video] = sampleObjects()
  const { port } = fakePort([
    photo,
    { ...photo, path: `${FOLDER}/evidence/${COLLIDING_ID}/photo.JPG`, bytes: bytes('other') },
    { ...video, contentType: 'Video/Quicktime; codecs=hvc1' },
    { ...photo, path: `${FOLDER}/old/import/Group Shot.JPG` },
    { ...photo, path: `${FOLDER}/old/FAILED FILES.txt` },
  ])
  const batches: string[][] = []
  const plan = await planMediaZip(port, FOLDER, async (ids) => {
    batches.push(ids)
    return new Map([
      [PHOTO_ID, { team: ' Team / Noël ', task: 'Lights \\ Bells!', person: 'Éva ⭐' }],
      [COLLIDING_ID, { team: 'Team Noel', task: 'Lights Bells', person: 'Eva' }],
    ])
  })
  deq(batches, [[PHOTO_ID, COLLIDING_ID, VIDEO_ID]])
  const entries = unzipSync(joined(await collect(zipArchive(port, plan))))
  const names = Object.keys(entries).sort()
  ok(
    names.every((name) => !/[/\\]/.test(name)),
    'all entries are at the root'
  )
  deq(names, [
    'failed-files-2.txt',
    'group-shot.jpg',
    'team-noel-lights-bells-eva-11111111-2.jpg',
    'team-noel-lights-bells-eva-11111111.jpg',
    'video-22222222.mov',
  ])
  eq(new TextDecoder().decode(entries['team-noel-lights-bells-eva-11111111.jpg']), 'jpeg-bytes')
  eq(new TextDecoder().decode(entries['team-noel-lights-bells-eva-11111111-2.jpg']), 'other')
})

Deno.test(
  'media-zip: an unreadable object is reported inside the archive, never fatal',
  async () => {
    const objects: FakeObject[] = [
      ...sampleObjects(),
      {
        bucket: 'images',
        path: `${FOLDER}/evidence/${BROKEN_ID}/photo.jpg`,
        bytes: bytes('lost'),
        contentType: 'image/jpeg',
      },
    ]
    const { port } = fakePort(objects, [`${FOLDER}/evidence/${BROKEN_ID}/photo.jpg`])
    const plan = await planMediaZip(port, FOLDER)
    eq(plan.files.length, 3, 'the plan still lists every object the sweep reported')

    const entries = unzipSync(joined(await collect(zipArchive(port, plan))))
    deq(Object.keys(entries).sort(), [
      'failed-files.txt',
      'photo-11111111.jpg',
      'video-22222222.webm',
    ])
    const report = new TextDecoder().decode(entries['failed-files.txt'])
    ok(report.includes('photo-33333333.jpg'), 'the report names the missing zip entry')
    ok(report.includes(BROKEN_ID), 'the report names the object that could not be read')
    ok(report.includes('HTTP 404'), 'the report carries the storage error')
    ok(report.includes('1 of 3'), 'the report says how much of the archive is missing')
  }
)

Deno.test('media-zip: a clean archive carries no failure report', async () => {
  const { port } = fakePort(sampleObjects())
  const entries = unzipSync(
    joined(await collect(zipArchive(port, await planMediaZip(port, FOLDER))))
  )
  eq(Object.keys(entries).includes('failed-files.txt'), false)
})

Deno.test('media-zip: an empty folder plans no download', async () => {
  const { port } = fakePort(sampleObjects())
  const plan = await planMediaZip(port, 'archive/2026-12-24T0900Z')
  eq(plan.files.length, 0)
  eq(plan.failed.length, 0)
})

Deno.test('media-zip: only an archive folder name reaches storage', () => {
  ok(isArchiveFolder(FOLDER))
  eq(isArchiveFolder('archive/2026-12-23T0130Z/evidence'), false)
  eq(isArchiveFolder('archive/../../etc'), false)
  eq(isArchiveFolder('evidence'), false)
  eq(isArchiveFolder(''), false)
  eq(mediaZipFilename(FOLDER), 'christmas-quest-media-2026-12-23T0130Z.zip')
})
