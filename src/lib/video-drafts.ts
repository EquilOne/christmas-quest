import type { UploadOptions } from 'tus-js-client'

type TusStore = NonNullable<UploadOptions['urlStorage']>
type PreviousUpload = Awaited<ReturnType<TusStore['findAllUploads']>>[number]

export interface VideoDraft {
  scope: string
  id: string
  file: Blob
  taskId: string
  personId: string
  expiresAt: number
  // Backend the draft was captured against (the client-visible Supabase URL,
  // also baked into `scope`). Records without it (or pointing elsewhere —
  // shared-origin deployments with copied ids) are IGNORED on restore: a
  // foreign draft must never resume an upload here. Optional so pre-existing
  // records type-check; they are ignored too (they expire within a day).
  backendUrl?: string
  upload?: PreviousUpload
}

// The backend this client talks to; drafts saved elsewhere never restore.
export const DRAFT_BACKEND_URL = import.meta.env.VITE_SUPABASE_URL

function isLocalDraft(draft: VideoDraft): boolean {
  return draft.backendUrl === DRAFT_BACKEND_URL
}

function openDrafts(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // v2 adds the personId index so a captain panel can sweep pending proxy
    // drafts by team member (a proxy draft is keyed by the recipient's id).
    const request = indexedDB.open('christmas-quest-video', 2)
    request.onupgradeneeded = () => {
      // v1 databases already have the drafts store — add only what's missing.
      const tx = request.transaction!
      const store = request.result.objectStoreNames.contains('drafts')
        ? tx.objectStore('drafts')
        : request.result.createObjectStore('drafts', { keyPath: 'scope' })
      if (!store.indexNames.contains('expiresAt')) store.createIndex('expiresAt', 'expiresAt')
      if (!store.indexNames.contains('personId')) store.createIndex('personId', 'personId')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(request.error)
  })
}

async function transact<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore, result: (data: T) => void) => void
): Promise<T | undefined> {
  const db = await openDrafts()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', mode)
      let data: T | undefined
      tx.oncomplete = () => resolve(data)
      tx.onabort = () => reject(tx.error)
      run(tx.objectStore('drafts'), (value) => {
        data = value
      })
    })
  } finally {
    db.close()
  }
}

export function readVideoDraft(scope: string): Promise<VideoDraft | undefined> {
  return transact<VideoDraft>('readwrite', (store, result) => {
    const request = store.get(scope)
    request.onsuccess = () => {
      const draft: VideoDraft | undefined = request.result
      if (!draft) return
      // Foreign (or pre-URL) records stay untouched — never restore, never
      // delete another deployment's data.
      if (!isLocalDraft(draft)) return
      if (draft.expiresAt > Date.now()) result(draft)
      else store.delete(scope)
    }
  })
}

// All unexpired LOCAL drafts for the given person ids (proxy recipients),
// oldest reservation first so the earliest failed upload resumes first.
// Foreign-backend records are ignored (see isLocalDraft).
export async function readVideoDraftsForPeople(personIds: string[]): Promise<VideoDraft[]> {
  const found = await transact<VideoDraft[]>('readwrite', (store, result) => {
    const index = store.index('personId')
    const drafts: VideoDraft[] = []
    let pending = personIds.length
    if (pending === 0) return result(drafts)
    for (const id of personIds) {
      const request = index.getAll(id)
      request.onsuccess = () => {
        for (const draft of request.result as VideoDraft[]) {
          if (isLocalDraft(draft) && draft.expiresAt > Date.now()) drafts.push(draft)
        }
        if (--pending === 0) result(drafts.sort((a, b) => a.expiresAt - b.expiresAt))
      }
      request.onerror = () => {
        if (--pending === 0) result(drafts.sort((a, b) => a.expiresAt - b.expiresAt))
      }
    }
  })
  return found ?? []
}

export async function saveVideoDraft(draft: VideoDraft): Promise<void> {
  await transact('readwrite', (store) => {
    const expired = store.index('expiresAt').openCursor(IDBKeyRange.upperBound(Date.now()))
    expired.onsuccess = () => {
      const cursor = expired.result
      if (cursor) {
        if (cursor.primaryKey !== draft.scope) cursor.delete()
        cursor.continue()
      }
    }
    store.put(draft)
  })
}

async function updateVideoDraft(draft: VideoDraft, remove: boolean): Promise<void> {
  await transact('readwrite', (store) => {
    const request = store.get(draft.scope)
    request.onsuccess = () => {
      const current: VideoDraft | undefined = request.result
      if (current?.id !== draft.id) return
      if (remove) store.delete(draft.scope)
      else store.put(draft)
    }
  })
}

export const deleteVideoDraft = (draft: VideoDraft) => updateVideoDraft(draft, true)

export function videoUrlStorage(draft: VideoDraft): TusStore {
  const find = async () => (draft.upload ? [draft.upload] : [])
  return {
    findAllUploads: find,
    findUploadsByFingerprint: find,
    async addUpload(_, upload) {
      draft.upload = { ...upload, urlStorageKey: draft.id }
      await updateVideoDraft(draft, false).catch(() => undefined)
      return draft.id
    },
    async removeUpload() {
      delete draft.upload
      await updateVideoDraft(draft, false).catch(() => undefined)
    },
  }
}
