import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export const REPORT_BODY_LIMIT = 32 * 1024
export const HOST_BODY_LIMIT = 1024 * 1024
const SCREENS = ['join', 'team_load', 'tasks', 'task_detail', 'feed', 'map', 'scoreboard', 'team']
const STATUSES = ['new', 'resolved', 'dismissed']
const SUBMIT_KEYS = new Set([
  'action',
  'id',
  'description',
  'screen',
  'taskId',
  'teamId',
  'reporterName',
  'buildId',
])
const BUILD_ID = /^[A-Za-z0-9._-]{1,64}$/
const CURSOR_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/
const RECEIPT_COLUMNS = 'id, created_at, github_issue_url, github_status'
const DELIVERY_COLUMNS = 'id, description, screen'
const LIST_COLUMNS = `id, description, screen, task_id, team_id, build_id, created_at, status, triaged_at, reporter_name, github_status, github_issue_number, github_issue_url`

// Opaque, one-way reference published WITH the GitHub issue. Unlike the
// report id (the replay/addressing key) it cannot drive the receipt endpoint,
// and unlike request_hash it is never an input to idempotency.
async function publicRef(id: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('bug-ref:' + id))
  return (
    'bug-' +
    Array.from(new Uint8Array(digest).slice(0, 6), (b) => b.toString(16).padStart(2, '0')).join('')
  )
}

type Action =
  | 'submit-bug-report'
  | 'list-bug-reports'
  | 'resolve-bug-report'
  | 'dismiss-bug-report'
  | 'retry-bug-report-github'

interface Services {
  json: (body: unknown, status?: number, headers?: Record<string, string>) => Response
  fail: (error: string, status?: number) => Response
  isUuid: (v: unknown) => v is string
  hostCode: string
  consumeLimit: (key: string, max: number, seconds: number) => Promise<boolean>
}

interface Receipt {
  id: string
  created_at: string
  github_issue_url: string | null
  github_status: string
}

interface Delivery {
  id: string
  description: string
  screen: string
}

export async function readHostBody(
  req: Request,
  limit: number
): Promise<{ body: unknown; bytes: number } | null> {
  if (Number(req.headers.get('content-length')) > limit) return null
  const reader = req.body?.getReader()
  if (!reader) return { body: null, bytes: 0 }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) {
        void reader.cancel().catch(() => {})
        return null
      }
      text += decoder.decode(value, { stream: true })
    }
    return { body: JSON.parse(text + decoder.decode()), bytes }
  } catch {
    void reader.cancel().catch(() => {})
    return { body: null, bytes }
  } finally {
    reader.releaseLock()
  }
}

function normalizedText(value: unknown, max: number): string | null {
  // deno-lint-ignore no-control-regex
  if (typeof value !== 'string' || /[\u0000\uD800-\uDFFF]/u.test(value)) return null
  const text = value.replace(/\r\n?/g, '\n').trim()
  return text && Array.from(text).length <= max ? text : null
}

async function requestHash(payload: object): Promise<string> {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(payload))
  )
  return '\\x' + Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}

function truncate(text: string, max: number): string {
  return Array.from(text).slice(0, max).join('')
}

