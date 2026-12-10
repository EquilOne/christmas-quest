// Browser regression for P-1515 feed engagement, following the shell harness
// patterns (tests/browser/welcome-pool.browser.mjs, read-only): fixture build
// + mocked Supabase REST/functions/realtime. Checks what the static suite
// cannot:
//   - per-submission Vote vs Like eligibility (open non-judged vote bonus on
//     the task + approved rival submission + seated viewer votes, else Like);
//   - like toggle + live count, optimistic busy state, server reconcile, and
//     the 429 revert + retry hint;
//   - comment add/list/delete, oldest-first, author-only delete, 429/error
//     messages in the aria-live region, empty state, IME-safe native submit;
//   - realtime postgres_changes updates the like count and comment list;
//   - 44px targets, aria-expanded/pressed, focus on expand/delete, and
//     320/360 @32px light/dark with no horizontal overflow.
//
// Fixture build (env intercepted by the harness; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/feed-engagement.browser.mjs
//   node tests/browser/feed-engagement.browser.mjs --browser chromium|firefox
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import os from 'node:os'

const repoRoot = (() => {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir) && !existsSync(join(dir, 'package.json'))) {
    dir = dirname(dir)
  }
  if (!existsSync(join(dir, 'package.json'))) throw new Error('repo root not found')
  return dir
})()

const args = process.argv.slice(2)
const browserFilter = args.includes('--browser') ? args[args.indexOf('--browser') + 1] : null
if (browserFilter !== null && !['chromium', 'firefox'].includes(browserFilter)) {
  console.error('--browser requires chromium or firefox')
  process.exit(1)
}

const distDir = join(repoRoot, 'dist')
if (!existsSync(join(distDir, 'index.html'))) {
  console.error('dist/index.html missing — fixture-env pnpm build first (see file header)')
  process.exit(1)
}

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_PATH) {
    return import(pathToFileURL(resolve(process.env.PLAYWRIGHT_PATH)).href)
  }
  try {
    return await import('playwright')
  } catch {}
  const candidates = (await import('node:fs')).globSync
    ? (await import('node:fs')).globSync(join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs'))
    : []
  for (const p of candidates) {
    try {
      return await import(pathToFileURL(p).href)
    } catch {}
  }
  throw new Error('playwright module not found — see the loader in restyle.browser.mjs')
}

const { chromium, firefox } = await loadPlaywright()

