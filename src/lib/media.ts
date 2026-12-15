import type { Supabase } from './supabase'
import {
  deleteVideoDraft,
  readVideoDraft,
  readVideoDraftsForPeople,
  saveVideoDraft,
  videoUrlStorage,
  type VideoDraft,
} from './video-drafts'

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
      canvas.toBlob(resolve, 'image/jpeg', quality)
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

const DURATION_SETTLE_MS = 250

// Picked files are best-effort: a 29s WebM header can hide 32s of packets, and
// HTML media APIs cannot verify the packet length or rule out later revisions.
export function videoDurationSeconds(
  file: Blob,
  timeoutMs = 10000,
  signal?: AbortSignal
): Promise<number> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const url = URL.createObjectURL(file)
    const v = document.createElement('video')
    v.preload = 'metadata'
    let settled = false
    let sawFinite = false
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      URL.revokeObjectURL(url)
      v.onloadedmetadata = null
      v.onseeking = null
      v.onseeked = null
      v.ondurationchange = null
      v.onerror = null
      clearTimeout(timer)
      clearTimeout(settleTimer)
      signal?.removeEventListener('abort', abort)
    }
    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const abort = () => {
      fail(signal?.reason)
      v.removeAttribute('src')
      v.load()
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
      timeoutMs
    )
    // Streamed WebM can omit Duration. Seeking to the end can miss the last
    // packet's duration (2s in the 0.5fps lab case), so never probe by seeking.
    const read = () => {
      if (settled) return
      clearTimeout(settleTimer)
      if (v.seeking) return
      const d = v.duration
      const valid = Number.isFinite(d) && d > 0
      if (!valid && !sawFinite) {
        fail(new VideoDurationUnverifiedError())
        return
      }
      sawFinite ||= valid
      settleTimer = setTimeout(() => {
        if (v.seeking || !Object.is(v.duration, d)) read()
        else if (valid) finish(d)
        else fail(new VideoDurationUnverifiedError())
      }, DURATION_SETTLE_MS)
    }
    v.onloadedmetadata = read
    v.ondurationchange = read
    v.onseeking = () => clearTimeout(settleTimer)
    v.onseeked = read
    v.onerror = () => fail(new Error('Could not read that video — try a different file'))
    signal?.addEventListener('abort', abort, { once: true })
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

// GPS is captured for map check-in markers and the return-task check. The
// submit path here never rejects on it: the ONLY GPS validation in the app is
// the return task's 150 m rule, enforced server-side (a mismatch is flagged
// for host review, not dropped).
// M23: absolute 12s deadline covering the permission prompt too (the
// geolocation `timeout` option only starts after permission resolves, so an
// outer timer is required). Resolve null on any failure or timeout — never
// block the submit path.
export function getPosition(deadlineMs = 12000, signal?: AbortSignal): Promise<GeoPosition | null> {
  return new Promise((resolve) => {
    if (signal?.aborted || !('geolocation' in navigator)) return resolve(null)
    let settled = false
    const done = (value: GeoPosition | null) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      signal?.removeEventListener('abort', cancel)
      resolve(value)
    }
    const cancel = () => done(null)
    const deadline = setTimeout(() => done(null), deadlineMs)
    signal?.addEventListener('abort', cancel, { once: true })
    navigator.geolocation.getCurrentPosition(
      (pos) => done({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => done(null),
      { enableHighAccuracy: true, timeout: deadlineMs, maximumAge: 30000 }
    )
  })
}

export interface StartPosition extends GeoPosition {
  accuracy: number | null
}

// P-1527: the host phone's start marker. UNLIKE the submit-path GPS above
// this MUST resolve (or throw an actionable error) — starting the clock
// without a marker silently breaks return-task validation, so the host UI
// blocks Start until this succeeds. The permission prompt is the browser's;
// the thrown messages name the fix (enable location, retry).
export function captureStartPosition(deadlineMs = 15000): Promise<StartPosition> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error("This phone can't share its location — the start marker can't be captured."))
      return
    }
    let settled = false
    const done = (value: StartPosition | Error) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      if (value instanceof Error) reject(value)
      else resolve(value)
    }
    const deadline = setTimeout(
      () =>
        done(new Error('Location timed out — move somewhere with a signal and tap Start again.')),
      deadlineMs
    )
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        done({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
        }),
      (err) =>
        done(
          new Error(
            err.code === err.PERMISSION_DENIED
              ? 'Location is off for this site — allow location for the start marker, then tap Start again.'
              : "This phone couldn't get a location fix — try again somewhere with better signal."
          )
        ),
      { enableHighAccuracy: true, timeout: deadlineMs, maximumAge: 30000 }
    )
  })
}

