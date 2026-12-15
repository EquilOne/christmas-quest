// Unit tests for supabase/functions/host-op/media-archive.ts (P-1566/P-1567).
// Run: deno test -A supabase/functions/host-op/media-archive.test.ts
//
// The sweep is bucket-only by design, so a fake storage port proves the paths,
// the report, and the failure modes without a hosted project. What it cannot
// prove (no storage service in the suite): that Supabase accepts the move
// payload, and that a real bucket's list pagination lands where the fake says
// it does — both are covered by the edge integration test's storage stub.
import {
  archiveFolderName,
  archiveMedia,
  type StorageEntry,
  type StoragePort,
} from './media-archive.ts'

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

interface FakeObject {
  bucket: string
  path: string
  size: number
  contentType: string
}

// In-memory bucket pair: folders are derived from the object paths, exactly
// like storage's list (a folder entry is a name with no id).
function fakeStorage(options: { failMoves?: string[] } = {}) {
  const objects: FakeObject[] = []
  const moves: { bucket: string; from: string; to: string }[] = []
  const listCalls: string[] = []
  const failMoves = new Set(options.failMoves ?? [])

  function children(bucket: string, prefix: string): StorageEntry[] {
    const entries = new Map<string, StorageEntry>()
    for (const object of objects) {
      if (object.bucket !== bucket) continue
      const rest = prefix ? object.path.slice(prefix.length + 1) : object.path
      if (prefix && !object.path.startsWith(`${prefix}/`)) continue
      const slash = rest.indexOf('/')
      if (slash === -1) {
        entries.set(rest, {
          name: rest,
          id: `id-${rest}`,
          metadata: { size: object.size, mimetype: object.contentType },
        })
      } else {
        const folder = rest.slice(0, slash)
        entries.set(folder, { name: folder, id: null, metadata: null })
      }
    }
    return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  const port: StoragePort = {
    async listPage(bucket, prefix, offset, limit) {
      listCalls.push(`${bucket}:${prefix}@${offset}`)
      const all = children(bucket, prefix)
      return all.slice(offset, offset + limit)
    },
    async move(bucket, from, to) {
      const index = objects.findIndex((o) => o.bucket === bucket && o.path === from)
      if (index === -1) throw new Error('Object not found')
      if (failMoves.has(from)) throw new Error('storage rejected the move')
      const [object] = objects.splice(index, 1)
      moves.push({ bucket, from, to })
      objects.push({ ...object, path: to })
    },
  }

  return {
    port,
    objects,
    moves,
    listCalls,
    add(bucket: string, path: string, size = 1024, contentType = 'image/jpeg') {
      objects.push({ bucket, path, size, contentType })
    },
  }
}

const AT = new Date('2026-12-23T01:30:45.000Z')
const FOLDER = 'archive/2026-12-23T0130Z'

Deno.test('archive folder name is a UTC, sortable, URL-safe stamp', () => {
  eq(archiveFolderName(AT), FOLDER)
  eq(archiveFolderName(new Date('2026-01-02T23:59:00.000Z')), 'archive/2026-01-02T2359Z')
})

Deno.test('sweep moves evidence blobs into one dated folder, paths intact', async () => {
  const storage = fakeStorage()
  storage.add('images', 'evidence/aaa/photo.jpg', 2048, 'image/jpeg')
  storage.add('media', 'evidence/bbb/video', 4096, 'video/webm')
  storage.add('images', 'evidence/ccc/photo.jpg', 512, 'image/jpeg')

  const result = await archiveMedia(storage.port, AT)

  eq(result.folder, FOLDER)
  eq(result.moved, 3)
  eq(result.failed.length, 0)
  eq(
    storage.objects
      .map((o) => o.path)
      .sort()
      .join('|'),
    [
      `${FOLDER}/evidence/aaa/photo.jpg`,
      `${FOLDER}/evidence/bbb/video`,
      `${FOLDER}/evidence/ccc/photo.jpg`,
    ].join('|')
  )
  eq(result.files.length, 3)
  const photo = result.files.find((f) => f.path.endsWith('aaa/photo.jpg'))
  ok(photo, 'the moved photo is in the download list')
  eq(photo.size, 2048)
  eq(photo.contentType, 'image/jpeg')
  eq(photo.bucket, 'images')
})

Deno.test('a re-run moves nothing and reports the newest existing folder', async () => {
  const storage = fakeStorage()
  storage.add('images', 'evidence/aaa/photo.jpg')
  const first = await archiveMedia(storage.port, AT)
  eq(first.moved, 1)

  const second = await archiveMedia(storage.port, new Date('2026-12-24T10:00:00.000Z'))
  eq(second.moved, 0, 'nothing left to move')
  eq(second.folder, FOLDER, 'the existing folder is reported, not a new empty one')
  eq(second.files.length, 1)
  eq(storage.objects.length, 1)
})

Deno.test('empty buckets report no folder and an empty list', async () => {
  const result = await archiveMedia(fakeStorage().port, AT)
  eq(result.folder, null)
  eq(result.moved, 0)
  eq(result.failed.length, 0)
  eq(result.files.length, 0)
})

Deno.test('a missing or rejected object is reported and the sweep continues', async () => {
  const storage = fakeStorage({ failMoves: ['evidence/bbb/photo.jpg'] })
  storage.add('images', 'evidence/aaa/photo.jpg')
  storage.add('images', 'evidence/bbb/photo.jpg')
  storage.add('images', 'evidence/ccc/photo.jpg')

  const result = await archiveMedia(storage.port, AT)

  eq(result.moved, 2)
  eq(result.failed.length, 1)
  eq(result.failed[0].path, 'evidence/bbb/photo.jpg')
  eq(result.failed[0].bucket, 'images')
  ok(result.failed[0].error.includes('rejected'), 'the storage error text is kept')
  ok(
    storage.objects.some((o) => o.path === 'evidence/bbb/photo.jpg'),
    'the failed object stays where it was for the next sweep'
  )
  eq(result.files.length, 2, 'the download list only carries what was archived')
})

Deno.test('an object that vanishes between list and move is a failure, not a crash', async () => {
  const storage = fakeStorage()
  storage.add('images', 'evidence/gone/photo.jpg')
  const port: StoragePort = {
    async listPage(bucket, prefix, offset, limit) {
      const page = await storage.port.listPage(bucket, prefix, offset, limit)
      // Simulate a concurrent delete right after the listing names the object.
      if (prefix === 'evidence/gone') storage.objects.length = 0
      return page
    },
    move: storage.port.move,
  }

  const result = await archiveMedia(port, AT)

  eq(result.moved, 0)
  eq(result.failed.length, 1)
  eq(result.failed[0].error.includes('not found'), true)
})

Deno.test('orphans outside evidence/ are swept too, and archive/ is never re-swept', async () => {
  const storage = fakeStorage()
  storage.add('images', 'loose-photo.jpg')
  storage.add('images', `${FOLDER}/evidence/old/photo.jpg`)

  const result = await archiveMedia(storage.port, AT)

  eq(result.moved, 1, 'only the unarchived object moved')
  eq(
    storage.objects
      .map((o) => o.path)
      .sort()
      .join('|'),
    `${FOLDER}/evidence/old/photo.jpg|${FOLDER}/loose-photo.jpg`
  )
  eq(result.files.length, 2, 'both archived objects are downloadable')
})

Deno.test('listing paginates past the storage page size', async () => {
  // Real storage caps a list page at 1000 rows, so the sweep must page a
  // large folder rather than trust the first response.
  const storage = fakeStorage()
  for (let i = 0; i < 1001; i++) {
    storage.add('images', `evidence/one/photo-${String(i).padStart(4, '0')}.jpg`)
  }

  const result = await archiveMedia(storage.port, AT)

  eq(result.moved, 1001)
  eq(result.failed.length, 0)
  eq(result.files.length, 1001)
  ok(
    storage.listCalls.filter((call) => call === 'images:evidence/one@1000').length === 1,
    'the second page was requested'
  )
})

Deno.test('a whole-bucket listing failure is reported per bucket, the other sweeps', async () => {
  const storage = fakeStorage()
  storage.add('media', 'evidence/bbb/video')
  const port: StoragePort = {
    async listPage(bucket, prefix, offset, limit) {
      if (bucket === 'images' && prefix === '') throw new Error('bucket unavailable')
      return storage.port.listPage(bucket, prefix, offset, limit)
    },
    move: storage.port.move,
  }

  const result = await archiveMedia(port, AT)

  eq(result.moved, 1, 'the reachable bucket still archived')
  eq(result.failed.length, 1)
  eq(result.failed[0].bucket, 'images')
  eq(result.failed[0].path, '')
})

Deno.test('earlier games stay out of the download list', async () => {
  const OLD = 'archive/2026-11-01T1200Z'
  const storage = fakeStorage()
  storage.add('images', `${OLD}/evidence/old/photo.jpg`)
  storage.add('media', `${OLD}/evidence/old/video`)
  storage.add('images', 'evidence/new/photo.jpg')

  const result = await archiveMedia(storage.port, AT)

  eq(result.folder, FOLDER)
  eq(result.moved, 1)
  deq(
    result.files.map((file) => file.path),
    [`${FOLDER}/evidence/new/photo.jpg`],
    'only the folder the sweep reports'
  )
})

Deno.test('every move failing reports no folder', async () => {
  const storage = fakeStorage({ failMoves: ['evidence/aaa/photo.jpg'] })
  storage.add('images', 'evidence/aaa/photo.jpg')

  const result = await archiveMedia(storage.port, AT)

  eq(result.moved, 0)
  eq(result.failed.length, 1)
  eq(result.folder, null, 'an empty dated folder is never reported')
  eq(result.files.length, 0)
})

Deno.test('the fallback folder prefers a stamp both buckets hold', async () => {
  // images: the sweep folder only; media: that folder plus a newer media-only
  // stamp. Reporting the newer one would silently drop every photo.
  const storage = fakeStorage()
  storage.add('images', `${FOLDER}/evidence/aaa/photo.jpg`)
  storage.add('media', `${FOLDER}/evidence/aaa/video`, 4096, 'video/webm')
  storage.add('media', 'archive/2026-12-24T0900Z/evidence/bbb/video', 4096, 'video/webm')

  const result = await archiveMedia(storage.port, new Date('2026-12-25T10:00:00.000Z'))

  eq(result.moved, 0, 'nothing outside archive/ needed moving')
  eq(result.folder, FOLDER)
  deq(
    result.files.map((file) => `${file.bucket}:${file.path}`),
    [`images:${FOLDER}/evidence/aaa/photo.jpg`, `media:${FOLDER}/evidence/aaa/video`],
    'the download list never mixes folders'
  )
})

Deno.test('depth-truncated folders are reported as failures', async () => {
  const storage = fakeStorage()
  storage.add('images', 'a/b/c/d/e/f/g/h/x.jpg')

  const result = await archiveMedia(storage.port, AT)

  eq(result.moved, 0, 'the over-nested object is left alone')
  eq(result.failed.length, 1)
  eq(result.failed[0].path, 'a/b/c/d/e/f/g')
  ok(result.failed[0].error.includes('nested deeper'), result.failed[0].error)
})
