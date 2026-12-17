// P-1566/P-1567: bucket sweep — move every evidence blob into one dated
// archive folder so the host can download a game's media in one tap.
//
// Storage-side only by design: no DB rows are read or written. That is what
// lets the reset call it AFTER the wipe has already dropped the media rows
// (their storage_path references are gone, the blobs are not), and it also
// backfills orphans from earlier games/aborted uploads on the same run.
//
// Everything in the bucket except `archive/` is swept, so a stray path from
// an older upload scheme is archived rather than left behind. A path is
// preserved verbatim under the dated folder:
//   evidence/<submissionId>/photo.jpg
//     -> archive/2026-12-23T0130Z/evidence/<submissionId>/photo.jpg
// A re-run therefore moves nothing (each move empties its source) and
// reports the newest existing folder instead of inventing an empty one.
//
// The returned `files` list is only ever the reported `folder` — one game's
// media — never every archive folder the buckets have accumulated.

const MEDIA_BUCKETS = ['images', 'media'] as const
export type MediaBucket = (typeof MEDIA_BUCKETS)[number]

const ARCHIVE_ROOT = 'archive'

export interface StorageEntry {
  name: string
  /** null marks a folder placeholder, not an object. */
  id: string | null
  metadata: { size?: number; mimetype?: string } | null
}

export interface StoragePort {
  listPage(
    bucket: MediaBucket,
    prefix: string,
    offset: number,
    limit: number
  ): Promise<StorageEntry[]>
  move(bucket: MediaBucket, from: string, to: string): Promise<void>
}

export interface ArchivedFile {
  bucket: MediaBucket
  path: string
  size: number | null
  contentType: string | null
}

export interface MediaArchiveFailure {
  bucket: MediaBucket | null
  path: string
  error: string
}

export interface MediaArchive {
  /** Dated folder the sweep used; null when nothing was archived. */
  folder: string | null
  /** Objects this run moved into `folder`. */
  moved: number
  /** Per-object failures; the sweep continues past each one. */
  failed: MediaArchiveFailure[]
  /** This game's archived objects (only `folder`), for the phone download. */
  files: ArchivedFile[]
}

// Storage list calls cap at 1000 rows; page until a short page arrives.
const PAGE_SIZE = 1000
// Guards against a pathological nesting; evidence is two levels deep.
const MAX_DEPTH = 6
// Server-side copy+delete is fast, but a party-sized bucket is ~200 objects:
// a small pool keeps the reset call short without hammering storage.
const MOVE_CONCURRENCY = 5

// `archive/2026-12-23T0130Z` — sortable, timezone-explicit (UTC), and free of
// characters that need escaping in a public URL.
export function archiveFolderName(at: Date): string {
  const iso = at.toISOString()
  return `${ARCHIVE_ROOT}/${iso.slice(0, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}Z`
}

function joinPath(prefix: string, name: string): string {
  return prefix ? `${prefix}/${name}` : name
}

function isArchivedPath(path: string): boolean {
  return path === ARCHIVE_ROOT || path.startsWith(`${ARCHIVE_ROOT}/`)
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function listChildren(
  port: StoragePort,
  bucket: MediaBucket,
  prefix: string
): Promise<StorageEntry[]> {
  const entries: StorageEntry[] = []
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await port.listPage(bucket, prefix, offset, PAGE_SIZE)
    entries.push(...page)
    if (page.length < PAGE_SIZE) return entries
  }
}

interface ListedFile {
  path: string
  size: number | null
  contentType: string | null
}

// Recursive listing under `prefix`. A failed sub-listing is reported and
// skipped so one unreadable folder cannot abort the whole sweep.
async function listFiles(
  port: StoragePort,
  bucket: MediaBucket,
  prefix: string,
  failed: MediaArchiveFailure[],
  depth = 0
): Promise<ListedFile[]> {
  let entries: StorageEntry[]
  try {
    entries = await listChildren(port, bucket, prefix)
  } catch (error) {
    failed.push({ bucket, path: prefix, error: message(error) })
    return []
  }
  const files: ListedFile[] = []
  const folders: string[] = []
  for (const entry of entries) {
    const path = joinPath(prefix, entry.name)
    if (entry.id === null) folders.push(path)
    else
      files.push({
        path,
        size: entry.metadata?.size ?? null,
        contentType: entry.metadata?.mimetype ?? null,
      })
  }
  if (depth >= MAX_DEPTH) {
    // Refuse to guess: a folder this deep is not evidence, and dropping it
    // silently would strand its objects with no report.
    for (const folder of folders) {
      failed.push({ bucket, path: folder, error: `nested deeper than ${MAX_DEPTH} levels` })
    }
    return files
  }
  for (const folder of folders) {
    files.push(...(await listFiles(port, bucket, folder, failed, depth + 1)))
  }
  return files
}

