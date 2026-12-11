// Unit tests for supabase/functions/host-op/bug-reports.ts
// Run: deno test -A supabase/functions/host-op/bug-reports.test.ts
//
// Outbound network is denied by this file itself (globalThis.fetch is
// replaced below, before any test runs), so a run with real GITHUB_TOKEN
// credentials in the environment cannot create real issues; tests that
// exercise delivery install their own stub via stubFetch().
// Covers: readHostBody uniform 32KiB pre-auth cap, submit validation +
// idempotency (same id+hash → same receipt / same id+diff hash → 409),
// rate-limit 429 (+ replay before 429), paused intake 403, server-side
// redaction post-length 2000 boundary, GitHub delivery failure keeping the
// row, list validation + cursor pagination, resolve/dismiss triage, and
// retry-bug-report-github outcomes.
import { bugReportAction, readHostBody, REPORT_BODY_LIMIT } from './bug-reports.ts'

// Outbound network guard, installed before any test runs. External hosts are
// denied outright; localhost stays reachable because the in-process mock used
// by host-op.integration.test.ts must keep working when both files run in one
// deno test process.
const liveFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(?::|\/|$)/.test(url))
    return await liveFetch(input, init)
  throw new Error('outbound network disabled in unit tests; stub fetch with stubFetch()')
}) as typeof fetch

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

type Op = { m: string; a: unknown[] }
interface Chain {
  table: string
  ops: Op[]
}

function arg(c: Chain, m: string): any {
  return c.ops.find((o) => o.m === m)?.a[0]
}

// Chainable thenable query builder: every method records itself and returns
// the proxy; awaiting the proxy resolves the handler result for this chain.
function fakeAdmin(handler: (c: Chain) => unknown) {
  const chains: Chain[] = []
  const admin = {
    from: (table: string) => {
      const chain: Chain = { table, ops: [] }
      chains.push(chain)
      const target = {
        then: (onF: any, onR: any) =>
          Promise.resolve()
            .then(() => handler(chain))
            .then(onF, onR),
      }
      const proxy: any = new Proxy(target, {
        get(t, prop: string) {
          if (prop === 'then') return (t as any).then.bind(t)
          return (...args: unknown[]) => {
            chain.ops.push({ m: prop, a: args })
            return proxy
          }
        },
      })
      return proxy
    },
  }
  return { admin, chains }
}

interface RecordedResponse {
  body: any
  status: number
  headers?: Record<string, string>
}

function fakeServices(
  consumeLimit: (key: string, max: number, seconds: number) => Promise<boolean> = async () => true
) {
  const responses: RecordedResponse[] = []
  const services = {
    json: (body: unknown, status = 200, headers?: Record<string, string>) => {
      const r = { body, status, headers }
      responses.push(r)
      return r
    },
    fail: (error: string, status = 400) => {
      const r = { body: { ok: false, error }, status, headers: undefined }
      responses.push(r)
      return r
    },
    isUuid: (v: unknown): v is string =>
      typeof v === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
    hostCode: 'HOSTCODE-abcd-1234',
    consumeLimit,
  }
  return { services, responses }
}

async function requestHashOf(parts: unknown[]): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(parts))
  )
  return '\\x' + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) Deno.env.delete(key)
  else Deno.env.set(key, value)
}

function stubFetch(status: number, body: unknown) {
  const original = globalThis.fetch
  const bodies: string[] = []
  let calls = 0
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    calls++
    bodies.push(String(init?.body ?? ''))
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch
  return {
    restore: () => {
      globalThis.fetch = original
    },
    calls: () => calls,
    bodies: () => bodies,
  }
}

const UUID = '11111111-1111-1111-1111-111111111111'
const HOST_CODE = 'HOSTCODE-abcd-1234'

function receiptRow(requestHash: string, githubStatus = 'pending') {
  return {
    id: UUID,
    created_at: '2026-12-24T00:00:00Z',
    github_issue_url: null,
    github_status: githubStatus,
    request_hash: requestHash,
  }
}