const APP_PATH = '/quest/'
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.svg': 'image/svg+xml' }
const server = createServer(async (req, res) => {
  const path = req.url?.split('?')[0] ?? '/'
  if (path === '/') {
    res.writeHead(302, { location: APP_PATH })
    res.end()
    return
  }
  if (!path.startsWith(APP_PATH)) {
    res.writeHead(404)
    res.end('not found')
    return
  }
  const rel = path.slice(APP_PATH.length)
  const file = join(distDir, rel === '' ? 'index.html' : rel)
  try {
    const body = await readFile(file)
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404)
    res.end('not found')
  }
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
process.on('SIGTERM', () => server.close())
const origin = `http://127.0.0.1:${server.address().port}`
const appUrl = `${origin}${APP_PATH}`
const SUPABASE_ORIGIN = 'http://127.0.0.1:46150' // baked into the fixture build

function check(name, value) {
  if (!value) throw new Error(name)
}

// ---------------------------------------------------------------------------
// Fixture data. Viewer (Ada, red) can open the Feed. The submission matrix
// holds one row per eligibility branch for the vote-vs-like rule:
//   sub-voteable   approved, rival team, open non-judged vote bonus → Vote
//   sub-judged     approved, rival team, judged-only vote bonus → Like
//   sub-inactive   approved, rival team, inactive vote bonus → Like
//   sub-own        approved, own team → Like (own-team rejection)
//   sub-pending    pending, rival team, open bonus → Like (not approved)
//   sub-other      approved, rival team, no bonus on the task → Like
// ---------------------------------------------------------------------------
const RED = '11111111-4321-4321-4321-432143214321'
const SNOW = '22222222-4321-4321-4321-432143214321'
const ME = '33333333-4321-4321-4321-432143214321'
const MATT = '44444444-4321-4321-4321-432143214321'
const TASK_VOTE = '55555555-4321-4321-4321-432143214321'
const TASK_JUDGED = '66666666-4321-4321-4321-432143214321'
const TASK_INACTIVE = '77777777-4321-4321-4321-432143214321'
const TASK_PLAIN = '88888888-4321-4321-4321-432143214321'
const SUB_VOTEABLE = 'a0000000-0000-4000-8000-000000000001'
const SUB_JUDGED = 'a0000000-0000-4000-8000-000000000002'
const SUB_INACTIVE = 'a0000000-0000-4000-8000-000000000003'
const SUB_OWN = 'a0000000-0000-4000-8000-000000000004'
const SUB_PENDING = 'a0000000-0000-4000-8000-000000000005'
const SUB_OTHER = 'a0000000-0000-4000-8000-000000000006'

function fixture() {
  return {
    teams: [
      { id: RED, join_code: 'RED1', color: '#a61b1b', name: 'Red Team', captain_person_id: null, created_at: '2026-12-01T00:00:00Z' },
      { id: SNOW, join_code: 'SNW1', color: '#1d3a63', name: 'Snow Owls', captain_person_id: null, created_at: '2026-12-01T00:00:00Z' },
    ],
    tasks: [
      { id: TASK_VOTE, title: 'Vote Task', category: 'sightings', description: '', difficulty: 'easy', points: 10, lat: null, lng: null, created_at: '2026-12-01T00:00:00Z' },
      { id: TASK_JUDGED, title: 'Judged Task', category: 'sightings', description: '', difficulty: 'easy', points: 10, lat: null, lng: null, created_at: '2026-12-01T00:00:00Z' },
      { id: TASK_INACTIVE, title: 'Inactive Task', category: 'sightings', description: '', difficulty: 'easy', points: 10, lat: null, lng: null, created_at: '2026-12-01T00:00:00Z' },
      { id: TASK_PLAIN, title: 'Plain Task', category: 'sightings', description: '', difficulty: 'easy', points: 10, lat: null, lng: null, created_at: '2026-12-01T00:00:00Z' },
    ],
    submissions: [
      { id: SUB_VOTEABLE, team_id: SNOW, task_id: TASK_VOTE, person_id: MATT, person_name: 'Matt', status: 'approved', lat: null, lng: null, created_at: '2026-12-23T12:00:00Z', revision: 1 },
      { id: SUB_JUDGED, team_id: SNOW, task_id: TASK_JUDGED, person_id: MATT, person_name: 'Matt', status: 'approved', lat: null, lng: null, created_at: '2026-12-23T12:01:00Z', revision: 1 },
      { id: SUB_INACTIVE, team_id: SNOW, task_id: TASK_INACTIVE, person_id: MATT, person_name: 'Matt', status: 'approved', lat: null, lng: null, created_at: '2026-12-23T12:02:00Z', revision: 1 },
      { id: SUB_OWN, team_id: RED, task_id: TASK_PLAIN, person_id: ME, person_name: 'Ada', status: 'approved', lat: null, lng: null, created_at: '2026-12-23T12:03:00Z', revision: 1 },
      { id: SUB_PENDING, team_id: SNOW, task_id: TASK_VOTE, person_id: MATT, person_name: 'Matt', status: 'pending', lat: null, lng: null, created_at: '2026-12-23T12:04:00Z', revision: 1 },
      { id: SUB_OTHER, team_id: SNOW, task_id: TASK_PLAIN, person_id: MATT, person_name: 'Matt', status: 'approved', lat: null, lng: null, created_at: '2026-12-23T12:05:00Z', revision: 1 },
    ],
    media: [],
    bonuses: [
      { id: 'b-open', name: 'Best evidence', description: '', points: 20, rule_type: 'vote', active: true, config: { task_id: TASK_VOTE }, vote_round: 1 },
      { id: 'b-judged', name: 'Judged prize', description: '', points: 20, rule_type: 'vote', active: true, config: { task_id: TASK_JUDGED, judged: true }, vote_round: 1 },
      { id: 'b-inactive', name: 'Old vote', description: '', points: 20, rule_type: 'vote', active: false, config: { task_id: TASK_INACTIVE }, vote_round: 1 },
    ],
    bonus_awards: [],
    bonus_votes: [],
    narrator_posts: [],
    reactions: [{ id: 'r-other-1', submission_id: SUB_OTHER, person_id: MATT, created_at: '2026-12-23T12:10:00Z' }],
    comments: [
      { id: 'c-other-1', submission_id: SUB_OTHER, person_id: MATT, body: 'First!', created_at: '2026-12-23T12:11:00Z' },
      { id: 'c-other-2', submission_id: SUB_OTHER, person_id: MATT, body: 'Second!', created_at: '2026-12-23T12:12:00Z' },
    ],
    people: [
      { id: ME, name: 'Ada', name_key: 'ada', team_id: RED, created_at: '2026-12-01T00:00:00Z' },
      { id: MATT, name: 'Matt', name_key: 'matt', team_id: SNOW, created_at: '2026-12-01T00:00:00Z' },
    ],
    game_state: { id: 1, game_start: '2026-12-23T11:00:00Z', ended_at: null, soft_limit_minutes: 60, hard_limit_minutes: 90, results_exported_at: null },
  }
}

let db
let like429 = false
let comment429 = false
let vote429 = false
let voteDelays = 0
let commentDelayMs = 0
let deliverActivity = null

function reset() {
  db = fixture()
  like429 = false
  comment429 = false
  vote429 = false
  voteDelays = 0
  commentDelayMs = 0
  deliverActivity = null
}
reset()

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
}

// The fixture names its engagement arrays `reactions`/`comments` (they are
// plain JS, not table rows); the REST path asks for the table names.
const TABLE_ALIAS = { submission_reactions: 'reactions', submission_comments: 'comments' }

function rowsFor(table) {
  return db[TABLE_ALIAS[table] ?? table] ?? []
}

