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
const mutate = args.includes('--mutate')
const expectFail = args.includes('--expect-fail')
const landmarks = args.includes('--landmarks')
const negativeFixture = args.includes('--no-map-no-css')
if (mutate !== expectFail || (mutate && landmarks) || (negativeFixture && !mutate)) {
  console.error(
    'Use --mutate and --expect-fail together, optionally with --no-map-no-css, and without --landmarks'
  )
  process.exit(1)
}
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

const dist = resolve(
  await realpath(repoRoot),
  negativeFixture ? 'tests/browser/fixtures/no-map-no-css' : (process.env.QUEST_TEST_DIST ?? 'dist')
)
if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/index.html missing — build first (README: fixture-env pnpm build)')
  process.exit(1)
}

const team = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Fixture Team',
  color: '#14532d',
  join_code: 'DEMO',
}
const tasks = Array.from({ length: 24 }, (_, i) => ({
  id: `${String(i + 1).padStart(8, '0')}-1111-4111-8111-111111111111`,
  title: `Task ${String(i + 1).padStart(2, '0')}`,
  description: 'Find a Christmas decoration.',
  category: 'sightings',
  difficulty: 'easy',
  points: 10,
  lat: i === 0 ? 0 : null,
  lng: i === 0 ? -122.3321 : null,
  votable: false,
}))
const tables = {
  people: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Fixture Player',
      name_key: 'fixture player',
      team_id: team.id,
      small_team: false,
      created_at: '2026-12-01T00:00:00Z',
    },
  ],
  teams: [team],
  tasks,
  categories: [{ name: 'sightings', display_order: 1 }],
  game_state: [
    { game_start: null, ended_at: null, soft_limit_minutes: 60, hard_limit_minutes: 90 },
  ],
}
const checkIn = {
  id: '22222222-2222-4222-8222-222222222222',
  team_id: team.id,
  task_id: tasks[0].id,
  status: 'approved',
  created_at: '2026-12-23T12:00:00Z',
  lat: 47.6062,
  lng: -122.3321,
}
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR2oAAAAASUVORK5CYII=',
  'base64'
)

function mutateCss(bytes) {
  const rule = bytes
    .toString()
    .match(/(\.map-wrap\.svelte-[\w-]+)\s*\{[^}]*min-height:\s*min\(12rem,\s*50dvh\)/)
  return rule
    ? Buffer.concat([bytes, Buffer.from(`\n${rule[1]}{min-height:0;--shell-floor-mutated:1}\n`)])
    : bytes
}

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
    const body = mutate && extname(file) === '.css' ? mutateCss(bytes) : bytes
    res.writeHead(200, { 'content-type': mime ?? 'application/octet-stream' }).end(body)
  } catch {
    res.writeHead(404).end()
  }
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const origin = `http://127.0.0.1:${server.address().port}`
const SUPABASE_ORIGIN = 'http://127.0.0.1:46150' // baked into the fixture build

const widths = mutate ? [320] : [320, 360, 393]
const viewportHeight = 350
// width, height, root font px (32 = 200% text), color scheme, side notch
// inset in px (0 = none), forced colors ('active' emulates forced-colors).
const landmarkMatrix = [
  [320, 720, 16, 'light'],
  [320, 720, 32, 'dark'],
  // P-1507: the extreme cell — 320px, 200% text, a 32px notch on each side —
  // in both the theme the overlap was reported in and forced colors.
  [320, 720, 32, 'light', 32],
  [320, 720, 32, 'light', 32, 'active'],
  [360, 720, 16, 'light'],
  [393, 840, 16, 'dark'],
  [384, 800, 16, 'dark'],
  [412, 840, 16, 'light'],
  [412, 840, 32, 'light'],
  [1280, 800, 16, 'dark'],
  [320, 500, 32, 'light'],
  [320, 350, 32, 'light'],
]

const state = (page) =>
  page.evaluate(() => {
    const rect = (el) => el.getBoundingClientRect().toJSON()
    const wrap = document.querySelector('.map-wrap')
    const style = wrap ? getComputedStyle(wrap) : null
    const canvas = document.querySelector('.map-canvas')
    const pane = document.querySelector('.leaflet-map-pane')
    const footer = document.querySelector('.bottom-nav')
    const bar = document.querySelector('.top-bar')
    return {
      y: scrollY,
      max: document.documentElement.scrollHeight - innerHeight,
      rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
      mapMin: style ? parseFloat(style.minHeight) : null,
      floorMutated: style?.getPropertyValue('--shell-floor-mutated').trim() === '1',
      map: canvas ? rect(canvas) : null,
      pane: pane ? getComputedStyle(pane).transform : null,
      footer: footer ? rect(footer) : null,
      bar: bar ? rect(bar) : null,
    }
  })

function check(name, value) {
  if (!value) throw new Error(name)
}

class MapFloorMismatch extends Error {
  constructor({ mapMin, floorMutated }, expected, width) {
    super(`map floor min(12rem,50dvh) (${width}): ${mapMin} vs ${expected}`)
    this.actual = mapMin
    this.mutated = floorMutated
  }
}

// Chromium only: real compositor touch via CDP.
async function cdpSwipe(cdp, x, start, end, delay = 20) {
  const point = (y) => ({ x, y, id: 1, radiusX: 1, radiusY: 1, force: 1 })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(start)] })
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [point(Math.round(start + (end - start) * (i / 12)))],
    })
    await new Promise((r) => setTimeout(r, delay))
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

// Mouse drag pans the Leaflet map in engines without CDP touch.
async function mouseSwipe(page, x, start, end) {
  await page.mouse.move(x, start)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(x, Math.round(start + (end - start) * (i / 12)))
    await new Promise((r) => setTimeout(r, 20))
  }
  await page.mouse.up()
}