// Handler covering every chain bug-reports.ts issues. Knobs per test.
function submitHandler(opts: {
  teams?: { join_code: string }[]
  storedDescription?: string
  existingSequence?: unknown[]
  upsertResult?: { data: unknown; error: unknown }
  taskRef?: unknown
  teamRef?: unknown
  newCount?: number
}) {
  let lookupIndex = 0
  return (c: Chain): unknown => {
    const patch = arg(c, 'update') as any
    if (c.table === 'teams') {
      // 'id' select = FK existence check in insert(); 'join_code' = redactor page fetch.
      return arg(c, 'select') === 'id'
        ? { data: opts.teamRef ?? null, error: null }
        : { data: opts.teams ?? [], error: null }
    }
    if (c.table === 'tasks') return { data: opts.taskRef ?? null, error: null }
    if (c.table !== 'bug_reports') throw new Error('unexpected table: ' + c.table)
    if (patch) {
      if (patch.github_status === 'sending') {
        return {
          data: {
            id: UUID,
            description: opts.storedDescription ?? '',
            screen: 'tasks',
            task_id: null,
            team_id: null,
            build_id: null,
          },
          error: null,
        }
      }
      return { data: null, error: null } // 'failed' / 'created' follow-up updates
    }
    if (arg(c, 'upsert') != null) {
      return (
        opts.upsertResult ?? {
          data: {
            id: UUID,
            created_at: '2026-12-24T00:00:00Z',
            github_issue_url: null,
            github_status: 'pending',
          },
          error: null,
        }
      )
    }
    const cols = arg(c, 'select') as string
    if (cols.includes('request_hash')) {
      const seq = opts.existingSequence ?? [null]
      const value = seq[Math.min(lookupIndex, seq.length - 1)]
      lookupIndex++
      return { data: value, error: null }
    }
    if (cols === 'id') return { data: null, error: null, count: opts.newCount ?? 0 }
    throw new Error('unexpected bug_reports chain: ' + JSON.stringify(c.ops))
  }
}

function submitBody(description: string, extra: Record<string, unknown> = {}) {
  return { action: 'submit-bug-report', id: UUID, description, screen: 'tasks', ...extra }
}

async function runSubmit(
  handler: (c: Chain) => unknown,
  body: Record<string, unknown>,
  consumeLimit?: Parameters<typeof fakeServices>[0]
) {
  const { admin, chains } = fakeAdmin(handler)
  const { services, responses } = fakeServices(consumeLimit)
  const res = (await bugReportAction(
    admin as any,
    'submit-bug-report',
    body,
    services as any
  )) as any
  return { res, chains }
}

// ── readHostBody: the uniform pre-auth size limit ────────────────────────────

Deno.test('readHostBody: parses valid JSON under the limit and reports exact bytes', async () => {
  const raw = JSON.stringify({ action: 'flag', submissionId: UUID })
  const req = new Request('http://edge/host-op', { method: 'POST', body: raw })
  const parsed = await readHostBody(req, REPORT_BODY_LIMIT)
  ok(parsed)
  deq(parsed.body, { action: 'flag', submissionId: UUID })
  eq(parsed.bytes, raw.length)
})

Deno.test('readHostBody: accepts exactly REPORT_BODY_LIMIT (32 KiB) bytes', async () => {
  const req = new Request('http://edge/host-op', {
    method: 'POST',
    body: 'x'.repeat(REPORT_BODY_LIMIT),
  })
  const parsed = await readHostBody(req, REPORT_BODY_LIMIT)
  ok(parsed)
  eq(parsed.bytes, REPORT_BODY_LIMIT) // boundary is inclusive
  eq(parsed.body, null) // not valid JSON, but NOT rejected for size
})

Deno.test('readHostBody: rejects 32 KiB + 1 byte regardless of host-code validity', async () => {
  const req = new Request('http://edge/host-op', {
    method: 'POST',
    body: 'x'.repeat(REPORT_BODY_LIMIT + 1),
  })
  const parsed = await readHostBody(req, REPORT_BODY_LIMIT)
  eq(parsed, null)
})

Deno.test(
  'readHostBody: enforces an arbitrary (host) limit larger than the report cap',
  async () => {
    const req = new Request('http://edge/host-op', {
      method: 'POST',
      body: 'x'.repeat(REPORT_BODY_LIMIT + 1),
    })
    // Host-authenticated requests use HOST_BODY_LIMIT (1 MiB): 32 KiB + 1 passes.
    const parsed = await readHostBody(req, 1024 * 1024)
    ok(parsed)
    eq(parsed.bytes, REPORT_BODY_LIMIT + 1)
  }
)