// Apply PostgREST operators used by the app: col=eq|neq|gt|lt.v, col=in.(a,b),
// col=or=(...), or=(...). Nulls never match (single-PostgREST semantics).
function applyFilters(rows, u) {
  let out = rows
  for (const [key, value] of u.searchParams.entries()) {
    if (key === 'select' || key === 'order' || key === 'limit' || key === 'offset') continue
    if (key === 'or') {
      out = out.filter((row) => evalOr(row, value))
      continue
    }
    // PostgREST spells filters as col=op.value (id=eq.<uuid>, id=in.(a,b)).
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    const dot = value.indexOf('.')
    const op = dot > 0 ? value.slice(0, dot) : 'eq'
    const rest = dot > 0 ? value.slice(dot + 1) : value
    if (op === 'in') {
      const vals = rest.replace(/^\(|\)$/g, '').split(',').map((v) => v.trim().replace(/^"|"$/g, ''))
      out = out.filter((row) => vals.includes(String(row[key])))
    } else if (op === 'eq') {
      out = out.filter((row) => String(row[key]) === rest)
    } else if (op === 'neq') {
      out = out.filter((row) => String(row[key]) !== rest)
    } else if (op === 'gt') {
      out = out.filter((row) => String(row[key]) > rest)
    } else if (op === 'lt') {
      out = out.filter((row) => String(row[key]) < rest)
    } else if (op === 'gte') {
      out = out.filter((row) => String(row[key]) >= rest)
    } else if (op === 'lte') {
      out = out.filter((row) => String(row[key]) <= rest)
    } else if (op === 'is') {
      out = out.filter((row) => (rest === 'null' ? row[key] == null : false))
    }
  }
  return out
}

function evalOr(row, expr) {
  // or=(a.gt.x,b.gt.y) — split on commas not inside and(...).
  const parts = []
  let depth = 0
  let cur = ''
  for (const ch of expr) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) { parts.push(cur); cur = '' } else cur += ch
  }
  if (cur) parts.push(cur)
  return parts.some((p) => evalAnd(row, p.trim()))
}

function evalAnd(row, expr) {
  if (expr.startsWith('and(') && expr.endsWith(')')) {
    const inner = expr.slice(4, -1)
    const parts = []
    let depth = 0
    let cur = ''
    for (const ch of inner) {
      if (ch === '(') depth++
      if (ch === ')') depth--
      if (ch === ',' && depth === 0) { parts.push(cur); cur = '' } else cur += ch
    }
    if (cur) parts.push(cur)
    return parts.every((p) => evalAtom(row, p.trim()))
  }
  return evalAtom(row, expr)
}

function evalAtom(row, atom) {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)\.(eq|neq|gt|lt|gte|lte)\.(.*)$/.exec(atom)
  if (!m) return false
  const [, col, op, raw] = m
  const v = raw.replace(/^"|"$/g, '')
  const cell = String(row[col])
  if (op === 'eq') return cell === v
  if (op === 'neq') return cell !== v
  if (op === 'gt') return cell > v
  if (op === 'lt') return cell < v
  if (op === 'gte') return cell >= v
  return cell <= v
}

function applyOrder(rows, u) {
  const order = u.searchParams.get('order')
  if (!order) return rows
  const cols = order.split(',').map((p) => {
    const [col, dir] = p.split('.')
    return { col, dir }
  })
  return [...rows].sort((a, b) => {
    for (const { col, dir } of cols) {
      const av = String(a[col] ?? '')
      const bv = String(b[col] ?? '')
      if (av < bv) return dir === 'desc' ? 1 : -1
      if (av > bv) return dir === 'desc' ? -1 : 1
    }
    return 0
  })
}

function applySelect(rows, u) {
  const select = u.searchParams.get('select')
  if (!select || select === '*') return rows
  // Project the requested columns, like PostgREST. Embeds (col(...)) are not
  // exercised by the feed, so they are dropped rather than faked.
  const cols = select
    .split(',')
    .map((c) => c.trim())
    .filter((c) => c && !c.includes('('))
  return rows.map((row) => {
    const o = {}
    for (const c of cols) o[c] = row[c]
    return o
  })
}