async function openFixture(
  browserType,
  browser,
  width,
  height,
  rootFont,
  colorScheme,
  failTiles = false,
  captain = false,
  inset = 0,
  forcedColors = null
) {
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme,
    ...(forcedColors ? { forcedColors } : {}),
    permissions: ['geolocation'],
    geolocation: { latitude: 47.6062, longitude: -122.3321, accuracy: 12 },
  })
  const fixtureTables = {
    ...tables,
    people: [...tables.people],
    // #44: the captain variant makes the fixture player the captain of the
    // team so the captain-only surfaces render for them.
    teams: captain
      ? tables.teams.map((t) => ({
          ...t,
          captain_person_id: '33333333-3333-4333-8333-333333333333',
        }))
      : [...tables.teams],
    game_state: tables.game_state.map((row) => ({ ...row })),
    notification_events: [],
    narrator_posts: [],
    tasks: tables.tasks.map((task) => ({ ...task })),
    ...(failTiles ? { submissions: [checkIn] } : {}),
  }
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
      if (u.pathname === '/functions/v1/host-op') {
        const body = req.postDataJSON()
        if (body?.action === 'ping') {
          return route.fulfill({ headers: h, json: { ok: true, action: 'ping' } })
        }
        if (body?.action === 'update-task') {
          const task = fixtureTables.tasks.find((t) => t.id === body.taskId)
          if (!task || typeof body.patch?.votable !== 'boolean') {
            return route.fulfill({
              status: 400,
              headers: h,
              json: { error: 'Missing votable flag' },
            })
          }
          Object.assign(task, body.patch)
          return route.fulfill({ headers: h, json: { ok: true, action: 'update-task' } })
        }
        if (body?.action === 'list-bug-reports') {
          return route.fulfill({
            headers: h,
            json: {
              ok: true,
              action: 'list-bug-reports',
              newCount: 2,
              nextCursor: null,
              rows: [
                {
                  id: 'bug-unassigned',
                  ref: 'CQ-1',
                  created_at: '2026-12-23T12:00:00Z',
                  status: 'new',
                  triaged_at: null,
                  description: 'Pool player report',
                  screen: 'tasks',
                  task_id: null,
                  team_id: null,
                  reporter_name: 'Pool Player',
                  build_id: null,
                  github_status: 'created',
                  github_issue_number: 48,
                  github_issue_url: 'https://example.test/48',
                },
                {
                  id: 'bug-team',
                  ref: 'CQ-2',
                  created_at: '2026-12-23T12:01:00Z',
                  status: 'new',
                  triaged_at: null,
                  description: 'Seated player report',
                  screen: 'feed',
                  task_id: null,
                  team_id: team.id,
                  reporter_name: 'Fixture Player',
                  build_id: null,
                  github_status: 'created',
                  github_issue_number: 49,
                  github_issue_url: 'https://example.test/49',
                },
              ],
            },
          })
        }
      }
      const table = u.pathname.split('/').pop()
      const id = table === 'people' ? u.searchParams.get('id') : null
      const list =
        u.searchParams.has('or') && table !== 'notification_events'
          ? []
          : (fixtureTables[table] ?? []).filter((row) => !id || id === `eq.${row.id}`)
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
  let emitChange
  // The feed channel joins when the Feed screen mounts; narrator emits in
  // the notification lane wait for it so no event races the subscription.
  let resolveFeedJoined
  const feedJoined = new Promise((resolve) => (resolveFeedJoined = resolve))
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    const subscriptions = new Map()
    emitChange = (table, type, row) => {
      const matches = [...subscriptions].filter(([, { filters }]) =>
        filters.some(
          (filter) =>
            filter.table === table && (!filter.filter || filter.filter === `id=eq.${row.id}`)
        )
      )
      check(`${table} channel joined`, matches.length > 0)
      for (const [topic, { joinRef, filters }] of matches) {
        ws.send(
          JSON.stringify([
            joinRef,
            null,
            topic,
            'postgres_changes',
            {
              ids: filters.filter((filter) => filter.table === table).map((filter) => filter.id),
              data: {
                type,
                schema: 'public',
                table,
                record: row,
                columns: [],
              },
            },
          ])
        )
      }
    }
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (Array.isArray(m)) {
        const [j, r, t, event, payload] = m
        const filters =
          event === 'phx_join' &&
          (/^realtime:(notifications|game-state|pool):/.test(t) || t === 'realtime:feed')
            ? payload.config.postgres_changes.map((filter, i) => ({ ...filter, id: i + 1 }))
            : []
        if (filters.length) {
          subscriptions.set(t, { joinRef: j, filters })
          if (t === 'realtime:feed') resolveFeedJoined()
        }
        if (event === 'phx_leave') subscriptions.delete(t)
        const response = { postgres_changes: filters }
        ws.send(JSON.stringify([j, r, t, 'phx_reply', { status: 'ok', response }]))
      } else if (m.event) {
        ws.send(
          JSON.stringify({
            topic: m.topic,
            ref: m.ref,
            join_ref: m.join_ref,
            event: 'phx_reply',
            payload: { status: 'ok', response: { postgres_changes: [] } },
          })
        )
      }
    })
  })

  const page = await context.newPage()
  await page.addInitScript(
    ({ team: t, rootFont, inset: notch }) => {
      if (!sessionStorage.getItem('shell-fixture-booted')) {
        sessionStorage.setItem('shell-fixture-booted', '1')
        localStorage.setItem(
          'csh-session',
          JSON.stringify({
            teamId: t.id,
            teamCode: t.join_code,
            personId: '33333333-3333-4333-8333-333333333333',
            personName: 'Fixture Player',
          })
        )
      }
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${rootFont}px`
        if (notch > 0) {
          // P-1507: emulate a 32px side notch through the --inset-* seam in
          // app.css (published from env(safe-area-inset-*)) so Firefox, which
          // has no CDP safe-area override, runs the same cell.
          const style = document.createElement('style')
          style.textContent = `:root{--inset-top:${notch}px;--inset-right:${notch}px;--inset-bottom:${notch}px;--inset-left:${notch}px}`
          document.head.append(style)
        }
      })
    },
    { team, rootFont, inset }
  )
  await page.goto(origin)
  await page.locator('.task-open').last().waitFor()
  const cdp = browserType === 'chromium' ? await context.newCDPSession(page) : null
  return {
    context,
    page,
    cdp,
    setGameStart(game_start) {
      const row = fixtureTables.game_state[0]
      row.game_start = game_start
      emitChange('game_state', 'UPDATE', row)
    },
    // P-1547: pre-start scoring settings the tutorial must show for the run.
    setLimits(soft, hard, maxPenalty, testMode) {
      const row = fixtureTables.game_state[0]
      row.soft_limit_minutes = soft
      row.hard_limit_minutes = hard
      row.max_penalty = maxPenalty
      row.test_mode = testMode
      emitChange('game_state', 'UPDATE', row)
    },
    feedJoined,
    addPlayer(player) {
      fixtureTables.people.push(player)
    },
    seatPlayer(id) {
      const player = fixtureTables.people.find((row) => row.id === id)
      player.team_id = team.id
      emitChange('people', 'UPDATE', player)
    },
    makeDraftReady() {
      fixtureTables.draft_state = [
        {
          cycle: 1,
          phase: 'draft',
          started_at: null,
          turn_seq: 1,
          version: 1,
          current_team_id: null,
          current_pick_index: 0,
        },
      ]
    },
    notify(row) {
      fixtureTables.notification_events.unshift(row)
      emitChange('notification_events', 'INSERT', row)
    },
    // P-1550 (GH #38): narrator rows follow the frostbyte shape — an empty
    // claim insert, then an update that fills the body on the same row.
    narrator(row, type = 'UPDATE') {
      const table = fixtureTables.narrator_posts
      const at = table.findIndex((r) => r.id === row.id)
      if (type === 'INSERT' || at === -1) table.unshift(row)
      else table[at] = row
      emitChange('narrator_posts', type, row)
    },
  }
}

async function runTutorial(browserType, browser) {
  const { context, page, setGameStart, setLimits, addPlayer, seatPlayer, makeDraftReady } =
    await openFixture(browserType, browser, 320, viewportHeight, 32, 'dark')
  try {
    const heading = page.getByRole('heading', { name: 'How to play', exact: true })
    const nav = page.getByRole('navigation', { name: 'Main' })
    const finish = page.getByRole('button', { name: 'Finish tutorial', exact: true })
    const skip = page.getByRole('button', { name: 'Skip tutorial', exact: true })
    const draft = page.getByRole('heading', { name: 'Stage 2: Pick teammates' })
    const host = page.getByRole('button', { name: 'Back to game', exact: false })
    const assertGate = async () => {
      await heading.waitFor()
      check('main navigation is unmounted during tutorial', (await nav.count()) === 0)
      check(
        'task cards are unmounted during tutorial',
        (await page.locator('.task-open').count()) === 0
      )
      check('draft is unmounted during tutorial', (await draft.count()) === 0)
      check('host setup is unmounted during tutorial', (await host.count()) === 0)
    }
    const choiceFor = (id) => page.evaluate((key) => localStorage.getItem(`cq:tutorial:${key}`), id)
    const tutorialText = () =>
      page.evaluate(() => document.querySelector('.tutorial')?.innerText ?? '')
    const firstPlayer = tables.people[0]
    const secondPlayer = {
      ...firstPlayer,
      id: '44444444-4444-4444-8444-444444444444',
      name: 'Late Player',
      name_key: 'late player',
      team_id: null,
    }
    const start = new Date().toISOString()
    await nav.getByRole('button', { name: 'Feed', exact: true }).click()
    await nav.locator('[aria-current="page"]').filter({ hasText: 'Feed' }).waitFor()
    // P-1547: host changed the limits pre-start — the tutorial must show the
    // run's real 45/75/25 values, never the 60/90/50 defaults.
    setLimits(45, 75, 25, false)
    setGameStart(start)
    await assertGate()
    const runText = await tutorialText()
    check(
      'tutorial shows the run limits, not the defaults',
      runText.includes('minute 45') &&
        runText.includes('minute 75') &&
        runText.includes('25 points')
    )
    check(
      'tutorial does not show the default limits',
      !runText.includes('minute 60') &&
        !runText.includes('minute 90') &&
        !runText.includes('50 points')
    )
    check(
      'tutorial heading is focused',
      await heading.evaluate((el) => el === document.activeElement)
    )
    check(
      'tutorial fits at 320px with 200% text',
      await page.evaluate(
        () => document.documentElement.scrollWidth === document.documentElement.clientWidth
      )
    )
    await page.touchscreen.tap(1, 1)
    await page.keyboard.press('Escape')
    await page.goBack()
    await assertGate()
    for (const route of [
      'tasks',
      `tasks/${tasks[0].id}`,
      'feed',
      'scoreboard?host=1',
      'draft',
      'map',
    ]) {
      await page.goto(`${origin}/#/${route}`)
      await assertGate()
    }
    await page.reload()
    await assertGate()
    await finish.tap()
    await nav.locator('[aria-current="page"]').filter({ hasText: 'Map' }).waitFor()
    await page.reload()
    await nav.locator('[aria-current="page"]').filter({ hasText: 'Map' }).waitFor()
    check(
      'completion persists for first player',
      (await choiceFor(firstPlayer.id)) === `${Date.parse(start)}:completed`
    )

    addPlayer(secondPlayer)
    await page.evaluate(({ id, name }) => {
      localStorage.setItem(
        'csh-session',
        JSON.stringify({ teamId: null, personId: id, personName: name })
      )
    }, secondPlayer)
    await page.reload()
    await page.getByRole('heading', { name: "You're in the pool, Late Player!" }).waitFor()
    check('unseated player does not see the tutorial', (await heading.count()) === 0)
    seatPlayer(secondPlayer.id)
    await assertGate()
    await skip.tap()
    await nav.waitFor()
    await page.reload()
    await nav.waitFor()
    check(
      'skip persists separately for late player',
      (await choiceFor(secondPlayer.id)) === `${Date.parse(start)}:skipped`
    )

    setGameStart(null)
    await page.getByRole('timer').filter({ hasText: "Game hasn't started" }).waitFor()
    await page.waitForFunction(
      (ids) => ids.every((id) => localStorage.getItem(`cq:tutorial:${id}`) === null),
      [firstPlayer.id, secondPlayer.id]
    )
    makeDraftReady()
    await page.reload()
    await draft.waitFor()
    // P-1547: a test-mode run has no time limit — the tutorial must say so
    // instead of quoting minute deadlines.
    setLimits(45, 75, 25, true)
    setGameStart(new Date(Date.parse(start) + 1000).toISOString())
    await assertGate()
    const testText = await tutorialText()
    check(
      'test-mode tutorial shows no time limit',
      testText.toLowerCase().includes('no time limit') && !testText.includes('minute 45')
    )
    await skip.tap()
    await draft.waitFor()
  } finally {
    await context.close()
  }
}

