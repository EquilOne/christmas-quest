// P-1512 check-in map pills: browser suite (fixture build and Playwright setup
// as in tests/browser/README.md).
//
//   node tests/browser/map-pills.browser.mjs [--browser chromium|firefox]
//
// P-1583/GH #59: the check-ins panel is an overlay bottom sheet inside
// .map-wrap (collapsed peek, expanded ~70dvh cap, internal list scroll,
// hidden+inert list while collapsed) and the pill/bubble/realtime/tile
// coverage below runs around it.
import { createServer } from 'node:http'
import { readFile, realpath } from 'node:fs/promises'
import { existsSync, globSync } from 'node:fs'
import { extname, join, resolve, dirname, sep } from 'node:path'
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

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_PATH) {
    return import(pathToFileURL(resolve(process.env.PLAYWRIGHT_PATH)).href)
  }
  try {
    return await import('playwright')
  } catch {}
  const candidates = globSync(join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs'))
  for (const p of candidates) {
    try {
      return await import(pathToFileURL(p).href)
    } catch {}
  }
  throw new Error(
    'playwright module not found — set PLAYWRIGHT_PATH to a playwright/index.mjs ' +
      '(e.g. from `pnpm add -g playwright`) or install it resolvable from the repo'
  )
}

const { chromium, firefox } = await loadPlaywright()

const dist = resolve(await realpath(repoRoot), 'dist')
if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/index.html missing — build first (README: fixture-env pnpm build)')
  process.exit(1)
}

const SUPABASE_ORIGIN = 'http://127.0.0.1:46150' // baked into the fixture build
const PERSON_ID = '33333333-3333-4333-8333-333333333333'
const MAP_TOPIC = 'realtime:map'

const RED = {
  id: '11111111-1111-4111-8111-111111111111',
  name: null,
  color: '#a61b1b',
  join_code: 'RED1',
  captain_person_id: null,
  created_at: '2026-12-01T00:00:00Z',
}
const SNOW = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Snow Owls',
  color: '#1d3a63',
  join_code: 'SNW1',
  captain_person_id: null,
  created_at: '2026-12-01T00:00:00Z',
}
const EGGNOG = {
  id: '44444444-4444-4444-8444-444444444444',
  name: null,
  color: '#e9d8a6',
  join_code: 'EGG1',
  captain_person_id: null,
  created_at: '2026-12-01T00:00:00Z',
}

const TREE = {
  id: 'aaaaaaaa-0000-4000-8000-000000000001',
  title: 'Find a tree',
  category: 'sightings',
  difficulty: 'easy',
  points: 10,
  description: '',
  lat: null,
  lng: null,
  created_at: '2026-12-01T00:00:00Z',
}
const SLED = {
  id: 'aaaaaaaa-0000-4000-8000-000000000002',
  title: 'Hunt the sled',
  category: 'fetch',
  difficulty: 'medium',
  points: 25,
  description: '',
  lat: null,
  lng: null,
  created_at: '2026-12-01T00:00:00Z',
}
const DANCE = {
  id: 'aaaaaaaa-0000-4000-8000-000000000003',
  title: 'Dance now',
  category: 'challenges',
  difficulty: 'hard',
  points: 50,
  description: '',
  lat: null,
  lng: null,
  created_at: '2026-12-01T00:00:00Z',
}
const MYSTERY = {
  id: 'aaaaaaaa-0000-4000-8000-000000000004',
  title: 'Mystery task',
  category: 'mystery',
  difficulty: 'easy',
  points: 10,
  description: '',
  lat: null,
  lng: null,
  created_at: '2026-12-01T00:00:00Z',
}

const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString()

function buildTables() {
  return {
    people: [
      {
        id: PERSON_ID,
        name: 'Fixture Player',
        name_key: 'fixture player',
        team_id: RED.id,
        small_team: false,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    teams: [RED, SNOW, EGGNOG].map((t) => ({ ...t })),
    tasks: [TREE, SLED, DANCE, MYSTERY].map((t) => ({ ...t })),
    categories: [
      { id: 'c-1', name: 'fetch', display_order: 1 },
      { id: 'c-2', name: 'sightings', display_order: 2 },
      { id: 'c-3', name: 'challenges', display_order: 3 },
    ],
    game_state: [
      {
        id: 1,
        game_start: null,
        ended_at: null,
        soft_limit_minutes: 60,
        hard_limit_minutes: 90,
        results_exported_at: null,
      },
    ],
    submissions: [
      {
        id: 'sub-a',
        team_id: RED.id,
        task_id: TREE.id,
        person_id: PERSON_ID,
        person_name: 'Ada',
        status: 'approved',
        lat: 47.6062,
        lng: -122.3321,
        created_at: minutesAgo(40),
        revision: 1,
      },
      {
        id: 'sub-c',
        team_id: RED.id,
        task_id: SLED.id,
        person_id: PERSON_ID,
        person_name: 'Grace',
        status: 'approved',
        lat: 47.6062,
        lng: -122.3321,
        created_at: minutesAgo(30),
        revision: 1,
      },
      {
        id: 'sub-b',
        team_id: SNOW.id,
        task_id: DANCE.id,
        person_id: PERSON_ID,
        person_name: 'Linus',
        status: 'flagged',
        lat: 47.608,
        lng: -122.329,
        created_at: minutesAgo(20),
        revision: 2,
      },
      {
        id: 'sub-f',
        team_id: EGGNOG.id,
        task_id: MYSTERY.id,
        person_id: PERSON_ID,
        person_name: 'Mabel',
        status: 'approved',
        lat: 47.604,
        lng: -122.336,
        created_at: minutesAgo(10),
        revision: 1,
      },
      {
        id: 'sub-d',
        team_id: SNOW.id,
        task_id: TREE.id,
        person_id: PERSON_ID,
        person_name: 'Rita',
        status: 'rejected',
        lat: 47.61,
        lng: -122.34,
        created_at: minutesAgo(5),
        revision: 1,
      },
      {
        id: 'sub-e',
        team_id: SNOW.id,
        task_id: SLED.id,
        person_id: PERSON_ID,
        person_name: 'Nick',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: minutesAgo(4),
        revision: 1,
      },
    ],
  }
}

function filterRows(rows, searchParams) {
  return rows.filter((row) =>
    [...searchParams].every(([key, value]) => {
      if (['select', 'order', 'limit', 'offset', 'or'].includes(key) || !value.startsWith('eq.'))
        return true
      return String(row[key]) === value.slice(3)
    })
  )
}

const CHECK_IN_IDS = ['sub-a', 'sub-c', 'sub-b', 'sub-f']
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR2oAAAAASUVORK5CYII=',
  'base64'
)

const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname
    const file = resolve(dist, path === '/' ? 'index.html' : path.slice(1))
    if (!file.startsWith(dist + sep)) {
      res.writeHead(400).end()
      return
    }
    const canonicalFile = await realpath(file)
    if (!canonicalFile.startsWith(dist + sep)) {
      res.writeHead(400).end()
      return
    }
    const bytes = await readFile(canonicalFile)
    const mime = {
      '.html': 'text/html',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.webp': 'image/webp',
    }[extname(file)]
    res.writeHead(200, { 'content-type': mime ?? 'application/octet-stream' }).end(bytes)
  } catch {
    res.writeHead(404).end()
  }
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const origin = `http://127.0.0.1:${server.address().port}`

function check(name, value) {
  if (!value) throw new Error(name)
}

async function waitUntil(page, label, predicate, arg = null, timeout = 8000) {
  try {
    await page.waitForFunction(predicate, arg, { timeout })
  } catch (e) {
    throw new Error(`${label}: timed out after ${timeout}ms (${e.message.split('\n')[0]})`)
  }
}

const pill = (page, id) => page.locator(`.map-pill[data-check-in="${id}"]`)
const listItem = (page, id) => page.locator(`.check-in-item[data-check-in="${id}"]`)
const dialog = (page) => page.getByRole('dialog')
const toggle = (page) => page.locator('#check-ins-heading')

async function activate(browserType, locator) {
  await locator.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }))
  if (browserType === 'chromium') await locator.tap()
  else await locator.click()
}

async function clickCentered(locator) {
  await locator.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }))
  await locator.click()
}

// --- sheet helpers ---------------------------------------------------------

const expandedOf = (page) =>
  page.evaluate(() => document.querySelector('#check-ins-heading')?.getAttribute('aria-expanded'))

async function waitExpanded(page, label, value) {
  await waitUntil(
    page,
    label,
    (v) => document.querySelector('#check-ins-heading')?.getAttribute('aria-expanded') === v,
    value
  )
}

async function sheetState(page) {
  return page.evaluate(() => {
    const t = document.querySelector('#check-ins-heading')
    const l = document.querySelector('#map-check-in-list')
    const s = document.querySelector('.check-ins')
    const lane = document.querySelector('.sheet-lane')
    return {
      expanded: t?.getAttribute('aria-expanded') ?? null,
      controls: t?.getAttribute('aria-controls') ?? null,
      label: t ? t.textContent.trim().replace(/\s+/g, ' ') : null,
      handle: Boolean(t?.querySelector('.sheet-handle')),
      hidden: l ? l.hidden : null,
      inert: l ? l.inert : null,
      display: l ? getComputedStyle(l).display : null,
      list: l ? { top: l.scrollTop, height: l.clientHeight, content: l.scrollHeight } : null,
      sheet: s ? s.getBoundingClientRect().toJSON() : null,
      lane: lane ? lane.getBoundingClientRect().toJSON() : null,
    }
  })
}

// The sheet animates block-size (180ms); wait for two identical rects.
async function waitSettled(page, selector, timeout = 4000) {
  const start = Date.now()
  let prev = null
  while (Date.now() - start < timeout) {
    const cur = await page.evaluate((sel) => {
      const el = document.querySelector(sel)
      return el ? JSON.stringify(el.getBoundingClientRect().toJSON()) : null
    }, selector)
    if (cur !== null && cur === prev) return
    prev = cur
    await page.waitForTimeout(60)
  }
  throw new Error(`${selector}: never settled`)
}