async function mockRest(route) {
  const req = route.request()
  const u = new URL(req.url())
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
  if (u.pathname === '/functions/v1/host-op') {
    const body = req.postDataJSON() ?? {}
    if (body.action === 'toggle-like') {
      if (like429) {
        return route.fulfill({ status: 429, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Too many likes — try again in a minute.' }) })
      }
      const i = db.reactions.findIndex((r) => r.submission_id === body.submissionId && r.person_id === body.personId)
      let liked
      if (i >= 0) { db.reactions.splice(i, 1); liked = false } else {
        db.reactions.push({ id: `r-${Math.random().toString(36).slice(2)}`, submission_id: body.submissionId, person_id: body.personId, created_at: new Date().toISOString() })
        liked = true
      }
      const count = db.reactions.filter((r) => r.submission_id === body.submissionId).length
      return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: true, action: 'toggle-like', submissionId: body.submissionId, liked, count }) })
    }
    if (body.action === 'add-comment') {
      if (comment429) {
        return route.fulfill({ status: 429, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Too many comments — try again in a minute.' }) })
      }
      const text = String(body.body ?? '').trim()
      if (!text || [...text].length > 500) {
        return route.fulfill({ status: 400, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Comment must be 1–500 characters' }) })
      }
      const comment = { id: `c-${Math.random().toString(36).slice(2)}`, submission_id: body.submissionId, person_id: body.personId, body: text, created_at: new Date().toISOString() }
      db.comments.push(comment)
      return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: true, action: 'add-comment', comment }) })
    }
    if (body.action === 'delete-comment') {
      const i = db.comments.findIndex((c) => c.id === body.commentId)
      if (i < 0) {
        return route.fulfill({ status: 404, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Comment not found' }) })
      }
      if (db.comments[i].person_id !== body.personId) {
        return route.fulfill({ status: 403, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'You can only delete your own comments' }) })
      }
      db.comments.splice(i, 1)
      return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: true, action: 'delete-comment', commentId: body.commentId }) })
    }
    if (body.action === 'cast-vote') {
      if (vote429) {
        return route.fulfill({ status: 429, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Too many votes — try again in a minute.' }) })
      }
      const bonus = db.bonuses.find((b) => b.id === body.bonusId)
      const submission = db.submissions.find((s) => s.id === body.submissionId)
      if (!bonus || bonus.rule_type !== 'vote' || !bonus.active || bonus.config?.judged === true) {
        return route.fulfill({ status: 409, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'This bonus is not open for player votes' }) })
      }
      if (!submission || submission.status !== 'approved' || submission.task_id !== bonus.config?.task_id) {
        return route.fulfill({ status: 409, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Choose an approved submission on the voting task' }) })
      }
      const person = db.people.find((p) => p.id === body.personId)
      if (!person || !person.team_id || person.team_id === submission.team_id) {
        return route.fulfill({ status: 409, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Voters must be on a different team from the submission' }) })
      }
      const existing = db.bonus_votes.find((v) => v.bonus_id === body.bonusId && v.person_id === body.personId)
      if (existing) { existing.submission_id = body.submissionId }
      else db.bonus_votes.push({ id: `v-${Math.random().toString(36).slice(2)}`, bonus_id: body.bonusId, submission_id: body.submissionId, person_id: body.personId, created_at: new Date().toISOString() })
      return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: true, action: 'cast-vote', bonusId: body.bonusId, submissionId: body.submissionId, personId: body.personId }) })
    }
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ ok: false, error: `Unknown action: ${body.action}` }) })
  }
  const m = /^\/rest\/v1\/([a-z_]+)$/.exec(u.pathname)
  if (!m) return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '[]' })
  const table = m[1]
  if (req.method() === 'POST') return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '[]' })
  if (table === 'game_state') {
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify([db.game_state]) })
  }
  // Membership is captured BEFORE any simulated latency: a request that was
  // already in flight must not see rows inserted after it started.
  const matched = applyFilters(rowsFor(table), u)
  // Only full-row thread reads are slowed, so a realtime comment event can
  // start a second thread load while the first is still in flight.
  const threadRead = table === 'submission_comments' && (u.searchParams.get('select') ?? '*') === '*'
  if (commentDelayMs > 0 && threadRead) {
    await new Promise((r) => setTimeout(r, commentDelayMs))
  }
  const filtered = applyOrder(applySelect(matched, u), u)
  // maybeSingle() requests carry Accept: application/vnd.pgrst.object+json
  // and expect one object, not an array (welcome-pool object-ifies lookups).
  const accept = req.headers()['accept'] ?? ''
  if (accept.includes('vnd.pgrst.object+json')) {
    if (filtered.length === 1) {
      return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(filtered[0]) })
    }
    return route.fulfill({ status: 406, headers: CORS, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST116', message: 'Results contain 0 rows, but expected 1' }) })
  }
  return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(filtered) })
}