async function codeRedactor(
  admin: SupabaseClient,
  hostCode: string
): Promise<(text: string) => string> {
  const codes = new Set<string>()
  for (let offset = 0; ; offset += 500) {
    const { data } = await admin
      .from('teams')
      .select('join_code')
      .order('id')
      .range(offset, offset + 499)
      .throwOnError()
    for (const row of data ?? []) codes.add(row.join_code.toLowerCase())
    if (!data || data.length < 500) break
  }
  const hostPattern = hostCode && new RegExp(hostCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
  return (input) => {
    const text = hostPattern ? input.replace(hostPattern, '[redacted]') : input
    return text
      .replace(
        /(\b(?:join|team|host)[ \t_-]*code\b[ \t]*[:=][ \t]*)["'`]?[^"'`\s,;]+["'`]?/gi,
        '$1[redacted]'
      )
      .replace(/[A-Za-z]+/g, (run) =>
        run.length === 4 && codes.has(run.toLowerCase()) ? '[redacted]' : run
      )
  }
}

async function existingRef(
  admin: SupabaseClient,
  table: 'tasks' | 'teams',
  id: string | null
): Promise<string | null> {
  if (!id) return null
  const { data } = await admin.from(table).select('id').eq('id', id).maybeSingle().throwOnError()
  return data?.id ?? null
}

async function createIssue(
  report: Delivery,
  redact: (text: string) => string
): Promise<{ number: number; url: string }> {
  const token = Deno.env.get('GITHUB_TOKEN')
  const repo = Deno.env.get('GITHUB_REPO')?.trim()
  if (
    !token ||
    !repo ||
    !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repo) ||
    /\/\.{1,2}$/.test(repo)
  ) {
    throw new Error('GitHub issue reporting is not configured')
  }
  const description = redact(report.description)
  const title = truncate(description.replace(/\s+/g, ' ').replaceAll('@', '＠'), 80)
  // Published fields stay minimal: the description (redacted) plus the screen
  // and the opaque reference. Task/team/build ids are replay-hash inputs and
  // never appear on the public issue; reporter_name never leaves the queue.
  const body = [
    '### Reported problem',
    '',
    ...description.split('\n').map((line) => `    ${line}`),
    '',
    `- Screen: \`${report.screen}\``,
    `- Reference: \`${await publicRef(report.id)}\``,
  ].join('\n')
  const response = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({ title, body, labels: ['bug', 'test-report'] }),
  })
  if (response.status !== 201) {
    void response.body?.cancel().catch(() => {})
    throw new Error(`GitHub returned ${response.status}`)
  }
  const { number } = await response.json()
  if (!Number.isSafeInteger(number) || number <= 0 || number > 2147483647)
    throw new Error('Invalid issue number')
  return { number, url: `https://github.com/${repo}/issues/${number}` }
}

async function deliverIssue(
  admin: SupabaseClient,
  id: string,
  allowed: string[],
  redact: () => Promise<(text: string) => string>
): Promise<void> {
  const { data: report } = await admin
    .from('bug_reports')
    .update({ github_status: 'sending' })
    .eq('id', id)
    .in('github_status', allowed)
    .select(DELIVERY_COLUMNS)
    .maybeSingle()
    .throwOnError()
  if (!report) return
  let issue: Awaited<ReturnType<typeof createIssue>>
  try {
    issue = await createIssue(report, await redact())
  } catch {
    await admin.from('bug_reports').update({ github_status: 'failed' }).eq('id', id).throwOnError()
    return
  }
  await admin
    .from('bug_reports')
    .update({
      github_status: 'created',
      github_issue_number: issue.number,
      github_issue_url: issue.url,
    })
    .eq('id', id)
    .throwOnError()
}

function receipt(services: Services, row: Receipt) {
  return services.json({
    ok: true,
    id: row.id,
    createdAt: row.created_at,
    githubIssueUrl: row.github_issue_url,
    githubFailed: row.github_status === 'failed',
  })
}

async function submit(
  admin: SupabaseClient,
  body: Record<string, unknown>,
  services: Services
): Promise<Response> {
  const { id, screen, taskId, teamId } = body
  const { fail, isUuid } = services
  if (Object.keys(body).some((key) => !SUBMIT_KEYS.has(key)))
    return fail('Unexpected report field.')
  if (
    !isUuid(id) ||
    typeof screen !== 'string' ||
    !SCREENS.includes(screen) ||
    (taskId != null && (!isUuid(taskId) || screen !== 'task_detail')) ||
    (teamId != null && !isUuid(teamId))
  )
    return fail('Report context is invalid. Reopen the form and try again.')
  const description = normalizedText(body.description, 2000)
  if (!description) return fail('Describe the problem in 1–2000 characters.')
  const reporterName = normalizedText(body.reporterName, 100)
  if (body.reporterName != null && !reporterName)
    return fail('Reporter name must be 1–100 characters.')
  const buildId = body.buildId ?? null
  if (buildId !== null && (typeof buildId !== 'string' || !BUILD_ID.test(buildId)))
    return fail('Invalid build ID.')
  const reportId = id.toLowerCase()
  const inputTask = taskId?.toLowerCase() ?? null
  const inputTeam = teamId?.toLowerCase() ?? null
  const hash = await requestHash([description, screen, inputTask, inputTeam, reporterName, buildId])

  async function lookup(): Promise<{ replay?: Response; mismatch?: boolean }> {
    const { data } = await admin
      .from('bug_reports')
      .select(`${RECEIPT_COLUMNS}, request_hash`)
      .eq('id', reportId)
      .maybeSingle()
      .throwOnError()
    if (!data) return {}
    return data.request_hash === hash ? { replay: receipt(services, data) } : { mismatch: true }
  }

  // A matching hash replays the saved receipt: a retry of the same payload,
  // served regardless of the intake switch and without consuming the limit.
  // A hash mismatch is NOT answered here — it falls through the same intake
  // switch and rate limiter as a new submission, so a paused or throttled
  // endpoint answers uniformly and reveals nothing about the reference.
  const first = await lookup()
  if (first.replay) return first.replay
  if (Deno.env.get('BUG_REPORTS_OPEN') !== 'true') {
    return fail('Bug reporting is paused. Please tell the game host what happened.', 403)
  }
  for (const [key, max, seconds] of [
    ['minute', 12, 60],
    ['hour', 60, 3600],
  ] as const) {
    if (!(await services.consumeLimit(`bug-report:submit:${key}`, max, seconds))) {
      const retry = await lookup()
      if (retry.replay) return retry.replay
      const retryAfter = seconds - (Math.floor(Date.now() / 1000) % seconds)
      const wait = retryAfter < 60 ? `${retryAfter} seconds` : `${Math.ceil(retryAfter / 60)} min`
      return services.json(
        {
          ok: false,
          error: `Too many reports right now. Try again in ${wait}, or tell the game host.`,
          retryAfter,
        },
        429,
        { 'Retry-After': String(retryAfter) }
      )
    }
  }
  const redact = await codeRedactor(admin, services.hostCode)
  const redactedDescription = redact(description).trim()
  if (Array.from(redactedDescription).length > 2000) {
    return fail(
      'Your report exceeds 2000 characters after codes are redacted. Shorten it and try again.'
    )
  }
  const row = {
    id: reportId,
    description: redactedDescription,
    screen,
    reporter_name: reporterName && truncate(redact(reporterName), 100).trim(),
    build_id: buildId && redact(buildId) === buildId ? buildId : null,
    request_hash: hash,
  }
  async function insert() {
    const [task_id, team_id] = await Promise.all([
      existingRef(admin, 'tasks', inputTask),
      existingRef(admin, 'teams', inputTeam),
    ])
    return await admin
      .from('bug_reports')
      .upsert(
        { ...row, task_id, team_id },
        {
          onConflict: 'id',
          ignoreDuplicates: true,
        }
      )
      .select(RECEIPT_COLUMNS)
      .maybeSingle()
  }
  let result = await insert()
  if (result.error?.code === '23503') result = await insert()
  if (result.error) throw result.error
  if (!result.data) {
    // The upsert was ignored: either a concurrent identical submit won, or the
    // reference already exists with different content.
    const replay = await lookup()
    if (replay.replay) return replay.replay
    if (replay.mismatch) {
      return fail(
        'This reference already belongs to a different report. Contact the host with your reference.',
        409
      )
    }
    return fail('Could not save your report. Try again.', 503)
  }

  try {
    await deliverIssue(admin, reportId, ['pending'], () => Promise.resolve(redact))
    const replay = await lookup()
    if (replay.replay) return replay.replay
  } catch {
    console.error('Could not record GitHub delivery for report', reportId)
  }
  return receipt(services, result.data)
}

async function countNew(admin: SupabaseClient): Promise<number> {
  const { count } = await admin
    .from('bug_reports')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'new')
    .throwOnError()
  return count ?? 0
}

