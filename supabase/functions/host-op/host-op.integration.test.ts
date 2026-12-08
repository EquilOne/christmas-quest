// Integration tests for supabase/functions/host-op/index.ts routing:
// uniform pre-auth 32KiB size limit for player actions (valid vs invalid host
// code must not change it), host-only list/triage gating, and the boundary
// between the size gate and submit validation.
//
// Run: deno test -A supabase/functions/host-op/host-op.integration.test.ts
//
// Boots a mock Supabase REST/RPC server in-process and spawns the real edge
// function (`deno run supabase/functions/host-op/index.ts`, default port 8000)
// against it.
// Tiny assertion helpers (avoid node:assert so no @types/node is needed).
function ok(cond: unknown, msg?: string): asserts cond {
  if (!cond) throw new Error(msg ?? 'assertion failed')
}
function eq<T>(actual: T, expected: T, msg?: string): void {
  if (actual !== expected) {
    throw new Error(`${msg ?? 'eq failed'}: actual=${String(actual)} expected=${String(expected)}`)
  }
}
function deq(actual: unknown, expected: unknown, msg?: string): void {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`${msg ?? 'deepEqual failed'}: actual=${a} expected=${e}`)
}

const MOCK_PORT = 8917
const EDGE_PORT = 8000
const HOST_CODE = 'test-host-code-123'
const UUID = '11111111-1111-1111-1111-111111111111'
const REPORT_EXACT = 32 * 1024 // REPORT_BODY_LIMIT — boundary is inclusive
const REPORT_OVER = 32 * 1024 + 1

function json(v: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } })
}

const mock = Deno.serve({ port: MOCK_PORT, signal: AbortSignal.timeout(120_000) }, (req) => {
  const url = new URL(req.url)
  const prefer = req.headers.get('prefer') ?? ''
  if (url.pathname === '/rest/v1/rpc/consume_rate_limit') return json(true)
  if (url.pathname === '/rest/v1/rpc/record_host_failure') return json(false)
  if (url.pathname === '/rest/v1/rpc/clear_host_failures') return json(null)
  if (url.pathname === '/rest/v1/bug_reports') {
    // countNew() issues a HEAD with Prefer: count=exact; count comes from content-range.
    if (prefer.includes('count=exact')) return new Response(null, { headers: { 'content-range': '*/0' } })
    return json([])
  }
  if (url.pathname === '/rest/v1/teams') return json([])
  return json({ message: `unexpected mock path ${url.pathname}` }, 500)
})