interface Evidence {
  personId: string
  taskId: string
  kind: 'video' | 'image'
  file: Blob
}

interface EvidenceUploadOptions {
  signal?: AbortSignal
  onTransferStart?: () => void
  onProgress?: (bytesUploaded: number, bytesTotal: number) => void
}

const attempts = new WeakMap<Blob, { key: string; id: string; draft?: VideoDraft }>()
let inflightUpload = Promise.resolve()

function videoScope(personId: string, taskId?: string): string {
  return JSON.stringify([import.meta.env.VITE_SUPABASE_URL, personId, taskId ?? null])
}

function evidenceKey(
  scope: string,
  taskId: string,
  personId: string,
  kind: Evidence['kind']
): string {
  return JSON.stringify([scope, taskId, personId, kind])
}

async function evidenceCommitted(
  sb: Supabase,
  id: string,
  path: string,
  signal?: AbortSignal
): Promise<boolean> {
  const query = sb.from('media').select('id').eq('submission_id', id).eq('storage_path', path)
  const { data } = await (signal ? query.abortSignal(signal) : query).maybeSingle()
  signal?.throwIfAborted()
  return !!data
}

export async function restorePendingVideo(sb: Supabase, personId: string, taskId?: string) {
  const scope = videoScope(personId, taskId)
  const draft = await readVideoDraft(scope).catch(() => undefined)
  if (!draft) return
  if (await evidenceCommitted(sb, draft.id, `evidence/${draft.id}/video`)) {
    await deleteVideoDraft(draft).catch(() => undefined)
    return { committed: true as const }
  }
  attempts.set(draft.file, {
    id: draft.id,
    key: evidenceKey(scope, draft.taskId, draft.personId, 'video'),
    draft,
  })
  return {
    committed: false as const,
    file: draft.file,
    taskId: draft.taskId,
    personId: draft.personId,
  }
}

// Proxy restore (captain panel): a failed proxy upload saved its draft under
// the RECIPIENT's person id, not the captain's — sweep the team's member ids
// and resume the first pending draft found (its draft carries the taskId).
export async function restorePendingVideoForPeople(sb: Supabase, personIds: string[]) {
  const drafts = await readVideoDraftsForPeople(personIds).catch(() => [])
  for (const draft of drafts) {
    if (await evidenceCommitted(sb, draft.id, `evidence/${draft.id}/video`)) {
      await deleteVideoDraft(draft).catch(() => undefined)
      continue
    }
    attempts.set(draft.file, {
      id: draft.id,
      key: evidenceKey(draft.scope, draft.taskId, draft.personId, 'video'),
      draft,
    })
    return {
      committed: false as const,
      file: draft.file,
      taskId: draft.taskId,
      personId: draft.personId,
    }
  }
  return undefined
}

export async function discardPendingVideo(file: Blob | null): Promise<void> {
  const draft = file && attempts.get(file)?.draft
  if (draft) await deleteVideoDraft(draft).catch(() => undefined)
}

async function uploadVideo(
  bucket: string,
  path: string,
  draft: VideoDraft,
  { signal, onProgress }: EvidenceUploadOptions
): Promise<void> {
  const { Upload } = await import('tus-js-client')
  signal?.throwIfAborted()
  const endpoint = new URL('/storage/v1/upload/resumable', import.meta.env.VITE_SUPABASE_URL)
  if (/^[a-z0-9]+\.supabase\.co$/.test(endpoint.hostname)) {
    endpoint.hostname = endpoint.hostname.replace('.supabase.co', '.storage.supabase.co')
  }
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
  if (!key) throw new Error('Storage is not configured.')
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (complete: () => void) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      complete()
    }
    const fail = (error: unknown) => finish(() => reject(error))
    const abort = () => {
      fail(signal?.reason)
      void upload.abort().catch(() => undefined)
    }
    const upload = new Upload(draft.file, {
      endpoint: endpoint.href,
      headers: {
        apikey: key,
        ...(key.startsWith('eyJ') ? { authorization: `Bearer ${key}` } : {}),
      },
      metadata: {
        bucketName: bucket,
        objectName: path,
        contentType: draft.file.type || 'video/mp4',
      },
      fingerprint: async () => `christmas-quest:${endpoint.href}:${path}`,
      urlStorage: videoUrlStorage(draft),
      chunkSize: 6 * 1024 * 1024,
      retryDelays: [0, 1000, 3000, 5000],
      removeFingerprintOnSuccess: true,
      onBeforeRequest: signal
        ? (request) => {
            const send = request.send.bind(request)
            request.send = (body) => {
              if (signal.aborted) {
                abort()
                return Promise.reject(signal.reason)
              }
              return send(body)
            }
          }
        : undefined,
      onAfterResponse: () => signal?.throwIfAborted(),
      onProgress: (uploaded, total) => {
        if (!settled && !signal?.aborted) {
          onProgress?.(uploaded, total)
        }
      },
      onSuccess: () => finish(resolve),
      onError: fail,
    })
    signal?.addEventListener('abort', abort, { once: true })
    void upload
      .findPreviousUploads()
      .catch(() => [])
      .then(([previous]) => {
        if (settled) return
        if (previous) upload.resumeFromPreviousUpload(previous)
        upload.start()
      })
      .catch(fail)
  })
}

