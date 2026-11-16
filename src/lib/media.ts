import { supabase } from './supabase'

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024
export const MAX_VIDEO_SECONDS = 30

function loadImageElement(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not read that image'))
    }
    img.src = url
  })
}

// Canvas re-encode to JPEG: long edge ~2048px, quality stepped down until under
// the cap. HEIC shots convert as a side effect. Photos are never rejected for
// size — the last blob wins even if the cap is somehow still exceeded.
export async function compressImage(file: Blob, longEdge = 2048): Promise<Blob> {
  const img = await loadImageElement(file)
  const scale = Math.min(1, longEdge / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.max(1, Math.round(img.naturalWidth * scale))
  const h = Math.max(1, Math.round(img.naturalHeight * scale))

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  ctx!.drawImage(img, 0, 0, w, h)

  let last: Blob | null = null
  for (const quality of [0.8, 0.6, 0.4, 0.3]) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality),
    )
    if (!blob) break
    last = blob
    if (blob.size < MAX_IMAGE_BYTES) return blob
  }
  if (!last) throw new Error('Could not compress that photo')
  return last
}

export function videoDurationSeconds(file: Blob, timeoutMs = 10000): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const v = document.createElement('video')
    v.preload = 'metadata'
    let settled = false
    const cleanup = () => {
      URL.revokeObjectURL(url)
      v.onloadedmetadata = null
      v.onerror = null
      clearTimeout(timer)
    }
    const fail = (msg: string) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(msg))
    }
    // Detached <video preload="metadata"> can hang forever on iOS Safari —
    // give up cleanly instead of leaving a stuck busy state.
    const timer = setTimeout(
      () => fail('Could not read that video — try a different file'),
      timeoutMs,
    )
    v.onloadedmetadata = () => {
      if (settled) return
      settled = true
      const duration = v.duration
      cleanup()
      resolve(duration)
    }
    v.onerror = () => fail('Could not read that video — try a different file')
    v.src = url
  })
}

export function fmtSeconds(s: number): string {
  // Round first, then decompose — otherwise 59.7s renders as "0:60" (n4).
  const total = Math.round(s)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export interface GeoPosition {
  lat: number
  lng: number
}

// GPS is captured for map check-in markers only — display data, never used to
// validate or reject a submission. M23: absolute 12s deadline covering the
// permission prompt too (the geolocation `timeout` option only starts after
// permission resolves, so an outer timer is required). Resolve null on any
// failure or timeout — never block the submit path.
export function getPosition(deadlineMs = 12000): Promise<GeoPosition | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null)
    let settled = false
    const done = (value: GeoPosition | null) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      resolve(value)
    }
    const deadline = setTimeout(() => done(null), deadlineMs)
    navigator.geolocation.getCurrentPosition(
      (pos) => done({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => done(null),
      { enableHighAccuracy: true, timeout: deadlineMs, maximumAge: 30000 },
    )
  })
}

// ---------------------------------------------------------------------------
// Upload path (M3 + M24).
//
// M3 client-side guards: single-file size sanity caps and a one-in-flight
// throttle (two simultaneous uploads on a field phone is a bug, not a
// feature). NOTE: per-user and aggregate bucket quota CANNOT be enforced
// client-side — that needs server-side storage config (bucket file-size
// limits + object counts), owned by the server lane.
//
// M24: the installed @supabase/storage-js exposes no public resumable/TUS
// API, so large uploads retry with capped backoff instead (a dropped cellular
// connection resumes the transfer at the HTTP layer when possible). Fallback
// surfaces a friendly message — no silent data loss.
// ---------------------------------------------------------------------------

export const MAX_UPLOAD_ATTEMPTS = 3

let inflightUpload: Promise<string> | null = null

function uploadOnce(bucket: string, path: string, file: Blob): Promise<string> {
  return (async () => {
    const { error } = await supabase!.storage
      .from(bucket)
      .upload(path, file, { contentType: file.type, upsert: false })
    if (error) throw error
    return path
  })()
}

export async function uploadToBucket(bucket: string, path: string, file: Blob): Promise<string> {
  // Sanity guard. Videos are capped at the shared limit; photos keep the
  // "never reject for size" rule but get an absurd-size safety net far above
  // anything compressImage can emit.
  const cap = bucket === 'media' ? MAX_VIDEO_BYTES : 4 * MAX_IMAGE_BYTES
  if (file.size > cap) {
    throw new Error(
      bucket === 'media'
        ? 'That video is over 50 MB — trim it down and retry.'
        : 'That photo is too large — pick a different one.',
    )
  }

  // One-in-flight throttle: serialize instead of racing two uploads.
  const runPrevious = inflightUpload ?? Promise.resolve()
  const run = runPrevious
    .catch(() => undefined)
    .then(async () => {
      let lastError: unknown
      for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt++) {
        try {
          return await uploadOnce(bucket, path, file)
        } catch (e) {
          lastError = e
          if (attempt < MAX_UPLOAD_ATTEMPTS) {
            await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)))
          }
        }
      }
      throw new Error(
        lastError instanceof Error && lastError.message
          ? `Upload failed after retries: ${lastError.message}`
          : "Upload failed — check your connection and try again.",
      )
    })
  inflightUpload = run
  try {
    return await run
  } finally {
    if (inflightUpload === run) inflightUpload = null
  }
}