// ── submit ───────────────────────────────────────────────────────────────────

Deno.test('submit happy path: redacts codes, inserts once, returns receipt', async () => {
  setEnv('BUG_REPORTS_OPEN', 'true')
  setEnv('GITHUB_TOKEN', 't')
  setEnv('GITHUB_REPO', 'org/repo')
  const description = `host code: ${HOST_CODE} and team ABCD broke`
  const hash = await requestHashOf([description, 'tasks', null, null, null, null])
  const gh = stubFetch(201, { number: 42 })
  try {
    const { res, chains } = await runSubmit(
      submitHandler({
        teams: [{ join_code: 'abcd' }],
        storedDescription: description,
        existingSequence: [null, receiptRow(hash)],
      }),
      submitBody(description)
    )
    eq(res.status, 200)
    eq(res.body.ok, true)
    eq(res.body.id, UUID)
    eq(res.body.createdAt, '2026-12-24T00:00:00Z')
    eq(res.body.githubIssueUrl, null)
    eq(res.body.githubFailed, false)
    const upsert = chains.map((c) => arg(c, 'upsert')).find(Boolean) as any
    eq(upsert.id, UUID)
    eq(upsert.description, 'host code: [redacted] and team [redacted] broke')
    eq(upsert.screen, 'tasks')
    ok(
      chains.some((c) => c.table === 'bug_reports' && arg(c, 'update')?.github_status === 'created')
    )
    eq(gh.calls(), 1)
    const issueBody = gh.bodies()[0]
    eq(issueBody.includes(UUID), false) // published reference is opaque, never the report id
    ok(issueBody.includes('- Reference: `bug-'))
    ok(issueBody.includes('- Screen: `tasks`'))
  } finally {
    gh.restore()
  }
})

Deno.test(
  'submit idempotency: same id + same payload replays the same receipt without reinserting',
  async () => {
    setEnv('BUG_REPORTS_OPEN', 'true')
    const description = 'scoreboard froze after submit'
    const hash = await requestHashOf([description, 'tasks', null, null, null, null])
    const row = receiptRow(hash)
    // Delivery is stubbed so the fresh insert never reaches GitHub, even when
    // this file runs solo with real credentials in the environment.
    const gh = stubFetch(201, { number: 3 })
    try {
      // First attempt: fresh insert.
      const first = await runSubmit(
        submitHandler({
          storedDescription: description,
          existingSequence: [null, row],
        }),
        submitBody(description)
      )
      eq(first.res.status, 200)
      eq(first.chains.filter((c) => arg(c, 'upsert') != null).length, 1)
      eq(gh.calls(), 1)

      // Retry with identical payload: replayed receipt, no upsert, no delivery.
      const second = await runSubmit(
        submitHandler({ existingSequence: [row] }),
        submitBody(description)
      )
      eq(second.res.status, 200)
      deq(second.res.body, first.res.body)
      eq(second.chains.filter((c) => arg(c, 'upsert') != null).length, 0)
      eq(second.chains.filter((c) => arg(c, 'update') != null).length, 0)
      eq(gh.calls(), 1)
    } finally {
      gh.restore()
    }
  }
)

Deno.test(
  'submit idempotency: same id + different payload → 409 (after switch + limiter)',
  async () => {
    setEnv('BUG_REPORTS_OPEN', 'true')
    const storedHash = await requestHashOf([
      'original description',
      'tasks',
      null,
      null,
      null,
      null,
    ])
    const { res } = await runSubmit(
      // ignoreDuplicates: the existing row is not overwritten, so the upsert
      // yields no data and the mismatch is confirmed on the re-lookup.
      submitHandler({
        existingSequence: [receiptRow(storedHash)],
        upsertResult: { data: null, error: null },
      }),
      submitBody('tampered description')
    )
    eq(res.status, 409)
    ok(String(res.body.error).includes('different report'))
  }
)

