// P-1611: the archive download is ONE file.
//
// The phone used to save each archived photo and video separately, which is
// one permission prompt and one sequential wait per file on iOS. This module
// streams the whole folder as a single ZIP instead, straight out of storage,
// so the phone hands one URL to the browser (one prompt, no memory held by
// the page) and a few hundred MB of evidence costs one object of server
// memory rather than the whole archive.
//
// Streamed, not stored: a ZIP object would have to go back into the buckets,
// which are capped at 50 MiB per object (supabase/config.toml), while a
// game's evidence can pass that.
//
// STORE, not DEFLATE: photos and videos are already compressed, so paying CPU
// to deflate them again buys nothing. Entries are written with a data
// descriptor (sizes and CRC follow the payload), which every phone unzip and
// `unzip -t` reads back correctly.
import { Zip, ZipPassThrough } from 'npm:fflate@0.8.2'
import {
  listArchiveFiles,
  type ArchivedFile,
  type MediaArchiveFailure,
  type MediaBucket,
  type StoragePort,
} from './media-archive.ts'

// Storage port plus the one read the zip needs. `read` returns the object
// whole because storage's own per-object cap (50 MiB) bounds it: one object
// in memory at a time, whatever the size of the archive.
export interface ArchiveReadPort extends StoragePort {
  read(bucket: MediaBucket, path: string): Promise<Uint8Array>
}

export interface MediaZipPlan {
  /** Attachment name for the single download. */
  filename: string
  files: (ArchivedFile & { entryName: string })[]
  /** Folders the listing could not read; reported, never fatal. */
  failed: MediaArchiveFailure[]
}

interface SubmissionLabels {
  team: string
  task?: string
  person: string
}

// `archive/<YYYY-MM-DD>T<HHMM>Z`, exactly the shape archiveFolderName makes.
// Anything else is refused before a bucket path is built from it.
const FOLDER_PATTERN = /^archive\/\d{4}-\d{2}-\d{2}T\d{4}Z$/
const EVIDENCE_PATH = /^evidence\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\//i

// Videos are stored extensionless (`evidence/<id>/video`); unzip tools and
// phone galleries read a type extension far more reliably than a bare name.
const VIDEO_EXTENSIONS = new Map([
  ['video/mp4', '.mp4'],
  ['video/webm', '.webm'],
  ['video/quicktime', '.mov'],
  ['video/x-m4v', '.m4v'],
])

// Objects storage refused to serve are named inside the archive itself: the
// response body is the zip, so there is nowhere else to report them.
const FAILURE_REPORT = 'failed-files.txt'

export function isArchiveFolder(folder: string): boolean {
  return FOLDER_PATTERN.test(folder)
}

export function mediaZipFilename(folder: string): string {
  return `christmas-quest-media-${folder.replace(/^archive\//, '')}.zip`
}

function slug(label = ''): string {
  return label
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, 48)
    .replace(/-$/, '')
}

function zipEntryParts(
  file: ArchivedFile,
  id?: string,
  labels?: SubmissionLabels
): [stem: string, extension: string] {
  const basename = file.path.split('/').at(-1) ?? ''
  const originalExtension = /\.[a-z0-9]{1,5}$/i.exec(basename)?.[0] ?? ''
  const type = (file.contentType ?? '').split(';')[0].trim().toLowerCase()
  const extension = originalExtension.toLowerCase() || VIDEO_EXTENSIONS.get(type) || ''
  const named = [slug(labels?.team), slug(labels?.task), slug(labels?.person)].filter(Boolean)
  const original = slug(basename.slice(0, basename.length - originalExtension.length)) || 'media'
  let stem = named.join('-') || original
  if (id) stem = `${stem}-${id.slice(0, 8)}`
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(stem)) stem = `media-${stem}`
  return [stem, extension]
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type ZipReadFailure = MediaArchiveFailure & { entryName: string }

