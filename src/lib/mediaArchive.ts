// P-1566/P-1567 client side of the media archive: the phone download list the
// host panel receives from `archive-media`, plus the one-tap save.
//
// The sweep itself runs in the host-op Edge Function (service role) — the
// phone never lists or moves a bucket. This module only turns the returned
// object list into saveable files.
import type { Supabase } from './supabase'

type MediaBucket = 'images' | 'media'

export interface ArchivedMediaFile {
  bucket: MediaBucket
  /** Bucket-relative path, e.g. archive/2026-12-23T0130Z/evidence/<id>/photo.jpg */
  path: string
  size: number | null
  contentType: string | null
}

interface MediaArchiveFailure {
  bucket: MediaBucket | null
  path: string
  error: string
}

export interface MediaArchiveResult {
  /** Dated folder the sweep used; null when nothing was ever archived. */
  folder: string | null
  moved: number
  failed: MediaArchiveFailure[]
  files: ArchivedMediaFile[]
}

// Some phones refuse back-to-back saves ("download" is user-gesture scoped
// on iOS); a short gap lets each one land before the next starts.
const SAVE_GAP_MS = 400

// `archive/<stamp>/evidence/<submissionId>/photo.jpg`
//   -> `<stamp>-<submissionId8>-photo.jpg`
// The stamp keeps files sortable, the short id keeps same-named photos in
// one game's folder from colliding in the phone's Downloads/Photos.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Videos are stored extensionless (`evidence/<id>/video`). iOS Files/Photos
// is far likelier to accept a save with a type extension, so the recorded
// content type supplies one.
const VIDEO_EXTENSIONS: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-m4v': '.m4v',
}

export function archivedFilename(path: string, contentType?: string | null): string {
  const parts = path
    .replace(/^archive\/+/, '')
    .split('/')
    .filter((part) => part && part !== 'evidence')
  const name =
    parts.map((part) => (UUID_PATTERN.test(part) ? part.slice(0, 8) : part)).join('-') || 'media'
  if (/\.[A-Za-z0-9]{1,5}$/.test(name) || !contentType) return name
  const type = contentType.split(';')[0].trim().toLowerCase()
  return `${name}${VIDEO_EXTENSIONS[type] ?? ''}`
}

export function isArchivedVideo(file: Pick<ArchivedMediaFile, 'path' | 'contentType'>): boolean {
  if (file.contentType?.startsWith('video/')) return true
  return /\.(mp4|webm|mov|m4v)$/i.test(file.path)
}

export function archivedMediaUrl(supabase: Supabase, file: ArchivedMediaFile): string {
  return supabase.storage.from(file.bucket).getPublicUrl(file.path).data.publicUrl
}

export function formatBytes(size: number | null): string {
  if (size == null || !Number.isFinite(size) || size < 0) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} kB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

// Saves each archived file to the device one at a time. A single failed file
// is reported and skipped — one bad object must not cost the host the rest of
// the game's photos.
export async function downloadArchivedMedia(
  supabase: Supabase,
  files: ArchivedMediaFile[],
  options: { onProgress?: (done: number, total: number, file: ArchivedMediaFile) => void } = {}
): Promise<{ saved: number; failed: string[] }> {
  const failed: string[] = []
  let saved = 0
  for (const [index, file] of files.entries()) {
    try {
      const response = await fetch(archivedMediaUrl(supabase, file))
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      saveBlob(
        file.contentType && !blob.type ? blob.slice(0, blob.size, file.contentType) : blob,
        archivedFilename(file.path, file.contentType)
      )
      saved++
    } catch (e) {
      failed.push(`${archivedFilename(file.path)}: ${e instanceof Error ? e.message : String(e)}`)
    }
    options.onProgress?.(index + 1, files.length, file)
    if (index + 1 < files.length) await new Promise((resolve) => setTimeout(resolve, SAVE_GAP_MS))
  }
  return { saved, failed }
}