// Folders directly under `archive/`, newest last (the stamp sorts).
async function archiveFolders(
  port: StoragePort,
  bucket: MediaBucket,
  failed: MediaArchiveFailure[]
): Promise<string[]> {
  let entries: StorageEntry[]
  try {
    entries = await listChildren(port, bucket, ARCHIVE_ROOT)
  } catch (error) {
    failed.push({ bucket, path: ARCHIVE_ROOT, error: message(error) })
    return []
  }
  return entries
    .filter((entry) => entry.id === null)
    .map((entry) => joinPath(ARCHIVE_ROOT, entry.name))
    .sort()
}

async function runPool<T>(items: T[], limit: number, run: (item: T) => Promise<void>) {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await run(items[next++])
    })
  )
}

// Fallback when nothing needed moving: one folder name for both buckets. A
// stamp both buckets hold wins, so the download list never silently drops a
// bucket; otherwise the newest stamp anywhere.
function pickArchiveFolder(perBucket: Map<MediaBucket, string[]>): string | null {
  const lists = MEDIA_BUCKETS.map((bucket) => perBucket.get(bucket) ?? []).filter(
    (list) => list.length > 0
  )
  if (!lists.length) return null
  const shared = lists
    .reduce((common, list) => common.filter((name) => list.includes(name)), lists[0])
    .sort()
  if (shared.length) return shared[shared.length - 1]
  const newest = lists.map((list) => list[list.length - 1]).sort()
  return newest[newest.length - 1]
}

// This game's archived objects, sorted by path. Shared by the sweep's own
// report and the P-1611 zip, so the download list and the archive contents
// can never disagree about what the folder holds.
export async function listArchiveFiles(
  port: StoragePort,
  folder: string
): Promise<{ files: ArchivedFile[]; failed: MediaArchiveFailure[] }> {
  const failed: MediaArchiveFailure[] = []
  const files: ArchivedFile[] = []
  for (const bucket of MEDIA_BUCKETS) {
    const listed = await listFiles(port, bucket, folder, failed)
    for (const file of listed) {
      files.push({ bucket, path: file.path, size: file.size, contentType: file.contentType })
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { files, failed }
}

export async function archiveMedia(
  port: StoragePort,
  at: Date = new Date()
): Promise<MediaArchive> {
  const failed: MediaArchiveFailure[] = []
  const pending: { bucket: MediaBucket; path: string }[] = []
  for (const bucket of MEDIA_BUCKETS) {
    const listed = await listFiles(port, bucket, '', failed)
    for (const file of listed) {
      if (!isArchivedPath(file.path)) pending.push({ bucket, path: file.path })
    }
  }

  const perBucket = new Map<MediaBucket, string[]>()
  for (const bucket of MEDIA_BUCKETS) {
    perBucket.set(bucket, await archiveFolders(port, bucket, failed))
  }

  let folder: string | null = null
  let moved = 0
  if (pending.length) {
    const target = archiveFolderName(at)
    await runPool(pending, MOVE_CONCURRENCY, async ({ bucket, path }) => {
      try {
        await port.move(bucket, path, `${target}/${path}`)
        moved++
      } catch (error) {
        failed.push({ bucket, path, error: message(error) })
      }
    })
    // Report the folder only if the sweep actually filled it: when every move
    // failed the blobs are still in place, so there is nothing new to save.
    folder = moved > 0 ? target : null
  } else {
    folder = pickArchiveFolder(perBucket)
  }

  const files: ArchivedFile[] = []
  if (folder) files.push(...(await listArchiveFiles(port, folder)).files)

  return { folder, moved, failed, files }
}