Deno.test(
  'submit idempotency: a changed payload gets the fresh 403 while intake is paused (no existence leak)',
  async () => {
    setEnv('BUG_REPORTS_OPEN', 'false')
    const storedHash = await requestHashOf([
      'original description',
      'tasks',
      null,
      null,
      null,
      null,
    ])
    const { res } = await runSubmit(
      submitHandler({ existingSequence: [receiptRow(storedHash)] }),
      submitBody('tampered description')
    )
    eq(res.status, 403)
    ok(String(res.body.error).includes('paused'))
    setEnv('BUG_REPORTS_OPEN', undefined)
  }
)

Deno.test(
  'submit idempotency: a changed payload shares the fresh 429 when the limiter is exhausted',
  async () => {
    setEnv('BUG_REPORTS_OPEN', 'true')
    const storedHash = await requestHashOf([
      'original description',
      'tasks',
      null,
      null,
      null,
      null,
    ])
    const { res } = await runSubmit(
      submitHandler({ existingSequence: [receiptRow(storedHash)] }),
      submitBody('tampered description'),
      async () => false
    )
    eq(res.status, 429)
    ok(String(res.body.error).includes('Too many reports'))
    eq(typeof res.body.retryAfter, 'number')
  }
)

Deno.test('submit rate limit: exhausted limiter → 429 with Retry-After', async () => {
  setEnv('BUG_REPORTS_OPEN', 'true')
  const { res } = await runSubmit(
    submitHandler({ existingSequence: [null, null] }),
    submitBody('map markers vanish'),
    async () => false
  )
  eq(res.status, 429)
  ok(String(res.body.error).includes('Too many reports'))
  eq(typeof res.body.retryAfter, 'number')
  ok((res.body.retryAfter as number) > 0)
  eq(res.headers?.['Retry-After'], String(res.body.retryAfter))
})

Deno.test('submit rate limit: a matching replay is served before the 429', async () => {
  setEnv('BUG_REPORTS_OPEN', 'true')
  const description = 'map markers vanish'
  const hash = await requestHashOf([description, 'tasks', null, null, null, null])
  const { res, chains } = await runSubmit(
    submitHandler({ existingSequence: [receiptRow(hash)] }),
    submitBody(description),
    async () => false
  )
  eq(res.status, 200)
  eq(res.body.id, UUID)
  eq(chains.filter((c) => arg(c, 'upsert') != null).length, 0)
})

Deno.test('submit paused: BUG_REPORTS_OPEN != "true" → 403', async () => {
  setEnv('BUG_REPORTS_OPEN', 'false')
  const { res } = await runSubmit(
    submitHandler({ existingSequence: [null] }),
    submitBody('paused check')
  )
  eq(res.status, 403)
  ok(String(res.body.error).includes('paused'))
  setEnv('BUG_REPORTS_OPEN', undefined)
})

Deno.test(
  'submit rejects malformed context: bad uuid, unknown screen, control chars, extra fields',
  async () => {
    const { res: r1 } = await runSubmit(submitHandler({}), submitBody('hi', { id: 'not-a-uuid' }))
    eq(r1.status, 400)
    const { res: r2 } = await runSubmit(submitHandler({}), submitBody('hi', { screen: 'narnia' }))
    eq(r2.status, 400)
    const { res: r3 } = await runSubmit(submitHandler({}), submitBody('bad\u0000char'))
    eq(r3.status, 400)
    ok(String(r3.body.error).includes('Describe the problem'))
    const { res: r4 } = await runSubmit(submitHandler({}), { ...submitBody('hi'), sneaky: 'x' })
    eq(r4.status, 400)
    ok(String(r4.body.error).includes('Unexpected report field'))
  }
)

Deno.test('submit length boundary: exactly 2000 codepoints accepted, 2001 rejected', async () => {
  setEnv('BUG_REPORTS_OPEN', 'true')
  setEnv('GITHUB_TOKEN', 't')
  setEnv('GITHUB_REPO', 'org/repo')
  const emoji2000 = '🎯'.repeat(2000) // 2000 codepoints, 4000 UTF-16 units
  const hash = await requestHashOf([emoji2000, 'tasks', null, null, null, null])
  const gh = stubFetch(201, { number: 7 })
  try {
    const { res, chains } = await runSubmit(
      submitHandler({
        storedDescription: emoji2000,
        existingSequence: [null, receiptRow(hash)],
      }),
      submitBody(emoji2000)
    )
    eq(res.status, 200)
    const upsert = chains.map((c) => arg(c, 'upsert')).find(Boolean) as any
    eq(Array.from(upsert.description as string).length, 2000)
  } finally {
    gh.restore()
  }
  const { res: tooLong } = await runSubmit(submitHandler({}), submitBody('🎯'.repeat(2001)))
  eq(tooLong.status, 400)
  ok(String(tooLong.body.error).includes('1–2000 characters'))
})