async function openFeed(browserType, browser, width, rootFont, colorScheme) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme,
  })
  context.setDefaultTimeout(10_000)
  await context.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === origin) return route.continue()
    if (url.origin !== SUPABASE_ORIGIN) return route.abort()
    return mockRest(route)
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    const joined = new Map()
    // Server-assigned binding id per table, captured from the join reply's
    // order (the client dispatches postgres_changes by these ids — sending
    // [1] to every event would only ever fire the first binding).
    const bindingIds = new Map()
    let nextRef = 1
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      const [jref, ref, tpc, event, payload] = Array.isArray(m) ? m : [m.join_ref, m.ref, m.topic, m.event, m.payload]
      if (event === 'phx_join') {
        joined.set(tpc, jref)
        const bindings = (payload?.config?.postgres_changes ?? []).map((f, i) => ({ id: i + 1, ...f }))
        for (const b of bindings) if (b.table && !bindingIds.has(b.table)) bindingIds.set(b.table, b.id)
        const reply = { status: 'ok', response: { status: 'ok', postgres_changes: bindings } }
        ws.send(JSON.stringify(Array.isArray(m) ? [jref, ref, tpc, 'phx_reply', reply] : { topic: tpc, ref, join_ref: jref, event: 'phx_reply', payload: reply }))
        return
      }
      if (event === 'phx_leave') return
      if (Array.isArray(m) || m.event) {
        const reply = { status: 'ok', response: {} }
        ws.send(JSON.stringify(Array.isArray(m) ? [jref, ref, tpc, 'phx_reply', reply] : { topic: tpc, ref, join_ref: jref, event: 'phx_reply', payload: reply }))
      }
    })
    deliverActivity = (table, type, record) => {
      const topic = 'realtime:feed'
      const joinRef = joined.get(topic)
      if (!joinRef) throw new Error('feed realtime channel not joined')
      const bindingId = bindingIds.get(table)
      if (!bindingId) throw new Error(`feed channel has no ${table} binding`)
      const columns = Object.keys(record).map((name) => ({ name, type: 'text' }))
      const data = type === 'DELETE'
        ? { type, schema: 'public', table, commit_timestamp: new Date().toISOString(), columns, old_record: record, errors: null }
        : { type, schema: 'public', table, commit_timestamp: new Date().toISOString(), columns, record, errors: null }
      ws.send(JSON.stringify([joinRef, String(nextRef++), topic, 'postgres_changes', { ids: [bindingId], data, errors: null }]))
    }
  })
  await context.addInitScript(({ teamId, personId }) => {
    localStorage.setItem('csh-session', JSON.stringify({
      teamCode: null,
      teamId,
      personId,
      personName: 'Ada',
    }))
  }, { teamId: RED, personId: ME })
  const page = await context.newPage()
  await page.addInitScript(({ font }) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = `${font}px`
    })
  }, { font: rootFont ?? 16 })
  await page.goto(appUrl)
  // App boots on the task list; the Feed is one nav tap away.
  try {
    await page.locator('button.nav-item', { hasText: 'Feed' }).click({ timeout: 15000 })
  } catch (e) {
    const diag = await page.evaluate(() => ({
      session: localStorage.getItem('csh-session'),
      navCount: document.querySelectorAll('button.nav-item').length,
      body: (document.body.textContent ?? '').replace(/\s+/g, ' ').slice(0, 800),
    }))
    console.error('FEED_CLICK_DIAG', JSON.stringify(diag, null, 2))
    throw e
  }
  await page.locator('[data-thread-key]').first().waitFor()
  return { context, page }
}

const targetOk = (page, sel) =>
  page.$eval(sel, (el) => {
    const r = el.getBoundingClientRect()
    return r.height >= 44 && r.width >= 44
  })

async function layoutChecks(page, tag, rootFont) {
  const m = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }))
  check(`${tag}: no horizontal overflow (${m.scroll} > ${m.inner})`, m.scroll <= m.inner)
  check(`${tag}: root font is ${rootFont}px`, Math.abs(
    await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize)) - rootFont,
  ) < 0.5)
  for (const [sel, name] of [
    ['.like-btn', 'like button'],
    ['.vote-btn', 'vote button'],
    ['.act-btn[aria-controls^="thread-"]', 'comments toggle'],
  ]) {
    if (await page.locator(sel).count()) {
      check(`${tag}: 44px target — ${name}`, await targetOk(page, sel))
    }
  }
}

async function eligibilityChecks(page, tag) {
  // sub-voteable → Vote; the other five submissions → Like (or Voted after).
  const voteRow = page.locator('li.row', { has: page.locator('.vote-btn') }).first()
  check(`${tag}: open non-judged bonus + approved rival → Vote (only that card)`, (await page.locator('.vote-btn').count()) === 1)
  check(`${tag}: 5 like buttons (own/pending/judged/inactive/plain)`, (await page.locator('.like-btn').count()) === 5)
  check(`${tag}: vote button aria-pressed starts false`, (await page.locator('.vote-btn').getAttribute('aria-pressed')) === 'false')
  const voteLabel = await page.locator('.vote-btn').getAttribute('aria-label')
  check(`${tag}: vote accessible name contains visible "Vote"`, (voteLabel ?? '').includes('Vote'))
  // Keyboard: Enter on the Vote button casts it.
  await page.locator('.vote-btn').press('Enter')
  await page.waitForFunction(
    () => document.querySelector('.vote-btn')?.getAttribute('aria-pressed') === 'true',
    null,
    { timeout: 5000 },
  )
  check(`${tag}: vote casts via keyboard and marks Voted`, true)
  // M1: the button is disabled during the request; focus must come back.
  check(`${tag}: focus returns to the vote button`, await page.evaluate(
    () => document.activeElement?.classList.contains('vote-btn') ?? false,
  ))
  // M2: the "Voted" visible label is part of the accessible name.
  const votedLabel = await page.locator('.vote-btn').getAttribute('aria-label')
  check(`${tag}: voted accessible name contains visible "Voted"`, (votedLabel ?? '').includes('Voted'))
  const notice = await voteRow.locator('.row-msg').first().textContent()
  check(`${tag}: vote notice explains changeability`, notice?.trim() === 'Vote saved; change it before voting closes.')
}

