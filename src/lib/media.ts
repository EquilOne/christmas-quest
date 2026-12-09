import type { Supabase } from './supabase'
import { deleteVideoDraft, readVideoDraft, saveVideoDraft, videoUrlStorage, type VideoDraft } from './video-drafts'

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
      v.onseeked = null
      v.ondurationchange = null
      v.onerror = null
      clearTimeout(timer)
    }
    const fail = (msg: string) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(msg))
    }
    const finish = (duration: number) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(duration)
    }
    // Detached <video preload="metadata"> can hang forever on iOS Safari —
    // give up cleanly instead of leaving a stuck busy state. This timer also
    // bounds the seek fallback below, so a hung fallback rejects as an error.
    const timer = setTimeout(
      () => fail('Could not read that video — try a different file'),
      timeoutMs,
    )
    v.onloadedmetadata = () => {
      if (settled) return
      const duration = v.duration
      if (Number.isFinite(duration)) {
        if (duration > 0) finish(duration)
        else fail('Could not read that video — try a different file')
        return
      }
      // Streamed WebM (header written without a duration hint, e.g. picked
      // straight off some recorders) reports Infinity here even though the
      // file is fine. Seeking far past the end makes the demuxer discover the
      // real length; read it off seeked or durationchange, whichever fires.
      // The seek lands on the last keyframe, reading ≤ ~1 block (~10 ms)
      // under — well inside the accepted muxer-tail budget, so no container
      // parsing is worth it.
      const readFinite = () => {
        const probed = v.duration
        if (Number.isFinite(probed) && probed > 0) finish(probed)
      }
      v.onseeked = readFinite
      v.ondurationchange = () => {
        if (settled || v.currentTime <= 0) return
        readFinite()
      }
      v.currentTime = 1e101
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

interface Evidence {
  teamId: string
  taskId: string
  personName: string
  proxyBy?: string
  kind: 'video' | 'image'
  file: Blob
}

const attempts = new WeakMap<Blob, { key: string; id: string; draft?: VideoDraft }>()
let inflightUpload = Promise.resolve()

function videoScope(teamId: string, owner: string, taskId?: string): string {
  return JSON.stringify([import.meta.env.VITE_SUPABASE_URL, teamId, owner, taskId ?? null])
}

function evidenceKey(scope: string, taskId: string, personName: string, kind: Evidence['kind']): string {
  return JSON.stringify([scope, taskId, personName, kind])
}

async function evidenceCommitted(sb: Supabase, id: string, path: string): Promise<boolean> {
  const { data } = await sb.from('media').select('id').eq('submission_id', id).eq('storage_path', path).maybeSingle()
  return !!data
}

export async function restorePendingVideo(sb: Supabase, teamId: string, owner: string, taskId?: string) {
  const scope = videoScope(teamId, owner, taskId)
  const draft = await readVideoDraft(scope).catch(() => undefined)
  if (!draft) return
  if (await evidenceCommitted(sb, draft.id, `evidence/${draft.id}/video`)) {
    await deleteVideoDraft(draft).catch(() => undefined)
    return { committed: true as const }
  }
  attempts.set(draft.file, {
    id: draft.id, key: evidenceKey(scope, draft.taskId, draft.personName, 'video'), draft,
  })
  return { committed: false as const, file: draft.file, taskId: draft.taskId, personName: draft.personName }
}

export async function discardPendingVideo(file: Blob | null): Promise<void> {
  const draft = file && attempts.get(file)?.draft
  if (draft) await deleteVideoDraft(draft).catch(() => undefined)
}

async function uploadVideo(bucket: string, path: string, draft: VideoDraft): Promise<void> {
  const { Upload } = await import('tus-js-client')
  const endpoint = new URL('/storage/v1/upload/resumable', import.meta.env.VITE_SUPABASE_URL)
  if (/^[a-z0-9]+\.supabase\.co$/.test(endpoint.hostname)) {
    endpoint.hostname = endpoint.hostname.replace('.supabase.co', '.storage.supabase.co')
  }
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
  if (!key) throw new Error('Storage is not configured.')
  await new Promise<void>((resolve, reject) => {
    const upload = new Upload(draft.file, {
      endpoint: endpoint.href,
      headers: { apikey: key, ...(key.startsWith('eyJ') ? { authorization: `Bearer ${key}` } : {}) },
      metadata: { bucketName: bucket, objectName: path, contentType: draft.file.type || 'video/mp4' },
      fingerprint: async () => `christmas-quest:${endpoint.href}:${path}`,
      urlStorage: videoUrlStorage(draft),
      chunkSize: 6 * 1024 * 1024,
      retryDelays: [0, 1000, 3000, 5000],
      removeFingerprintOnSuccess: true,
      onSuccess: () => resolve(),
      onError: reject,
    })
    void upload.findPreviousUploads().catch(() => []).then(([previous]) => {
      if (previous) upload.resumeFromPreviousUpload(previous)
      upload.start()
    }).catch(reject)
  })
}

export async function submitEvidence(sb: Supabase, evidence: Evidence): Promise<void> {
  const { teamId, taskId, personName, proxyBy, kind, file } = evidence
  const run = inflightUpload.then(async () => {
    if (kind === 'video' && file.size > MAX_VIDEO_BYTES) throw new Error('That video is over 50 MB.')
    const scope = videoScope(teamId, proxyBy ?? personName, proxyBy ? undefined : taskId)
    const key = evidenceKey(scope, taskId, personName, kind)
    let attempt = attempts.get(file)
    if (!attempt || attempt.key !== key) {
      const id = crypto.randomUUID()
      const draft = kind === 'video'
        ? { scope, id, taskId, personName, file, expiresAt: Date.now() + 86_400_000 }
        : undefined
      attempt = { key, id, draft }
      attempts.set(file, attempt)
      if (draft) await saveVideoDraft(draft).catch(() => undefined)
    }
    const { id, draft } = attempt
    const bucket = kind === 'video' ? 'media' : 'images'
    const path = `evidence/${id}/${kind === 'image' ? 'photo.jpg' : 'video'}`
    if (await evidenceCommitted(sb, id, path)) {
      if (draft) await deleteVideoDraft(draft).catch(() => undefined)
      return
    }
    const pos = await getPosition().catch(() => null)
    const { error: prepareError } = await sb.rpc('prepare_evidence', {
      p_id: id, p_team: teamId, p_task: taskId, p_name: personName,
      p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null,
    })
    if (prepareError) throw new Error(prepareError.message)
    try {
      if (draft) await uploadVideo(bucket, path, draft)
      else {
        const { error } = await sb.storage.from(bucket).upload(path, file, { contentType: file.type })
        if (error) throw error
      }
    } catch (e) {
      if (!(await evidenceCommitted(sb, id, path))) {
        throw new Error(e instanceof Error ? e.message : 'Upload failed. Retry to resume.')
      }
    }
    if (draft) await deleteVideoDraft(draft).catch(() => undefined)
  })
  inflightUpload = run.catch(() => undefined)
  await run
}