async function list(
  admin: SupabaseClient,
  body: Record<string, unknown>,
  services: Services
): Promise<Response> {
  const status = body.status ?? 'new'
  const pageSize = body.pageSize ?? 20
  if (typeof status !== 'string' || !STATUSES.includes(status))
    return services.fail('Invalid report status.')
  if (
    typeof pageSize !== 'number' ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 50
  ) {
    return services.fail('Page size must be 1–50.')
  }
  let query = admin.from('bug_reports').select(LIST_COLUMNS).eq('status', status)
  if (body.cursor != null) {
    const { createdAt, id } = body.cursor as { createdAt?: unknown; id?: unknown }
    if (
      typeof createdAt !== 'string' ||
      !CURSOR_DATE.test(createdAt) ||
      !Number.isFinite(Date.parse(createdAt)) ||
      !services.isUuid(id)
    )
      return services.fail('Invalid report cursor.')
    query = query.or(`created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.${id})`)
  }
  const [{ data }, newCount] = await Promise.all([
    query
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(pageSize + 1)
      .throwOnError(),
    countNew(admin),
  ])
  const rows = (data ?? []).slice(0, pageSize)
  const refs = await Promise.all(rows.map((row) => publicRef(row.id)))
  const last = rows.at(-1)
  return services.json({
    ok: true,
    rows: rows.map((row, i) => ({ ...row, ref: refs[i] })),
    newCount,
    nextCursor:
      last && data!.length > pageSize ? { createdAt: last.created_at, id: last.id } : null,
  })
}