Deno.test(
  'submit redaction covers team codes embedded in identifiers (adjacent to _ and digits)',
  async () => {
    setEnv('BUG_REPORTS_OPEN', 'true')
    setEnv('GITHUB_TOKEN', 't')
    setEnv('GITHUB_REPO', 'org/repo')
    const description = 'logs show SNOW_42 then 42JING plus plain SNOW and snowy'
    const hash = await requestHashOf([description, 'tasks', null, null, null, null])
    const gh = stubFetch(201, { number: 5 })
    try {
      const { res, chains } = await runSubmit(
        submitHandler({
          teams: [{ join_code: 'SNOW' }, { join_code: 'JING' }],
          storedDescription: description,
          existingSequence: [null, receiptRow(hash)],
        }),
        submitBody(description)
      )
      eq(res.status, 200)
      const upsert = chains.map((c) => arg(c, 'upsert')).find(Boolean) as any
      eq(
        upsert.description,
        'logs show [redacted]_42 then 42[redacted] plus plain [redacted] and snowy'
      )
    } finally {
      gh.restore()
    }
  }
)

Deno.test(
  'submit redaction post-length: redaction growth past 2000 → 400, no silent truncation',
  async () => {
    setEnv('BUG_REPORTS_OPEN', 'true')
    // 1990 'x' + ' abcd' = 1995 chars pre-redaction (passes raw cap);
    // 'abcd' → '[redacted]' grows it to 2001 → must be rejected, not truncated.
    const grows = 'x'.repeat(1990) + ' abcd'
    const { res, chains } = await runSubmit(
      submitHandler({ teams: [{ join_code: 'abcd' }], existingSequence: [null] }),
      submitBody(grows)
    )
    eq(res.status, 400)
    ok(String(res.body.error).includes('exceeds 2000 characters after codes are redacted'))
    eq(chains.filter((c) => arg(c, 'upsert') != null).length, 0)
  }
)

Deno.test('submit redaction post-length: exactly 2000 after redaction still inserts', async () => {
  setEnv('BUG_REPORTS_OPEN', 'true')
  setEnv('GITHUB_TOKEN', 't')
  setEnv('GITHUB_REPO', 'org/repo')
  // 1989 'x' + ' abcd' = 1994 pre-redaction → 2000 after 'abcd' → '[redacted]'.
  const fits = 'x'.repeat(1989) + ' abcd'
  const hash = await requestHashOf([fits, 'tasks', null, null, null, null])
  const gh = stubFetch(201, { number: 9 })
  try {
    const { res, chains } = await runSubmit(
      submitHandler({
        teams: [{ join_code: 'abcd' }],
        storedDescription: fits,
        existingSequence: [null, receiptRow(hash)],
      }),
      submitBody(fits)
    )
    eq(res.status, 200)
    const upsert = chains.map((c) => arg(c, 'upsert')).find(Boolean) as any
    eq(Array.from(upsert.description as string).length, 2000)
    ok(String(upsert.description).includes('[redacted]'))
  } finally {
    gh.restore()
  }
})