export async function submitEvidence(
  sb: Supabase,
  evidence: Evidence,
  options: EvidenceUploadOptions = {}
): Promise<void> {
  const { personId, taskId, kind, file } = evidence
  const { signal, onTransferStart } = options
  signal?.throwIfAborted()
  const run = inflightUpload.then(async () => {
    signal?.throwIfAborted()
    if (kind === 'video' && file.size > MAX_VIDEO_BYTES)
      throw new Error('That video is over 50 MB.')
    // Task-scoped: restorePendingVideo reads the exact same scope, and a
    // draft never resumes onto the wrong task. personId is the proxy
    // RECIPIENT (captain panel submits for a teammate) — the draft follows
    // the person getting credit.
    const scope = videoScope(personId, taskId)
    const key = evidenceKey(scope, taskId, personId, kind)
    let attempt = attempts.get(file)
    if (!attempt || attempt.key !== key) {
      const id = crypto.randomUUID()
      const draft =
        kind === 'video'
          ? {
              scope,
              id,
              taskId,
              personId,
              file,
              expiresAt: Date.now() + 86_400_000,
              backendUrl: import.meta.env.VITE_SUPABASE_URL,
            }
          : undefined
      attempt = { key, id, draft }
      attempts.set(file, attempt)
      if (draft) await saveVideoDraft(draft).catch(() => undefined)
    }
    const { id, draft } = attempt
    const bucket = kind === 'video' ? 'media' : 'images'
    const path = `evidence/${id}/${kind === 'image' ? 'photo.jpg' : 'video'}`
    signal?.throwIfAborted()
    if (await evidenceCommitted(sb, id, path, signal)) {
      if (draft) await deleteVideoDraft(draft).catch(() => undefined)
      return
    }
    const pos = await getPosition(12000, signal).catch(() => null)
    signal?.throwIfAborted()
    // Person id only — the server derives team and name (P-1517). Client-input
    // failures come back as a status (the server's rate-limit increment
    // commits for them); a landed race (upload committed elsewhere) reads as
    // 'already_submitted'.
    const prepare = sb.rpc('prepare_evidence', {
      p_id: id,
      p_task: taskId,
      p_person: personId,
      p_lat: pos?.lat ?? null,
      p_lng: pos?.lng ?? null,
    })
    const { data: status, error: prepareError } = await (signal
      ? prepare.abortSignal(signal)
      : prepare)
    signal?.throwIfAborted()
    if (prepareError) throw new Error(prepareError.message)
    if (status === 'already_submitted') {
      if (await evidenceCommitted(sb, id, path, signal)) {
        if (draft) await deleteVideoDraft(draft).catch(() => undefined)
        return
      }
      throw new Error('That submission already exists — refresh the task and try again.')
    }
    if (status === 'no_team') throw new Error('Join a team before submitting.')
    if (status === 'invalid_task')
      throw new Error('That task is no longer available — refresh the task list.')
    if (status === 'slot_used')
      throw new Error('That upload slot is already used — start a new submission.')
    if (status === 'rate_limited') throw new Error('Too many uploads — try again in a minute.')
    if (status !== 'ok') throw new Error('Could not start the upload — try again.')
    signal?.throwIfAborted()
    onTransferStart?.()
    try {
      if (draft) await uploadVideo(bucket, path, draft, options)
      else {
        const { error } = await sb.storage
          .from(bucket)
          .upload(path, file, { contentType: file.type })
        if (error) throw error
      }
    } catch (e) {
      signal?.throwIfAborted()
      if (!(await evidenceCommitted(sb, id, path, signal))) {
        throw new Error(e instanceof Error ? e.message : 'Upload failed. Retry to resume.')
      }
    }
    if (draft) await deleteVideoDraft(draft).catch(() => undefined)
  })
  inflightUpload = run.catch(() => undefined)
  if (!signal) return run
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    void run.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