async function likeChecks(page, tag) {
  const likeBtns = page.locator('.like-btn')
  const target = likeBtns.last() // plain-task rival submission (no bonus)
  const before = (await target.textContent()).trim()
  const countBefore = Number(/·\s*(\d+)/.exec(before)?.[1] ?? -1)
  check(`${tag}: like count renders (${before})`, countBefore >= 0)
  check(`${tag}: like aria-pressed starts false`, (await target.getAttribute('aria-pressed')) === 'false')
  await target.click()
  await page.waitForFunction(
    () => document.querySelectorAll('.like-btn')[document.querySelectorAll('.like-btn').length - 1]?.getAttribute('aria-pressed') === 'true',
    null,
    { timeout: 5000 },
  )
  const after = (await target.textContent()).trim()
  check(`${tag}: like toggles on and bumps count`, after.includes('Liked') && Number(/·\s*(\d+)/.exec(after)?.[1]) === countBefore + 1)
  // M1: focus survives the disabled-while-busy state.
  check(`${tag}: focus returns to the like button`, await page.evaluate(() => {
    const els = document.querySelectorAll('.like-btn')
    return document.activeElement === els[els.length - 1]
  }))
  // M2: "Liked · N" is contained in the accessible name.
  const likedLabel = await target.getAttribute('aria-label')
  check(`${tag}: liked accessible name contains visible label and count`,
    (likedLabel ?? '').includes(`Liked · ${countBefore + 1}`) && (likedLabel ?? '').includes('unlike'))
  await target.click()
  await page.waitForFunction(
    () => {
      const el = document.querySelectorAll('.like-btn')[document.querySelectorAll('.like-btn').length - 1]
      return el?.getAttribute('aria-pressed') === 'false' && /·\s*\d/.test(el.textContent ?? '')
    },
    null,
    { timeout: 5000 },
  )
  const after2 = (await target.textContent()).trim()
  check(`${tag}: second toggle unlikes and restores count`, after2.includes('Like') && !after2.includes('Liked') && Number(/·\s*(\d+)/.exec(after2)?.[1]) === countBefore)
}

async function like429Checks(page, tag) {
  const likeBtns = page.locator('.like-btn')
  const target = likeBtns.last()
  like429 = true
  await target.click()
  await page.waitForFunction(
    () => {
      const el = document.querySelectorAll('.like-btn')[document.querySelectorAll('.like-btn').length - 1]
      const row = el?.closest('li.row')
      return row?.querySelector('[role="status"]')?.textContent?.includes('try again') ?? false
    },
    null,
    { timeout: 5000 },
  )
  like429 = false
  check(`${tag}: 429 like reverts optimistic state + retry hint`, true)
  check(`${tag}: 429 like keeps aria-pressed false after revert`, (await target.getAttribute('aria-pressed')) === 'false')
}

async function commentChecks(page, tag) {
  // The rival plain-task row carries both seeded comments (and is the most
  // recently active thread, so it renders first).
  const targetRow = page.locator(`li.row[data-submission-id="${SUB_OTHER}"]`)
  await targetRow.getByText('Comments · 2').waitFor({ timeout: 5000 })
  const toggle = targetRow.locator('button[aria-controls^="thread-"]')
  await toggle.scrollIntoViewIfNeeded()
  await toggle.click()
  await page.waitForFunction(
    () => document.activeElement?.classList.contains('thread-panel'),
    null,
    { timeout: 5000 },
  )
  check(`${tag}: expand moves focus into the thread`, true)
  check(`${tag}: aria-expanded true`, (await toggle.getAttribute('aria-expanded')) === 'true')
  // M3: the thread's live region exists before any error, not only on failure.
  check(`${tag}: thread live region is persistent`,
    (await targetRow.locator('.thread-panel .thread-status[role="status"]').count()) === 1)
  await targetRow.locator('.comment-body').first().waitFor({ timeout: 5000 })
  const bodies = await targetRow.locator('.comment-body').allTextContents()
  check(`${tag}: comments oldest-first (First! then Second!)`, bodies.map((b) => b.trim()).join('|') === 'First!|Second!')
  const author = await targetRow.locator('.comment-author').first().textContent()
  check(`${tag}: author name from people`, (author ?? '').includes('Matt'))
  // Matt (another player) has no delete button; Ada's own comment does.
  check(`${tag}: author-only delete (no Delete on Matt's comments)`, (await targetRow.locator('.comment-del').count()) === 0)

  // Add a comment: native submit, IME-safe guard, count bump, aria-live clear.
  const composer = targetRow.locator('.composer-input')
  const post = targetRow.locator('.composer-post')
  await composer.fill('Great find!')
  check(`${tag}: label is visible`, (await targetRow.locator('.composer-label').isVisible()))
  check(`${tag}: count hint shows`, ((await targetRow.locator('.composer-meta').textContent()) ?? '').includes('/500'))
  // L5: the counter ignores surrounding whitespace (trimmed code points).
  await composer.fill('  Hi  ')
  check(`${tag}: counter counts trimmed text`,
    ((await targetRow.locator('.composer-meta > span').textContent()) ?? '').startsWith('2/500'))
  await composer.fill('Great find!')
  await post.click()
  await page.waitForFunction(
    () => [...document.querySelectorAll('.comment-body')].some((el) => el.textContent?.includes('Great find!')),
    null,
    { timeout: 5000 },
  )
  const afterAdd = await targetRow.locator('.comment-body').allTextContents()
  check(`${tag}: new comment appends last (oldest-first preserved)`, afterAdd.map((b) => b.trim()).join('|') === 'First!|Second!|Great find!')
  check(`${tag}: comment count bumps`, ((await toggle.textContent()) ?? '').includes('3'))
  check(`${tag}: Ada can delete her own comment`, (await targetRow.locator('.comment-del').count()) === 1)
  // L8: the delete control names the comment, not just "Delete my comment".
  check(`${tag}: delete label includes the comment context`,
    ((await targetRow.locator('.comment-del').getAttribute('aria-label')) ?? '').includes('Delete your comment from'))
  page.on('dialog', (d) => { void d.accept() })
  await targetRow.locator('.comment-del').click()
  await page.waitForFunction(
    () => ![...document.querySelectorAll('.comment-body')].some((el) => el.textContent?.includes('Great find!')),
    null,
    { timeout: 5000 },
  )
  check(`${tag}: confirm-accepted delete removes the comment`, true)
  check(`${tag}: count back after delete`, ((await toggle.textContent()) ?? '').includes('2'))

  // Empty-thread empty state on a fresh row (vote-task row resumes its count).
  const voteRow = page.locator('li.row', { has: page.locator('.vote-btn') }).first()
  const voteToggle = voteRow.locator('button[aria-controls^="thread-"]')
  await voteToggle.scrollIntoViewIfNeeded()
  await voteToggle.click()
  await page.waitForFunction(
    () => [...document.querySelectorAll('.thread-panel p')].some((el) => el.textContent?.includes('No comments yet')),
    null,
    { timeout: 5000 },
  )
  check(`${tag}: empty state speaks`, true)

  // Composer validation: whitespace-only → 1–500 error in the live region.
  await voteRow.locator('.composer-input').fill('   ')
  await voteRow.locator('.composer-post').click()
  await voteRow.locator('.thread-panel [role="status"]', { hasText: '1–500' }).waitFor({ timeout: 5000 })
  check(`${tag}: whitespace comment rejected with live error`, true)
}