export async function bugReportAction(
  admin: SupabaseClient,
  action: Action,
  body: Record<string, unknown>,
  services: Services
): Promise<Response> {
  const { fail, isUuid, json } = services
  try {
    if (action === 'submit-bug-report') return await submit(admin, body, services)
    if (action === 'list-bug-reports') return await list(admin, body, services)
    if (!isUuid(body.id)) return fail('Invalid report reference.')
    if (action === 'retry-bug-report-github') {
      await deliverIssue(admin, body.id, ['pending', 'failed'], () =>
        codeRedactor(admin, services.hostCode)
      )
      const { data } = await admin
        .from('bug_reports')
        .select('github_status, github_issue_url, github_issue_number')
        .eq('id', body.id)
        .maybeSingle()
        .throwOnError()
      if (!data) return fail('Report not found.', 404)
      if (data.github_status === 'sending')
        return fail('Delivery is unconfirmed. Check GitHub for this report reference.', 409)
      if (data.github_status !== 'created')
        return fail(
          "Couldn't create the GitHub issue. Check the repository and token, then try again.",
          502
        )
      return json({ ok: true, ...data })
    }
    const status = action === 'resolve-bug-report' ? 'resolved' : 'dismissed'
    const { data: updated } = await admin
      .from('bug_reports')
      .update({ status, triaged_at: new Date().toISOString() })
      .eq('id', body.id)
      .eq('status', 'new')
      .select('id, status, triaged_at')
      .maybeSingle()
      .throwOnError()
    if (updated) return json({ ok: true, ...updated, newCount: await countNew(admin) })
    const { data } = await admin
      .from('bug_reports')
      .select('id, status, triaged_at')
      .eq('id', body.id)
      .maybeSingle()
      .throwOnError()
    if (!data) return fail('Report not found.', 404)
    if (data.status !== status)
      return fail(`This report is already ${data.status}. Refresh the list.`, 409)
    return json({ ok: true, ...data, newCount: await countNew(admin) })
  } catch {
    console.error('Bug report action failed:', action)
    return fail(
      action === 'submit-bug-report'
        ? "Couldn't save your report. Check your connection and retry, or tell the game host."
        : "Couldn't complete the bug report action. Try again.",
      503
    )
  }
}