async function expandSheet(page, label) {
  if ((await expandedOf(page)) === 'true') return
  await toggle(page).click()
  await waitUntil(page, `${label}: sheet expands`, () => {
    const t = document.querySelector('#check-ins-heading')
    const l = document.querySelector('#map-check-in-list')
    return t?.getAttribute('aria-expanded') === 'true' && l && !l.hidden
  })
  await waitSettled(page, '.check-ins')
}

async function collapseSheet(page, label) {
  if ((await expandedOf(page)) !== 'true') return
  await toggle(page).click()
  await waitUntil(
    page,
    `${label}: sheet collapses`,
    () => document.querySelector('#check-ins-heading')?.getAttribute('aria-expanded') === 'false'
  )
  await waitSettled(page, '.check-ins')
}

// Rects used by the sheet, the map band and the shell nav.
async function layout(page) {
  return page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel)
      return el ? el.getBoundingClientRect().toJSON() : null
    }
    return {
      canvas: rect('.map-canvas'),
      controls: rect('.leaflet-control-container'),
      sheet: rect('.check-ins'),
      nav: rect('.bottom-nav'),
      wrap: rect('.map-wrap'),
      doc: document.documentElement.scrollWidth,
      scrollY,
    }
  })
}

// Numeric computed z-index, resolving `auto` to the nearest painted ancestor so
// the sheet (z-index:auto inside .sheet-lane) compares as its lane layer. Used
// as a relational check only — no layer constants are asserted.
async function zIndexes(page) {
  return page.evaluate(() => {
    const num = (el) => {
      for (let node = el; node; node = node.parentElement) {
        const value = parseFloat(getComputedStyle(node).zIndex)
        if (Number.isFinite(value)) return value
      }
      return 0
    }
    const of = (sel) => {
      const el = document.querySelector(sel)
      return el ? num(el) : null
    }
    return {
      pill: of('[role="timer"]'),
      bubble: of('.map-bubble'),
      sheet: of('.check-ins'),
      lane: of('.sheet-lane'),
      markerPane: of('.leaflet-marker-pane'),
    }
  })
}

async function hitAt(page, x, y) {
  return page.evaluate(
    ([px, py]) => {
      const el = document.elementFromPoint(px, py)
      if (!el) return null
      const cls = typeof el.className === 'string' ? el.className : ''
      return {
        tag: el.tagName,
        id: el.id,
        cls,
        inToggle: Boolean(el.closest('#check-ins-heading')),
        inList: Boolean(el.closest('#map-check-in-list')),
        inItem: Boolean(el.closest('.check-in-item')),
        inPill: Boolean(el.closest('.map-pill')),
        inBubble: Boolean(el.closest('.map-bubble')),
        inNav: Boolean(el.closest('.bottom-nav')),
        inZoom: Boolean(el.closest('.leaflet-control-zoom')),
        inAttrib: Boolean(el.closest('.leaflet-control-attribution')),
        inCanvas: Boolean(el.closest('.map-canvas')),
      }
    },
    [Math.round(x), Math.round(y)]
  )
}

// Center of the toggle's visible label text (not just the box center): the
// pill can overlap the peek's lower padding at 200% text.
async function labelHit(page) {
  const point = await page.evaluate(() => {
    const t = document.querySelector('#check-ins-heading')
    const nodes = [...t.childNodes].filter(
      (n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim()
    )
    const range = document.createRange()
    range.selectNodeContents(nodes.at(-1))
    const box = range.getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
  })
  return hitAt(page, point.x, point.y)
}

async function findMapPoint(page) {
  return page.evaluate(() => {
    const r = document.querySelector('.map-canvas').getBoundingClientRect()
    const sheetTop = document.querySelector('.check-ins')?.getBoundingClientRect().top ?? r.bottom
    const top = Math.max(r.top, 0)
    const bottom = Math.min(r.bottom, innerHeight, sheetTop)
    for (const [fx, fy] of [
      [0.5, 0.5],
      [0.4, 0.6],
      [0.6, 0.45],
      [0.3, 0.7],
      [0.7, 0.55],
    ]) {
      const px = Math.round(r.left + r.width * fx)
      const py = Math.round(top + (bottom - top) * fy)
      const el = document.elementFromPoint(px, py)
      if (el?.closest('.map-canvas') && !el.closest('.leaflet-control-container')) return { px, py }
    }
    return null
  })
}

// Chromium only: real compositor touch via CDP.
async function cdpTouchDrag(cdp, x, start, end, steps = 12) {
  const point = (y) => ({ x, y, id: 1, radiusX: 1, radiusY: 1, force: 1 })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(start)] })
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [point(Math.round(start + (end - start) * (i / steps)))],
    })
    await new Promise((r) => setTimeout(r, 16))
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function cdpTouchCancel(cdp, x, start, end, steps = 6) {
  const point = (y) => ({ x, y, id: 1, radiusX: 1, radiusY: 1, force: 1 })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(start)] })
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [point(Math.round(start + (end - start) * (i / steps)))],
    })
    await new Promise((r) => setTimeout(r, 16))
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
}

