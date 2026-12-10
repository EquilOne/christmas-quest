// VITE_SUPABASE_URL=http://127.0.0.1:46150 VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key pnpm build
// PLAYWRIGHT_PATH=/path/to/playwright/index.mjs node tests/browser/draft.browser.mjs [chromium|firefox]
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
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp' }
  try {
    const body = await readFile(new URL(`../../dist${file}`, import.meta.url))
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404).end()
  }
})
const app = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)))
const sb = 'http://127.0.0.1:46150'
const uid = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const [blue, red, pat, jules, sam, avery, long] = Array.from({ length: 7 }, (_, i) => uid(i + 1))
const startTime = '2026-12-09T20:00:00Z'
const hostCode = 'fixture-host-code-123'
const longName = 'AlexandriettaLongUnbrokenName'
const tables = ['draft_state', 'draft_log', 'draft_order', 'draft_pool']

async function fixture(browser, { width = 393, colorScheme = 'light', reducedMotion = 'no-preference', who = pat, started = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 520 }, colorScheme, reducedMotion })
  context.setDefaultTimeout(8_000)
  const db = {
    draft_state: [{ phase: 'draft', cycle: 1, version: 4, turn_seq: 20,
      started_at: started ? startTime : null, current_team_id: started ? blue : null, current_pick_index: 0 }],
    draft_log: [
      { seq: 1, team_id: blue, person_id: pat, action: 'pick', actor: 'Pat' },
      { seq: 2, team_id: red, person_id: jules, action: 'pick', actor: 'Jules' },
    ],
    draft_order: [{ team_id: blue, ordinal: 1 }, { team_id: red, ordinal: 2 }],
    draft_pool: started ? [sam, avery, long].map((id) => ({ person_id: id, small_team: id === avery })) : [],
    teams: [
      { id: red, name: 'Team Red', join_code: 'REDD', captain_person_id: jules, color: '#a11' },
      { id: blue, name: 'Team Blue', join_code: 'BLUE', captain_person_id: pat, color: '#16c' },
    ],
    people: [
      { id: long, name: longName, team_id: null },
      { id: avery, name: 'Avery', team_id: null },
      { id: jules, name: 'Jules with a long surname', team_id: red },
      { id: pat, name: 'Pat', team_id: blue },
      { id: sam, name: 'Sam', team_id: null },
      { id: uid(8), name: 'Late visitor', team_id: null },
    ],
    game_state: [{ id: 1, game_start: null, ended_at: null, soft_limit_minutes: 60, hard_limit_minutes: 90 }],
  }
  const state = db.draft_state[0]
  const calls = []
  const mock = { nextError: null, oldState: null, holdOrder: null, joins: 0 }
  const next = (team) => {
    state.turn_seq++
    state.version++
    state.current_pick_index++
    state.current_team_id = team
    if (!team) state.phase = 'complete'
  }
  const seat = (id, team, actor, action = 'pick') => {
    db.people.find((person) => person.id === id).team_id = team
    db.draft_log.push({ seq: db.draft_log.length + 1, team_id: team, person_id: id, action, actor })
  }
  const headers = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  }
  await context.route(`${sb}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const reply = (json, status = 200) => route.fulfill({ status, headers, json })
    if (url.pathname.endsWith('/host-op')) {
      const body = req.postDataJSON()
      const code = req.headers()['x-host-code']
      calls.push({ body, code })
      if (body.action === 'join-person') {
        const person = db.people.find(({ name }) => name === body.name)
        return reply({ ok: true, created: false, personId: person.id, name: person.name, teamId: person.team_id })
      }
      if (body.action !== 'draft-pick' && code !== hostCode) return reply({ ok: false, error: 'Invalid host code' }, 401)
      if (body.action === 'ping') return reply({ ok: true })
      if (mock.nextError) {
        const error = mock.nextError
        mock.nextError = null
        if (error === 'stale_turn') next(red)
        return reply({ ok: false, error: `${error}: test reason`, code: error }, 409)
      }
      if (body.action === 'start-draft') {
        db.draft_pool = [{ person_id: sam, small_team: false }]
        state.started_at = startTime
        state.turn_seq++
        state.version++
        state.current_team_id = blue
      } else if (body.turnSeq !== state.turn_seq) {
        return reply({ ok: false, error: 'stale_turn: refresh', code: 'stale_turn' }, 409)
      } else if (body.action === 'draft-pick') {
        seat(body.pickPersonId, blue, 'Pat')
        next(red)
      } else if (body.action === 'draft-skip') {
        next(blue)
      } else if (body.action === 'draft-auto-pick') {
        seat(sam, blue, 'host', 'auto')
        next(null)
      }
      return reply({ ok: true, turnSeq: state.turn_seq })
    }
    const table = url.pathname.split('/').at(-1)
    const id = url.searchParams.get('id')?.slice(3)
    const rows = table === 'draft_state' && mock.oldState ? [mock.oldState] : db[table] ?? []
    const selected = id ? rows.filter((row) => String(row.id) === id) : rows
    if (table === 'draft_order' && mock.holdOrder) {
      const hold = mock.holdOrder
      mock.holdOrder = null
      await hold()
      return reply(selected).catch(() => {})
    }
    return reply(req.headers().accept?.includes('vnd.pgrst.object') ? selected[0] ?? null : selected)
  })

  let socket
  let topic
  let joinRef
  let bindings = []
  await context.routeWebSocket(`${sb.replace('http:', 'ws:')}/realtime/v1/websocket*`, (ws) => {
    socket = ws
    ws.onMessage((raw) => {
      const message = JSON.parse(raw)
      const [joined, ref, channel, event, payload] = Array.isArray(message)
        ? message : [message.join_ref, message.ref, message.topic, message.event, message.payload]
      const changes = (payload?.config?.postgres_changes ?? []).map((filter, i) => ({ id: i + 1, ...filter }))
      if (channel.startsWith('realtime:draft:') && event === 'phx_join') {
        topic = channel
        joinRef = joined
        bindings = changes
        mock.joins++
      }
      const reply = { status: 'ok', response: event === 'phx_join' ? { postgres_changes: changes } : {} }
      ws.send(JSON.stringify(Array.isArray(message)
        ? [joined, ref, channel, 'phx_reply', reply]
        : { join_ref: joined, ref, topic: channel, event: 'phx_reply', payload: reply }))
    })
  })
  const notify = (table) => {
    const id = bindings.find((binding) => binding.table === table)?.id
    assert.ok(id, `subscription missing for ${table}`)
    const data = { schema: 'public', table, type: 'UPDATE', columns: [], record: {}, old_record: {} }
    socket.send(JSON.stringify([joinRef, null, topic, 'postgres_changes', { ids: [id], data }]))
  }
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const person = db.people.find((row) => row.id === who)
  await page.addInitScript((person) => {
    localStorage.setItem('csh-session', JSON.stringify({ personId: person.id, personName: person.name, teamId: person.team_id }))
    document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '32px' })
  }, person)
  await page.goto(app)
  const dispose = async () => { await context.close(); assert.deepEqual(errors, []) }
  return { page, db, state, calls, mock, next, seat, notify, dispose, closeSocket: () => socket.close(), bindings: () => bindings }
}

const wait = (page, text, timeout = 8_000) => page.getByText(text, { exact: true }).first().waitFor({ timeout })
const button = (page, name) => page.getByRole('button', { name, exact: true })
const dialog = (page) => page.getByRole('dialog')
const own = (page) => page.getByRole('region', { name: 'Your team', exact: true })
const confirm = async (page, opener, prompt) => {
  await button(page, opener).click()
  await page.getByRole('dialog', { name: prompt, exact: true }).waitFor()
  await dialog(page).getByRole('button', { name: 'Confirm' }).click()
  await dialog(page).waitFor({ state: 'hidden' })
}
const fit = async (page, width) => {
  assert.deepEqual(await page.evaluate(() => ({
    font: getComputedStyle(document.documentElement).fontSize,
    scroll: document.documentElement.scrollWidth,
    width: innerWidth,
  })), { font: '32px', scroll: width, width })
}

async function layoutAndPick(browser, width, colorScheme) {
  const reducedMotion = colorScheme === 'dark' ? 'reduce' : 'no-preference'
  const { page, calls, dispose } = await fixture(browser, { width, colorScheme, reducedMotion })
  try {
    await page.getByRole('heading', { name: 'Available players (3)' }).waitFor()
    await own(page).getByText('Pat (captain)').waitFor()
    await page.getByRole('region', { name: 'Team Red', exact: true }).getByText('Jules with a long surname (captain)').waitFor()
    assert.equal(await page.getByText('Late visitor', { exact: true }).count(), 0)
    assert.equal(await button(page, 'Skip pick').count(), 0)
    await fit(page, width)
    assert.ok(await page.locator('.pool-grid button').evaluateAll((nodes) =>
      nodes.every((node) => node.getBoundingClientRect().height >= 44)))
    const search = page.getByRole('searchbox', { name: 'Search players' })
    await search.fill('zz')
    await wait(page, 'No matching players.')
    await search.fill('sAM')
    assert.equal(await page.locator('.pool-grid button').count(), 1)
    await page.keyboard.press('Tab')
    assert.ok(await button(page, 'Sam').evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Enter')
    await page.getByRole('dialog', { name: 'Pick Sam for Team Blue?' }).waitFor()
    assert.ok(await dialog(page).getByRole('button', { name: 'Cancel' }).evaluate((el) => el === document.activeElement))
    const box = await dialog(page).boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= width)
    await page.keyboard.press('Escape')
    await dialog(page).waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.activeElement?.classList.contains('player'))
    await page.keyboard.press('Enter')
    await dialog(page).waitFor()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await dialog(page).waitFor({ state: 'hidden' })
    assert.deepEqual(calls, [{ body: { action: 'draft-pick', personId: pat, pickPersonId: sam, turnSeq: 20 }, code: undefined }])
    await wait(page, 'Pat picked Sam for Team Blue.')
    await wait(page, 'Waiting for Team Red.')
    assert.equal(await button(page, 'Sam').count(), 0)
    await page.waitForFunction(() => document.activeElement?.id === 'draft-search')
    const chip = own(page).getByRole('listitem').filter({ hasText: 'Sam' })
    assert.match(await chip.evaluate((el) => getComputedStyle(el).animationName), reducedMotion === 'reduce' ? /draft-fade/ : /draft-arrival/)
    await fit(page, width)
    console.log(`  ${width}px / 32px ${colorScheme}: layout, keyboard, pick, ${reducedMotion} animation`)
  } finally { await dispose() }
}

async function hostAndStale(browser) {
  const { page, calls, state, mock, notify, bindings, dispose } = await fixture(browser, { started: false })
  try {
    await wait(page, 'Waiting for the host to start the draft.')
    assert.equal(await button(page, 'Start draft').count(), 0)
    await page.getByLabel('Host code').fill(hostCode)
    await button(page, 'Unlock draft controls').click()
    await confirm(page, 'Start draft', 'Start the draft and lock the pool?')
    const before = { ...state }
    assert.equal(before.turn_seq, 21)
    for (const [code, reason] of [
      ['full', 'This team has no seat for that player. Try someone else.'],
      ['flagged_spread', 'Small-team players must go to different teams first.'],
      ['would_strand', 'That pick would leave someone without a seat.'],
    ]) {
      mock.nextError = code
      await confirm(page, 'Sam', 'Pick Sam for Team Blue?')
      await page.getByRole('alert').filter({ hasText: reason }).waitFor()
      assert.ok(await button(page, 'Sam').isEnabled())
    }
    mock.nextError = 'stale_turn'
    await confirm(page, 'Sam', 'Pick Sam for Team Blue?')
    await wait(page, 'The turn changed. Check who is picking before trying again.')
    await wait(page, 'Waiting for Team Red.')
    assert.ok(await button(page, 'Sam').isDisabled())
    assert.deepEqual(bindings().map(({ table }) => table), tables)
    const fulfilled = page.waitForResponse((response) => response.url().includes('/draft_state?') && response.ok())
    mock.oldState = before
    notify('draft_state')
    await fulfilled
    mock.oldState = null
    await wait(page, 'Waiting for Team Red.')
    await confirm(page, 'Skip pick', "Skip Team Red's pick?")
    await confirm(page, 'Auto-pick', 'Auto-pick for Team Blue?')
    await wait(page, 'The host picked Sam for Team Blue.')
    await page.getByRole('heading', { name: 'Draft complete — game starting!' }).waitFor()
    await own(page).getByText('Sam', { exact: true }).waitFor()
    assert.deepEqual(calls.slice(-2), [
      { body: { action: 'draft-skip', turnSeq: 22 }, code: hostCode },
      { body: { action: 'draft-auto-pick', turnSeq: 23 }, code: hostCode },
    ])
    await button(page, 'Continue to game').click()
    await page.getByRole('navigation', { name: 'Main' }).waitFor()
    console.log('  start, capacity/spread/strand notices, stale turn, host skip/auto-pick, captain summary')
  } finally { await dispose() }
}

async function memberAndSync(browser) {
  const { page, state, mock, next, seat, notify, closeSocket, dispose } = await fixture(browser, { who: sam })
  try {
    await wait(page, 'Waiting for Team Blue.')
    assert.equal(await own(page).count(), 0)
    assert.ok(await button(page, 'Sam').isDisabled())
    await page.getByRole('region', { name: 'Team Blue', exact: true }).waitFor()
    await page.getByRole('region', { name: 'Team Red', exact: true }).waitFor()
    const read = page.waitForResponse((response) => response.url().includes('/draft_state?'))
    next(red)
    notify('draft_log')
    await read
    await wait(page, 'Waiting for Team Red.', 1_500)
    next(blue)
    await wait(page, 'Waiting for Team Blue.', 5_000)
    const joins = mock.joins
    next(red)
    await closeSocket()
    await wait(page, 'Waiting for Team Red.')
    assert.ok(mock.joins > joins, 'draft channel did not rejoin')
    seat(sam, red, 'Jules')
    next(null)
    assert.equal(state.phase, 'complete')
    notify('draft_state')
    await page.getByRole('heading', { name: 'Draft complete — game starting!' }).waitFor()
    await own(page).getByText('Sam', { exact: true }).waitFor()
    await page.getByRole('navigation', { name: 'Main' }).waitFor()
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('csh-session')).teamId), red)
    console.log('  spectator realtime, poll fallback, reconnect rejoin, member auto-handoff and seat reconcile')
  } finally { await dispose() }
}

async function sessionSwitch(browser) {
  const { page, mock, next, notify, dispose } = await fixture(browser)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  try {
    await button(page, 'Sam').waitFor()
    mock.holdOrder = () => { started.resolve(); return release.promise }
    notify('draft_order')
    await started.promise
    page.once('dialog', (dialog) => dialog.accept())
    await button(page, 'Leave game').click()
    next(red)
    const name = page.getByLabel('Your name')
    await name.fill('Jules with a long surname')
    await name.press('Enter')
    await button(page, "That's me — sign in").click()
    await own(page).getByRole('heading', { name: 'Team Red' }).waitFor()
    release.resolve()
    await wait(page, 'Team Red is picking — Jules with a long surname')
    assert.ok(await button(page, 'Sam').isEnabled())
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('csh-session')).personId), jules)
    console.log('  delayed draft read across leave and rejoin')
  } finally {
    release.resolve()
    await dispose()
  }
}

try {
  for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['chromium', 'firefox']) {
    const browser = await playwright[name].launch(name === 'chromium' ? { executablePath: '/usr/bin/chromium' } : {})
    try {
      console.log(`${name}:`)
      for (const width of [320, 360, 393]) {
        for (const theme of ['light', 'dark']) await layoutAndPick(browser, width, theme)
      }
      await hostAndStale(browser)
      await memberAndSync(browser)
      await sessionSwitch(browser)
    } finally { await browser.close() }
  }
} finally { server.close() }
