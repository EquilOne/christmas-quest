import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultOptions, type HttpResponse } from 'tus-js-client'
import { submitEvidence } from '../src/lib/media'
import type { Supabase } from '../src/lib/supabase'

function response(status: number, headers: Record<string, string>): HttpResponse {
  return {
    getStatus: () => status,
    getHeader: (name) => headers[name],
    getBody: () => '',
    getUnderlyingObject: () => null,
  }
}

test(
  'canceling tus releases the upload queue and retry reports absolute resumed bytes',
  {
    timeout: 3000,
  },
  async (t) => {
    const steps: string[] = []
    const initialPatch = Promise.withResolvers<void>()
    let lateProgress = () => {}
    let aborted = false
    let beforeSend: AbortController | undefined
    t.mock.method(defaultOptions.httpStack, 'createRequest', (method: string, url: string) => {
      const cancel = beforeSend
      if (cancel) queueMicrotask(() => cancel.abort())
      const headers = new Map<string, string>()
      const pending = Promise.withResolvers<HttpResponse>()
      let progress = (_: number) => {}
      let patchPending = false
      return {
        getMethod: () => method,
        getURL: () => url,
        setHeader: (name: string, value: string) => headers.set(name, value),
        getHeader: (name: string) => headers.get(name),
        setProgressHandler: (handler: typeof progress) => (progress = handler),
        getUnderlyingObject: () => null,
        send: async () => {
          steps.push(method)
          if (method === 'POST') return response(201, { Location: '/upload/partial' })
          if (method === 'HEAD') {
            return response(200, { 'Upload-Offset': '5', 'Upload-Length': '12' })
          }
          if (headers.get('Upload-Offset') === '0') {
            patchPending = true
            progress(5)
            lateProgress = () => progress(9)
            initialPatch.resolve()
            return pending.promise
          }
          assert.equal(headers.get('Upload-Offset'), '5')
          progress(3)
          return response(204, { 'Upload-Offset': '12' })
        },
        abort: async () => {
          aborted = true
          if (patchPending) pending.reject(new Error('request aborted'))
        },
      }
    })
    const sb = {
      from: () => {
        const query = {
          select: () => query,
          eq: () => query,
          abortSignal: () => query,
          maybeSingle: async () => ({ data: null }),
        }
        return query
      },
      rpc: (_op: string, params: Record<string, unknown>) => {
        assert.equal(params.p_person, 'player')
        assert.equal(params.p_task, 'task')
        steps.push(`prepare:${params.p_id}`)
        const result = Promise.resolve({ data: 'ok' })
        return Object.assign(result, { abortSignal: () => result })
      },
      storage: {
        from: () => ({
          upload: async () => {
            steps.push('photo')
            return {}
          },
        }),
      },
    } as unknown as Supabase
    const video = {
      personId: 'player',
      taskId: 'task',
      kind: 'video',
      file: Buffer.alloc(12) as unknown as Blob,
    } as const
    const controller = new AbortController()
    const firstProgress: number[][] = []
    const first = assert.rejects(
      submitEvidence(sb, video, {
        signal: controller.signal,
        onProgress: (...bytes) => firstProgress.push(bytes),
      }),
      { name: 'AbortError' }
    )
    await initialPatch.promise
    const queuedController = new AbortController()
    const skipped = assert.rejects(
      submitEvidence(
        sb,
        { ...video, kind: 'image', file: new Blob(['skipped']) },
        {
          signal: queuedController.signal,
          onTransferStart: () => assert.fail('canceled submission reached transfer'),
        }
      ),
      { name: 'AbortError' }
    )
    queuedController.abort()
    await skipped
    const queued = submitEvidence(sb, { ...video, kind: 'image', file: new Blob(['photo']) })
    assert.deepEqual(firstProgress, [
      [0, 12],
      [5, 12],
    ])
    assert.deepEqual(steps.slice(1), ['POST', 'PATCH'])
    controller.abort()
    lateProgress()
    await Promise.all([first, queued])
    assert.ok(aborted)
    assert.deepEqual(firstProgress, [
      [0, 12],
      [5, 12],
    ])
    assert.equal(steps[4], 'photo')

    const resumedProgress: number[][] = []
    await submitEvidence(sb, video, { onProgress: (...bytes) => resumedProgress.push(bytes) })
    assert.deepEqual(steps.slice(5), [steps[0], 'HEAD', 'PATCH'])
    assert.deepEqual(resumedProgress, [
      [5, 12],
      [8, 12],
      [12, 12],
    ])

    beforeSend = new AbortController()
    const requestsBeforeCancel = steps.length
    await assert.rejects(
      submitEvidence(
        sb,
        { ...video, file: Buffer.alloc(12) as unknown as Blob },
        {
          signal: beforeSend.signal,
        }
      ),
      { name: 'AbortError' }
    )
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(steps.length, requestsBeforeCancel + 1, 'only prepare, no tus request sent')
  }
)
