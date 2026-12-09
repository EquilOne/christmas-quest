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

export class VideoDurationUnverifiedError extends Error {
  constructor() {
    super("Video duration can't be verified — please re-record or pick a different clip")
  }
}

// How long a finite duration must sit un-revised before it is trusted.
const DURATION_SETTLE_MS = 250

export function videoDurationSeconds(file: Blob, timeoutMs = 10000): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const v = document.createElement('video')
    v.preload = 'metadata'
    let settled = false
    let candidate: number | null = null
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      URL.revokeObjectURL(url)
      v.onloadedmetadata = null
      v.onseeked = null
      v.ondurationchange = null
      v.onerror = null
      clearTimeout(timer)
      clearTimeout(settleTimer)
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const finish = (duration: number) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(duration)
    }
    // Detached <video preload="metadata"> can hang forever on iOS Safari —
    // give up cleanly instead of leaving a stuck busy state.
    const timer = setTimeout(
      () => fail(new Error('Could not read that video — try a different file')),
      timeoutMs,
    )
    // Only trust a finite duration read with no seek in flight, and only
    // after it survives a short quiescence window: HTML lets the UA revise
    // its duration estimate at any time, so a first finite read can still be
    // interim (lab: a simulated 29s estimate revised to 32s — settling early
    // reported 29). Streamed WebM (header written without a Duration element,
    // e.g. picked straight off some recorders) never yields a finite duration
    // without seeking, and a seek lands on the last block/GOP start — under
    // the real end by up to one interval, unbounded at low frame rates (lab:
    // complete 30.2s@5fps and 32s@0.5fps files both read back as 30s) — so a
    // non-finite read with no finite candidate rejects outright. Residual
    // gap: a revision landing after the window still slips through; captured
    // takes stay bounded by the 60s hard stop plus mandatory trim, and for
    // picked files this gate is best-effort.
    const read = () => {
      if (settled || v.seeking) return
      const d = v.duration
      if (Number.isFinite(d) && d > 0) {
        candidate = d
        clearTimeout(settleTimer)
        settleTimer = setTimeout(() => finish(candidate!), DURATION_SETTLE_MS)
      } else if (candidate === null) {
        fail(new VideoDurationUnverifiedError())
      }
    }
    // One re-arm: metadata events skipped during a UA-initiated seek (this
    // code never seeks) could otherwise leave no path to a settled read
    // before the timeout.
    let seekRetryUsed = false
    v.onseeked = () => {
      if (seekRetryUsed) return
      seekRetryUsed = true
      read()
    }
    v.onloadedmetadata = read
    v.ondurationchange = read
    v.onerror = () => fail(new Error('Could not read that video — try a different file'))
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
