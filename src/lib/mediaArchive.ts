// P-1566/P-1567 client side of the media archive: the folder the host panel
// receives from `archive-media`, plus the one-tap save (P-1611: one zip).
//
// The sweep and the zip both run in the host-op Edge Function (service role) —
// the phone never lists, moves, or buffers a bucket. This module only turns
// the returned folder into one download.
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

export interface MediaZipResult {
  /** Dated folder the zip covers. */
  folder: string
  /** Name the single download will carry. */
  filename: string
  files: ArchivedMediaFile[]
  /** Folders the listing could not read; reported, never fatal. */
  failed: MediaArchiveFailure[]
}

// `archive/<stamp>/evidence/<submissionId>/photo.jpg`
//   -> `<stamp>-<submissionId8>-photo.jpg`
// The stamp keeps files sortable, the short id keeps same-named photos in
// one game's folder from colliding in the phone's Downloads/Photos. Used for
// the individual fallback links; the zip names its entries itself.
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

// P-1611: the whole archive is ONE download. The host-op edge function
// streams the zip straight out of storage, so this page never holds it: one
// URL goes to the browser, which writes it to disk. That is one permission
// prompt instead of one per file, and hundreds of MB cost the phone no
// memory at all.
export function archivedMediaZipUrl(functionsBase: string, folder: string): string {
  const base = functionsBase.endsWith('/') ? functionsBase : `${functionsBase}/`
  const url = new URL('functions/v1/host-op', base)
  url.searchParams.set('action', 'media-zip')
  url.searchParams.set('folder', folder)
  return url.toString()
}

// One anchor, one download: the browser streams the response to disk, so no
// blob is built here and no save is sequenced behind another.
export function saveArchive(url: string, filename: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
}