function failureReport(failures: ZipReadFailure[], total: number): Uint8Array {
  const lines = [
    `${failures.length} of ${total} archived file(s) could not be read from storage and are`,
    'missing from this archive. Everything else is here.',
    '',
    ...failures.map(
      ({ entryName, bucket, path, error }) => `${entryName} (${bucket}:${path}) — ${error}`
    ),
    '',
  ]
  return new TextEncoder().encode(lines.join('\n'))
}

export async function planMediaZip(
  port: ArchiveReadPort,
  folder: string,
  loadLabels?: (ids: string[]) => Promise<ReadonlyMap<string, SubmissionLabels>>
): Promise<MediaZipPlan> {
  const { files, failed } = await listArchiveFiles(port, folder)
  const fileIds = files.map(({ path }) =>
    EVIDENCE_PATH.exec(path.slice(folder.length + 1))?.[1].toLowerCase()
  )
  const ids = [...new Set(fileIds.filter((id) => id !== undefined))]
  let labels: ReadonlyMap<string, SubmissionLabels> | undefined
  if (loadLabels && ids.length) {
    try {
      labels = await loadLabels(ids)
    } catch (error) {
      console.error(`media-zip: could not read submission labels: ${message(error)}`)
    }
  }

  const usedNames = new Set([FAILURE_REPORT])
  const namedFiles = files.map((file, index) => {
    const id = fileIds[index]
    const [stem, extension] = zipEntryParts(file, id, id ? labels?.get(id) : undefined)
    let entryName = `${stem}${extension}`
    for (let suffix = 2; usedNames.has(entryName); suffix++) {
      entryName = `${stem}-${suffix}${extension}`
    }
    usedNames.add(entryName)
    return { ...file, entryName }
  })
  return { filename: mediaZipFilename(folder), files: namedFiles, failed }
}

// Bridges fflate's chunk callback to an async iterator: the generator is only
// pulled as fast as the response is consumed, so backpressure reaches storage.
function toByteStream(chunks: AsyncGenerator<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = chunks[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await iterator.next()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    async cancel(reason) {
      await iterator.return?.(reason)
    },
  })
}

async function* zipChunks(port: ArchiveReadPort, plan: MediaZipPlan): AsyncGenerator<Uint8Array> {
  const pending: Uint8Array[] = []
  let zipError: unknown = null
  const zip = new Zip((error, chunk) => {
    if (error) zipError = error
    else pending.push(chunk)
  })
  const failures: ZipReadFailure[] = []

  function* drain(): Generator<Uint8Array> {
    while (pending.length) yield pending.shift()!
  }

  function failed(): Error | null {
    if (!zipError) return null
    const error = zipError instanceof Error ? zipError : new Error(String(zipError))
    zipError = null
    return error
  }

  for (const file of plan.files) {
    let bytes: Uint8Array
    try {
      bytes = await port.read(file.bucket, file.path)
    } catch (error) {
      // One unreadable object must not cost the host the rest of the game.
      failures.push({
        bucket: file.bucket,
        path: file.path,
        entryName: file.entryName,
        error: message(error),
      })
      continue
    }
    const entry = new ZipPassThrough(file.entryName)
    zip.add(entry)
    entry.push(bytes, true)
    const error = failed()
    if (error) throw error
    yield* drain()
  }

  if (failures.length) {
    const entry = new ZipPassThrough(FAILURE_REPORT)
    zip.add(entry)
    entry.push(failureReport(failures, plan.files.length), true)
    const error = failed()
    if (error) throw error
    yield* drain()
    for (const failure of failures) {
      console.error(`media-zip: ${failure.bucket}:${failure.path}: ${failure.error}`)
    }
  }

  zip.end()
  const error = failed()
  if (error) throw error
  yield* drain()
}

export function zipArchive(port: ArchiveReadPort, plan: MediaZipPlan): ReadableStream<Uint8Array> {
  return toByteStream(zipChunks(port, plan))
}