Deno.test(
  'submit context refs: taskId only honored for task_detail, unknown refs stored as null',
  async () => {
    setEnv('BUG_REPORTS_OPEN', 'true')
    setEnv('GITHUB_TOKEN', 't')
    setEnv('GITHUB_REPO', 'org/repo')
    const TASK_ID = '22222222-2222-2222-2222-222222222222'
    const TEAM_ID = '33333333-3333-3333-3333-333333333333'
    const description = 'task detail crash'
    const hash = await requestHashOf([description, 'task_detail', TASK_ID, TEAM_ID, null, null])
    const gh = stubFetch(201, { number: 11 })
    try {
      const { res, chains } = await runSubmit(
        submitHandler({
          taskRef: { id: TASK_ID },
          teamRef: { id: TEAM_ID },
          storedDescription: description,
          existingSequence: [null, receiptRow(hash)],
        }),
        submitBody(description, { screen: 'task_detail', taskId: TASK_ID, teamId: TEAM_ID })
      )
      eq(res.status, 200)
      const upsert = chains.map((c) => arg(c, 'upsert')).find(Boolean) as any
      eq(upsert.task_id, TASK_ID)
      eq(upsert.team_id, TEAM_ID)
      const issueBody = gh.bodies()[0]
      eq(issueBody.includes(TASK_ID), false) // replay-hash inputs stay unpublished
      eq(issueBody.includes(TEAM_ID), false)
    } finally {
      gh.restore()
    }
    // Same taskId on a non-task_detail screen is rejected.
    const { res: rejected } = await runSubmit(
      submitHandler({}),
      submitBody('x', { taskId: TASK_ID })
    )
    eq(rejected.status, 400)
  }
)

// ── GitHub delivery failure keeps the row ────────────────────────────────────

Deno.test('submit GitHub failure: row is kept, marked failed, receipt still returned', async () => {
  setEnv('BUG_REPORTS_OPEN', 'true')
  setEnv('GITHUB_TOKEN', 't')
  setEnv('GITHUB_REPO', 'org/repo')
  const description = 'github will be down'
  const hash = await requestHashOf([description, 'tasks', null, null, null, null])
  const gh = stubFetch(500, { message: 'boom' })
  try {
    const { res, chains } = await runSubmit(
      submitHandler({
        storedDescription: description,
        existingSequence: [null, receiptRow(hash, 'failed')],
      }),
      submitBody(description)
    )
    eq(res.status, 200) // report is still saved and receipted
    eq(res.body.githubFailed, true)
    eq(chains.filter((c) => arg(c, 'upsert') != null).length, 1) // row persisted
    ok(
      chains.some((c) => c.table === 'bug_reports' && arg(c, 'update')?.github_status === 'failed')
    )
    eq(gh.calls(), 1)
  } finally {
    gh.restore()
  }
})

Deno.test('submit GitHub invalid issue number (0): treated as failure, row kept', async () => {
  setEnv('BUG_REPORTS_OPEN', 'true')
  setEnv('GITHUB_TOKEN', 't')
  setEnv('GITHUB_REPO', 'org/repo')
  const description = 'bad issue number'
  const hash = await requestHashOf([description, 'tasks', null, null, null, null])
  const gh = stubFetch(201, { number: 0 }) // violates the created-requires-issue CHECK
  try {
    const { res, chains } = await runSubmit(
      submitHandler({
        storedDescription: description,
        existingSequence: [null, receiptRow(hash, 'failed')],
      }),
      submitBody(description)
    )
    eq(res.status, 200)
    eq(res.body.githubFailed, true)
    ok(
      chains.some((c) => c.table === 'bug_reports' && arg(c, 'update')?.github_status === 'failed')
    )
    ok(
      !chains.some(
        (c) => c.table === 'bug_reports' && arg(c, 'update')?.github_status === 'created'
      )
    )
  } finally {
    gh.restore()
  }
})

// ── list ─────────────────────────────────────────────────────────────────────

function listHandler(opts: { rows?: unknown[]; newCount?: number }) {
  return (c: Chain): unknown => {
    const cols = arg(c, 'select') as string
    if (c.table === 'bug_reports' && cols === 'id') {
      return { data: null, error: null, count: opts.newCount ?? 0 }
    }
    if (c.table === 'bug_reports' && typeof cols === 'string' && cols.includes('reporter_name')) {
      return { data: opts.rows ?? [], error: null }
    }
    throw new Error('unexpected list chain: ' + JSON.stringify(c.ops))
  }
}

function listRow(i: number) {
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    created_at: `2026-12-24T00:00:${String(i).padStart(2, '0')}Z`,
    status: 'new',
    triaged_at: null,
    description: `d${i}`,
    screen: 'map',
    task_id: null,
    team_id: null,
    build_id: null,
    reporter_name: null,
    github_status: 'pending',
    github_issue_number: null,
    github_issue_url: null,
  }
}