async function runNotifications(browserType, browser) {
  const { context, page, notify, setGameStart, narrator, feedJoined } = await openFixture(
    browserType,
    browser,
    320,
    720,
    32,
    'light'
  )
  try {
    const refresh = () =>
      page.waitForResponse((r) => r.url().includes('/rest/v1/notification_events'))
    const clock = {
      id: 1,
      kind: 'clock-warning',
      title: 'Return deadline approaching',
      body: 'Head back to the start.',
      route: 'tasks',
      audience: 'all',
      person_id: null,
      team_id: team.id,
      exclude_person_id: null,
      important: true,
      sticky: true,
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    }
    const first = refresh()
    notify(clock)
    await first
    const toast = page.getByRole('alert').filter({ hasText: clock.title })
    await toast.waitFor().catch(async (error) => {
      throw new Error(`Urgent alert missing: ${await page.locator('body').innerText()}`, {
        cause: error,
      })
    })
    const stack = await page.getByRole('region', { name: 'Game alerts' }).boundingBox()
    const top = await page.locator('.top-bar').boundingBox()
    const bottom = await page.locator('.bottom-nav').boundingBox()
    check(
      'toasts fit between the bars at 320px and 200%',
      stack.y >= top.y + top.height && stack.y + stack.height <= bottom.y
    )
    const dismiss = page.getByRole('button', { name: `Dismiss ${clock.title}` })
    const target = await dismiss.boundingBox()
    check('toast dismiss target is at least 44px', target.width >= 44 && target.height >= 44)
    await dismiss.click()
    await toast.waitFor({ state: 'hidden' })

    const feed = {
      ...clock,
      id: 2,
      title: 'A new entry',
      kind: 'feed-post',
      route: 'feed',
      team_id: null,
      important: false,
      sticky: false,
      created_at: new Date().toISOString(),
    }
    const own = refresh()
    notify({ ...feed, exclude_person_id: tables.people[0].id })
    await own
    check(
      'own post leaves no unread badge',
      await page.getByRole('button', { name: 'Feed', exact: true }).isVisible()
    )
    notify({ ...feed, id: 3, created_at: new Date().toISOString() })
    const badge = page.getByRole('button', { name: 'Feed, unread activity' })
    await badge.waitFor()
    check(
      'important default suppresses ambient feed toast',
      (await page.getByText(feed.title).count()) === 0
    )
    await page.reload()
    await badge.waitFor()
    await badge.click()
    await page.getByRole('button', { name: 'Feed', exact: true }).waitFor()
    check('feed badge clears by visiting Feed', (await badge.count()) === 0)

    // P-1550 (GH #38): the Frostbyte toast opens the feed FROM host setup,
    // and the narrator post it announces is on the feed when it lands. The
    // clock runs so the feed's narrator gate matches the post's game_start;
    // the tutorial choice is pre-written for that run. Narrator emits wait
    // for the feed's realtime join so no event races the subscription.
    await feedJoined
    const start = new Date().toISOString()
    await page.evaluate(
      ([person, at]) =>
        localStorage.setItem(`cq:tutorial:${person}`, `${Date.parse(at)}:completed`),
      ['33333333-3333-4333-8333-333333333333', start]
    )
    setGameStart(start)
    const claim = {
      id: 'narrator-1',
      tick: 15,
      body: '',
      game_start: start,
      created_at: new Date().toISOString(),
    }
    narrator(claim, 'INSERT')
    check(
      'an empty narrator claim renders no card',
      (await page.locator('.narrator-card').count()) === 0
    )
    const filled = { ...claim, body: 'Frozen news: the hunt is on.' }
    narrator(filled, 'UPDATE')
    await page.getByText('Frozen news: the hunt is on.').waitFor()
    check('the filled narrator post lands on the live feed', true)

    await page.getByRole('button', { name: 'Game menu' }).click()
    await page.getByRole('button', { name: 'Host setup' }).click()
    const adminPanel = page.getByRole('heading', { name: 'Admin panel', level: 1, exact: true })
    await adminPanel.waitFor()
    const frostRefetch = refresh()
    notify({
      ...clock,
      id: 6,
      kind: 'frostbyte',
      title: 'Frostbyte has an update',
      body: 'Open the feed for the latest.',
      route: 'feed',
      team_id: null,
      important: true,
      sticky: false,
      created_at: new Date().toISOString(),
    })
    await frostRefetch
    const frostToast = page.getByRole('status').filter({ hasText: 'Frostbyte has an update' })
    await frostToast.waitFor()
    await page.getByRole('button', { name: 'Open Frostbyte has an update' }).click()
    await page.getByRole('heading', { level: 1, name: 'Feed', exact: true }).waitFor()
    check('the Frostbyte toast leaves host setup for the feed', (await adminPanel.count()) === 0)
    await page.getByText('Frozen news: the hunt is on.').waitFor()
    check('the narrator post is on the feed the toast opened', true)

    await page.getByRole('button', { name: 'Game menu' }).click()
    await page.getByRole('button', { name: 'Notifications' }).click()
    const settings = page.getByRole('dialog', { name: 'Notifications' })
    const level = settings.getByLabel('Alert level')
    check('important default', (await level.inputValue()) === 'important')
    await level.selectOption('muted')
    await settings.getByRole('button', { name: 'Done' }).click()
    await page.getByRole('button', { name: 'Tasks', exact: true }).click()
    const muted = refresh()
    notify({ ...clock, id: 4, title: 'Muted warning' })
    await muted
    check(
      'muted setting suppresses urgent toast',
      (await page.getByText('Muted warning').count()) === 0
    )
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'userAgent', { value: 'iPhone Safari' })
    )
    await page.reload()
    await page.getByRole('button', { name: 'Game menu' }).click()
    await page.getByRole('button', { name: 'Notifications' }).click()
    await page.getByText('In Safari, tap Share → Add to Home Screen.').waitFor()
    check(
      'iOS regular tab has no dead push prompt',
      (await page.getByRole('button', { name: 'Enable background alerts' }).count()) === 0
    )
  } finally {
    await context.close()
  }
}