async function openMap(
  browserType,
  browser,
  {
    width,
    height = 700,
    rootFont = 16,
    scheme = 'light',
    failTiles = false,
    tables = buildTables(),
  }
) {
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme: scheme,
    permissions: ['geolocation'],
    geolocation: { latitude: 47.6062, longitude: -122.3321, accuracy: 12 },
  })
  context.setDefaultTimeout(10_000)
  await context.route('**/*', async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    if (u.origin === origin) return route.continue()
    if (u.origin === SUPABASE_ORIGIN) {
      const h = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
      }
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
      const list = u.searchParams.has('or')
        ? []
        : filterRows(tables[u.pathname.split('/').pop()] ?? [], u.searchParams)
      const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
      return route.fulfill({
        status: 200,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify(single ? (list[0] ?? null) : list),
      })
    }
    if (u.hostname === 'tile.openstreetmap.org') {
      if (failTiles) return route.abort()
      return route.fulfill({ status: 200, contentType: 'image/png', body: pixel })
    }
    return route.abort()
  })

  const sockets = []
  let mapBindings = null
  let vsnArray = false
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    sockets.push(ws)
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      vsnArray = Array.isArray(m)
      const [joinRef, ref, topic, event, payload] = vsnArray
        ? m
        : [m.join_ref, m.ref, m.topic, m.event, m.payload]
      if (event === 'heartbeat')
        return reply(ws, vsnArray, joinRef, ref, 'phx_reply', 'phoenix', {
          status: 'ok',
          response: {},
        })
      if (event !== 'phx_join') return
      const filters = payload?.config?.postgres_changes ?? []
      const bindings = filters.map((f, i) => ({ id: i + 1, ...f }))
      if (topic === MAP_TOPIC) mapBindings = bindings
      reply(ws, vsnArray, joinRef, ref, 'phx_reply', topic, {
        status: 'ok',
        response: { postgres_changes: bindings },
      })
    })
  })
  const pushMapChange = (bindingIndex, data) => {
    const ws = sockets.at(-1)
    const id = mapBindings[bindingIndex].id
    const columns = [{ name: 'id', type: 'uuid' }]
    const payload = {
      ids: [id],
      data: {
        schema: 'public',
        commit_timestamp: new Date().toISOString(),
        errors: null,
        columns,
        ...data,
      },
    }
    if (vsnArray) ws.send(JSON.stringify([null, null, MAP_TOPIC, 'postgres_changes', payload]))
    else
      ws.send(
        JSON.stringify({
          topic: MAP_TOPIC,
          event: 'postgres_changes',
          payload,
          ref: null,
          join_ref: null,
        })
      )
  }

  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  await page.addInitScript(
    ({ team, rootFont, personId }) => {
      localStorage.setItem(
        'csh-session',
        JSON.stringify({
          teamId: team.id,
          teamCode: team.join_code,
          personId,
          personName: 'Fixture Player',
        })
      )
      // P-1623: decline the notification opt-in up front. The card is fixed
      // over the bottom of the screen and would intercept the Map nav button
      // (and the last task card); seeding the stored answer is deterministic.
      localStorage.setItem(`cq:push-prompt:${personId}`, 'pre:declined')
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${rootFont}px`
      })
    },
    { team: RED, rootFont, personId: PERSON_ID }
  )
  await page.goto(origin)
  await page.locator('.task-open').last().waitFor()
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await page.locator('.map-canvas.leaflet-container').waitFor({ state: 'attached' })
  await waitUntil(
    page,
    'check-in pills render',
    (n) => document.querySelectorAll('.map-pill').length === n,
    CHECK_IN_IDS.length
  )
  const cdp = browserType === 'chromium' ? await context.newCDPSession(page) : null
  return { context, page, cdp, tables, pushMapChange, pageErrors }
}

async function auditRender(page, width, label) {
  const pills = await page.evaluate(() =>
    [...document.querySelectorAll('.map-pill')].map((el) => {
      const r = el.getBoundingClientRect()
      return {
        id: el.dataset.checkIn,
        tag: el.tagName,
        w: r.width,
        h: r.height,
        expanded: el.getAttribute('aria-expanded'),
        hasIcon: Boolean(el.querySelector('[data-pill-icon] svg[aria-hidden="true"]')),
        label: el.getAttribute('aria-label'),
      }
    })
  )
  check(
    `${label}: pill ids ${JSON.stringify(pills.map((p) => p.id))}`,
    CHECK_IN_IDS.every((id) => pills.some((p) => p.id === id)) &&
      pills.length === CHECK_IN_IDS.length
  )
  for (const p of pills) {
    check(`${label}: ${p.id} is a native button`, p.tag === 'BUTTON')
    check(`${label}: ${p.id} hit target ${p.w}x${p.h} >= 44`, p.w >= 44 && p.h >= 44)
    check(`${label}: ${p.id} carries its category icon`, p.hasIcon)
    check(`${label}: ${p.id} starts collapsed`, p.expanded === 'false')
    check(`${label}: ${p.id} has an accessible name`, Boolean(p.label))
  }
  const overflow = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    list: [...document.querySelectorAll('.check-in-item')].some(
      (el) => el.scrollWidth > el.clientWidth + 1
    ),
  }))
  check(`${label}: no horizontal overflow (${overflow.doc} > ${width})`, overflow.doc <= width)
  check(`${label}: list items do not overflow`, !overflow.list)
  const items = await page.locator('.check-in-item').count()
  check(`${label}: list lists every eligible check-in (${items})`, items === CHECK_IN_IDS.length)
  const ownMarkers = await page.evaluate(() => ({
    pills: [...document.querySelectorAll('.map-pill')]
      .filter((el) => el.querySelector('.map-pill-own'))
      .map((el) => [
        el.dataset.checkIn,
        el.getAttribute('aria-label'),
        el.querySelector('.map-pill-own').textContent.trim(),
      ])
      .sort(),
    rows: [...document.querySelectorAll('.check-in-item')]
      .filter((el) => el.querySelector('.own-team-tag'))
      .map((el) => [el.dataset.checkIn, el.querySelector('.own-team-tag').textContent.trim()])
      .sort(),
  }))
  check(
    `${label}: own-team pills carry the visible marker and accessible prefix`,
    JSON.stringify(ownMarkers.pills) ===
      JSON.stringify([
        ['sub-a', 'Your team, Team Holly: Find a tree', 'You'],
        ['sub-c', 'Your team, Team Holly: Hunt the sled', 'You'],
      ])
  )
  check(
    `${label}: own-team list rows carry the visible marker`,
    JSON.stringify(ownMarkers.rows) ===
      JSON.stringify([
        ['sub-a', 'Your team'],
        ['sub-c', 'Your team'],
      ])
  )
  for (const [id, initial, ink, background] of [
    ['sub-f', 'E', 'rgb(28, 25, 23)', 'rgb(233, 216, 166)'],
    ['sub-b', 'S', 'rgb(255, 255, 255)', 'rgb(29, 58, 99)'],
  ]) {
    for (const badge of [
      pill(page, id).locator('.map-pill-team'),
      listItem(page, id).locator('.ci-team'),
    ]) {
      const actual = await badge.evaluate((el) => {
        const style = getComputedStyle(el)
        return { initial: el.textContent, ink: style.color, background: style.backgroundColor }
      })
      check(
        `${label}: ${id} team badge renders the intended ink`,
        actual.initial === initial && actual.ink === ink && actual.background === background
      )
    }
  }

  // P-1583 sheet: peek handle + count, aria wiring, collapsed list hidden and
  // inert, sheet clear of the nav, and the toggle/label still hit-testable.
  const collapsed = await sheetState(page)
  check(
    `${label}: peek shows the handle and count (${collapsed.label})`,
    collapsed.handle && collapsed.label === `Check-ins (${CHECK_IN_IDS.length})`
  )
  check(
    `${label}: toggle reports collapsed and controls the list`,
    collapsed.expanded === 'false' && collapsed.controls === 'map-check-in-list'
  )
  check(
    `${label}: collapsed list is hidden and inert`,
    collapsed.hidden === true && collapsed.inert === true && collapsed.display === 'none'
  )
  // The peek is bottom-aligned in its lane. At 200% text on a 350px-tall
  // viewport with a pinned nav (393px) the lane is shorter than the peek, so
  // the peek rides up over the control row — a known P-1583 limit recorded in
  // the README, not asserted. What must hold here is that the sheet never
  // covers the nav and the toggle keeps its hit target.
  check(
    `${label}: peek is bottom-aligned in the sheet lane`,
    collapsed.sheet.bottom <= collapsed.lane.bottom + 1
  )
  const peekLayout = await layout(page)
  check(
    `${label}: collapsed sheet does not cover the nav (${JSON.stringify(peekLayout.nav)})`,
    peekLayout.sheet.bottom <= peekLayout.nav.top + 0.5
  )
  check(
    `${label}: toggle hit target resolves to the toggle`,
    (await hitAt(page, ...(await togglePoint(page))))?.inToggle === true
  )
  check(`${label}: toggle label is hit-testable`, (await labelHit(page))?.inToggle === true)
  // At 320x350/200% the pill overlaps the peek's lower padding (see README);
  // the sheet still clears the nav and the toggle still owns its hit target,
  // which is what this matrix asserts.

  await expandSheet(page, label)
  const expanded = await sheetState(page)
  check(
    `${label}: expanded list is visible and interactive`,
    expanded.expanded === 'true' &&
      expanded.hidden === false &&
      expanded.inert === false &&
      expanded.display !== 'none'
  )
  const expandedLayout = await layout(page)
  check(
    `${label}: expanded sheet stays clear of the nav`,
    expandedLayout.sheet.bottom <= expandedLayout.nav.top + 0.5
  )
  check(
    `${label}: expanded sheet never exceeds the 70dvh cap`,
    expandedLayout.sheet.height <= Math.round(0.7 * expandedLayout.canvas.height) + 2
  )
  check(
    `${label}: no horizontal overflow while expanded (${expandedLayout.doc} > ${width})`,
    expandedLayout.doc <= width
  )
  const listOverflow = await page.evaluate(() =>
    [...document.querySelectorAll('.check-in-item')].some(
      (el) => el.scrollWidth > el.clientWidth + 1
    )
  )
  check(`${label}: expanded list items do not overflow`, !listOverflow)
  await collapseSheet(page, label)
  check(`${label}: collapse restores the peek`, (await sheetState(page)).expanded === 'false')
  return pills
}

async function togglePoint(page) {
  const box = await toggle(page).boundingBox()
  return [box.x + box.width / 2, box.y + box.height / 2]
}

async function runMatrix(browserType, browser) {
  const out = []
  for (const scheme of ['light', 'dark']) {
    for (const width of [320, 360, 393]) {
      const label = `${browserType} ${width}px 32px ${scheme}`
      const { context, page, pageErrors } = await openMap(browserType, browser, {
        width,
        height: 350,
        rootFont: 32,
        scheme,
      })
      try {
        await auditRender(page, width, label)
        check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
        out.push(label)
      } finally {
        await context.close()
      }
    }
  }
  return out
}

async function runInteractions(browserType, browser) {
  const { context, page, pageErrors, tables } = await openMap(browserType, browser, {
    width: 393,
    height: 700,
    rootFont: 16,
  })
  const label = `${browserType} interactions`
  try {
    const wrappers = await page.evaluate(() =>
      [...document.querySelectorAll('.map-pin-icon')].map((el) => ({
        tab: el.hasAttribute('tabindex'),
        role: el.hasAttribute('role'),
      }))
    )
    check(
      `${label}: marker wrappers are not focusable`,
      wrappers.length === 4 && wrappers.every((w) => !w.tab && !w.role)
    )

    await activate(browserType, pill(page, 'sub-b'))
    await dialog(page).waitFor({ state: 'visible' })
    const b = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]')
      const labelled = document.getElementById(d.getAttribute('aria-labelledby'))
      const facts = [...d.querySelectorAll('dl > div')].map((div) => [
        div.querySelector('dt').textContent,
        div.querySelector('dd').textContent.trim(),
      ])
      return {
        title: labelled?.textContent.trim(),
        facts,
        time: d.querySelector('time')?.getAttribute('datetime'),
        focused: document.activeElement === d,
        expanded: document
          .querySelector('.map-pill[data-check-in="sub-b"]')
          .getAttribute('aria-expanded'),
        controls: document
          .querySelector('.map-pill[data-check-in="sub-b"]')
          .getAttribute('aria-controls'),
      }
    })
    check(`${label}: bubble title ${b.title}`, b.title === 'Dance now')
    check(
      `${label}: bubble facts ${JSON.stringify(b.facts)}`,
      JSON.stringify(b.facts) ===
        JSON.stringify([
          ['Team', 'Snow Owls'],
          ['Category', 'Challenges'],
          ['Checked in', b.facts[2][1]],
          ['Status', 'Flagged for review'],
        ]) && b.facts[2][1].length > 0
    )
    check(
      `${label}: bubble time is the check-in time`,
      b.time === tables.submissions.find((s) => s.id === 'sub-b').created_at
    )
    check(`${label}: bubble focused on open`, b.focused)
    check(
      `${label}: rival bubble has no own-team marker`,
      (await dialog(page).locator('.own-team-tag').count()) === 0
    )
    check(
      `${label}: pill reports expanded and controls the bubble`,
      b.expanded === 'true' && b.controls === 'map-bubble'
    )
    await page.waitForTimeout(600)
    const geometry = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]').getBoundingClientRect()
      const p = document.querySelector('.map-pill[data-check-in="sub-b"]').getBoundingClientRect()
      const wrap = document.querySelector('.map-wrap').getBoundingClientRect()
      return { dialog: d.toJSON(), pill: p.toJSON(), wrap: wrap.toJSON() }
    })
    check(
      `${label}: bubble inside the map (${JSON.stringify(geometry.dialog)})`,
      geometry.dialog.left >= geometry.wrap.left &&
        geometry.dialog.right <= geometry.wrap.right + 0.5 &&
        geometry.dialog.top >= geometry.wrap.top &&
        geometry.dialog.bottom <= geometry.wrap.bottom + 0.5
    )
    check(
      `${label}: bubble does not cover the selected pill (${JSON.stringify(geometry)})`,
      geometry.pill.top >= geometry.dialog.bottom - 1 &&
        geometry.pill.bottom <= geometry.wrap.bottom + 1
    )

    // one bubble at a time
    await pill(page, 'sub-f').focus()
    await page.keyboard.press('Enter')
    await waitUntil(page, 'second bubble', () => {
      const d = document.querySelectorAll('[role="dialog"]')
      return d.length === 1 && d[0].getAttribute('data-check-in') === 'sub-f'
    })
    const second = await page.evaluate(() => ({
      title: document.querySelector('[role="dialog"] h3').textContent.trim(),
      category: [...document.querySelectorAll('[role="dialog"] dl > div')]
        .find((d) => d.querySelector('dt').textContent === 'Category')
        .querySelector('dd')
        .textContent.trim(),
      status: [...document.querySelectorAll('[role="dialog"] dl > div')]
        .find((d) => d.querySelector('dt').textContent === 'Status')
        .querySelector('dd')
        .textContent.trim(),
      bExpanded: document
        .querySelector('.map-pill[data-check-in="sub-b"]')
        .getAttribute('aria-expanded'),
      fExpanded: document
        .querySelector('.map-pill[data-check-in="sub-f"]')
        .getAttribute('aria-expanded'),
    }))
    check(
      `${label}: one bubble, now for sub-f (${JSON.stringify(second)})`,
      second.title === 'Mystery task' &&
        second.category === 'mystery' &&
        second.status === 'Approved' &&
        second.bExpanded === 'false' &&
        second.fExpanded === 'true'
    )

    await page.keyboard.press('Escape')
    await waitUntil(
      page,
      'escape closes the bubble',
      () => document.querySelectorAll('[role="dialog"]').length === 0
    )
    const afterEsc = await page.evaluate(() => ({
      focus: document.activeElement?.dataset.checkIn ?? null,
      expanded: document
        .querySelector('.map-pill[data-check-in="sub-f"]')
        .getAttribute('aria-expanded'),
      controls: document
        .querySelector('.map-pill[data-check-in="sub-f"]')
        .hasAttribute('aria-controls'),
    }))
    check(
      `${label}: Escape returns focus to the pill (${JSON.stringify(afterEsc)})`,
      afterEsc.focus === 'sub-f' && afterEsc.expanded === 'false' && !afterEsc.controls
    )

    await pill(page, 'sub-f').focus()
    await page.keyboard.press('Enter')
    await dialog(page).waitFor({ state: 'visible' })
    check(
      `${label}: Enter opens the bubble with focus inside`,
      await page.evaluate(() => document.activeElement?.getAttribute('role') === 'dialog')
    )
    await page.getByRole('button', { name: 'Close details' }).click()
    await waitUntil(
      page,
      'close control dismisses',
      () => document.querySelectorAll('[role="dialog"]').length === 0
    )
    check(
      `${label}: close control returns focus to the pill`,
      await page.evaluate(() => document.activeElement?.dataset.checkIn === 'sub-f')
    )

    await page.keyboard.press('Space')
    await dialog(page).waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    await waitUntil(
      page,
      'escape after space',
      () => document.querySelectorAll('[role="dialog"]').length === 0
    )

    // Rows live in the collapsed sheet's hidden/inert list: expand first.
    await expandSheet(page, label)
    await clickCentered(listItem(page, 'sub-c'))
    await dialog(page).waitFor({ state: 'visible' })
    const viaList = await page.evaluate(() => ({
      title: document.querySelector('[role="dialog"] h3').textContent.trim(),
      current: document
        .querySelector('.check-in-item[data-check-in="sub-c"]')
        .getAttribute('aria-current'),
      expanded: document
        .querySelector('.map-pill[data-check-in="sub-c"]')
        .getAttribute('aria-expanded'),
      otherCurrent: document
        .querySelector('.check-in-item[data-check-in="sub-a"]')
        .getAttribute('aria-current'),
      sheetExpanded: document.querySelector('#check-ins-heading').getAttribute('aria-expanded'),
      listHidden: document.querySelector('#map-check-in-list').hidden,
    }))
    check(
      `${label}: list item selects the same bubble and collapses the sheet (${JSON.stringify(viaList)})`,
      viaList.title === 'Hunt the sled' &&
        viaList.current === 'true' &&
        viaList.expanded === 'true' &&
        viaList.otherCurrent === null &&
        viaList.sheetExpanded === 'false' &&
        viaList.listHidden === true
    )
    await expandSheet(page, label)
    await clickCentered(listItem(page, 'sub-a'))
    await waitUntil(
      page,
      'list selects the coincident sibling',
      () => document.querySelector('[role="dialog"] h3')?.textContent.trim() === 'Find a tree'
    )
    const ownBubble = await page.evaluate(() => {
      const team = [...document.querySelectorAll('[role="dialog"] dl > div')]
        .find((d) => d.querySelector('dt').textContent === 'Team')
        .querySelector('dd')
      return {
        text: team.textContent.replace(/\s+/g, ' ').trim(),
        tag: team.querySelector('.own-team-tag')?.textContent.trim() ?? null,
      }
    })
    check(
      `${label}: own-team bubble names the marker (${JSON.stringify(ownBubble)})`,
      ownBubble.text.includes('Team Holly') && ownBubble.tag === 'Your team'
    )
    const sibling = await page.evaluate(() => ({
      a: document.querySelector('.map-pill[data-check-in="sub-a"]').getAttribute('aria-expanded'),
      c: document.querySelector('.map-pill[data-check-in="sub-c"]').getAttribute('aria-expanded'),
      dialogs: document.querySelectorAll('[role="dialog"]').length,
    }))
    check(
      `${label}: coincident pins reachable through the list (${JSON.stringify(sibling)})`,
      sibling.a === 'true' && sibling.c === 'false' && sibling.dialogs === 1
    )

    check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
    return label
  } finally {
    await context.close()
  }
}

// P-1583: the peek toggle's aria wiring, click/Enter/Space/ArrowUp/Down
// toggling, the collapsed list's hidden+inert guard, and the Escape order
// (bubble first, then the sheet) with focus landing on the toggle.
async function runSheetKeyboard(browserType, browser) {
  const { context, page, pageErrors } = await openMap(browserType, browser, {
    width: 393,
    height: 700,
    rootFont: 16,
  })
  const label = `${browserType} sheet keyboard`
  try {
    const wiring = await page.evaluate(() => {
      const t = document.querySelector('#check-ins-heading')
      const list = document.getElementById(t.getAttribute('aria-controls'))
      return {
        tag: t.tagName,
        type: t.getAttribute('type'),
        id: t.id,
        heading: t.parentElement.tagName,
        labelled: t.closest('section')?.getAttribute('aria-labelledby') === t.id,
        controls: Boolean(list),
        expanded: t.getAttribute('aria-expanded'),
        handle: Boolean(t.querySelector('.sheet-handle')),
        text: t.textContent.trim().replace(/\s+/g, ' '),
      }
    })
    check(
      `${label}: the toggle is the native labelled button (${JSON.stringify(wiring)})`,
      wiring.tag === 'BUTTON' &&
        wiring.type === 'button' &&
        wiring.id === 'check-ins-heading' &&
        wiring.heading === 'H2' &&
        wiring.labelled &&
        wiring.controls &&
        wiring.handle &&
        wiring.text === 'Check-ins (4)' &&
        wiring.expanded === 'false'
    )

    // Click toggles once, in both directions.
    await toggle(page).click()
    await waitExpanded(page, 'click expands', 'true')
    await toggle(page).click()
    await waitExpanded(page, 'click collapses', 'false')

    // Enter and Space are native button activation.
    await toggle(page).focus()
    await page.keyboard.press('Enter')
    await waitExpanded(page, 'Enter expands', 'true')
    await page.keyboard.press('Space')
    await waitExpanded(page, 'Space collapses', 'false')
    await page.keyboard.press('Space')
    await waitExpanded(page, 'Space expands', 'true')

    // ArrowUp opens, ArrowDown closes.
    await page.keyboard.press('ArrowDown')
    await waitExpanded(page, 'ArrowDown collapses', 'false')
    await page.keyboard.press('ArrowUp')
    await waitExpanded(page, 'ArrowUp expands', 'true')
    await page.keyboard.press('ArrowUp')
    check(`${label}: ArrowUp on an open sheet is a no-op`, (await expandedOf(page)) === 'true')
    await page.keyboard.press('ArrowDown')
    await waitExpanded(page, 'ArrowDown collapses again', 'false')
    await waitSettled(page, '.check-ins')

    // Collapsed rows are neither rendered nor focusable.
    const inert = await page.evaluate(() => {
      const item = document.querySelector('.check-in-item')
      const before = document.activeElement
      item.focus()
      return {
        hidden: document.querySelector('#map-check-in-list').hidden,
        inert: document.querySelector('#map-check-in-list').inert,
        display: getComputedStyle(document.querySelector('#map-check-in-list')).display,
        focusable: document.activeElement === item || item.contains(document.activeElement),
        unchanged: document.activeElement === before,
      }
    })
    check(
      `${label}: collapsed list is hidden, inert, and refuses focus (${JSON.stringify(inert)})`,
      inert.hidden && inert.inert && inert.display === 'none' && !inert.focusable
    )
    await toggle(page).focus()
    await page.keyboard.press('Tab')
    const tabbed = await page.evaluate(() => ({
      inList: Boolean(document.activeElement?.closest('#map-check-in-list')),
      tag: document.activeElement?.tagName,
    }))
    check(
      `${label}: Tab from the toggle never reaches a collapsed row (${JSON.stringify(tabbed)})`,
      !tabbed.inList
    )

    // Escape order: an open bubble closes first; a second Escape collapses the
    // sheet and leaves focus on the toggle.
    await expandSheet(page, label)
    await clickCentered(listItem(page, 'sub-c'))
    await dialog(page).waitFor({ state: 'visible' })
    await expandSheet(page, label)
    const both = await page.evaluate(() => ({
      dialog: document.querySelectorAll('[role="dialog"]').length,
      expanded: document.querySelector('#check-ins-heading').getAttribute('aria-expanded'),
    }))
    check(
      `${label}: bubble and sheet can be open together (${JSON.stringify(both)})`,
      both.dialog === 1 && both.expanded === 'true'
    )
    await page.keyboard.press('Escape')
    await waitUntil(
      page,
      'first Escape closes the bubble only',
      () =>
        document.querySelectorAll('[role="dialog"]').length === 0 &&
        document.querySelector('#check-ins-heading').getAttribute('aria-expanded') === 'true'
    )
    check(
      `${label}: first Escape focuses the toggle`,
      await page.evaluate(() => document.activeElement?.id === 'check-ins-heading')
    )
    await page.keyboard.press('Escape')
    await waitUntil(
      page,
      'second Escape collapses the sheet',
      () => document.querySelector('#check-ins-heading').getAttribute('aria-expanded') === 'false'
    )
    check(
      `${label}: second Escape keeps focus on the toggle`,
      await page.evaluate(() => document.activeElement?.id === 'check-ins-heading')
    )

    check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
    return label
  } finally {
    await context.close()
  }
}

// P-1583: a list selection collapses the sheet, focuses the bubble and centers
// the selected pill in the visible band; the pill-opened bubble returns focus
// to the pill. Also the z-order/hit tests and the zoom/attribution controls
// staying reachable above the sheet in both states.
async function runSelectionAndLayers(browserType, browser) {
  const { context, page, pageErrors } = await openMap(browserType, browser, {
    width: 393,
    height: 700,
    rootFont: 16,
  })
  const label = `${browserType} selection + layers`
  try {
    // Control row reachability, peek then expanded.
    for (const state of ['peek', 'expanded']) {
      if (state === 'expanded') await expandSheet(page, label)
      await waitSettled(page, '.check-ins')
      const l = await layout(page)
      check(
        `${label}: ${state} sheet sits below the control row`,
        l.controls.bottom <= l.sheet.top + 0.5
      )
      const zoom = await page.evaluate(() => {
        const a = document.querySelector('.leaflet-control-zoom a')
        const r = a.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }
      })
      check(`${label}: ${state} zoom target is at least 44px`, zoom.w >= 44 && zoom.h >= 44)
      const zoomHit = await hitAt(page, zoom.x, zoom.y)
      check(
        `${label}: ${state} zoom control is reachable above the sheet (${JSON.stringify(zoomHit)})`,
        zoomHit?.inZoom === true
      )
      const attrib = await page.evaluate(() => {
        const a = document.querySelector('.leaflet-control-attribution a')
        const r = a.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })
      const attribHit = await hitAt(page, attrib.x, attrib.y)
      check(
        `${label}: ${state} attribution link is reachable above the sheet (${JSON.stringify(attribHit)})`,
        attribHit?.inAttrib === true
      )
      const z = await zIndexes(page)
      check(
        `${label}: ${state} sheet paints above the map markers (sheet z ${z.sheet} > marker pane z ${z.markerPane})`,
        z.sheet !== null && z.markerPane !== null && z.sheet > z.markerPane
      )
      // Where the pill is outside the sheet it must still be hit-testable; the
      // sheet paints over any pill it covers.
      const pillBox = await pill(page, 'sub-f').boundingBox()
      const pillCenter = [pillBox.x + pillBox.width / 2, pillBox.y + pillBox.height / 2]
      const pillHit = await hitAt(page, ...pillCenter)
      const covered =
        pillCenter[0] >= l.sheet.left &&
        pillCenter[0] <= l.sheet.right &&
        pillCenter[1] >= l.sheet.top &&
        pillCenter[1] <= l.sheet.bottom
      check(
        `${label}: ${state} pill ${
          covered ? 'under the sheet is covered by it' : 'outside the sheet is hit-testable'
        } (${JSON.stringify(pillHit)})`,
        covered
          ? pillHit?.inPill === false && (pillHit?.inItem || pillHit?.inToggle)
          : pillHit?.inPill === true
      )
      const nav = await page.evaluate(() => {
        const b = document.querySelector('.bottom-nav button')
        const r = b.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })
      const navHit = await hitAt(page, nav.x, nav.y)
      check(
        `${label}: ${state} nav button is not covered by the sheet (${JSON.stringify(navHit)})`,
        navHit?.inNav === true
      )
      if (state === 'expanded') {
        const item = await page.evaluate(() => {
          const b = document.querySelector('.check-in-item')
          const r = b.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        })
        const itemHit = await hitAt(page, item.x, item.y)
        check(
          `${label}: expanded rows are hit-testable above the map (${JSON.stringify(itemHit)})`,
          itemHit?.inItem === true
        )
      }
    }

    // A list selection: collapse, focus the bubble, center the pill in band.
    await expandSheet(page, label)
    await clickCentered(listItem(page, 'sub-c'))
    await dialog(page).waitFor({ state: 'visible' })
    await waitSettled(page, '.check-ins')
    const selected = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]')
      return {
        focused: document.activeElement === d,
        expanded: document.querySelector('#check-ins-heading').getAttribute('aria-expanded'),
        hidden: document.querySelector('#map-check-in-list').hidden,
        dialogId: d.id,
        pillControls: document
          .querySelector('.map-pill[data-check-in="sub-c"]')
          .getAttribute('aria-controls'),
      }
    })
    const selectedZ = await zIndexes(page)
    check(
      `${label}: selection collapses the sheet, focuses the bubble and the bubble paints above the sheet (bubble z ${selectedZ.bubble} > sheet z ${selectedZ.sheet}; ${JSON.stringify(selected)})`,
      selected.focused &&
        selected.expanded === 'false' &&
        selected.hidden === true &&
        selected.dialogId === 'map-bubble' &&
        selected.pillControls === 'map-bubble' &&
        selectedZ.bubble !== null &&
        selectedZ.sheet !== null &&
        selectedZ.bubble > selectedZ.sheet
    )
    // Wait for the reveal pan to settle, then check the pill sits in the map
    // area that is actually visible: below the open bubble / control row and
    // above the sheet.
    await waitPillsSettled(page)
    const visible = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect().toJSON()
      return {
        controls: r('.leaflet-control-container'),
        bubble: r('.map-bubble'),
        sheet: r('.check-ins'),
      }
    })
    const pillBox = await pill(page, 'sub-c').boundingBox()
    const pillHit = await hitAt(page, pillBox.x + pillBox.width / 2, pillBox.y + pillBox.height / 2)
    check(
      `${label}: selected pill lands between the bubble/control row and the sheet (${JSON.stringify({ pill: pillBox, visible })})`,
      visible.sheet.top > Math.max(visible.controls.bottom, visible.bubble.bottom) &&
        pillBox.y >= Math.max(visible.controls.bottom, visible.bubble.bottom) - 1 &&
        pillBox.y + pillBox.height <= visible.sheet.top + 1
    )
    check(
      `${label}: selected pill is on top and hit-testable (${JSON.stringify(pillHit)})`,
      pillHit?.inPill === true
    )
    const bubbleHit = await page.evaluate(() => {
      const d = document.querySelector('.map-bubble')
      const r = d.getBoundingClientRect()
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + 6)
      return Boolean(el?.closest('.map-bubble'))
    })
    check(`${label}: bubble paints above the map`, bubbleHit)

    // List-opened bubble: Escape returns focus to the toggle.
    await page.keyboard.press('Escape')
    await waitUntil(
      page,
      'Escape closes the list-opened bubble',
      () => document.querySelectorAll('[role="dialog"]').length === 0
    )
    check(
      `${label}: Escape on a list-opened bubble focuses the toggle`,
      await page.evaluate(() => document.activeElement?.id === 'check-ins-heading')
    )

    // Pill-opened bubble: Escape returns focus to the pill.
    await pill(page, 'sub-f').focus()
    await page.keyboard.press('Enter')
    await dialog(page).waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    await waitUntil(
      page,
      'Escape closes the pill-opened bubble',
      () => document.querySelectorAll('[role="dialog"]').length === 0
    )
    check(
      `${label}: Escape on a pill-opened bubble returns to the pill`,
      await page.evaluate(() => document.activeElement?.dataset.checkIn === 'sub-f')
    )

    check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
    return label
  } finally {
    await context.close()
  }
}

// P-1583: mouse drag snap up/down with 6px slop, tap-vs-drag single toggle,
// map pan above the peek, and (chromium) CDP touch drag + touchCancel restore.
async function runSheetDrag(browserType, browser) {
  const { context, page, cdp, pageErrors } = await openMap(browserType, browser, {
    width: 393,
    height: 700,
    rootFont: 16,
  })
  const label = `${browserType} sheet drag`
  // Each gesture starts from the toggle's current center: expanding moves the
  // toggle to the top of the sheet.
  const dragToggle = async (delta) => {
    const [x, y] = await togglePoint(page)
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let i = 1; i <= 10; i++) await page.mouse.move(x, y + (delta * i) / 10)
    await page.mouse.up()
  }
  const touchToggle = async (delta) => {
    const [x, y] = await togglePoint(page)
    await cdpTouchDrag(cdp, x, y, y + delta)
  }
  const touchCancelToggle = async (delta) => {
    const [x, y] = await togglePoint(page)
    await cdpTouchCancel(cdp, x, y, y + delta)
  }
  try {
    // Drag up past the threshold expands; drag down collapses.
    await dragToggle(-140)
    await waitExpanded(page, 'drag up expands', 'true')
    await waitSettled(page, '.check-ins')
    check(
      `${label}: drag up snaps open (${JSON.stringify((await sheetState(page)).sheet)})`,
      (await sheetState(page)).expanded === 'true'
    )

    await page.waitForTimeout(550)
    const openTop = (await sheetState(page)).sheet.top
    await dragToggle(140)
    await waitExpanded(page, 'drag down collapses', 'false')
    await waitSettled(page, '.check-ins')
    check(
      `${label}: drag down snaps closed (${JSON.stringify((await sheetState(page)).sheet)})`,
      (await sheetState(page)).sheet.top > openTop
    )

    // A sub-slop drag is a tap: it toggles exactly once.
    await page.waitForTimeout(550)
    const beforeTap = await expandedOf(page)
    await dragToggle(-3)
    await waitUntil(
      page,
      'sub-slop drag toggles once',
      (was) => document.querySelector('#check-ins-heading').getAttribute('aria-expanded') !== was,
      beforeTap
    )
    await page.waitForTimeout(250)
    check(
      `${label}: a sub-slop drag toggles exactly once`,
      (await expandedOf(page)) === (beforeTap === 'true' ? 'false' : 'true')
    )
    await collapseSheet(page, label)

    // The map above the peek still pans, and never scrolls the page.
    const point = await findMapPoint(page)
    check(`${label}: draggable map point above the peek`, point)
    const before = await page.evaluate(() => ({
      pane: getComputedStyle(document.querySelector('.leaflet-map-pane')).transform,
      y: scrollY,
    }))
    await page.mouse.move(point.px, point.py)
    await page.mouse.down()
    for (let i = 1; i <= 10; i++) await page.mouse.move(point.px, point.py - i * 10)
    await page.mouse.up()
    await page.waitForTimeout(300)
    const after = await page.evaluate(() => ({
      pane: getComputedStyle(document.querySelector('.leaflet-map-pane')).transform,
      y: scrollY,
      expanded: document.querySelector('#check-ins-heading').getAttribute('aria-expanded'),
    }))
    check(
      `${label}: map pans above the peek (${before.pane} -> ${after.pane})`,
      after.pane !== before.pane
    )
    check(`${label}: map pan does not scroll the page`, after.y === before.y)
    check(`${label}: map pan does not toggle the sheet`, after.expanded === 'false')

    if (cdp) {
      // Touch drag up expands, down collapses, touchCancel restores.
      await touchToggle(-140)
      await waitExpanded(page, 'touch drag up expands', 'true')
      await waitSettled(page, '.check-ins')
      await page.waitForTimeout(200)
      await touchToggle(140)
      await waitExpanded(page, 'touch drag down collapses', 'false')
      await waitSettled(page, '.check-ins')
      const peekTop = (await sheetState(page)).sheet.top

      await touchCancelToggle(-90)
      await page.waitForTimeout(400)
      const cancelled = await sheetState(page)
      check(
        `${label}: touchCancel restores the collapsed peek (${JSON.stringify(cancelled.sheet)})`,
        cancelled.expanded === 'false' && Math.abs(cancelled.sheet.top - peekTop) <= 1
      )
      await touchToggle(-140)
      await waitExpanded(page, 'touch still expands after cancel', 'true')
    }

    check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
    return label
  } finally {
    await context.close()
  }
}

// P-1583: the expanded list scrolls inside itself (never the page) at the
// 320x350 / 200% stress size, where the sheet is shortest.
async function runSheetScroll(browserType, browser) {
  const { context, page, cdp, pageErrors } = await openMap(browserType, browser, {
    width: 320,
    height: 350,
    rootFont: 32,
  })
  const label = `${browserType} sheet scroll 320px 32px`
  try {
    await expandSheet(page, label)
    const start = await sheetState(page)
    check(
      `${label}: expanded list overflows internally (${start.list.content} > ${start.list.height})`,
      start.list.content > start.list.height + 8
    )
    const listBox = await page.evaluate(() => {
      const r = document.querySelector('#map-check-in-list').getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top }
    })
    await page.mouse.move(listBox.x, listBox.y)
    await page.mouse.wheel(0, 260)
    await page.waitForTimeout(400)
    const wheeled = await page.evaluate(() => ({
      top: document.querySelector('#map-check-in-list').scrollTop,
      y: scrollY,
      expanded: document.querySelector('#check-ins-heading').getAttribute('aria-expanded'),
    }))
    check(
      `${label}: wheel scrolls the list (${wheeled.top} > 0), not the page (${wheeled.y})`,
      wheeled.top > 0 && wheeled.y === 0 && wheeled.expanded === 'true'
    )

    if (cdp) {
      const before = await page.evaluate(() => ({
        top: document.querySelector('#map-check-in-list').scrollTop,
        y: scrollY,
      }))
      // Swipe up starting inside the list; the list keeps the scroll target.
      await cdpTouchDrag(cdp, listBox.x, listBox.top + 24, listBox.top - 120)
      await page.waitForTimeout(500)
      const after = await page.evaluate(() => ({
        top: document.querySelector('#map-check-in-list').scrollTop,
        y: scrollY,
        expanded: document.querySelector('#check-ins-heading').getAttribute('aria-expanded'),
      }))
      check(
        `${label}: touch scroll moves the list (${before.top} -> ${after.top}), not the page`,
        after.top > before.top && after.y === 0 && after.expanded === 'true'
      )
    }

    // The sheet never covers the nav at this size, even expanded.
    const l = await layout(page)
    check(
      `${label}: expanded sheet clears the nav (${JSON.stringify(l.nav)})`,
      l.sheet.bottom <= l.nav.top + 0.5
    )
    check(`${label}: no horizontal overflow (${l.doc} > 320)`, l.doc <= 320)
    check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
    return label
  } finally {
    await context.close()
  }
}

// P-1583: at 393x350 with 200% text the pinned nav leaves the sheet lane
// shorter than the controls reserve plus the pill band. Tight mode falls back
// to clearing the nav only, compacts the peek and lets the expanded sheet use
// the full lane, so the list has real height and its rows are pointer-clickable.
async function runTightSheet(browserType, browser) {
  const { context, page, pageErrors } = await openMap(browserType, browser, {
    width: 393,
    height: 350,
    rootFont: 32,
  })
  const label = `${browserType} sheet tight 393px 32px`
  try {
    const peek = await layout(page)
    const collapsed = await sheetState(page)
    check(
      `${label}: peek clears the control row (${peek.controls.bottom} <= ${collapsed.sheet.top})`,
      peek.controls.bottom <= collapsed.sheet.top + 0.5
    )
    check(
      `${label}: peek clears the nav (${collapsed.sheet.bottom} <= ${peek.nav.top})`,
      collapsed.sheet.bottom <= peek.nav.top + 0.5
    )
    const zoom = await page.evaluate(() => {
      const r = document.querySelector('.leaflet-control-zoom a').getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    check(
      `${label}: zoom control is reachable above the peek`,
      (await hitAt(page, zoom.x, zoom.y))?.inZoom === true
    )
    const attrib = await page.evaluate(() => {
      const r = document.querySelector('.leaflet-control-attribution a').getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    check(
      `${label}: attribution link is reachable above the peek`,
      (await hitAt(page, attrib.x, attrib.y))?.inAttrib === true
    )
    const mapPoint = await findMapPoint(page)
    check(
      `${label}: map remains reachable above the peek (${JSON.stringify(mapPoint)})`,
      mapPoint !== null
    )

    await expandSheet(page, label)
    const expanded = await sheetState(page)
    const open = await layout(page)
    check(
      `${label}: expanded list has real height (${expanded.list.height})`,
      expanded.list.height >= 44
    )
    check(
      `${label}: expanded list overflows internally (${expanded.list.content} > ${expanded.list.height})`,
      expanded.list.content > expanded.list.height + 8
    )
    check(
      `${label}: expanded sheet clears the nav (${open.sheet.bottom} <= ${open.nav.top})`,
      open.sheet.bottom <= open.nav.top + 0.5
    )
    const rowPoint = await page.evaluate(() => {
      const list = document.querySelector('#map-check-in-list').getBoundingClientRect()
      const item = document.querySelector('.check-in-item')
      const row = item.getBoundingClientRect()
      const top = Math.max(list.top, row.top)
      const bottom = Math.min(list.bottom, row.bottom)
      return {
        id: item.dataset.checkIn,
        x: Math.round(row.left + row.width / 2),
        y: Math.round(top + (bottom - top) / 2),
        visible: bottom - top,
      }
    })
    check(
      `${label}: a row has a visible pointer target (${rowPoint.visible}px)`,
      rowPoint.visible >= 24
    )
    const rowHit = await hitAt(page, rowPoint.x, rowPoint.y)
    check(
      `${label}: row is pointer-selectable (${JSON.stringify(rowHit)})`,
      rowHit?.inItem === true
    )
    await page.mouse.click(rowPoint.x, rowPoint.y)
    await dialog(page).waitFor({ state: 'visible' })
    await waitSettled(page, '.check-ins')
    check(
      `${label}: selecting the row opens its bubble and collapses the sheet`,
      (await expandedOf(page)) === 'false' &&
        (await page.evaluate(() => document.querySelector('.map-bubble')?.dataset.checkIn)) ===
          rowPoint.id
    )
    const after = await layout(page)
    check(
      `${label}: collapsed peek clears the nav after selection (${after.sheet.bottom} <= ${after.nav.top})`,
      after.sheet.bottom <= after.nav.top + 0.5
    )
    check(`${label}: map is still reachable after selection`, (await findMapPoint(page)) !== null)
    check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
    return label
  } finally {
    await context.close()
  }
}

// P-1583: removing the last check-in unmounts the sheet, so focus falls back
// to the map canvas (no toggle left to hold it).
async function runLastItemFocus(browserType, browser) {
  const { context, page, tables, pushMapChange, pageErrors } = await openMap(browserType, browser, {
    width: 393,
    height: 700,
    rootFont: 16,
  })
  const label = `${browserType} last check-in focus`
  try {
    await activate(browserType, pill(page, 'sub-b'))
    await dialog(page).waitFor({ state: 'visible' })
    check(
      `${label}: bubble holds focus before the removal`,
      await page.evaluate(() => document.activeElement?.getAttribute('role') === 'dialog')
    )
    tables.submissions.length = 0
    pushMapChange(0, {
      type: 'DELETE',
      table: 'submissions',
      record: { id: 'sub-b' },
      old_record: { id: 'sub-b' },
    })
    await waitUntil(
      page,
      'every check-in disappears',
      () =>
        document.querySelectorAll('.map-pill').length === 0 && !document.querySelector('.check-ins')
    )
    await page.getByText('No check-ins yet.', { exact: true }).waitFor()
    const focus = await page.evaluate(() => ({
      cls: document.activeElement?.className ?? null,
      isCanvas: Boolean(document.activeElement?.closest('.map-canvas')),
      tabIndex: document.querySelector('.map-canvas').tabIndex,
    }))
    check(
      `${label}: focus falls back to the map canvas (${JSON.stringify(focus)})`,
      focus.isCanvas && focus.tabIndex >= 0
    )
    check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
    return label
  } finally {
    await context.close()
  }
}

async function runRealtime(browserType, browser) {
  const { context, page, tables, pushMapChange, pageErrors } = await openMap(browserType, browser, {
    width: 393,
    height: 700,
    rootFont: 16,
  })
  const label = `${browserType} realtime`
  try {
    await waitUntil(
      page,
      'live channel joined',
      () => !document.body.innerText.includes('Reconnecting to live updates')
    )

    await activate(browserType, pill(page, 'sub-b'))
    await dialog(page).waitFor({ state: 'visible' })
    tables.submissions.find((s) => s.id === 'sub-b').status = 'rejected'
    pushMapChange(0, {
      type: 'UPDATE',
      table: 'submissions',
      record: { id: 'sub-b' },
      old_record: { id: 'sub-b' },
    })
    await waitUntil(
      page,
      'bubble closes when its check-in is rejected',
      () => document.querySelectorAll('[role="dialog"]').length === 0
    )
    await waitUntil(
      page,
      'pill for the rejected check-in is removed',
      () => !document.querySelector('.map-pill[data-check-in="sub-b"]')
    )
    check(
      `${label}: focus restored to the check-ins heading`,
      await page.evaluate(() => document.activeElement?.id === 'check-ins-heading')
    )
    check(
      `${label}: list drops the rejected check-in`,
      (await listItem(page, 'sub-b').count()) === 0
    )

    await pill(page, 'sub-f').focus()
    tables.teams.find((t) => t.id === EGGNOG.id).name = 'Pine Pals'
    pushMapChange(1, {
      type: 'UPDATE',
      table: 'teams',
      record: { id: EGGNOG.id },
      old_record: { id: EGGNOG.id },
    })
    await waitUntil(
      page,
      'pill relabels with the new team name',
      () =>
        document.querySelector('.map-pill[data-check-in="sub-f"]')?.getAttribute('aria-label') ===
        'Pine Pals: Mystery task'
    )
    check(
      `${label}: focused pill keeps focus after a relabel`,
      await page.evaluate(() => document.activeElement?.dataset.checkIn === 'sub-f')
    )
    check(
      `${label}: list shows the new team name`,
      (await listItem(page, 'sub-f').textContent()).includes('Pine Pals')
    )

    tables.tasks.find((t) => t.id === MYSTERY.id).title = 'Mystery quest'
    pushMapChange(2, {
      type: 'UPDATE',
      table: 'tasks',
      record: { id: MYSTERY.id },
      old_record: { id: MYSTERY.id },
    })
    await waitUntil(
      page,
      'pill relabels with the new task title',
      () =>
        document.querySelector('.map-pill[data-check-in="sub-f"]')?.getAttribute('aria-label') ===
        'Pine Pals: Mystery quest'
    )
    check(
      `${label}: pill count unchanged after live edits`,
      (await page.locator('.map-pill').count()) === 3
    )
    check(
      `${label}: the peek count follows the live list`,
      (await sheetState(page)).label === 'Check-ins (3)'
    )

    check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
    return label
  } finally {
    await context.close()
  }
}

// P-1583 band fix: in a normal pinned layout the collapsed peek must clear the
// floating countdown pill's rectangle and the nav, and the pill must stack
// above the sheet. Rect comparison is the only way to see the pill: it is
// pointer-events:none, so it never wins elementFromPoint and hit testing cannot
// detect the old band=0 overlap (peek 571-631 vs pill 587-619).
const BAND_CASES = [
  { width: 393, height: 700, rootFont: 16 },
  { width: 360, height: 700, rootFont: 32 },
]

async function bandGeometry(page) {
  return page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel)
      return el ? el.getBoundingClientRect().toJSON() : null
    }
    return {
      pill: box('[role="timer"]'),
      sheet: box('.check-ins'),
      nav: box('.bottom-nav'),
      band: getComputedStyle(document.querySelector('.map-wrap')).getPropertyValue(
        '--map-bottom-band'
      ),
    }
  })
}

async function runBandClearance(browserType, browser) {
  const out = []
  for (const { width, height, rootFont } of BAND_CASES) {
    const label = `${browserType} band ${width}x${height} ${rootFont}px`
    const { context, page, pageErrors } = await openMap(browserType, browser, {
      width,
      height,
      rootFont,
    })
    try {
      await page.locator('[role="timer"]').waitFor()
      await waitSettled(page, '.check-ins')
      const g = await bandGeometry(page)
      check(
        `${label}: peek and countdown pill both render (${JSON.stringify({ sheet: g.sheet, pill: g.pill })})`,
        Boolean(g.sheet) && Boolean(g.pill) && g.sheet.height > 0 && g.pill.height > 0
      )
      check(
        `${label}: collapsed peek clears the countdown pill (peek.bottom ${g.sheet.bottom.toFixed(1)} <= pill.top ${g.pill.top.toFixed(1)} + 1)`,
        g.sheet.bottom <= g.pill.top + 1
      )
      check(
        `${label}: collapsed peek clears the nav (peek.bottom ${g.sheet.bottom.toFixed(1)} <= nav.top ${g.nav.top.toFixed(1)})`,
        g.sheet.bottom <= g.nav.top
      )
      const z = await zIndexes(page)
      check(
        `${label}: countdown pill stacks above the sheet (pill z ${z.pill} > sheet z ${z.sheet})`,
        z.pill !== null && z.sheet !== null && z.pill > z.sheet
      )
      check(
        `${label}: countdown pill sits above the nav (pill.bottom ${g.pill.bottom.toFixed(1)} <= nav.top ${g.nav.top.toFixed(1)})`,
        g.pill.bottom <= g.nav.top + 1
      )
      // The expanded sheet keeps the same clearance once the peek is gone.
      await expandSheet(page, label)
      await waitSettled(page, '.check-ins')
      const expanded = await bandGeometry(page)
      check(
        `${label}: expanded sheet still clears the countdown pill (sheet.bottom ${expanded.sheet.bottom.toFixed(1)} <= pill.top ${expanded.pill.top.toFixed(1)} + 1)`,
        expanded.sheet.bottom <= expanded.pill.top + 1
      )
      check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
      out.push(`${width}x${height}@${rootFont} band=${g.band.trim()}`)
    } finally {
      await context.close()
    }
  }
  return out
}

// The map re-fits with Leaflet's zoom animation when the fallback overlay
// appears; pill boxes move for ~300ms. Wait for two identical samples.
async function waitPillsSettled(page, timeout = 5000) {
  const start = Date.now()
  let prev = null
  while (Date.now() - start < timeout) {
    const cur = await page.evaluate(() =>
      JSON.stringify(
        [...document.querySelectorAll('.map-pill')].map((el) => {
          const r = el.getBoundingClientRect()
          return [el.dataset.checkIn, Math.round(r.top), Math.round(r.left)]
        })
      )
    )
    if (cur === prev) return
    prev = cur
    await page.waitForTimeout(60)
  }
  throw new Error('check-in pills never settled')
}

async function runTileFailure(
  browserType,
  browser,
  width,
  rootFont,
  { height = 350, pillsInBand = false } = {}
) {
  const { context, page, pageErrors } = await openMap(browserType, browser, {
    width,
    height,
    rootFont,
    failTiles: true,
  })
  const label = `${browserType} tile failure ${width}x${height}px ${rootFont}px`
  try {
    await page
      .getByText('Map tiles unavailable — check your connection.')
      .waitFor({ timeout: 10_000 })
    await page.locator('.fallback-list').waitFor()
    const fallback = await page.locator('.fallback-list li').count()
    check(`${label}: fallback lists each team's last check-in (${fallback})`, fallback === 3)
    check(
      `${label}: pills survive the fallback`,
      (await page.locator('.map-pill').count()) === CHECK_IN_IDS.length
    )
    const sized = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      pills: [...document.querySelectorAll('.map-pill')].every(
        (el) => el.getBoundingClientRect().width >= 44
      ),
    }))
    check(
      `${label}: no horizontal overflow (${sized.doc} > ${width})`,
      sized.doc <= width && sized.pills
    )
    // The fallback overlay shrinks .map-wrap; the fit/band fix keeps every
    // pill inside the usable band (below the control row, above the sheet,
    // inside the viewport) at a normal text size. Before that fix one pill sat
    // above the top bar and another behind the sheet.
    if (pillsInBand) {
      await waitPillsSettled(page)
      const band = await page.evaluate(() => {
        const controls = document
          .querySelector('.leaflet-control-container')
          .getBoundingClientRect()
        const sheetRect = document.querySelector('.check-ins').getBoundingClientRect()
        return {
          top: controls.bottom,
          bottom: sheetRect.top,
          boxes: [...document.querySelectorAll('.map-pill')].map((el) => ({
            id: el.dataset.checkIn,
            ...el.getBoundingClientRect().toJSON(),
          })),
          width: innerWidth,
        }
      })
      check(
        `${label}: every pill stays inside the usable map band (${JSON.stringify(band.boxes.map((b) => [b.id, Math.round(b.top), Math.round(b.bottom)]))} in ${Math.round(band.top)}..${Math.round(band.bottom)})`,
        band.boxes.length === CHECK_IN_IDS.length &&
          band.boxes.every(
            (b) =>
              b.top >= band.top - 1 &&
              b.bottom <= band.bottom + 1 &&
              b.left >= 0 &&
              b.right <= band.width
          )
      )
    }
    // The fallback overlay shrinks .map-wrap after the one-shot fit; tap the
    // pill that is actually reachable so the bubble coverage stays real.
    const target = await page.evaluate(() => {
      for (const el of document.querySelectorAll('.map-pill')) {
        const r = el.getBoundingClientRect()
        const x = r.left + r.width / 2
        const y = r.top + r.height / 2
        if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue
        if (document.elementFromPoint(x, y)?.closest('.map-pill') === el) {
          return { x, y, id: el.dataset.checkIn }
        }
      }
      return null
    })
    check(`${label}: a pill stays reachable in the fallback map`, target)
    if (browserType === 'chromium') await page.touchscreen.tap(target.x, target.y)
    else await page.mouse.click(target.x, target.y)
    await dialog(page).waitFor({ state: 'visible' })
    const opened = await page.evaluate(() => ({
      id: document.querySelector('[role="dialog"]').dataset.checkIn,
      focused: document.activeElement?.getAttribute('role') === 'dialog',
    }))
    check(
      `${label}: the tapped pill opens its own bubble (${JSON.stringify(opened)})`,
      opened.id !== null && opened.focused
    )
    const fits = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]')
      const r = d.getBoundingClientRect()
      return r.left >= 0 && r.right <= innerWidth && d.scrollWidth <= d.clientWidth + 1
    })
    check(`${label}: bubble opens within the viewport`, fits)
    await page.keyboard.press('Escape')
    check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
    return label
  } finally {
    await context.close()
  }
}