async function waitForEdge(): Promise<void> {
  const deadline = Date.now() + 20_000
  for (;;) {
    try {
      const res = await fetch(`http://localhost:${EDGE_PORT}/`, { method: 'OPTIONS' })
      if (res.status === 200) return
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error('edge function did not start on port ' + EDGE_PORT)
    await new Promise((r) => setTimeout(r, 250))
  }
}

const proc = new Deno.Command('deno', {
  args: ['run', '-A', '--quiet', new URL(import.meta.url).pathname.replace(/[^/]+$/, 'index.ts')],
  env: {
    SUPABASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
    HOST_CODE,
    BUG_REPORTS_OPEN: 'true',
  },
  stdout: 'piped',
  stderr: 'piped',
}).spawn()

async function post(body: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await fetch(`http://localhost:${EDGE_PORT}/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  })
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers }
}

// JSON body padded with a description so the serialized size is exact.
function sizedBody(action: string, totalBytes: number, extra: Record<string, unknown> = {}): string {
  const base = JSON.stringify({ action, ...extra, description: '' })
  const pad = totalBytes - base.length
  ok(pad >= 0, `totalBytes ${totalBytes} too small for ${action}`)
  return JSON.stringify({ action, ...extra, description: 'a'.repeat(pad) })
}

Deno.test('host-op edge routing: pre-auth size limit and host-only bug report actions', async (t) => {
  await waitForEdge()

  await t.step('OPTIONS preflight → 200', async () => {
    const res = await fetch(`http://localhost:${EDGE_PORT}/`, { method: 'OPTIONS' })
    eq(res.status, 200)
  })

  await t.step('GET → 405', async () => {
    const res = await fetch(`http://localhost:${EDGE_PORT}/`)
    eq(res.status, 405)
  })

  await t.step('body without action → 400 Missing action', async () => {
    const { status, body } = await post(JSON.stringify({ hello: 1 }))
    eq(status, 400)
    eq(body.error, 'Missing action')
  })

  await t.step('submit-bug-report just over 32 KiB → 413, no host code involved', async () => {
    const { status, body } = await post(sizedBody('submit-bug-report', REPORT_OVER))
    eq(status, 413)
    ok(String(body.error).includes('32 KiB'))
  })

  await t.step('submit-bug-report exactly 32 KiB → passes size gate, reaches submit validation', async () => {
    const { status, body } = await post(sizedBody('submit-bug-report', REPORT_EXACT, { id: UUID, screen: 'tasks' }))
    // 32 KiB body ⇒ description ≫ 2000 chars ⇒ post-gate validation rejects it.
    eq(status, 400)
    ok(String(body.error).includes('1–2000 characters'))
  })

  await t.step('other player action (flag) just over 32 KiB → 413 generic (uniform limit)', async () => {
    const { status, body } = await post(sizedBody('flag', REPORT_OVER, { submissionId: UUID }))
    eq(status, 413)
    eq(body.error, 'Request is too large')
  })

  await t.step('host action with WRONG code, over 32 KiB → 401, not a size leak', async () => {
    const { status, body } = await post(sizedBody('list-bug-reports', REPORT_OVER, { status: 'new' }), {
      'x-host-code': 'wrong-wrong-wrong',
      'x-host-instance': 'inst-a',
    })
    eq(status, 401)
    eq(body.error, 'Invalid host code')
  })

  await t.step('host action without code → 401 (host-only list)', async () => {
    const { status, body } = await post(JSON.stringify({ action: 'list-bug-reports', status: 'new' }))
    eq(status, 401)
    eq(body.error, 'Invalid host code')
  })

  await t.step('list-bug-reports with VALID host code → 200 empty page', async () => {
    const { status, body } = await post(JSON.stringify({ action: 'list-bug-reports', status: 'new', pageSize: 20 }), {
      'x-host-code': HOST_CODE,
      'x-host-instance': 'inst-b',
    })
    eq(status, 200)
    deq(body, { ok: true, rows: [], newCount: 0, nextCursor: null })
  })

  await t.step('resolve-bug-report with valid code, bad id → 400 (host-only triage)', async () => {
    const { status, body } = await post(JSON.stringify({ action: 'resolve-bug-report', id: 'nope' }), {
      'x-host-code': HOST_CODE,
      'x-host-instance': 'inst-b',
    })
    eq(status, 400)
    eq(body.error, 'Invalid report reference.')
  })

  await t.step('dismiss-bug-report without code → 401 (host-only triage)', async () => {
    const { status, body } = await post(JSON.stringify({ action: 'dismiss-bug-report', id: UUID }))
    eq(status, 401)
    eq(body.error, 'Invalid host code')
  })

  await t.step('small valid submit flows through limiter + redactor + insert path', async () => {
    const { status, body } = await post(JSON.stringify({
      action: 'submit-bug-report', id: UUID, description: 'b'.repeat(50), screen: 'tasks',
    }))
    // Mock returns no rows: upsert inserts nothing, replay lookup misses → 503.
    eq(status, 503)
    ok(String(body.error).includes('Could not save your report'))
  })
})

// Stop servers after tests settle.
globalThis.addEventListener('unload', () => {
  try { mock.shutdown() } catch { /* noop */ }
  try { proc.kill() } catch { /* noop */ }
})