async function auditMain(page, label) {
  check(`${label}: one main`, (await page.getByRole('main').count()) === 1)
  check(
    `${label}: one top-level main`,
    await page.evaluate(
      () =>
        document.querySelectorAll('main').length === 1 &&
        Boolean(document.querySelector('#app > main'))
    )
  )
}

async function auditLandmarks(page, cdp, label, heading, banners = 1) {
  await auditMain(page, label)
  if (heading) await page.getByRole('heading', { level: 1, name: heading, exact: true }).waitFor()
  const headings = await page.getByRole('heading', { level: 1 }).count()
  check(`${label}: ${heading ? 'one' : 'no'} h1`, headings === (heading ? 1 : 0))
  check(
    `${label}: expected ${banners} banner(s)`,
    (await page.getByRole('banner').count()) === banners
  )
  if (cdp) {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree')
    const nativeCount = (role) => nodes.filter((n) => !n.ignored && n.role?.value === role).length
    check(`${label}: Chromium AX main`, nativeCount('main') === 1)
    check(`${label}: Chromium AX banners`, nativeCount('banner') === banners)
  }
}

async function auditShellControls(page, label, standardText, inset = 0) {
  await page.getByRole('button', { name: 'Game menu' }).click()
  const geometry = await page.evaluate(() => {
    const rect = (selector) => document.querySelector(selector).getBoundingClientRect()
    const report = document.querySelector('.nav-report button')
    const box = report.getBoundingClientRect()
    const text = document.createRange()
    text.selectNodeContents(report)
    const lines = [...text.getClientRects()]
    const nav = [...document.querySelectorAll('.bottom-nav button')].map((button) =>
      button.getBoundingClientRect()
    )
    const menu = rect('#game-menu')
    const targets = [...document.querySelectorAll('.top-actions button')].map((button) =>
      button.getBoundingClientRect()
    )
    // P-1507: the wordmark must reflow before it reaches the Game menu button.
    // Its box can stay inside .brand while its line boxes paint over the
    // button, so measure the rendered line rects, not the element rect.
    const brand = document.querySelector('.brand-name')
    const button = document.querySelector('.menu-toggle').getBoundingClientRect()
    const brandLines = (() => {
      const range = document.createRange()
      range.selectNodeContents(brand)
      return [...range.getClientRects()]
    })()
    return {
      overflow: document.documentElement.scrollWidth > innerWidth,
      menuFits: menu.left >= 0 && menu.right <= innerWidth,
      targetsFit: [...targets, ...nav].every(({ width, height }) => width >= 44 && height >= 44),
      reportFits:
        lines.length > 0 &&
        lines.every(({ left, right }) => left >= box.left && right <= box.right),
      separatorInline: rect('.nav-report span').right <= box.left,
      oneRow: nav.every(({ top, bottom }) => top >= nav[0].top && bottom <= nav[0].bottom),
      wordmarkRight: brandLines.length ? Math.max(...brandLines.map((line) => line.right)) : 0,
      menuLeft: button.left,
      barPaddingLeft: parseFloat(getComputedStyle(document.querySelector('.top-bar')).paddingLeft),
      wordmarkOverlapsMenu: brandLines.some(
        (line) =>
          line.right > button.left + 0.5 && line.top < button.bottom && line.bottom > button.top
      ),
    }
  })
  check(`${label}: shell controls fit the viewport`, !geometry.overflow && geometry.menuFits)
  check(`${label}: shell targets are at least 44px`, geometry.targetsFit)
  check(
    `${label}: report wraps within its button beside the separator`,
    geometry.reportFits && geometry.separatorInline
  )
  check(
    `${label}: wordmark stops before the Game menu button (${geometry.wordmarkRight} vs ${geometry.menuLeft})`,
    !geometry.wordmarkOverlapsMenu && geometry.wordmarkRight <= geometry.menuLeft
  )
  if (inset > 0) {
    check(
      `${label}: the ${inset}px notch reaches the top bar (${geometry.barPaddingLeft})`,
      Math.abs(geometry.barPaddingLeft - (16 + inset)) <= 0.5
    )
  }
  if (standardText) check(`${label}: bottom bar is inline at standard text size`, geometry.oneRow)
}