async function runList(handler: (c: Chain) => unknown, body: Record<string, unknown>) {
  const { admin, chains } = fakeAdmin(handler)
  const { services, responses } = fakeServices()
  const res = (await bugReportAction(
    admin as any,
    'list-bug-reports',
    body,
    services as any
  )) as any
  return { res, chains }
}

Deno.test('list: validates status, pageSize, and cursor; pages with nextCursor', async () => {
  const { res: badStatus } = await runList(listHandler({}), { status: 'zebra' })
  eq(badStatus.status, 400)
  ok(String(badStatus.body.error).includes('Invalid report status'))

  const { res: badPage } = await runList(listHandler({}), { pageSize: 0 })
  eq(badPage.status, 400)
  const { res: bigPage } = await runList(listHandler({}), { pageSize: 51 })
  eq(bigPage.status, 400)
  ok(String(bigPage.body.error).includes('1–50'))

  const { res: badCursor } = await runList(listHandler({}), {
    cursor: { createdAt: 'nope', id: UUID },
  })
  eq(badCursor.status, 400)
  ok(String(badCursor.body.error).includes('Invalid report cursor'))

  const { res: resOk } = await runList(listHandler({ newCount: 4 }), { status: 'new' })
  eq(resOk.status, 200)
  deq(resOk.body, { ok: true, rows: [], newCount: 4, nextCursor: null })

  // 21 rows for pageSize 20 → 20 returned, cursor from the 20th row.
  const rows = Array.from({ length: 21 }, (_, i) => listRow(i))
  const { res: paged } = await runList(listHandler({ rows, newCount: 21 }), { pageSize: 20 })
  eq(paged.status, 200)
  eq(paged.body.rows.length, 20)
  deq(paged.body.nextCursor, { createdAt: rows[19].created_at, id: rows[19].id })
  // Cursor filter applied to the query chain.
  const { res: cur } = await runList(listHandler({ rows: [] }), {
    status: 'new',
    pageSize: 20,
    cursor: { createdAt: rows[19].created_at, id: rows[19].id },
  })
  eq(cur.status, 200)
})

// ── resolve / dismiss ────────────────────────────────────────────────────────

function triageHandler(opts: { updated?: unknown; lookup?: unknown; newCount?: number }) {
  return (c: Chain): unknown => {
    const cols = arg(c, 'select') as string
    if (c.table === 'bug_reports' && cols === 'id') {
      return { data: null, error: null, count: opts.newCount ?? 0 }
    }
    if (c.table === 'bug_reports' && cols.includes('triaged_at')) {
      return {
        data: arg(c, 'update') ? (opts.updated ?? null) : (opts.lookup ?? null),
        error: null,
      }
    }
    throw new Error('unexpected triage chain: ' + JSON.stringify(c.ops))
  }
}

async function runTriage(
  action: 'resolve-bug-report' | 'dismiss-bug-report',
  handler: (c: Chain) => unknown,
  body: Record<string, unknown>
) {
  const { admin, chains } = fakeAdmin(handler)
  const { services, responses } = fakeServices()
  const res = (await bugReportAction(admin as any, action, body, services as any)) as any
  return { res, chains }
}

Deno.test('resolve: success returns newCount; wrong-status → 409; unknown id → 404', async () => {
  const { res: resOk2 } = await runTriage(
    'resolve-bug-report',
    triageHandler({
      updated: { id: UUID, status: 'resolved', triaged_at: '2026-12-24T01:00:00Z' },
      newCount: 3,
    }),
    { id: UUID }
  )
  eq(resOk2.status, 200)
  eq(resOk2.body.ok, true)
  eq(resOk2.body.status, 'resolved')
  eq(resOk2.body.newCount, 3)

  const { res: conflict } = await runTriage(
    'resolve-bug-report',
    triageHandler({
      updated: null,
      lookup: { id: UUID, status: 'dismissed', triaged_at: '2026-12-24T01:00:00Z' },
    }),
    { id: UUID }
  )
  eq(conflict.status, 409)
  ok(String(conflict.body.error).includes('already dismissed'))

  const { res: missing } = await runTriage('resolve-bug-report', triageHandler({}), { id: UUID })
  eq(missing.status, 404)

  const { res: badId } = await runTriage('resolve-bug-report', triageHandler({}), { id: 'nope' })
  eq(badId.status, 400)
})