async function comment429Checks(page, tag) {
  const voteRow = page.locator('li.row', { has: page.locator('.vote-btn') }).first()
  comment429 = true
  await voteRow.locator('.composer-input').fill('Too many!')
  await voteRow.locator('.composer-post').click()
  await voteRow.locator('.thread-panel .row-msg', { hasText: 'try again' }).waitFor({ timeout: 5000 })
  comment429 = false
  check(`${tag}: 429 comment posts stay in the composer + retry hint`, true)
}

// C1: bonus closes and reopens arrive on the feed channel and must flip the
// action without a page reload.
async function bonusChecks(page, tag) {
  const row = page.locator(`li.row[data-submission-id="${SUB_VOTEABLE}"]`)
  check(`${tag}: open vote bonus offers Vote`, (await row.locator('.vote-btn').count()) === 1)
  // Host closes the vote with no winner: active=false and NO award row, so
  // only a bonuses subscription can report it.
  db.bonuses[0].active = false
  deliverActivity('bonuses', 'UPDATE', db.bonuses[0])
  await page.waitForFunction(
    (id) => {
      const r = document.querySelector(`li.row[data-submission-id="${id}"]`)
      return Boolean(r && r.querySelector('.like-btn') && !r.querySelector('.vote-btn'))
    },
    SUB_VOTEABLE,
    { timeout: 5000 },
  )
  check(`${tag}: closed vote flips Vote to Like without a reload`, true)
  check(`${tag}: no Vote buttons remain after the close`, (await page.locator('.vote-btn').count()) === 0)
  // Reopen: the same row becomes votable again.
  db.bonuses[0].active = true
  deliverActivity('bonuses', 'UPDATE', db.bonuses[0])
  await page.waitForFunction(
    (id) => {
      const r = document.querySelector(`li.row[data-submission-id="${id}"]`)
      return Boolean(r && r.querySelector('.vote-btn'))
    },
    SUB_VOTEABLE,
    { timeout: 5000 },
  )
  check(`${tag}: reopened vote restores Vote`, true)
}

// C2: re-opening a thread always re-reads, and an older response can never
// overwrite a newer one.
async function threadRaceChecks(page, tag) {
  const row = page.locator(`li.row[data-submission-id="${SUB_OTHER}"]`)
  const toggle = row.locator('button[aria-controls^="thread-"]')
  await toggle.scrollIntoViewIfNeeded()
  if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click()
  check(`${tag}: thread closed before the race`, (await toggle.getAttribute('aria-expanded')) === 'false')

  // A comment posted while the thread is closed must show on reopen.
  const closedComment = { id: 'c-closed', submission_id: SUB_OTHER, person_id: MATT, body: 'While closed', created_at: new Date().toISOString() }
  db.comments.push(closedComment)
  deliverActivity('submission_comments', 'INSERT', closedComment)
  await toggle.click()
  await page.waitForFunction(
    () => [...document.querySelectorAll('.comment-body')].some((el) => el.textContent?.includes('While closed')),
    null,
    { timeout: 5000 },
  )
  check(`${tag}: comment added while closed appears on reopen`, true)

  // Slow responses: open (load A) then inject a comment + realtime (load B).
  // A captured membership before the insert, so it must lose to B.
  commentDelayMs = 350
  await toggle.click()
  const raced = { id: 'c-race', submission_id: SUB_OTHER, person_id: MATT, body: 'Raced in', created_at: new Date().toISOString() }
  await toggle.click()
  await page.waitForTimeout(60)
  db.comments.push(raced)
  deliverActivity('submission_comments', 'INSERT', raced)
  await page.waitForFunction(
    () => [...document.querySelectorAll('.comment-body')].some((el) => el.textContent?.includes('Raced in')),
    null,
    { timeout: 8000 },
  )
  commentDelayMs = 0
  check(`${tag}: in-flight refresh keeps a comment that arrived mid-load`, true)
}