async function auditAdminChrome(page, label) {
  const title = page.getByRole('heading', { name: 'Admin panel', level: 1, exact: true })
  const geometry = await title.evaluate((heading) => {
    const header = heading.parentElement
    const card = header.nextElementSibling
    const cardStyle = getComputedStyle(card)
    const junction = () => {
      const titleBox = header.getBoundingClientRect()
      const cardBox = card.getBoundingClientRect()
      return {
        gap: cardBox.top - titleBox.bottom,
        left: cardBox.left - titleBox.left,
        right: cardBox.right - titleBox.right,
      }
    }
    window.scrollTo(0, 0)
    const atTop = junction()
    window.scrollTo(0, document.documentElement.scrollHeight)
    const scrolled = junction()
    window.scrollTo(0, 0)
    return {
      titleSquare: getComputedStyle(header).borderRadius === '0px',
      controlsSquare: getComputedStyle(card.firstElementChild).borderRadius === '0px',
      cardTopSquare:
        cardStyle.borderTopLeftRadius === '0px' && cardStyle.borderTopRightRadius === '0px',
      cardBottomRounded:
        parseFloat(cardStyle.borderBottomLeftRadius) > 0 &&
        parseFloat(cardStyle.borderBottomRightRadius) > 0,
      atTop,
      scrolled,
    }
  })
  check(`${label}: square admin title`, geometry.titleSquare && geometry.controlsSquare)
  check(
    `${label}: flush controls card with square top and rounded bottom (${JSON.stringify(geometry)})`,
    geometry.cardTopSquare &&
      geometry.cardBottomRounded &&
      [geometry.atTop, geometry.scrolled].every(
        ({ gap, left, right }) => Math.abs(gap) < 1 / 1024 && left === 0 && right === 0
      )
  )
  check(
    `${label}: no standings in admin`,
    (await page.getByRole('region', { name: 'First place' }).count()) === 0
  )
}

async function runAdminNavigation(browserType, browser) {
  const { context, page } = await openFixture(browserType, browser, 320, 640, 16, 'light')
  try {
    // The host panel lives on the host setup route; the player scoreboard no
    // longer carries a gate or menu (P-1556).
    await page.getByRole('button', { name: 'Game menu' }).click()
    await page.getByRole('button', { name: 'Host setup', exact: true }).click()
    await page.getByLabel('Host code', { exact: true }).fill('fixture-host-code')
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    const menu = page.getByRole('heading', { name: 'Host controls', exact: true })
    await menu.waitFor()
    const oldEntries = page.getByRole('button', {
      name: /^(Game clock|Teams & captains|Roster|Trivia & captains)\b/,
    })
    check('admin menu has no superseded entries', (await oldEntries.count()) === 0)
    check(
      'draft is not on the admin menu',
      (await page.getByRole('region', { name: 'Draft' }).count()) === 0
    )

    await page.getByRole('button', { name: /^Gameplay\b/ }).click()
    const heading = page.getByRole('heading', { name: 'Gameplay', level: 2, exact: true })
    await heading.waitFor()
    await page.getByRole('heading', { name: 'Game clock', level: 3, exact: true }).waitFor()
    await page.getByRole('heading', { name: 'Trivia & captains', level: 3, exact: true }).waitFor()
    await page.getByRole('region', { name: 'Draft', exact: true }).waitFor()

    const back = page.getByRole('button', { name: '‹ Host menu', exact: true })
    const { x, y, scrolled, hit, atBarBottom } = await back.evaluate((button) => {
      const heading = document.querySelector('.host-panel .hp-title')
      const initialScroll = scrollY
      window.scrollTo(0, document.documentElement.scrollHeight)
      const box = button.getBoundingClientRect()
      const x = box.left + box.width / 2
      const y = box.top + box.height / 2
      const topBar = document.querySelector('.top-bar.pinned, .setup-bar')
      return {
        x,
        y,
        scrolled: scrollY > initialScroll && heading.getBoundingClientRect().bottom < box.top,
        // The sticky offset is the bar's offsetHeight (integer px) while its
        // rendered bottom is fractional (setup-bar: 78 vs 78.19px), so allow
        // the same 1px subpixel tolerance atBarBottom uses (P-1556).
        hit:
          box.top >= (topBar?.getBoundingClientRect().bottom ?? 0) - 1 &&
          box.bottom <= innerHeight &&
          button.contains(document.elementFromPoint(x, y)),
        atBarBottom: !!topBar && Math.abs(box.top - topBar.getBoundingClientRect().bottom) <= 1,
      }
    })
    check('submenu scrolled past its title', scrolled)
    check('back button remains fully visible below the shell bar and is clickable', hit)
    check('back button pins at the shell bar bottom (#43)', atBarBottom)
    await page.mouse.click(x, y)
    await menu.waitFor()
    check(
      'back restores focus to the host menu',
      await menu.evaluate((el) => el === document.activeElement)
    )

    await page.getByRole('button', { name: /^Teams & Rosters\b/ }).click()
    await page.getByRole('heading', { name: 'Teams & Rosters', level: 2, exact: true }).waitFor()
    for (const name of ['Teams', 'Join names']) {
      await page.getByRole('heading', { name, level: 3, exact: true }).waitFor()
    }
    check(
      'no manual captain appointment control on the combined page',
      (await page.getByRole('heading', { name: 'Captains', level: 3, exact: true }).count()) ===
        0 && (await page.getByLabel(/Captain for/).count()) === 0
    )
    check('the combined page has one back button', (await back.count()) === 1)

    await back.click()
    await menu.waitFor()
    const bugIcon = 'svg[viewBox="0 0 24 24"][aria-hidden="true"]:has(> path)'
    const bugs = page.getByRole('button', { name: /^Bug reports\b/ })
    check('bug reports menu has an inline icon', await bugs.locator(bugIcon).isVisible())
    await bugs.click()
    const bugHeading = page
      .getByRole('heading', { name: 'Bug reports', level: 2, exact: true })
      .first()
    await bugHeading.waitFor()
    check('bug reports heading has an inline icon', await bugHeading.locator(bugIcon).isVisible())
  } finally {
    await context.close()
  }
}