Deno.test('dismiss: success returns newCount', async () => {
  const { res } = await runTriage(
    'dismiss-bug-report',
    triageHandler({
      updated: { id: UUID, status: 'dismissed', triaged_at: '2026-12-24T01:00:00Z' },
      newCount: 1,
    }),
    { id: UUID }
  )
  eq(res.status, 200)
  eq(res.body.status, 'dismissed')
  eq(res.body.newCount, 1)
})

// ── retry-bug-report-github ──────────────────────────────────────────────────

function deliveryHandler(opts: { deliveryRow?: unknown; finalStatus?: string; lookup?: unknown }) {
  return (c: Chain): unknown => {
    const cols = arg(c, 'select') as string
    const patch = arg(c, 'update') as any
    if (c.table === 'bug_reports' && patch?.github_status === 'sending') {
      return { data: opts.deliveryRow ?? null, error: null }
    }
    if (c.table === 'bug_reports' && patch) return { data: null, error: null }
    if (c.table === 'bug_reports' && cols.includes('github_issue_number')) {
      return { data: opts.lookup ?? null, error: null }
    }
    throw new Error('unexpected delivery chain: ' + JSON.stringify(c.ops))
  }
}

Deno.test('retry-bug-report-github: created → 200 with issue URL', async () => {
  setEnv('GITHUB_TOKEN', 't')
  setEnv('GITHUB_REPO', 'org/repo')
  const gh = stubFetch(201, { number: 7 })
  try {
    const { admin } = fakeAdmin(
      deliveryHandler({
        deliveryRow: {
          id: UUID,
          description: 'd',
          screen: 'map',
          task_id: null,
          team_id: null,
          build_id: null,
        },
        lookup: {
          github_status: 'created',
          github_issue_url: 'https://github.com/org/repo/issues/7',
          github_issue_number: 7,
        },
      })
    )
    const { services, responses } = fakeServices()
    const res = (await bugReportAction(
      admin as any,
      'retry-bug-report-github',
      { id: UUID },
      services as any
    )) as any
    eq(res.status, 200)
    eq(res.body.github_status, 'created')
    eq(res.body.github_issue_number, 7)
  } finally {
    gh.restore()
  }
})

Deno.test(
  'retry-bug-report-github: GitHub failure → 502; stuck sending → 409; missing → 404; bad id → 400',
  async () => {
    setEnv('GITHUB_TOKEN', 't')
    setEnv('GITHUB_REPO', 'org/repo')
    const gh = stubFetch(500, { message: 'boom' })
    try {
      const { admin } = fakeAdmin(
        deliveryHandler({
          deliveryRow: {
            id: UUID,
            description: 'd',
            screen: 'map',
            task_id: null,
            team_id: null,
            build_id: null,
          },
          lookup: { github_status: 'failed', github_issue_url: null, github_issue_number: null },
        })
      )
      const { services, responses } = fakeServices()
      const res = (await bugReportAction(
        admin as any,
        'retry-bug-report-github',
        { id: UUID },
        services as any
      )) as any
      eq(res.status, 502)
      ok(String(res.body.error).includes("Couldn't create the GitHub issue"))
    } finally {
      gh.restore()
    }

    const { admin: a2 } = fakeAdmin(
      deliveryHandler({ deliveryRow: null, lookup: { github_status: 'sending' } })
    )
    const { services: s2 } = fakeServices()
    const stuck = (await bugReportAction(
      a2 as any,
      'retry-bug-report-github',
      { id: UUID },
      s2 as any
    )) as any
    eq(stuck.status, 409)
    ok(String(stuck.body.error).includes('unconfirmed'))

    const { admin: a3 } = fakeAdmin(deliveryHandler({}))
    const { services: s3 } = fakeServices()
    const missing = (await bugReportAction(
      a3 as any,
      'retry-bug-report-github',
      { id: UUID },
      s3 as any
    )) as any
    eq(missing.status, 404)

    const { admin: a4 } = fakeAdmin(deliveryHandler({}))
    const { services: s4 } = fakeServices()
    const bad = (await bugReportAction(
      a4 as any,
      'retry-bug-report-github',
      { id: 'zzz' },
      s4 as any
    )) as any
    eq(bad.status, 400)
  }
)
