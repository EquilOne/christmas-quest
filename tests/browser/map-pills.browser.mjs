// P-1512 check-in map pills: browser suite (fixture build and Playwright setup
// as in tests/browser/README.md).
//
//   node tests/browser/map-pills.browser.mjs [--browser chromium|firefox]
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

async function activate(browserType, locator) {
  await locator.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }))
  if (browserType === 'chromium') await locator.tap()
  else await locator.click()
}

async function clickCentered(locator) {
  await locator.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }))
  await locator.click()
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
  return { context, page, tables, pushMapChange, pageErrors }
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
  return pills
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
    }))
    check(
      `${label}: list item selects the same bubble (${JSON.stringify(viaList)})`,
      viaList.title === 'Hunt the sled' &&
        viaList.current === 'true' &&
        viaList.expanded === 'true' &&
        viaList.otherCurrent === null
    )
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

    check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
    return label
  } finally {
    await context.close()
  }
}

async function runTileFailure(browserType, browser, width, rootFont) {
  const { context, page, pageErrors } = await openMap(browserType, browser, {
    width,
    height: 350,
    rootFont,
    failTiles: true,
  })
  const label = `${browserType} tile failure ${width}px ${rootFont}px`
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
    await activate(browserType, pill(page, 'sub-b'))
    await dialog(page).waitFor({ state: 'visible' })
    const fits = await page.evaluate(() => {
      const r = document.querySelector('[role="dialog"]').getBoundingClientRect()
      return (
        r.left >= 0 &&
        r.right <= innerWidth &&
        document.querySelector('[role="dialog"]').scrollWidth <=
          document.querySelector('[role="dialog"]').clientWidth + 1
      )
    })
    check(`${label}: bubble opens within the viewport`, fits)
    await page.keyboard.press('Escape')
    check(`${label}: no page errors (${pageErrors.join('; ')})`, pageErrors.length === 0)
    return label
  } finally {
    await context.close()
  }
}

let exitCode = 0
const launchers = [
  ['chromium', chromium, '/usr/bin/chromium'],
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
        console.log(`PASS ${label} targets, overflow, icons`)
      console.log(`PASS ${await runInteractions(type, browser)} pills, bubble, keyboard, list`)
      console.log(`PASS ${await runRealtime(type, browser)} resync, focus, reconcile`)
      console.log(`PASS ${await runTileFailure(type, browser, 320, 32)}`)
      console.log(`PASS ${await runTileFailure(type, browser, 393, 16)}`)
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