async function runTaskEditor(browserType, browser) {
  const { context, page } = await openFixture(browserType, browser, 390, 740, 16, 'light')
  try {
    await page.getByRole('button', { name: 'Game menu' }).click()
    await page.getByRole('button', { name: 'Host setup', exact: true }).click()
    await page.getByLabel('Host code', { exact: true }).fill('fixture-host-code')
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await page.getByRole('button', { name: /^Tasks & categories\b/ }).click()
    const toggle = page.getByRole('button', { name: /^Task 01\b/ })
    const editor = page.locator('.task-edit').filter({ has: toggle })
    await toggle.click()
    const description = editor.getByLabel('Description (optional)', { exact: true })
    const lat = editor.getByLabel('Latitude (optional)', { exact: true })
    const lng = editor.getByLabel('Longitude (optional)', { exact: true })
    const save = editor.getByRole('button', { name: 'Save task' })
    check('description is prefilled', (await description.inputValue()) === tasks[0].description)
    check(
      'coordinates are prefilled (including zero)',
      (await lat.inputValue()) === '0' && (await lng.inputValue()) === '-122.3321'
    )
    check('unchanged task cannot be saved', await save.isDisabled())
    check(
      'task editor fits a 390px viewport',
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
    )

    const updatedDescription = 'Find a wreath.\nTake a photo beside it.'
    await description.fill(updatedDescription)
    check('editing only the description enables Save', await save.isEnabled())
    await lat.fill('91')
    await save.click()
    await editor.getByRole('alert').getByText('Latitude must be between -90 and 90.').waitFor()
    await lat.fill('47.6')
    await lng.fill('-181')
    await save.click()
    await editor.getByRole('alert').getByText('Longitude must be between -180 and 180.').waitFor()
    await lng.fill('-122.3')
    const [request] = await Promise.all([
      page.waitForRequest(
        (req) =>
          req.method() === 'POST' &&
          req.url().endsWith('/host-op') &&
          req.postDataJSON()?.action === 'update-task'
      ),
      save.click(),
    ])
    const { patch } = request.postDataJSON()
    check(
      'one Save sends the multiline description and numeric coordinates together',
      patch.description === updatedDescription && patch.lat === 47.6 && patch.lng === -122.3
    )
    await editor.getByRole('status').getByText('Task saved.').waitFor()

    await page.reload()
    await page.locator('.task-open').first().click()
    const detail = page.getByText(updatedDescription, { exact: true })
    await detail.waitFor()
    check(
      'player task detail shows the saved description after reload',
      (await detail.textContent()) === updatedDescription
    )
  } finally {
    await context.close()
  }
}

// #44/P-1556/P-1594: the scoreboard is standings only. It carries no captain
// card, no team rename, and no submit-for-a-teammate panel; the one captain
// editing surface is My team, and it holds only the identity editor.
async function runCaptainGating(browserType, browser) {
  const hostChrome = async (page) =>
    (await page.getByLabel('Host code', { exact: true }).count()) +
    (await page.getByRole('heading', { name: 'Host controls', exact: true }).count()) +
    (await page.getByRole('button', { name: 'Host & captain controls', exact: true }).count())
  const captainSurfaces = async (page) =>
    (await page.locator('.controls').count()) +
    (await page.getByRole('heading', { name: /^Captain — /, level: 2 }).count()) +
    (await page.getByRole('heading', { name: 'Submit for a teammate', exact: true }).count()) +
    (await page.getByRole('button', { name: 'Rename', exact: true }).count())
  const openMyTeam = async (page) => {
    await page.getByRole('button', { name: 'Game menu' }).click()
    await page.getByRole('button', { name: 'My team', exact: true }).click()
    await page.locator('#team-card-heading').waitFor()
  }

  const captain = await openFixture(browserType, browser, 320, 640, 16, 'light', false, true)
  try {
    const page = captain.page
    await page.getByRole('button', { name: 'Scores', exact: true }).click()
    await page.getByRole('region', { name: 'First place', exact: true }).waitFor()
    check('a captain sees no host gate or host menu', (await hostChrome(page)) === 0)
    check(
      'the scoreboard carries no captain card, rename, or teammate submit panel',
      (await captainSurfaces(page)) === 0
    )
    await openMyTeam(page)
    await page.getByRole('heading', { name: 'Team identity', exact: true }).waitFor()
    check(
      'My team is the one captain editing surface',
      (await page.getByLabel('Team name', { exact: true }).count()) === 1 &&
        (await page.getByRole('button', { name: 'Save team', exact: true }).count()) === 1 &&
        (await page
          .getByRole('heading', { name: 'Submit for a teammate', exact: true })
          .count()) === 0 &&
        (await hostChrome(page)) === 0
    )
  } finally {
    await captain.context.close()
  }

  const unlocked = await openFixture(browserType, browser, 320, 640, 16, 'light', false, true)
  try {
    const page = unlocked.page
    await page.addInitScript(() => {
      localStorage.setItem(
        'csh-host-code',
        JSON.stringify({ code: 'fixture-host-code', expiresAt: Date.now() + 60 * 60 * 1000 })
      )
    })
    await page.reload()
    await page.getByRole('button', { name: 'Scores', exact: true }).click()
    await page.getByRole('region', { name: 'First place', exact: true }).waitFor()
    check(
      'a host who is also captain still sees no controls card on the scoreboard',
      (await captainSurfaces(page)) === 0 && (await hostChrome(page)) === 0
    )
  } finally {
    await unlocked.context.close()
  }

  // P-1594: removing the captain card must not leave a dangling gap at phone
  // width; the standings list starts where the header ends.
  const narrow = await openFixture(browserType, browser, 390, 844, 16, 'light', false, true)
  try {
    const page = narrow.page
    await page.getByRole('button', { name: 'Scores', exact: true }).click()
    await page.getByRole('region', { name: 'First place', exact: true }).waitFor()
    const layout = await page.evaluate(() => {
      const header = document.querySelector('main header.header')
      const list = document.querySelector('main .list')
      const rect = (el) => (el ? el.getBoundingClientRect() : null)
      return {
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
        gap: header && list ? rect(list).top - rect(header).bottom : -1,
        controls: document.querySelectorAll('.controls').length,
      }
    })
    check(
      `390px scoreboard keeps no dangling space (gap ${layout.gap})`,
      layout.gap >= 0 && layout.gap < 32
    )
    check(
      `390px scoreboard does not overflow (${layout.scroll} > ${layout.client})`,
      layout.scroll <= layout.client
    )
    check('390px scoreboard carries no controls card', layout.controls === 0)
  } finally {
    await narrow.context.close()
  }

  const player = await openFixture(browserType, browser, 320, 640, 16, 'light')
  try {
    const page = player.page
    await page.getByRole('button', { name: 'Scores', exact: true }).click()
    await page.getByRole('region', { name: 'First place', exact: true }).waitFor()
    check(
      'a non-captain sees no controls card on the scoreboard',
      (await captainSurfaces(page)) === 0 && (await hostChrome(page)) === 0
    )
    await openMyTeam(page)
    check(
      'a non-captain gets no team identity editor',
      (await page.getByRole('heading', { name: 'Team identity', exact: true }).count()) === 0
    )
  } finally {
    await player.context.close()
  }
}