// P-1606: the Start star is the return-task anchor, not a check-in. Where the
// two coincide a direct tap must open the check-in (the newest one), and the
// star must still be openable where it is not covered.
async function runStartMarker(browserType, browser) {
  const same = { lat: 47.6062, lng: -122.3321 }
  const withStart = (lat, lng) => {
    const tables = buildTables()
    tables.game_state = [{ ...tables.game_state[0], start_lat: lat, start_lng: lng }]
    return tables
  }
  const label = `${browserType} start marker`
  const first = await openMap(browserType, browser, {
    width: 390,
    height: 844,
    tables: withStart(same.lat, same.lng),
  })
  let scale
  try {
    const { page } = first
    await page.locator('.start-marker').waitFor()
    const point = await page.evaluate(() => {
      const target = document.querySelector('.map-pill[data-check-in="sub-c"]')
      const r = target.getBoundingClientRect()
      const star = document.querySelector('.start-marker').getBoundingClientRect()
      const x = r.left + r.width / 2
      const y = r.top + r.height / 2
      const hit = document.elementFromPoint(x, y)
      return {
        x,
        y,
        hit: hit === target || target.contains(hit) ? 'check-in' : hit ? hit.className : 'nothing',
        star: { left: star.left, top: star.top, width: star.width, height: star.height },
      }
    })
    check(
      `${label}: a tap on the shared point resolves to the check-in (${point.hit})`,
      point.hit === 'check-in'
    )
    // The newest check-in on that point wins: sub-c (30 min ago) over sub-a (40).
    await page.mouse.click(point.x, point.y)
    await dialog(page).waitFor({ state: 'visible' })
    check(
      `${label}: the newest coincident check-in opens (${await page
        .locator('[role="dialog"] h3')
        .first()
        .textContent()})`,
      (await page.locator('[role="dialog"] h3').first().textContent()).trim() === 'Hunt the sled'
    )
    check(
      `${label}: the Start popup did not open`,
      (await page.locator('.leaflet-popup').count()) === 0
    )
    const order = await page.evaluate(() => {
      const z = (sel) => Number(getComputedStyle(document.querySelector(sel)).zIndex)
      return {
        star: z('.leaflet-marker-icon:has(.start-marker)'),
        older: z('.leaflet-marker-icon:has(.map-pill[data-check-in="sub-a"])'),
        newer: z('.leaflet-marker-icon:has(.map-pill[data-check-in="sub-c"])'),
      }
    })
    check(
      `${label}: the star paints under every pill and the newest pill on top (${JSON.stringify(order)})`,
      order.star < order.older && order.older < order.newer
    )
    // Pixel scale of the fitted view and the own-team pill's width, so the
    // second run can place the star a fixed number of pixels clear of it
    // instead of guessing at a zoom level.
    scale = await page.evaluate(() => {
      const centre = (id) => {
        const r = document.querySelector(`.map-pill[data-check-in="${id}"]`).getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }
      }
      const a = centre('sub-a')
      const f = centre('sub-f')
      // sub-a 47.6062/-122.3321, sub-f 47.604/-122.336
      return {
        pxPerLng: (f.x - a.x) / (-122.336 + 122.3321),
        pxPerLat: (f.y - a.y) / (47.604 - 47.6062),
        pillWidth: a.w,
      }
    })
  } finally {
    await first.context.close()
  }

  // Clear the own-team pill's right edge by 15px, so the star's right rim is
  // the only thing under that point.
  const OFFSET = scale.pillWidth / 2 + 30
  const second = await openMap(browserType, browser, {
    width: 390,
    height: 844,
    tables: withStart(same.lat, same.lng + OFFSET / scale.pxPerLng),
  })
  try {
    const { page } = second
    await page.locator('.start-marker').waitFor()
    const exposed = await page.evaluate(() => {
      const star = document.querySelector('.start-marker').getBoundingClientRect()
      const pillBox = document
        .querySelector('.map-pill[data-check-in="sub-c"]')
        .getBoundingClientRect()
      const x = star.right - 5
      const y = star.top + star.height / 2
      const hit = document.elementFromPoint(x, y)
      return {
        x,
        y,
        hit: hit?.closest('.start-marker') ? 'start' : (hit?.className ?? 'nothing'),
        gap: Math.round(star.left - pillBox.right),
      }
    })
    check(
      `${label}: the offset star is individually openable (${JSON.stringify(exposed)})`,
      exposed.hit === 'start' && exposed.gap > 0
    )
    await page.mouse.click(exposed.x, exposed.y)
    await page.locator('.leaflet-popup').waitFor({ state: 'visible' })
    check(
      `${label}: the star opens its own Start popup`,
      (await page.locator('.leaflet-popup').textContent()).includes('Start / finish')
    )
    check(
      `${label}: no check-in bubble was opened by the star tap`,
      (await page.locator('[role="dialog"]').count()) === 0
    )
  } finally {
    await second.context.close()
  }
  return `${label} coincident tap, paint order, offset star`
}

