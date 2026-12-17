// Fixture build: VITE_SUPABASE_URL=http://127.0.0.1:46150 VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key pnpm build
// Run: PLAYWRIGHT_PATH=/path/to/playwright/index.mjs node tests/browser/draft.browser.mjs [chromium|firefox]
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname } from 'node:path'
import { pathToFileURL } from 'node:url'

const playwright = process.env.PLAYWRIGHT_PATH
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_PATH).href)
  : await import('playwright')

const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  const file = path === '/' ? '/index.html' : path
  const types = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.webp': 'image/webp',
  }
  try {
    const body = await readFile(new URL(`../../dist${file}`, import.meta.url))
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404).end()
  }
})
const app = await new Promise((resolve) =>
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/`))
)

const sb = 'http://127.0.0.1:46150'
const hostCode = 'fixture-host-code-123'
const startTime = '2026-12-09T20:00:00Z'
const id = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const BLUE = id(1)
const RED = id(2)
const PAT = id(3)
const JULES = id(4)
const SAM = id(5)
const AVERY = id(6)
const LONG = id(7)
const NAMES = {
  [PAT]: 'Pat',
  [JULES]: 'Jules with a long surname',
  [SAM]: 'Sam',
  [AVERY]: 'Avery',
  [LONG]: 'AlexandriettaLongUnbrokenName',
}
const STRAND =
  'would_strand: this pool cannot be seated by these teams — use restart-captains and adjust the teams'
const FULL = 'This team has no seat for that player. Try someone else.'
const STALE = 'The turn changed. Check who is picking before trying again.'
const DRAFT_TABLES = ['draft_state', 'draft_log', 'draft_order', 'draft_pool']

const snapshot = (w) =>
  w.people.filter((p) => !p.team_id).map((p) => ({ person_id: p.id, small_team: p.small_team }))
const remaining = (w) =>
  w.pool.filter(({ person_id }) => !w.people.find((p) => p.id === person_id)?.team_id)
const snake = (pos, n) => (Math.floor(pos / n) % 2 === 0 ? (pos % n) + 1 : n - (pos % n))
const teamAt = (w, ordinal) => w.order.find((o) => o.ordinal === ordinal).team_id
const captainOf = (w, teamId) => w.teams.find((t) => t.id === teamId).captain_person_id
const lastSeq = (w) => w.log.at(-1)?.seq ?? 0

function newWorld({ started = true, pool = [SAM, AVERY, LONG] } = {}) {
  const w = {
    state: {
      cycle: 1,
      phase: 'draft',
      started_at: started ? startTime : null,
      turn_seq: 20,
      version: 4,
      current_team_id: started ? BLUE : null,
      current_pick_index: 0,
    },
    order: [
      { team_id: BLUE, ordinal: 1 },
      { team_id: RED, ordinal: 2 },
    ],
    teams: [
      {
        id: BLUE,
        name: 'Team Blue',
        join_code: 'BLUE',
        color: '#2563eb',
        captain_person_id: PAT,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: RED,
        name: 'Team Red',
        join_code: 'REDD',
        color: '#b91c1c',
        captain_person_id: JULES,
        created_at: '2026-12-01T00:00:01Z',
      },
    ],
    people: [
      { id: PAT, name: NAMES[PAT], team_id: BLUE, small_team: false },
      { id: JULES, name: NAMES[JULES], team_id: RED, small_team: false },
      ...pool.map((personId) => ({
        id: personId,
        name: NAMES[personId],
        team_id: null,
        small_team: personId === AVERY,
      })),
    ],
    pool: [],
    log: [
      { seq: 1, team_id: BLUE, person_id: PAT, action: 'pick', actor: 'Pat' },
      { seq: 2, team_id: RED, person_id: JULES, action: 'pick', actor: NAMES[JULES] },
    ],
    gameState: {
      id: 1,
      game_start: null,
      ended_at: null,
      soft_limit_minutes: 60,
      hard_limit_minutes: 90,
      results_exported_at: null,
    },
    nextError: null,
    onboarding: null,
    quiet: false,
    holds: new Map(),
    links: new Set(),
    calls: [],
  }
  if (started) w.pool = snapshot(w)
  return w
}

function advance(w) {
  const s = w.state
  s.turn_seq++
  s.version++
  if (remaining(w).length === 0) {
    s.phase = 'complete'
    s.current_team_id = null
    return
  }
  s.current_pick_index++
  s.current_team_id = teamAt(w, snake(s.current_pick_index, w.order.length))
}

function record(w, team_id, person_id, action, actor) {
  w.log.push({ seq: lastSeq(w) + 1, team_id, person_id, action, actor })
}

function startDraft(w) {
  const s = w.state
  w.pool = snapshot(w)
  if (w.onboarding) w.onboarding = { ...w.onboarding, phase: 'draft', offer: null }
  s.started_at = startTime
  s.phase = 'draft'
  s.current_pick_index = 0
  s.current_team_id = BLUE
  s.turn_seq++
  s.version++
  if (remaining(w).length === 0) {
    s.phase = 'complete'
    s.current_team_id = null
  }
}

function restart(w, onboarding = { phase: 'idle', offer: null }) {
  w.state = {
    cycle: 1,
    phase: onboarding.phase,
    started_at: null,
    turn_seq: w.state.turn_seq + 5,
    version: 0,
    current_team_id: null,
    current_pick_index: 0,
  }
  w.onboarding = onboarding
  w.order = [
    { team_id: BLUE, ordinal: 1 },
    { team_id: RED, ordinal: 2 },
  ]
  w.pool = []
  w.log = w.log.slice(0, 2)
  for (const p of w.people) p.team_id = null
  for (const t of w.teams) t.captain_person_id = null
  publish(w, DRAFT_TABLES)
}

function act(w, body) {
  const s = w.state
  if (body.action === 'start-draft') {
    if (s.started_at)
      return { status: 200, body: { ok: true, action: body.action, status: 'already_started' } }
    startDraft(w)
    publish(w, DRAFT_TABLES)
    return {
      status: 200,
      body: {
        ok: true,
        action: body.action,
        status: s.phase === 'complete' ? 'complete' : 'started',
      },
    }
  }
  if (!['draft-pick', 'draft-skip', 'draft-auto-pick'].includes(body.action)) {
    return { status: 400, body: { ok: false, error: `Unknown action: ${body.action}` } }
  }
  if (body.turnSeq !== s.turn_seq) {
    return {
      status: 409,
      body: {
        ok: false,
        code: 'stale_turn',
        error: 'stale_turn: the turn changed — refresh before trying again',
      },
    }
  }
  const team = s.current_team_id
  if (!team)
    return {
      status: 409,
      body: { ok: false, code: 'wrong_phase', error: 'wrong_phase: the draft is not running' },
    }
  let reply
  if (body.action === 'draft-pick') {
    if (captainOf(w, team) !== body.personId) {
      return {
        status: 409,
        body: {
          ok: false,
          code: 'not_turn',
          error: "not_turn: it is not your team's turn to pick",
        },
      }
    }
    const target = w.people.find((p) => p.id === body.pickPersonId)
    if (!target || !remaining(w).some(({ person_id }) => person_id === target.id)) {
      return {
        status: 409,
        body: {
          ok: false,
          code: 'not_in_pool',
          error: 'not_in_pool: this player is not in the locked draft pool',
        },
      }
    }
    record(w, team, target.id, 'pick', NAMES[body.personId])
    target.team_id = team
    advance(w)
    reply = { status: 'picked', seq: lastSeq(w), teamId: team, personId: target.id }
  } else if (body.action === 'draft-skip') {
    record(w, team, null, 'skip', 'host')
    advance(w)
    reply = { status: 'skipped', seq: lastSeq(w) }
  } else {
    const next = remaining(w)[0]
    const target = w.people.find((p) => p.id === next.person_id)
    record(w, team, target.id, 'auto', 'system')
    target.team_id = team
    advance(w)
    reply = { status: 'auto_picked', seq: lastSeq(w), teamId: team, personId: target.id }
  }
  publish(w, DRAFT_TABLES)
  return { status: 200, body: { ok: true, action: body.action, ...reply, turnSeq: s.turn_seq } }
}

function publish(w, tables) {
  if (w.quiet) return
  for (const link of w.links) {
    for (const table of tables) notify(link, table)
  }
}

function notify(link, table) {
  for (const [topic, channel] of link.channels) {
    const binding = channel.bindings.find((b) => b.table === table)
    if (!binding) continue
    try {
      link.ws.send(
        JSON.stringify([
          channel.joinRef,
          null,
          topic,
          'postgres_changes',
          {
            ids: [binding.id],
            data: {
              schema: 'public',
              table,
              type: 'UPDATE',
              columns: [],
              record: {},
              old_record: {},
              commit_timestamp: new Date().toISOString(),
              errors: null,
            },
          },
        ])
      )
    } catch {}
  }
}

function pendingOffer() {
  return {
    status: 'pending',
    teamId: null,
    offeredAt: new Date().toISOString(),
  }
}

function onboardingPayload(w) {
  return {
    cycle: 1,
    phase: w.onboarding.phase,
    version: 1,
    teamCount: 2,
    currentPickIndex: 0,
    serverTime: new Date().toISOString(),
    clockRunning: false,
    attempt: w.attempt ?? null,
    offer: w.onboarding.offer,
    candidatesExhausted: false,
  }
}

function hold(w, table) {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  w.holds.set(table, { promise, resolve })
}

function release(w, table) {
  w.holds.get(table)?.resolve()
  w.holds.delete(table)
}

function tableRows(w, table) {
  switch (table) {
    case 'draft_state':
      return [w.state]
    case 'draft_order':
      return w.order
    case 'draft_pool':
      return w.pool
    case 'draft_log':
      return w.log
    case 'teams':
      return w.teams
    case 'people':
      return w.people
    case 'game_state':
      return [w.gameState]
    default:
      return []
  }
}

async function open(
  browser,
  w,
  { who = null, width = 393, scheme = 'light', motion = 'no-preference', font = 32 } = {}
) {
  const context = await browser.newContext({
    viewport: { width, height: 600 },
    colorScheme: scheme,
    reducedMotion: motion,
  })
  context.setDefaultTimeout(8_000)
  const page = await context.newPage()
  const h = { errors: [], links: new Set(), joins: 0, page }
  const headers = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  }
  page.on('pageerror', (error) => h.errors.push(error.message))
  await context.route(`${sb}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const send = (json, status = 200) =>
      route.fulfill({
        status,
        headers,
        contentType: 'application/json',
        body: JSON.stringify(json),
      })
    try {
      if (url.pathname.endsWith('/host-op')) {
        const body = req.postDataJSON() ?? {}
        const code = req.headers()['x-host-code'] ?? null
        w.calls.push({
          action: body.action,
          code,
          turnSeq: body.turnSeq,
          pick: body.pickPersonId ?? null,
        })
        if (body.action === 'ping') return send({ ok: true, action: 'ping' })
        if (body.action === 'trivia-questions')
          return send({
            ok: true,
            cycle: 1,
            questions: [{ id: id(8), ordinal: 1, prompt: 'Fixture trivia?', options: ['A', 'B'] }],
          })
        if (body.action === 'join-person') {
          const person = w.people.find(
            (p) => p.name.toLowerCase() === String(body.name).toLowerCase()
          )
          return send({
            ok: true,
            action: 'join-person',
            personId: person.id,
            name: person.name,
            teamId: person.team_id,
            created: false,
          })
        }
        if (body.action !== 'draft-pick' && code !== hostCode)
          return send({ ok: false, error: 'Invalid host code' }, 401)
        if (w.nextError) {
          const failure = w.nextError
          w.nextError = null
          return send({ ok: false, error: failure.message, code: failure.code }, 409)
        }
        const result = act(w, body)
        return send(result.body, result.status)
      }
      if (url.pathname.endsWith('/rpc/get_onboarding_state')) {
        return send(w.onboarding ? onboardingPayload(w) : null)
      }
      if (url.searchParams.has('or')) return send([])
      const table = url.pathname.split('/').at(-1)
      if (w.holds.has(table)) await w.holds.get(table).promise
      const filterId = url.searchParams.get('id')?.slice(3)
      const rows = tableRows(w, table).filter((row) => !filterId || row.id === filterId)
      return send(req.headers().accept?.includes('vnd.pgrst.object') ? (rows[0] ?? null) : rows)
    } catch {}
  })
  await context.routeWebSocket(`${sb.replace('http:', 'ws:')}/realtime/v1/websocket*`, (ws) => {
    const link = { ws, channels: new Map() }
    w.links.add(link)
    h.links.add(link)
    ws.onClose(() => {
      w.links.delete(link)
      h.links.delete(link)
    })
    ws.onMessage((raw) => {
      const message = JSON.parse(raw)
      const [joined, ref, channel, event, payload] = Array.isArray(message)
        ? message
        : [message.join_ref, message.ref, message.topic, message.event, message.payload]
      const changes = (payload?.config?.postgres_changes ?? []).map((filter, i) => ({
        id: i + 1,
        ...filter,
      }))
      if (event === 'phx_join' && channel) {
        link.channels.set(channel, { joinRef: joined, bindings: changes })
        if (channel.startsWith('realtime:draft:')) h.joins++
      }
      const reply = {
        status: 'ok',
        response: event === 'phx_join' ? { postgres_changes: changes } : {},
      }
      ws.send(
        JSON.stringify(
          Array.isArray(message)
            ? [joined, ref, channel, 'phx_reply', reply]
            : { join_ref: joined, ref, topic: channel, event: 'phx_reply', payload: reply }
        )
      )
    })
  })
  const person = who ? w.people.find((p) => p.id === who) : null
  await page.addInitScript(
    ({ session, font }) => {
      if (session && !localStorage.getItem('csh-session'))
        localStorage.setItem('csh-session', JSON.stringify(session))
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${font}px`
      })
    },
    {
      session: person
        ? { personId: person.id, personName: person.name, teamId: person.team_id, teamCode: null }
        : null,
      font,
    }
  )
  await page.goto(app)
  h.dispose = async () => {
    await context.close()
    assert.deepEqual(h.errors, [])
  }
  h.closeSockets = () => {
    for (const link of [...h.links]) link.ws.close()
  }
  return h
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const dialogOf = (page) => page.getByRole('dialog')
const ownTeam = (page) => page.getByRole('region', { name: 'Your team', exact: true })
const teamRegion = (page, name) => page.getByRole('region', { name, exact: true })
const liveHeading = (page) => page.getByRole('heading', { name: 'Live draft', exact: true })

async function wait(page, text, timeout = 8_000) {
  await page.getByText(text, { exact: true }).first().waitFor({ timeout })
}

async function confirm(page, opener, prompt) {
  await button(page, opener).click()
  await page.getByRole('dialog', { name: prompt, exact: true }).waitFor()
  await dialogOf(page).getByRole('button', { name: 'Confirm', exact: true }).click()
  await dialogOf(page).waitFor({ state: 'hidden' })
}

async function inViewport(locator) {
  const box = await locator.boundingBox()
  const size = await locator.page().evaluate(() => ({ width: innerWidth, height: innerHeight }))
  assert.ok(box, 'element has no layout box')
  assert.ok(
    box.x >= -0.5 &&
      box.y >= -0.5 &&
      box.x + box.width <= size.width + 0.5 &&
      box.y + box.height <= size.height + 0.5,
    `outside viewport: ${JSON.stringify(box)} in ${JSON.stringify(size)}`
  )
}

async function fit(page, width) {
  assert.deepEqual(
    await page.evaluate(() => ({
      font: getComputedStyle(document.documentElement).fontSize,
      scroll: document.documentElement.scrollWidth,
      width: innerWidth,
    })),
    { font: '32px', scroll: width, width }
  )
}

async function openHostSetup(page) {
  await button(page, 'Host setup').click()
  await page.getByLabel('Host code', { exact: true }).fill(hostCode)
  await button(page, 'Unlock').click()
  await page.getByRole('button', { name: /^Gameplay\b/ }).click()
  await page.getByRole('region', { name: 'Draft', exact: true }).waitFor()
}

// P-1595: one footer action row. Every action is the same quiet text link
// (Leave game included), the row's gaps are even and its baselines line up,
// and every action keeps a 44px target.
async function footerRowAtPhone(browser) {
  for (const scheme of ['light', 'dark']) {
    const w = newWorld()
    w.onboarding = { phase: 'draft', offer: null }
    w.attempt = {
      startedAt: '2026-12-09T19:00:00Z',
      submittedAt: '2026-12-09T19:20:00Z',
      score: 4,
      total: 5,
    }
    const pat = await open(browser, w, { who: PAT, width: 390, scheme, font: 16 })
    const page = pat.page
    const tag = `390px / 16px ${scheme}`
    try {
      await liveHeading(page).waitFor()
      await footerRow(page, tag, { sharedLine: true })
      // P-1595: Review your answers starts on the content's left edge instead
      // of centring inside a full-width grid cell.
      const review = page.getByRole('button', { name: 'Review your answers', exact: true })
      await review.waitFor()
      const boxes = await page.evaluate(() => {
        const el = [...document.querySelectorAll('button')].find(
          (b) => b.textContent.trim() === 'Review your answers'
        )
        const r = el.getBoundingClientRect()
        const h1 = document.querySelector('main.draft h1').getBoundingClientRect()
        const main = document.querySelector('main.draft').getBoundingClientRect()
        return {
          left: r.left,
          width: r.width,
          h1Left: h1.left,
          mainLeft: main.left,
          mainWidth: main.width,
        }
      })
      assert.ok(
        Math.abs(boxes.left - boxes.h1Left) <= 1,
        `${tag}: review link aligns with the content (${boxes.left} vs ${boxes.h1Left})`
      )
      assert.ok(
        boxes.width < boxes.mainWidth * 0.8,
        `${tag}: review link is content-width, not a stretched cell (${boxes.width}/${boxes.mainWidth})`
      )
      console.log(
        `  ${tag}: review link starts at ${Math.round(boxes.left)}px, content at ${Math.round(boxes.h1Left)}px`
      )
    } finally {
      await pat.dispose()
    }
  }
}

async function footerRow(page, tag, { sharedLine = false } = {}) {
  const row = await page.evaluate(() => {
    const el = document.querySelector('main.draft > .footer-links')
    if (!el) return null
    const buttons = [...el.querySelectorAll('button')]
    const boxes = buttons.map((b) => {
      const r = b.getBoundingClientRect()
      const s = getComputedStyle(b)
      return {
        label: b.textContent.trim(),
        top: r.top,
        left: r.left,
        right: r.right,
        width: r.width,
        height: r.height,
        underline: s.textDecorationLine,
        border: s.borderTopWidth,
        background: s.backgroundColor,
        fontSize: s.fontSize,
        minHeight: s.minHeight,
      }
    })
    const gaps = []
    for (let i = 1; i < boxes.length; i++) {
      if (Math.abs(boxes[i].top - boxes[i - 1].top) <= 1)
        gaps.push(Math.round(boxes[i].left - boxes[i - 1].right))
    }
    return {
      boxes,
      gaps,
      columnGap: getComputedStyle(el).columnGap,
      rowWidth: el.getBoundingClientRect().width,
    }
  })
  assert.ok(row, `${tag}: the draft footer row is the shared .footer-links row`)
  assert.deepEqual(
    row.boxes.map((b) => b.label),
    ['Host setup', 'Notifications', 'Leave game'],
    `${tag}: footer actions`
  )
  assert.ok(
    row.boxes.every(
      (b) =>
        b.underline === 'underline' &&
        b.border === '0px' &&
        b.background === 'rgba(0, 0, 0, 0)' &&
        b.minHeight === '48px' &&
        b.height >= 44
    ),
    `${tag}: every footer action is the same quiet link with a 44px target: ${JSON.stringify(
      row.boxes.map(({ label, underline, border, background, minHeight, height }) => ({
        label,
        underline,
        border,
        background,
        minHeight,
        height,
      }))
    )}`
  )
  assert.equal(
    new Set(row.boxes.map((b) => b.fontSize)).size,
    1,
    `${tag}: footer actions share one type size`
  )
  // Items either share a line or wrap whole; on a shared line equal heights
  // and equal tops put every label on one baseline.
  const lines = new Map()
  for (const box of row.boxes) {
    const key = Math.round(box.top)
    lines.set(key, [...(lines.get(key) ?? []), box])
  }
  for (const line of lines.values()) {
    assert.equal(
      new Set(line.map((b) => Math.round(b.height))).size,
      1,
      `${tag}: one baseline per line (${line.map((b) => b.label).join(', ')})`
    )
  }
  assert.ok(
    row.boxes.every((b) => b.width < row.rowWidth * 0.8),
    `${tag}: no footer action is promoted to a full-width button (${row.boxes
      .map((b) => `${b.label} ${Math.round(b.width)}/${Math.round(row.rowWidth)}`)
      .join(', ')})`
  )
  assert.equal(row.columnGap, '12px', `${tag}: the row's even gap`)
  assert.ok(
    row.gaps.every((gap) => gap === 12),
    `${tag}: even horizontal gaps (${row.gaps.join(',')})`
  )
  if (sharedLine)
    assert.ok(
      row.gaps.length > 0,
      `${tag}: at least two actions share a line (${lines.size} line(s))`
    )
  console.log(
    `  ${tag}: footer row ${row.boxes.map((b) => `${b.label} ${Math.round(b.width)}px`).join(' | ')} in ${lines.size} line(s), gaps ${row.gaps.join(',')}`
  )
}

async function layoutAndPick(browser, width, scheme) {
  const motion = scheme === 'dark' ? 'reduce' : 'no-preference'
  const w = newWorld()
  const pat = await open(browser, w, { who: PAT, width, scheme, motion })
  const page = pat.page
  const focused = page.locator(':focus')
  const heading = liveHeading(page).and(page.locator('h1'))
  const sam = button(page, 'Sam')
  try {
    await heading.and(focused).waitFor()
    await ownTeam(page).getByText('Pat (captain)', { exact: true }).waitFor()
    await teamRegion(page, 'Team Red')
      .getByText('Jules with a long surname (captain)', { exact: true })
      .waitFor()
    const pool = page.getByRole('region', { name: 'Available players (3)' })
    await pool.waitFor()
    assert.equal(await pool.getByRole('searchbox').count(), 0)
    assert.equal(await pool.getByRole('button').count(), 3)
    await fit(page, width)
    const hostLink = page.getByRole('button', { name: 'Host setup', exact: true })
    const hostBox = await hostLink.boundingBox()
    assert.ok(
      hostBox && hostBox.width < 160,
      `host setup link is content-width (${hostBox?.width}px)`
    )
    assert.ok(hostBox.height >= 44, `host setup link keeps a 44px target (${hostBox.height}px)`)
    assert.equal(
      await hostLink.evaluate((el) => getComputedStyle(el).textDecorationLine),
      'underline'
    )
    console.log(
      `  ${width}px / 32px ${scheme}: host setup reads as a quiet ${Math.round(hostBox.width)}px link`
    )
    assert.ok(
      await page
        .locator('.pool-grid button')
        .evaluateAll((nodes) => nodes.every((node) => node.getBoundingClientRect().height >= 44))
    )
    await page.keyboard.press('Tab')
    await sam.and(focused).waitFor()
    await page.keyboard.press('Enter')
    await page.getByRole('dialog', { name: 'Pick Sam for Team Blue?' }).waitFor()
    assert.ok(
      await dialogOf(page)
        .getByRole('button', { name: 'Cancel', exact: true })
        .evaluate((el) => el === document.activeElement)
    )
    await inViewport(dialogOf(page))
    await page.keyboard.press('Escape')
    await dialogOf(page).waitFor({ state: 'hidden' })
    await sam.and(focused).waitFor()
    await page.keyboard.press('Enter')
    await dialogOf(page).waitFor()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await dialogOf(page).waitFor({ state: 'hidden' })
    assert.deepEqual(
      w.calls.filter(({ action }) => action === 'draft-pick'),
      [{ action: 'draft-pick', code: null, turnSeq: 20, pick: SAM }]
    )
    await wait(page, 'Pat picked Sam for Team Blue.')
    await wait(page, 'Team Red is picking — Jules with a long surname')
    assert.equal(await page.getByText('Your turn: pick someone.', { exact: true }).count(), 0)
    assert.equal(await sam.count(), 0)
    await heading.and(focused).waitFor()
    const chip = ownTeam(page).getByRole('listitem').filter({ hasText: 'Sam' })
    assert.match(
      await chip.evaluate((el) => getComputedStyle(el).animationName),
      motion === 'reduce' ? /draft-fade/ : /draft-arrival/
    )
    await fit(page, width)
    await footerRow(page, `${width}px / 32px ${scheme}`)
    console.log(
      `  ${width}px / 32px ${scheme}: layout, keyboard pick, focus restoration, announcement, ${motion} motion`
    )
  } finally {
    await pat.dispose()
  }
}

async function openerRemovedWhilePicking(browser) {
  const w = newWorld()
  const pat = await open(browser, w, { who: PAT })
  const page = pat.page
  try {
    await liveHeading(page).waitFor()
    await button(page, 'Sam').click()
    await page.getByRole('dialog', { name: 'Pick Sam for Team Blue?' }).waitFor()
    act(w, { action: 'draft-auto-pick', turnSeq: w.state.turn_seq })
    await page
      .locator('.pool-grid button')
      .filter({ hasText: 'Sam' })
      .waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
    await dialogOf(page).waitFor({ state: 'hidden' })
    await liveHeading(page).and(page.locator('h1:focus')).waitFor()
  } finally {
    await pat.dispose()
  }
}

async function hostDrivesDraft(browser) {
  const w = newWorld({ started: false, pool: [SAM, AVERY] })
  w.state.phase = 'offers'
  const host = await open(browser, w, { width: 320 })
  const page = host.page
  try {
    await openHostSetup(page)
    await page.getByRole('heading', { name: 'Stage 1: Choose captains' }).waitFor()
    assert.equal(await button(page, 'Start picks').count(), 0)
    w.state.phase = 'draft'
    w.state.version++
    publish(w, DRAFT_TABLES)
    await page.getByRole('heading', { name: 'Stage 2: Pick teammates' }).waitFor()
    await wait(page, '2 waiting · 2 teams')
    w.nextError = { code: 'would_strand', message: STRAND }
    await button(page, 'Start picks').click()
    await page
      .getByRole('dialog', { name: 'Start picks and lock the pool?', exact: true })
      .waitFor()
    await dialogOf(page).getByRole('button', { name: 'Confirm', exact: true }).click()
    await dialogOf(page).getByRole('alert').filter({ hasText: STRAND }).waitFor()
    await inViewport(dialogOf(page))
    await dialogOf(page).getByRole('button', { name: 'Close', exact: true }).click()
    await dialogOf(page).waitFor({ state: 'hidden' })
    const inline = page.getByRole('region', { name: 'Draft', exact: true }).getByRole('alert')
    assert.equal(await inline.textContent(), STRAND)
    await inViewport(inline)
    await confirm(page, 'Start picks', 'Start picks and lock the pool?')
    await wait(page, 'Team Blue · Pat · Pick 1')
    await confirm(page, 'Skip pick', "Skip Team Blue's pick?")
    await wait(page, 'Team Red · Jules with a long surname · Pick 2')
    await button(page, 'Auto-pick').click()
    await page.getByRole('dialog', { name: 'Auto-pick for Team Red?', exact: true }).waitFor()
    hold(w, 'draft_state')
    w.state.turn_seq++
    w.state.version++
    await dialogOf(page).getByRole('button', { name: 'Confirm', exact: true }).click()
    await dialogOf(page).getByRole('alert').filter({ hasText: STALE }).waitFor()
    release(w, 'draft_state')
    await dialogOf(page).getByRole('button', { name: 'Close', exact: true }).click()
    await dialogOf(page).waitFor({ state: 'hidden' })
    await page
      .getByRole('region', { name: 'Draft', exact: true })
      .getByRole('alert')
      .filter({ hasText: STALE })
      .waitFor()
    await fit(page, 320)
    await confirm(page, 'Auto-pick', 'Auto-pick for Team Red?')
    await wait(page, 'Team Red · Jules with a long surname · Pick 3')
    await confirm(page, 'Auto-pick', 'Auto-pick for Team Red?')
    await wait(page, 'Draft complete.')
    assert.equal(await button(page, 'Skip pick').count(), 0)
    assert.equal(await button(page, 'Start picks').count(), 0)
    assert.deepEqual(
      w.calls.filter(({ action }) => action !== 'ping').map(({ action }) => action),
      [
        'start-draft',
        'start-draft',
        'draft-skip',
        'draft-auto-pick',
        'draft-auto-pick',
        'draft-auto-pick',
      ]
    )
    assert.ok(
      w.calls
        .filter(({ action }) => action !== 'ping' && action !== 'join-person')
        .every(({ code }) => code === hostCode)
    )
    assert.equal(w.state.phase, 'complete')
    console.log(
      '  host setup: verbatim start error near Start, skip, stale turn, auto-pick to completion'
    )
  } finally {
    release(w, 'draft_state')
    await host.dispose()
  }
}

async function captainErrorsAt320(browser) {
  const w = newWorld()
  const pat = await open(browser, w, { who: PAT, width: 320 })
  const page = pat.page
  try {
    await liveHeading(page).waitFor()
    w.nextError = { code: 'full', message: 'full: this team has no seat for that player' }
    await button(page, 'Sam').click()
    await dialogOf(page).getByRole('button', { name: 'Confirm', exact: true }).click()
    await dialogOf(page).getByRole('alert').filter({ hasText: FULL }).waitFor()
    await inViewport(dialogOf(page))
    await inViewport(dialogOf(page).getByRole('alert'))
    await dialogOf(page).getByRole('button', { name: 'Close', exact: true }).click()
    await dialogOf(page).waitFor({ state: 'hidden' })
    const inline = page.getByRole('region', { name: 'Available players (3)' }).getByRole('alert')
    await inline.filter({ hasText: FULL }).waitFor()
    await inViewport(inline)
    await fit(page, 320)
    await confirm(page, /^Avery/, 'Pick Avery for Team Blue?')
    await wait(page, 'Pat picked Avery for Team Blue.')
    assert.equal(await inline.count(), 0)
    console.log('  320px pick error: inside the dialog and inline by the pool, both in viewport')
  } finally {
    await pat.dispose()
  }
}

async function smallTeamFlagInvisible(browser) {
  const w = newWorld()
  const pat = await open(browser, w, { who: PAT, width: 320 })
  const page = pat.page
  try {
    await liveHeading(page).waitFor()
    await page.getByRole('region', { name: 'Available players (3)' }).waitFor()
    assert.equal(await button(page, 'Avery').count(), 1)
    assert.equal(await page.getByText(/Small-team/i).count(), 0)
    await confirm(page, 'Avery', 'Pick Avery for Team Blue?')
    const roster = ownTeam(page)
    await roster.getByText('Avery', { exact: true }).waitFor()
    assert.equal(await page.getByText(/Small-team/i).count(), 0)
    await openHostSetup(page)
    await page.getByRole('button', { name: /Host menu/ }).click()
    await page.getByRole('button', { name: /^Teams & Rosters\b/ }).click()
    await page.getByText('Team Blue · Small-team', { exact: true }).waitFor()
  } finally {
    await pat.dispose()
  }
}

async function flaggedCaptainMissesFlaggedPicks(browser) {
  const w = newWorld()
  w.people.find(({ id }) => id === PAT).small_team = true
  const pat = await open(browser, w, { who: PAT, width: 393 })
  const page = pat.page
  try {
    await liveHeading(page).waitFor()
    await page.getByRole('region', { name: 'Available players (2)' }).waitFor()
    assert.equal(await button(page, 'Avery').count(), 0)
    assert.equal(await page.getByText('Avery', { exact: true }).count(), 0)
    assert.equal(await page.getByText(/Small-team/i).count(), 0)
    await confirm(page, 'Sam', 'Pick Sam for Team Blue?')
    await ownTeam(page).getByRole('listitem').filter({ hasText: 'Sam' }).waitFor()
    assert.equal(await page.getByText(/Small-team/i).count(), 0)
    await openHostSetup(page)
    await page.getByRole('button', { name: /Host menu/ }).click()
    await page.getByRole('button', { name: /^Teams & Rosters\b/ }).click()
    await page.getByText('Team Blue · Small-team', { exact: true }).waitFor()
  } finally {
    await pat.dispose()
  }
}

async function heldReadRecovers(browser) {
  const w = newWorld()
  const pat = await open(browser, w, { who: PAT, width: 393 })
  const page = pat.page
  try {
    await liveHeading(page).waitFor()
    hold(w, 'draft_order')
    await button(page, 'Sam').click()
    await dialogOf(page).getByRole('button', { name: 'Confirm', exact: true }).click()
    await dialogOf(page).waitFor({ state: 'hidden', timeout: 1_500 })
    await wait(page, 'Pat picked Sam for Team Blue.')
    await page
      .getByRole('alert')
      .filter({ hasText: 'Could not refresh the draft.' })
      .waitFor({ timeout: 6_000 })
    await button(page, 'Retry refresh').waitFor()
    release(w, 'draft_order')
    await button(page, 'Retry refresh').dispatchEvent('click')
    await ownTeam(page).getByRole('listitem').filter({ hasText: 'Sam' }).waitFor()
    await wait(page, 'Team Red is picking — Jules with a long surname')
    assert.equal(
      await page.getByRole('alert').filter({ hasText: 'Could not refresh the draft.' }).count(),
      0
    )
    console.log(
      '  held board read: dialog releases on success, failure notice with retry, recovery after release'
    )
  } finally {
    release(w, 'draft_order')
    await pat.dispose()
  }
}

async function backdropWheel(browser) {
  const w = newWorld()
  const pat = await open(browser, w, { who: PAT, width: 393 })
  const page = pat.page
  try {
    await liveHeading(page).waitFor()
    await button(page, 'Sam').click()
    await dialogOf(page).waitFor()
    await page.evaluate(() => window.scrollTo(0, 300))
    await page.waitForFunction(() => window.scrollY >= 250)
    const before = await page.evaluate(() => window.scrollY)
    await page.mouse.move(4, 4)
    await page.mouse.wheel(0, 400)
    await page.waitForTimeout(400)
    assert.equal(await page.evaluate(() => window.scrollY), before)
    await page.keyboard.press('Escape')
    await dialogOf(page).waitFor({ state: 'hidden' })
    console.log('  wheel over the dialog backdrop does not scroll the page')
  } finally {
    await pat.dispose()
  }
}

async function completionByCaptainPick(browser) {
  const w = newWorld({ pool: [SAM] })
  const pat = await open(browser, w, { who: PAT, width: 393 })
  const page = pat.page
  try {
    await liveHeading(page).waitFor()
    await confirm(page, 'Sam', 'Pick Sam for Team Blue?')
    await page.getByRole('heading', { name: 'Draft complete', exact: true }).waitFor()
    await wait(page, 'Your team is set.')
    assert.equal(await page.getByText('game starting', { exact: false }).count(), 0)
    await button(page, 'Continue to game').click()
    await page.getByRole('navigation', { name: 'Main' }).waitFor()
    // The Tasks header is the screen title; the person name lives on TeamCard.
    await page.waitForFunction(
      () =>
        document.activeElement?.tagName === 'H1' && document.activeElement.textContent === 'Tasks'
    )
    console.log('  captain completion: summary once, Continue to the Tasks heading')
  } finally {
    await pat.dispose()
  }
}

async function completionByHostAutoPick(browser) {
  const w = newWorld({ pool: [AVERY] })
  const member = await open(browser, w, { who: AVERY, width: 360 })
  const host = await open(browser, w, { width: 393 })
  try {
    await liveHeading(member.page).waitFor()
    await openHostSetup(host.page)
    await confirm(host.page, 'Auto-pick', 'Auto-pick for Team Blue?')
    await member.page.getByRole('heading', { name: 'Draft complete', exact: true }).waitFor()
    await member.page.getByRole('navigation', { name: 'Main' }).waitFor({ timeout: 12_000 })
    assert.equal(
      await member.page.evaluate(() => JSON.parse(localStorage.getItem('csh-session')).teamId),
      BLUE
    )
    await member.page.waitForFunction(() => document.activeElement?.tagName === 'H1')
    console.log('  member completion: live summary, seat sync, auto-advance to the app')
  } finally {
    await member.dispose()
    await host.dispose()
  }
}

async function reloadAfterCompletion(browser) {
  const w = newWorld({ pool: [] })
  startDraft(w)
  const pat = await open(browser, w, { who: PAT, width: 393 })
  try {
    await pat.page.getByRole('navigation', { name: 'Main' }).waitFor()
    assert.equal(
      await pat.page.getByRole('heading', { name: 'Draft complete', exact: true }).count(),
      0
    )
    assert.equal(await button(pat.page, 'Continue to game').count(), 0)
    console.log('  reload after completion: straight to the app, no summary gate')
  } finally {
    await pat.dispose()
  }
}

async function emptyPoolStart(browser) {
  const w = newWorld({ started: false, pool: [] })
  const host = await open(browser, w, { width: 320 })
  try {
    await openHostSetup(host.page)
    await wait(host.page, '0 waiting · 2 teams')
    await confirm(host.page, 'Start picks', 'Start picks and lock the pool?')
    await wait(host.page, 'Draft complete.')
    assert.equal(await button(host.page, 'Start picks').count(), 0)
    assert.equal(w.state.phase, 'complete')
    console.log('  empty pool: start completes the draft instantly, no error')
  } finally {
    await host.dispose()
  }
}

async function reloadMidDraft(browser) {
  const w = newWorld()
  const pat = await open(browser, w, { who: PAT, width: 360 })
  const page = pat.page
  try {
    await liveHeading(page).waitFor()
    await confirm(page, 'Sam', 'Pick Sam for Team Blue?')
    await wait(page, 'Team Red is picking — Jules with a long surname')
    await page.reload()
    await liveHeading(page).waitFor()
    await ownTeam(page).getByRole('listitem').filter({ hasText: 'Sam' }).waitFor()
    await wait(page, 'Team Red is picking — Jules with a long surname')
    assert.equal(await button(page, 'Sam').count(), 0)
    await page.reload()
    await liveHeading(page).waitFor()
    await ownTeam(page).getByRole('listitem').filter({ hasText: 'Sam' }).waitFor()
    assert.deepEqual(pat.errors, [])
    console.log('  reload mid-draft: the draft resumes with the same board')
  } finally {
    await pat.dispose()
  }
}

async function restartReopensTrivia(browser) {
  const w = newWorld()
  const avery = await open(browser, w, { who: AVERY, width: 393 })
  const page = avery.page
  try {
    await liveHeading(page).waitFor()
    restart(w)
    await page.getByRole('heading', { name: 'Fixture trivia?' }).waitFor({ timeout: 8_000 })
    assert.equal(await liveHeading(page).count(), 0)
    startDraft(w)
    publish(w, DRAFT_TABLES)
    await liveHeading(page).waitFor({ timeout: 8_000 })
    console.log('  restart: the draft route yields to trivia, then a new run takes it back')
  } finally {
    await avery.dispose()
  }
}

async function sessionSwitch(browser) {
  const w = newWorld()
  const sam = await open(browser, w, { who: SAM, width: 393 })
  const page = sam.page
  try {
    await liveHeading(page).waitFor()
    hold(w, 'draft_order')
    page.once('dialog', (dialog) => dialog.accept())
    await button(page, 'Leave game').click()
    await page.locator('#person-name').waitFor()
    await page.locator('#person-name').fill('Jules with a long surname')
    await page.locator('main form button[type="submit"]').click()
    await button(page, "That's me — sign in").click()
    release(w, 'draft_order')
    await liveHeading(page).waitFor()
    await wait(page, 'Team Blue is picking — Pat')
    assert.equal(
      await page.evaluate(() => JSON.parse(localStorage.getItem('csh-session')).personId),
      JULES
    )
    console.log('  session switch: a delayed board read cannot cross sessions')
  } finally {
    release(w, 'draft_order')
    await sam.dispose()
  }
}

async function memberRealtime(browser) {
  const w = newWorld()
  const avery = await open(browser, w, { who: AVERY, width: 393 })
  const page = avery.page
  try {
    await liveHeading(page).waitFor()
    act(w, { action: 'draft-pick', personId: PAT, pickPersonId: SAM, turnSeq: w.state.turn_seq })
    await wait(page, 'Pat picked Sam for Team Blue.')
    await wait(page, 'Team Red is picking — Jules with a long surname')
    w.quiet = true
    act(w, { action: 'draft-pick', personId: JULES, pickPersonId: LONG, turnSeq: w.state.turn_seq })
    w.quiet = false
    await teamRegion(page, 'Team Red')
      .getByRole('listitem')
      .filter({ hasText: 'AlexandriettaLongUnbrokenName' })
      .waitFor({ timeout: 4_500 })
    const joins = avery.joins
    avery.closeSockets()
    w.quiet = true
    act(w, { action: 'draft-skip', turnSeq: w.state.turn_seq })
    w.quiet = false
    await wait(page, 'Team Blue is picking — Pat', 12_000)
    assert.ok(avery.joins > joins, 'the draft channel did not rejoin')
    console.log('  member realtime: log fan-out, poll fallback, reconnect resync')
  } finally {
    await avery.dispose()
  }
}

async function pendingOfferBeatsStaleDraft(browser) {
  const w = newWorld()
  w.onboarding = { phase: 'draft', offer: null }
  const avery = await open(browser, w, { who: AVERY, width: 393 })
  const page = avery.page
  try {
    await liveHeading(page).waitFor()
    hold(w, 'draft_state')
    restart(w, { phase: 'offers', offer: pendingOffer() })
    await page
      .getByRole('heading', { name: 'Be a captain?', exact: true })
      .waitFor({ timeout: 8_000 })
    assert.equal(await page.getByRole('heading', { name: 'Stage 1: Choose captains' }).count(), 1)
    assert.equal(await liveHeading(page).count(), 0)
    release(w, 'draft_state')
    await page.getByRole('heading', { name: 'Be a captain?', exact: true }).waitFor()
    assert.equal(await liveHeading(page).count(), 0)
    console.log(
      '  pending offer beats a stale live draft: the offer shows while draft reads are stalled'
    )
  } finally {
    release(w, 'draft_state')
    await avery.dispose()
  }
}

async function restartIssuesOffer(browser) {
  const w = newWorld()
  w.onboarding = { phase: 'draft', offer: null }
  const avery = await open(browser, w, { who: AVERY, width: 360 })
  const page = avery.page
  try {
    await liveHeading(page).waitFor()
    restart(w, { phase: 'offers', offer: pendingOffer() })
    await page
      .getByRole('heading', { name: 'Be a captain?', exact: true })
      .waitFor({ timeout: 8_000 })
    assert.equal(await page.getByRole('heading', { name: 'Stage 1: Choose captains' }).count(), 1)
    assert.equal(await liveHeading(page).count(), 0)
    await fit(page, 360)
    console.log('  draft, restart, offer reappears: the draft returns to stage 1')
  } finally {
    await avery.dispose()
  }
}

const scenarios = [
  ['the Small-team flag never labels a player', smallTeamFlagInvisible],
  ['a flagged captain is never offered another flagged player', flaggedCaptainMissesFlaggedPicks],
  [
    'dialog dismissal focuses the page heading after its opener is removed',
    openerRemovedWhilePicking,
  ],
  ['host setup drives the whole draft', hostDrivesDraft],
  ['captain pick errors stay visible at 320px', captainErrorsAt320],
  ['held board read never traps the dialog', heldReadRecovers],
  ['wheel over the backdrop is contained', backdropWheel],
  ['captain completion gate', completionByCaptainPick],
  ['host auto-pick completion reaches the member', completionByHostAutoPick],
  ['reload after completion skips the summary', reloadAfterCompletion],
  ['empty pool start completes instantly', emptyPoolStart],
  ['reload mid-draft resumes the board', reloadMidDraft],
  ['restart reopens trivia', restartReopensTrivia],
  ['session switch while a read is delayed', sessionSwitch],
  ['member realtime, poll, and reconnect', memberRealtime],
  ['pending offer beats a stale live draft', pendingOfferBeatsStaleDraft],
  ['restart issues an offer after the draft', restartIssuesOffer],
  ['footer row at 390px in light and dark', footerRowAtPhone],
]

const requested = process.argv.slice(2)
const browsers = requested.length ? requested : ['chromium', 'firefox']
const filter = process.env.DRAFT_SCENARIO
try {
  for (const name of browsers) {
    const browser = await playwright[name].launch(
      name === 'chromium' && process.env.CHROME_BIN
        ? { executablePath: process.env.CHROME_BIN }
        : {}
    )
    try {
      console.log(`${name}:`)
      if (!filter) {
        for (const width of [320, 360, 393]) {
          for (const scheme of ['light', 'dark']) await layoutAndPick(browser, width, scheme)
        }
      }
      for (const [label, scenario] of scenarios) {
        if (filter && !label.includes(filter)) continue
        await scenario(browser)
        console.log(`  ok: ${label}`)
      }
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