async function runLandmarks(
  browserType,
  browser,
  w,
  h,
  font,
  theme,
  inset = 0,
  forcedColors = null
) {
  const { context, page, cdp } = await openFixture(
    browserType,
    browser,
    w,
    h,
    font,
    theme,
    false,
    false,
    inset,
    forcedColors
  )
  const label = `${w}x${h} ${font}px ${theme}${inset ? ` +${inset}px inset` : ''}${forcedColors ? ' forced-colors' : ''}`
  try {
    const audit = (view, heading, banners) =>
      auditLandmarks(page, cdp, `${view} (${label})`, heading, banners)
    await audit('Tasks', 'Tasks')
    await auditShellControls(page, label, font === 16, inset)
    await audit('Tasks with game menu open', 'Tasks')
    await page.keyboard.press('Escape')
    await page.locator('.task-open').first().click()
    await audit('Task Detail', 'Task 01')
    await page.getByRole('button', { name: '← Back to tasks' }).click()
    // The bottom-nav entry is 'Scores'; the page heading stays 'Scoreboard'.
    for (const [view, heading] of [
      ['Feed', 'Feed'],
      ['Map', null],
      ['Scores', 'Scoreboard'],
    ]) {
      await page.getByRole('button', { name: view, exact: true }).click()
      if (view === 'Map') await page.locator('.map-canvas.leaflet-container').waitFor()
      await audit(view, heading)
    }
    const champion = page.getByRole('region', { name: 'First place', exact: true })
    await champion.waitFor()
    check(
      `${label}: the player scoreboard carries no host controls`,
      (await page.getByRole('button', { name: 'Host & captain controls', exact: true }).count()) ===
        0 && (await page.getByLabel('Host code', { exact: true }).count()) === 0
    )
    await page.getByRole('heading', { level: 1, name: 'Scoreboard', exact: true }).waitFor()
    // P-1518 removed the team-code "Switch team" control; leaving the game is
    // the local sign-out path that returns to the Join screen.
    await page.getByRole('button', { name: 'Game menu' }).click()
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByRole('button', { name: 'Leave game', exact: true }).first().click()
    await audit('Join', 'Christmas Quest', 0)
    await page.getByRole('button', { name: 'Host setup', exact: true }).click()
    await audit('Host Setup', 'Admin panel')
    await auditAdminChrome(page, `Host Setup (${label})`)
    await page.getByLabel('Host code', { exact: true }).fill('fixture-host-code')
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await page.getByRole('heading', { name: 'Host controls', exact: true }).waitFor()
    const teamsHeading = page.getByRole('heading', { name: 'Teams', exact: true, level: 3 })
    check(`${label}: no Teams strip on the admin menu`, (await teamsHeading.count()) === 0)
    for (const name of [
      'Gameplay',
      'Flagged for review',
      'Tasks & categories',
      'Bonuses & awards',
      'Bug reports',
      'Teams & Rosters',
    ]) {
      await page.getByRole('button', { name: new RegExp(name) }).click()
      await page
        .getByRole('heading', { name: new RegExp(name), level: 2 })
        .first()
        .waitFor()
      if (name === 'Bug reports') {
        const reports = page.locator('.report')
        await reports.first().waitFor()
        const metadata = await reports.locator('.metadata').allTextContents()
        check(
          `${label}: a teamless report shows the Unassigned fallback`,
          metadata.some((text) => text.includes('Pool Player · Unassigned'))
        )
        check(
          `${label}: a seated report still shows its team`,
          metadata.some((text) => text.includes(`Fixture Player · ${team.name}`))
        )
      }
      if (name === 'Teams & Rosters') {
        await teamsHeading.waitFor()
        await page.getByRole('heading', { name: team.name, exact: true, level: 4 }).waitFor()
      } else {
        check(`${label}: no Teams strip in ${name}`, (await teamsHeading.count()) === 0)
      }
      check(`${label}: no standings in ${name}`, (await champion.count()) === 0)
      if (name === 'Tasks & categories') {
        const row = page.locator('.task-edit').filter({
          has: page.getByRole('button', { name: /^Task 01\b/ }),
        })
        const edit = row.getByRole('button', { name: /^Task 01\b/ })
        await edit.click()
        const votable = row.getByRole('checkbox', { name: 'Votable' })
        check(`${label}: task starts with Votable off`, !(await votable.isChecked()))
        await votable.check()
        await row.getByRole('button', { name: 'Save task' }).click()
        await row.getByRole('button', { name: /^Task 01\b.*Votable/ }).waitFor()
        await votable.uncheck()
        await row.getByRole('button', { name: 'Save task' }).click()
        await row.getByRole('button', { name: /^Task 01 easy · 10 pts$/ }).waitFor()
      }
      await page.getByRole('button', { name: '‹ Host menu', exact: true }).click()
    }
    return `${label} 7 views + open menu; admin title, card junction and Teams scope`
  } finally {
    await context.close()
  }
}

async function checkTileFailureOverflow(browserType, browser, w) {
  const { context, page } = await openFixture(
    browserType,
    browser,
    w,
    viewportHeight,
    32,
    'light',
    true
  )
  try {
    await page.getByRole('button', { name: 'Map', exact: true }).click()
    await page
      .locator('.fallback-list')
      .getByRole('link', { name: '47.60620, -122.33210', exact: true })
      .waitFor()
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth)
    check(`tile-failure document width (${w}): ${scrollWidth} > ${w}`, scrollWidth <= w)
    return scrollWidth
  } finally {
    await context.close()
  }
}