let exitCode = 0
// Use Playwright's bundled chromium (no system /usr/bin/chromium here); an
// explicit CHROME_BIN still wins when a host wants a system build.
const launchers = [
  ['chromium', chromium, process.env.CHROME_BIN],
  ['firefox', firefox, null],
].filter(([type]) => !browserFilter || browserFilter === type)

try {
  for (const [type, impl, executablePath] of launchers) {
    let browser
    try {
      browser = await impl.launch(executablePath ? { executablePath } : {})
    } catch (e) {
      console.error(`FAIL ${type} launch: ${e.message.split('\n')[0]}`)
      exitCode = 1
      continue
    }
    try {
      for (const label of await runMatrix(type, browser))
        console.log(`PASS ${label} targets, overflow, icons, sheet peek/expanded`)
      console.log(`PASS ${await runInteractions(type, browser)} pills, bubble, keyboard, list`)
      console.log(
        `PASS ${await runSheetKeyboard(type, browser)} toggle wiring, keys, inert, Escape order`
      )
      console.log(
        `PASS ${await runSelectionAndLayers(type, browser)} band, focus, z-order, controls`
      )
      console.log(`PASS ${await runSheetDrag(type, browser)} drag snap, tap-vs-drag, pan, touch`)
      console.log(`PASS ${await runSheetScroll(type, browser)} internal list scroll`)
      console.log(`PASS ${await runTightSheet(type, browser)} tight 393px sheet reachable`)
      console.log(`PASS ${await runLastItemFocus(type, browser)} canvas focus fallback`)
      console.log(
        `PASS ${(await runBandClearance(type, browser)).join(', ')} peek clears countdown pill + nav, pill above sheet`
      )
      console.log(`PASS ${await runRealtime(type, browser)} resync, focus, reconcile`)
      console.log(`PASS ${await runStartMarker(type, browser)}`)
      console.log(`PASS ${await runTileFailure(type, browser, 320, 32)}`)
      console.log(`PASS ${await runTileFailure(type, browser, 393, 16)}`)
      console.log(
        `PASS ${await runTileFailure(type, browser, 393, 16, { height: 700, pillsInBand: true })} pills inside the usable band`
      )
    } catch (e) {
      console.error(`FAIL ${type}: ${e.message}`)
      exitCode = 1
    } finally {
      await browser.close()
    }
  }
} finally {
  server.closeAllConnections()
  server.close()
}
process.exit(exitCode)

function reply(ws, vsnArray, joinRef, ref, event, topic, payload) {
  if (vsnArray) ws.send(JSON.stringify([joinRef, ref, topic, event, payload]))
  else ws.send(JSON.stringify({ topic, ref, join_ref: joinRef, event, payload }))
}
