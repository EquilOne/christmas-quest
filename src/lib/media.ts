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
  return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`
}

export interface GeoPosition {
  lat: number
  lng: number
}

// GPS is captured for map check-in markers only — display data, never used to
// validate or reject a submission. Resolve null on any failure.
export function getPosition(timeoutMs = 8000): Promise<GeoPosition | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null)
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 30000 },
    )
  })
}

export async function uploadToBucket(bucket: string, path: string, file: Blob): Promise<string> {
  const { error } = await supabase!.storage
    .from(bucket)
    .upload(path, file, { contentType: file.type, upsert: false })
  if (error) throw error
  return path
}