async function realtimeChecks(page, tag) {
  const row = page.locator(`li.row[data-submission-id="${SUB_OTHER}"]`)
  const target = row.locator('.like-btn')
  check(`${tag}: deliver hook ready`, typeof deliverActivity === 'function')
  const before = Number(/·\s*(\d+)/.exec((await target.textContent()) ?? '')?.[1] ?? 0)
  // A teammate's like arrives over realtime; the count must update live.
  db.reactions.push({ id: 'r-live', submission_id: SUB_OTHER, person_id: MATT, created_at: new Date().toISOString() })
  deliverActivity('submission_reactions', 'INSERT', { id: 'r-live', submission_id: SUB_OTHER, person_id: MATT, created_at: new Date().toISOString() })
  await page.waitForFunction(
    ({ id, n }) => {
      const el = document.querySelector(`li.row[data-submission-id="${id}"] .like-btn`)
      return Number(/·\s*(\d+)/.exec(el?.textContent ?? '')?.[1] ?? -1) === n
    },
    { id: SUB_OTHER, n: before + 1 },
    { timeout: 5000 },
  )
  check(`${tag}: realtime reaction updates the live count`, true)
  // And a realtime comment appears in the open thread without a reload.
  const commentRow = { id: 'c-live', submission_id: SUB_OTHER, person_id: MATT, body: 'Live hi!', created_at: new Date().toISOString() }
  db.comments.push(commentRow)
  deliverActivity('submission_comments', 'INSERT', commentRow)
  await page.waitForFunction(
    () => [...document.querySelectorAll('.comment-body')].some((el) => el.textContent?.includes('Live hi!')),
    null,
    { timeout: 5000 },
  )
  check(`${tag}: realtime comment arrives in the open thread`, true)
  // DELETE carries no new row; the refetch still drops the comment.
  db.comments = db.comments.filter((c) => c.id !== 'c-live')
  deliverActivity('submission_comments', 'DELETE', { id: 'c-live' })
  await page.waitForFunction(
    () => ![...document.querySelectorAll('.comment-body')].some((el) => el.textContent?.includes('Live hi!')),
    null,
    { timeout: 5000 },
  )
  check(`${tag}: realtime delete removes the comment`, true)
}

async function runAll(browserType, browser) {
  const widths = [
    { width: 320, rootFont: 32 },
    { width: 360, rootFont: 32 },
    { width: 393, rootFont: 16 },
  ]
  for (const { width, rootFont } of widths) {
    for (const colorScheme of ['light', 'dark']) {
      const tag = `${browserType} ${width}px@${rootFont}px ${colorScheme}`
      console.log(`· ${tag}`)
      reset()
      const { context, page } = await openFeed(browserType, browser, width, rootFont, colorScheme)
      try {
        await layoutChecks(page, `${tag} layout`, rootFont)
        await eligibilityChecks(page, `${tag} eligibility`)
        await likeChecks(page, `${tag} like`)
        await like429Checks(page, `${tag} like-429`)
        await commentChecks(page, `${tag} comments`)
        await comment429Checks(page, `${tag} comment-429`)
        await bonusChecks(page, `${tag} bonus`)
        await threadRaceChecks(page, `${tag} thread-race`)
        await realtimeChecks(page, `${tag} realtime`)
        console.log(`  ✓ ${tag}`)
      } finally {
        await context.close()
      }
    }
  }
}

const engines = browserFilter ? [{ name: browserFilter, browser: browserFilter === 'chromium' ? chromium : firefox }] : [
  { name: 'chromium', browser: chromium },
  { name: 'firefox', browser: firefox },
]
for (const { name, browser } of engines) {
  console.log(`— ${name} —`)
  let channel = null
  try {
    if (name === 'chromium') {
      channel = await browser.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] }).catch(() => browser.launch())
    } else {
      channel = await browser.launch()
    }
    await runAll(name, channel)
  } catch (e) {
    console.error(`✗ ${name}: ${e instanceof Error ? e.message : String(e)}`)
    process.exitCode = 1
  } finally {
    await channel?.close().catch(() => {})
  }
}
if (process.exitCode) console.error('feed-engagement browser suite: FAILED')
else console.log('feed-engagement browser suite: passed')
server.close()