async function runViewport(browserType, browser, w) {
  const { context, page, cdp } = await openFixture(
    browserType,
    browser,
    w,
    viewportHeight,
    32,
    'light'
  )
  await auditLandmarks(page, cdp, `Tasks (${w})`, 'Tasks')
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await page.locator('.map-canvas.leaflet-container').waitFor({ state: 'attached' })
  await auditMain(page, `Map (${w})`)

  const geometry = await state(page)
  check(`root font is 32px (${w})`, geometry.rootFont === 32)
  const expected = Math.min(12 * geometry.rootFont, 0.5 * viewportHeight)
  if (
    geometry.mapMin === null ||
    !Number.isFinite(geometry.mapMin) ||
    Math.abs(geometry.mapMin - expected) > 1
  ) {
    throw new MapFloorMismatch(geometry, expected, w)
  }
  if (mutate) {
    await context.close()
    return `w=${w} floor=${geometry.mapMin}px`
  }

  // Rendered geometry: the map canvas never fills the viewport, so a
  // non-map touch surface and page scroll area always exist.
  {
    const s = await state(page)
    check(`map canvas meets floor (${w}): ${s.map?.height}`, s.map && s.map.height >= expected - 1)
    check(
      `map fills viewport (${w}): ${s.map && s.map.height}`,
      s.map && s.map.height <= 0.55 * viewportHeight
    )
    check(`page scroll area exists (${w}): max=${s.max}`, s.max > 0)
  }

  const note = page.getByText('No check-ins yet.', { exact: true })
  await note.waitFor()
  const noteVisible = await note.evaluate((el) => {
    el.scrollIntoView({ block: 'center' })
    const box = el.getBoundingClientRect()
    const map = document.querySelector('.map-canvas').getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(el)
    const lines = Array.from(range.getClientRects())
    return (
      getComputedStyle(el).position === 'static' &&
      !el.closest('.map-wrap') &&
      box.top >= map.bottom - 1 &&
      lines.length > 0 &&
      lines.every(
        ({ left, right, top, bottom }) =>
          left >= Math.max(box.left, 0) &&
          right <= Math.min(box.right, innerWidth) &&
          top >= Math.max(box.top, 0) &&
          bottom <= Math.min(box.bottom, innerHeight) &&
          el.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
      )
    )
  })
  check(`all empty-state text visible outside the map (${w})`, noteVisible)
  // P-1583: no check-ins means no sheet — an empty peek would eat map floor
  // and break the 55% contract above.
  check(
    `no check-ins sheet without check-ins (${w})`,
    (await page.locator('.check-ins').count()) === 0
  )

  const x = Math.round(w / 2)

  // Touch-action on the Leaflet container is `none`, so drags that START on
  // the map pan it and can never scroll the page. Not-stranded therefore
  // means: a non-map touch surface always exists in the viewport, and
  // dragging over it reaches the nav and, reversing, the top bar.
  const nonMapY = (page, down = false) =>
    page.evaluate((down) => {
      const x0 = Math.round(innerWidth / 2)
      for (let offset = 20; offset <= innerHeight - 70; offset += 5) {
        const y = down ? offset : innerHeight - offset
        const clear = [y - 12, y, y + 12].every((point) => {
          const el = document.elementFromPoint(x0, point)
          return el && !el.closest('.map-wrap')
        })
        if (clear) return y
      }
      return -1
    }, down)

  // Drag the map: the Leaflet pane must pan (map stays usable). The drag
  // point avoids the control container (zoom buttons, attribution) so the
  // gesture reaches the tiles/panes.
  await page.evaluate(() => scrollTo(0, 0))
  await page.waitForTimeout(200)
  const atTop = await state(page)
  check(
    `top bar visible at y=0 (${w}): ${JSON.stringify(atTop)}`,
    atTop.y === 0 && atTop.bar && atTop.bar.bottom > 0
  )
  const before = await state(page)
  const pt = await page.evaluate((vh) => {
    const r = document.querySelector('.map-canvas').getBoundingClientRect()
    const top = Math.max(r.top, 0)
    const bottom = Math.min(r.bottom, vh)
    for (const [fx, fy] of [
      [0.5, 0.35],
      [0.4, 0.25],
      [0.6, 0.2],
      [0.3, 0.45],
      [0.7, 0.3],
    ]) {
      const px = Math.round(r.left + r.width * fx)
      const py = Math.round(top + (bottom - top) * fy)
      const el = document.elementFromPoint(px, py)
      if (el?.closest('.map-canvas') && !el.closest('.leaflet-control-container')) return { px, py }
    }
    return null
  }, viewportHeight)
  check(`draggable map point (${w})`, pt)
  if (cdp) await cdpSwipe(cdp, pt.px, pt.py, pt.py - 100)
  else await mouseSwipe(page, pt.px, pt.py, pt.py - 100)
  await page.waitForTimeout(300)
  const panned = await state(page)
  check(`map pan on mid-map drag (${w})`, panned.pane && panned.pane !== before.pane)
  check(`map pan does not scroll the page (${w})`, panned.y === before.y)

  // …and the user must not be stranded: drags over non-map content scroll
  // the page down to the nav and, reversing, back up to the top bar.
  await page.evaluate(() => scrollTo(0, 0))
  await page.waitForTimeout(200)

  if (cdp) {
    let reached = false
    for (let i = 0; i < 8 && !reached; i++) {
      const s = await state(page)
      if (s.max === 0 || s.y >= s.max) {
        reached = true
        break
      }
      const y0 = await nonMapY(page)
      check(`non-map touch point (${w})`, y0 > 0)
      await cdpSwipe(cdp, x, y0, Math.max(10, y0 - 220))
      await page.waitForTimeout(350)
    }
    const sNav = await state(page)
    check(
      `touch reaches the nav (${w}): y=${sNav.y} max=${sNav.max}`,
      reached || (sNav.max > 0 && sNav.y >= sNav.max)
    )
    check(
      `nav fully visible after touch (${w})`,
      sNav.max === 0 || sNav.footer.bottom <= viewportHeight + 1
    )

    let back = false
    for (let i = 0; i < 8 && !back; i++) {
      const s = await state(page)
      if (s.y === 0 || s.max === 0) {
        back = true
        break
      }
      const y0 = await nonMapY(page, true)
      check(`non-map touch point (${w})`, y0 > 0)
      await cdpSwipe(cdp, x, y0, Math.min(viewportHeight - 10, y0 + 220))
      await page.waitForTimeout(350)
    }
    const sTop = await state(page)
    check(`touch scrolls back to the top bar (${w}): y=${sTop.y}`, back || sTop.y === 0)
  } else {
    // No CDP on firefox: assert reachability geometrically + programmatically.
    check(`non-map touch surface in view at y=0 (${w})`, (await nonMapY(page)) > 0)
    await page.evaluate(() => scrollTo(0, 999999))
    await page.waitForTimeout(200)
    const bottom = await state(page)
    check(
      `nav reachable by scroll (${w})`,
      bottom.y > 0 && bottom.footer.bottom <= viewportHeight + 1
    )
    check(
      `top bar reachable again (${w})`,
      (await page.evaluate(() => (scrollTo(0, 0), scrollY))) === 0
    )
  }

  await context.close()
  const fallbackWidth = await checkTileFailureOverflow(browserType, browser, w)
  return `w=${w} floor=${geometry.mapMin}px empty-state=visible touch=${cdp ? 'cdp' : 'mouse+programmatic'} fallback-width=${fallbackWidth}px`
}

let exitCode = 0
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
      if (landmarks) {
        for (const cell of landmarkMatrix) {
          console.log(`LANDMARK PASS ${type} ${await runLandmarks(type, browser, ...cell)}`)
        }
      } else {
        for (const w of widths) {
          console.log(`PASS ${type} ${await runViewport(type, browser, w)}`)
        }
        if (!mutate) {
          await runAdminNavigation(type, browser)
          console.log(`PASS ${type} admin navigation, sticky back, and menu focus`)
          await runTaskEditor(type, browser)
          console.log(`PASS ${type} task editor at 390px: description and coordinates`)
          await runCaptainGating(type, browser)
          console.log(`PASS ${type} captain gating: standings-only scoreboard, My team editor`)
          await runNotifications(type, browser)
          console.log(`PASS ${type} notification tray, unread persistence, and mute`)
          await runTutorial(type, browser)
          console.log(
            `PASS ${type} mandatory tutorial, navigation, reload, player isolation, and reset`
          )
        }
      }
      if (mutate) {
        console.error(`MUTATION NOT DETECTED (${type}): map floor did not fail`)
        exitCode = 1
      }
    } catch (e) {
      if (mutate && e instanceof MapFloorMismatch && e.mutated && e.actual === 0) {
        console.log(`MUTATION DETECTED (${type}): ${e.message}`)
      } else {
        console.error(`FAIL ${type}: ${e.message}`)
        exitCode = 1
      }
    } finally {
      await browser.close()
    }
  }
} finally {
  server.closeAllConnections()
  server.close()
}
process.exit(exitCode)
