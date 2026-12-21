// Browser regression for the P-1527 scoring mechanic UI: the task badges
// (first-mover award, return-to-start), the live return penalty on the
// scoreboard, the return-task instructions, the host clock start's
// geolocation success/failure path, and the single reset control (issue #17:
// the restart button is gone; the reset dialog names the export first).
// Fixture build + mocked Supabase REST/functions/realtime (no live backend).
// Run at 320 and 360 CSS px with 32px root text (200%), alternating light and
// dark.
//
// Fixture build (the harness intercepts Supabase; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// QUEST_TEST_DIST, when set, points at an existing fixture build (the verify
// build); otherwise this suite serves ./dist.
// Run:
//   node tests/browser/scoring.browser.mjs
//   node tests/browser/scoring.browser.mjs --phase1 --browser chromium|firefox
//   node tests/browser/scoring.browser.mjs --winner-banner
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, globSync } from 'node:fs'
import { extname, join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import os from 'node:os'
import { build } from 'esbuild'

const repoRoot = (() => {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir) && !existsSync(join(dir, 'package.json'))) dir = dirname(dir)
  if (!existsSync(join(dir, 'package.json'))) throw new Error('repo root not found')
  return dir
})()
const seededReturn = JSON.parse(
  await readFile(join(repoRoot, 'config/game.json'), 'utf8')
).tasks.find((task) => task.is_return === true)

const args = process.argv.slice(2)
const phase1Only = args.includes('--phase1')
const taskFlagsOnly = args.includes('--task-flags')
const winnerBannerOnly = args.includes('--winner-banner')
const browserFilter = args.includes('--browser') ? args[args.indexOf('--browser') + 1] : null
if (browserFilter !== null && !['chromium', 'firefox'].includes(browserFilter)) {
  console.error('--browser requires chromium or firefox')
  process.exit(1)
}

const distDir = process.env.QUEST_TEST_DIST ?? join(repoRoot, 'dist')
if (!existsSync(join(distDir, 'index.html'))) {
  console.error('dist/index.html missing: run the fixture-env pnpm build first (see file header)')
  process.exit(1)
}

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_PATH)
    return import(pathToFileURL(resolve(process.env.PLAYWRIGHT_PATH)).href)
  try {
    return await import('playwright')
  } catch {}
  for (const p of globSync(join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs'))) {
    try {
      return await import(pathToFileURL(p).href)
    } catch {}
  }
  throw new Error('playwright module not found')
}

const { chromium, devices, firefox } = await loadPlaywright()
const scoring = await build({
  stdin: {
    contents: `
      export { computeScoreboard } from './src/lib/scoring'
      export { limitsFromRow } from './src/lib/game'
    `,
    resolveDir: repoRoot,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
})
const { computeScoreboard, limitsFromRow } = await import(
  `data:text/javascript;base64,${Buffer.from(scoring.outputFiles[0].text).toString('base64')}`
)

const APP_PATH = '/quest/'
const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}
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
  const rel = path.slice(APP_PATH.length) || 'index.html'
  const file = join(distDir, rel)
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
const origin = `http://127.0.0.1:${server.address().port}`
const appUrl = origin + APP_PATH
const SUPABASE_ORIGIN = 'http://127.0.0.1:46150'

// --- Fixture state ---------------------------------------------------------

const TEAM_ID = '11111111-1111-1111-1111-111111111111'
const PERSON_ID = '99999999-4321-4321-4321-432143214321'
const HOST_CODE = 'fixture-host-code-123'
const TASK_PHOTO = '22222222-2222-2222-2222-222222222221'
const TASK_RETURN = '22222222-2222-2222-2222-222222222222'
const TASK_LIGHTS = '22222222-2222-2222-2222-222222222223'
const SUBMISSION_ID = '44444444-4444-4444-4444-444444444444'
const START = Date.UTC(2026, 11, 23, 18)
const MINUTE = 60_000

const TEAM = {
  id: TEAM_ID,
  join_code: 'FIXT',
  color: '#a61b1b',
  name: 'Fixture Team',
  mascot_key: 'Santa',
  captain_person_id: null,
  created_at: '2026-12-09T00:00:00Z',
}
const RETURNED_TEAM = {
  ...TEAM,
  id: '11111111-1111-1111-1111-111111111112',
  join_code: 'HOME',
  name: 'Returned Team',
}
const TRAIL_TEAM = {
  ...TEAM,
  id: '11111111-1111-1111-1111-111111111113',
  join_code: 'TRAIL',
  name: 'Trail Team',
}
const TEAMS = [TEAM, RETURNED_TEAM, TRAIL_TEAM]
const PERSON = {
  id: PERSON_ID,
  name: 'Fixture Player',
  name_key: 'fixture player',
  team_id: TEAM_ID,
  small_team: false,
  created_at: '2026-12-09T00:00:00Z',
}

function fixtureTasks() {
  const tasks = [
    {
      id: TASK_PHOTO,
      title: 'Find a tree',
      description: 'Any Christmas tree.',
      category: 'fetch',
      difficulty: 'easy',
      points: 10,
      lat: null,
      lng: null,
      is_return: false,
      first_team: true,
      created_at: '2026-12-09T00:00:00Z',
    },
    {
      id: TASK_LIGHTS,
      title: 'Find Christmas lights',
      description: 'A decorated house.',
      category: 'challenges',
      difficulty: 'medium',
      points: 50,
      lat: null,
      lng: null,
      is_return: false,
      first_team: false,
      created_at: '2026-12-09T00:00:00Z',
    },
  ]
  if (hasReturnTask) {
    tasks.push({
      ...tasks[1],
      id: TASK_RETURN,
      ...seededReturn,
    })
  }
  return tasks.map((task) => ({ ...task, ...taskPatches.get(task.id) }))
}

let gameState
let capturedOps
let hasReturnTask
let badgeFixture
let bonusAwards
let bonusActive
let fixtureTeams
const tieBonus = {
  id: '55555555-5555-5555-5555-555555555551',
  name: 'Host bonus',
  rule_type: 'manual',
  points: 62,
  active: true,
}
const taskPatches = new Map()
function resetFixture({
  started = true,
  start = Date.now() - 75 * MINUTE,
  hasReturn = true,
  badge = null,
  teams = TEAMS,
} = {}) {
  capturedOps = []
  taskPatches.clear()
  hasReturnTask = hasReturn
  badgeFixture = badge
  bonusAwards = []
  bonusActive = true
  fixtureTeams = teams
  gameState = {
    id: 1,
    game_start: started ? new Date(start).toISOString() : null,
    ended_at: null,
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    max_penalty: 50,
    test_mode: false,
    frostbyte_interval_minutes: 10,
    start_lat: started ? 32.78 : null,
    start_lng: started ? -96.8 : null,
    start_accuracy: started ? 8 : null,
    results_exported_at: null,
  }
}
function fixtureSubmissions() {
  if (!gameState.game_start) return []
  const at = (minute) => new Date(Date.parse(gameState.game_start) + minute * MINUTE).toISOString()
  const defaultMinute = gameState.test_mode ? 100 : 55
  const photo = {
    id: SUBMISSION_ID,
    task_id: TASK_PHOTO,
    team_id: TEAM_ID,
    person_id: PERSON_ID,
    person_name: PERSON.name,
    lat: 32.78,
    lng: -96.8,
    status: 'approved',
    revision: 0,
    created_at: at(badgeFixture?.photoMinute ?? defaultMinute),
  }
  const submissions = [
    photo,
    {
      ...photo,
      id: '44444444-4444-4444-4444-444444444445',
      task_id: TASK_LIGHTS,
      created_at: at(defaultMinute),
    },
  ]
  if (hasReturnTask) {
    submissions.push({
      ...photo,
      id: '44444444-4444-4444-4444-444444444446',
      task_id: TASK_RETURN,
      team_id: RETURNED_TEAM.id,
      person_id: '99999999-4321-4321-4321-432143214322',
      person_name: 'Returned Player',
      created_at: at(57),
    })
  }
  return submissions
}

const eqParam = (url, key) => {
  const v = url.searchParams.get(key)
  return v?.startsWith('eq.') ? v.slice(3) : null
}

// Host-op edge function: records the action, answers with the shapes the app
// consumes, and mutates the fixture clock for starts.
function hostOp(body, fulfill) {
  capturedOps.push({ action: body.action, body })
  switch (body.action) {
    case 'ping':
      return fulfill({ ok: true, action: body.action })
    case 'update-task':
      if (fixtureSubmissions().some((s) => s.task_id === body.taskId)) {
        return fulfill(
          { ok: false, error: 'Task has submissions — it is frozen and cannot be modified' },
          409
        )
      }
      taskPatches.set(body.taskId, { ...taskPatches.get(body.taskId), ...body.patch })
      return fulfill({ ok: true, action: body.action, taskId: body.taskId })
    case 'scoring-start':
    case 'clock-start':
      gameState.test_mode = body.testMode ?? gameState.test_mode
      gameState.game_start = new Date(
        Date.now() - (gameState.test_mode ? 120.5 * 60_000 : 0)
      ).toISOString()
      gameState.start_lat = body.startLat ?? null
      gameState.start_lng = body.startLng ?? null
      gameState.start_accuracy = body.startAccuracy <= 50000 ? body.startAccuracy : null
      return fulfill({ ok: true, action: body.action })
    case 'set-scoring-settings':
      gameState.test_mode = body.testMode
      if (body.frostbyteIntervalMinutes != null) {
        gameState.frostbyte_interval_minutes = body.frostbyteIntervalMinutes
      }
      return fulfill({ ok: true, action: body.action })
    case 'clock-stop':
      gameState.ended_at = new Date().toISOString()
      gameState.results_finalised_at = gameState.ended_at
      return fulfill({ ok: true, action: body.action })
    default:
      return fulfill({ ok: true, action: body.action })
  }
}

// --- Harness ---------------------------------------------------------------

async function openFixture(
  browserType,
  browser,
  width,
  colorScheme,
  accuracy = 8,
  fixedTime,
  rootFont = 32,
  useClock = false
) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme,
    userAgent: devices['iPhone 13'].userAgent,
  })
  context.setDefaultTimeout(15_000)

  await context.route('**/*', async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    if (u.origin === origin) return route.continue()
    if (u.origin !== SUPABASE_ORIGIN) return route.abort()
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const fulfill = (body, status = 200) =>
      route.fulfill({
        status,
        headers,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
    if (u.pathname === '/functions/v1/host-op') return hostOp(req.postDataJSON() ?? {}, fulfill)
    // Keyset paging: a request with an `or` cursor has already read page 1;
    // the next page is empty, so pagedAll stops (same as the other harnesses).
    if (u.searchParams.has('or')) return fulfill([])
    if (u.pathname === '/rest/v1/rpc/get_onboarding_state') {
      return fulfill({
        cycle: 1,
        phase: 'idle',
        version: 1,
        teamCount: 4,
        currentPickIndex: 0,
        serverTime: new Date().toISOString(),
        clockRunning: gameState.game_start !== null,
        attempt: null,
        offer: null,
        candidatesExhausted: false,
      })
    }
    if (u.pathname === '/rest/v1/teams') {
      const id = eqParam(u, 'id')
      return fulfill(id ? (fixtureTeams.find((team) => team.id === id) ?? null) : fixtureTeams)
    }
    if (u.pathname === '/rest/v1/people') {
      const pid = eqParam(u, 'id')
      return fulfill(pid ? (pid === PERSON_ID ? PERSON : null) : [PERSON])
    }
    if (u.pathname === '/rest/v1/tasks') return fulfill(fixtureTasks())
    if (u.pathname === '/rest/v1/bonuses')
      return fulfill(bonusAwards.length ? [{ ...tieBonus, active: bonusActive }] : [])
    if (u.pathname === '/rest/v1/bonus_awards') return fulfill(bonusAwards)
    if (u.pathname === '/rest/v1/submissions') {
      return fulfill(
        fixtureSubmissions().filter((s) =>
          ['id', 'task_id', 'team_id', 'status'].every((key) => {
            const value = eqParam(u, key)
            return value === null || s[key] === value
          })
        )
      )
    }
    if (u.pathname === '/rest/v1/game_state') {
      return fulfill(
        req.headers()['accept']?.includes('vnd.pgrst.object') ? gameState : [gameState]
      )
    }
    if (u.pathname === '/rest/v1/categories')
      return fulfill([
        { id: 'c1', name: 'fetch', display_order: 0 },
        { id: 'c2', name: 'challenges', display_order: 1 },
      ])
    return fulfill([])
  })

  let insertRealtime
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    const subscriptions = new Map()
    insertRealtime = (table, record) => {
      for (const [topic, { jref, bindings }] of subscriptions) {
        const ids = bindings.filter((f) => f.table === table).map((f) => f.id)
        if (!ids.length) continue
        ws.send(
          JSON.stringify([
            jref,
            null,
            topic,
            'postgres_changes',
            { ids, data: { type: 'INSERT', schema: 'public', table, record, columns: [] } },
          ])
        )
      }
    }
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      const [jref, ref, tpc, event, payload] = Array.isArray(m)
        ? m
        : [m.join_ref, m.ref, m.topic, m.event, m.payload]
      if (event === 'phx_join') {
        const bindings = (payload?.config?.postgres_changes ?? []).map((f, i) => ({
          id: i + 1,
          ...f,
        }))
        subscriptions.set(tpc, { jref, bindings })
        ws.send(
          JSON.stringify([
            jref,
            ref,
            tpc,
            'phx_reply',
            { status: 'ok', response: { status: 'ok', postgres_changes: bindings } },
          ])
        )
        return
      }
      if (event === 'phx_leave') subscriptions.delete(tpc)
      if (Array.isArray(m) || m.event) {
        ws.send(JSON.stringify([jref, ref, tpc, 'phx_reply', { status: 'ok', response: {} }]))
      }
    })
  })

  const page = await context.newPage()
  if (useClock) await page.clock.install()
  if (fixedTime !== undefined) await page.clock.setFixedTime(fixedTime)
  await page.addInitScript(
    ({ person, accuracy, gameStart, rootFont }) => {
      localStorage.setItem(
        'csh-session',
        JSON.stringify({
          teamCode: 'FIXT',
          teamId: person.team_id,
          personId: person.id,
          personName: person.name,
        })
      )
      if (gameStart !== null) {
        localStorage.setItem(`cq:tutorial:${person.id}`, `${Date.parse(gameStart)}:completed`)
      }
      // P-1623: decline the notification opt-in up front. The card is fixed
      // over the bottom of the screen and would intercept taps on the last
      // task card; seeding the stored answer is deterministic, unlike waiting
      // for the card and dismissing it.
      localStorage.setItem(`cq:push-prompt:${person.id}`, 'pre:declined')
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${rootFont}px`
      })
      window.__geoMode = 'deny'
      const position = {
        coords: { latitude: 32.78, longitude: -96.8, accuracy },
        timestamp: Date.now(),
      }
      const geoMock = {
        getCurrentPosition(ok, err) {
          if (window.__geoMode === 'ok') return ok(position)
          if (window.__geoMode === 'stall') return
          const error = new Error('denied')
          error.code = 1
          error.PERMISSION_DENIED = 1
          return err(error)
        },
        watchPosition() {
          return 1
        },
        clearWatch() {},
      }
      // navigator.geolocation is a non-configurable instance accessor in
      // Chromium, so the prototype getter is what can be replaced.
      Object.defineProperty(Navigator.prototype, 'geolocation', {
        configurable: true,
        get: () => geoMock,
      })
    },
    { person: PERSON, accuracy, gameStart: gameState.game_start, rootFont }
  )
  await page.goto(appUrl)
  return { context, page, insertRealtime: (...args) => insertRealtime(...args) }
}

let failures = 0
function check(label, cond, detail = '') {
  if (cond) console.log(`ok   ${label}`)
  else {
    failures += 1
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

async function noHorizontalOverflow(page) {
  return page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
  )
}

// Diagnostic for a failed overflow check: the widest offending elements.
async function overflowReport(page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth
    return (
      [...document.querySelectorAll('*')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0)
        .slice(0, 6)
        .map((el) => `${el.tagName}.${el.className}: ${el.clientWidth}<${el.scrollWidth}`)
        .join(' | ') + ` (viewport ${vw}, doc ${document.documentElement.scrollWidth})`
    )
  })
}

async function scenarioBadgesAndPenalty(env) {
  resetFixture({ start: START })
  const times = [START + 65 * MINUTE, START + 80 * MINUTE]
  const tag = `${env.type}/${env.width}/${env.theme}`
  const inputs = {
    teams: TEAMS,
    tasks: fixtureTasks(),
    submissions: fixtureSubmissions(),
    bonuses: [],
    bonusAwards: [],
    gameStart: Date.parse(gameState.game_start),
    endedAt: gameState.ended_at,
    limits: limitsFromRow(gameState),
  }
  console.log(`${tag}: game_state ${JSON.stringify(gameState)}`)
  const returns = inputs.tasks.filter((task) => task.is_return === true)
  console.log(`${tag}: explicit is_return=true count=${returns.length}`)
  const approvals = TEAMS.map((team) => [
    team.name,
    inputs.submissions
      .filter(
        (s) =>
          s.team_id === team.id &&
          s.status === 'approved' &&
          returns.some((t) => t.id === s.task_id)
      )
      .map((s) => s.created_at),
  ])
  console.log(`${tag}: approved returns ${JSON.stringify(Object.fromEntries(approvals))}`)
  const expected = [
    [
      [61, 1],
      [10, 0],
      [-1, 1],
    ],
    [
      [40, 22],
      [10, 0],
      [-22, 22],
    ],
  ]
  for (const [i, now] of times.entries()) {
    const scores = computeScoreboard({ ...inputs, now }).scores.map((s) => [s.total, s.latePenalty])
    check(
      `${tag}: computeScoreboard ${new Date(now).toISOString()} [total, penalty]=${JSON.stringify(scores)}`,
      JSON.stringify(scores) === JSON.stringify(expected[i])
    )
  }

  const { context, page, insertRealtime } = await openFixture(
    env.type,
    env.browser,
    env.width,
    env.theme,
    8,
    times[0]
  )
  page.on('dialog', (d) => void d.accept())
  try {
    await page
      .getByText('Find a tree')
      .first()
      .waitFor()
      .catch(async (e) => {
        console.log('PAGE TEXT:', (await page.locator('body').innerText()).slice(0, 1500))
        throw e
      })
    check(
      `${tag}: first-mover badge on the task list`,
      (await page.getByText('First team +2').count()) === 1
    )
    check(
      `${tag}: return-to-start badge on the task list`,
      (
        await page.locator(`[data-task-id="${TASK_RETURN}"] .badge-return`).textContent()
      )?.trim() === 'Return to start'
    )
    // P-1597: difficulty is a readable label, not just the points badge's hue.
    const difficulty = await page.evaluate(
      (ids) => {
        const read = (root) => {
          const el = root?.querySelector('.badge-difficulty')
          if (!el) return null
          const s = getComputedStyle(el)
          const r = el.getBoundingClientRect()
          return {
            text: el.textContent.trim(),
            transform: s.textTransform,
            height: Math.round(r.height),
            fontSize: parseFloat(s.fontSize),
            background: s.backgroundColor,
            border: s.borderTopWidth,
          }
        }
        return {
          easy: read(document.querySelector(`[data-task-id="${ids.easy}"]`)),
          medium: read(document.querySelector(`[data-task-id="${ids.medium}"]`)),
        }
      },
      { easy: TASK_PHOTO, medium: TASK_LIGHTS }
    )
    check(
      `${tag}: the task list labels each task's difficulty (${difficulty.easy?.text}, ${difficulty.medium?.text})`,
      difficulty.easy?.text === 'easy' && difficulty.medium?.text === 'medium'
    )
    check(
      `${tag}: the difficulty label reads as a capitalised badge (${difficulty.easy?.transform})`,
      difficulty.easy?.transform === 'capitalize' &&
        difficulty.easy.height >= 16 &&
        difficulty.easy.border === '1px'
    )
    check(`${tag}: task list does not overflow horizontally`, await noHorizontalOverflow(page))

    // The same label on the task detail, inside the header badge group.
    await page.locator(`[data-task-id="${TASK_LIGHTS}"]`).getByRole('button').click()
    await page.getByRole('button', { name: /Back to tasks/ }).waitFor()
    const detailDifficulty = await page.evaluate(() => {
      const group = document.querySelector('.task-top .task-badges')
      const el = group?.querySelector('.badge-difficulty')
      const h1 = document.querySelector('.task-top h1')?.getBoundingClientRect()
      const badges = group?.getBoundingClientRect()
      return el
        ? {
            text: el.textContent.trim(),
            inGroup: Boolean(group),
            belowTitle: h1 && badges ? badges.top >= h1.top : null,
            overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          }
        : null
    })
    check(
      `${tag}: the task detail shows the difficulty next to the points badge (${detailDifficulty?.text})`,
      detailDifficulty?.text === 'medium' && detailDifficulty.inGroup
    )
    check(
      `${tag}: the detail header does not overflow with the extra badge`,
      detailDifficulty && !detailDifficulty.overflow
    )
    await page.getByRole('button', { name: /Back to tasks/ }).click()

    await page.getByRole('button', { name: 'Scores', exact: true }).click()
    for (const [i, now] of times.entries()) {
      await page.clock.setFixedTime(now)
      const observed = []
      for (const [j, team] of TEAMS.entries()) {
        const [total, penalty] = expected[i][j]
        const row = page.getByRole('button', { name: new RegExp(team.name), expanded: false })
        const totalText = row.getByText(String(total), { exact: true })
        await totalText.waitFor()
        const late = row.locator('.late-badge')
        if (penalty) await row.getByText(`−${penalty} late return`, { exact: true }).waitFor()
        check(
          `${tag}: ${team.name} collapsed penalty visibility`,
          (await late.count()) === Number(penalty > 0)
        )
        observed.push([await totalText.innerText(), (await late.allInnerTexts())[0] ?? 'none'])
      }
      check(
        `${tag}: browser ${new Date(now).toISOString()} ${JSON.stringify(observed)}`,
        await noHorizontalOverflow(page)
      )
    }
    gameState.ended_at = new Date(times[1]).toISOString()
    gameState.votes_open_at = gameState.ended_at
    insertRealtime('game_state', gameState)
    await page.getByRole('timer').filter({ hasText: 'Voting is open' }).waitFor()
    await page.clock.setFixedTime(START + 100 * MINUTE)
    await page
      .getByRole('button', { name: /Fixture Team/ })
      .getByText('−22 late return', { exact: true })
      .waitFor()
    await page.getByRole('button', { name: /Fixture Team/ }).click()
    await page.getByText('Late return penalty').waitFor()
    check(
      `${tag}: breakdown explains the penalty`,
      (await page
        .getByText('Stops at an approved return or when the clock stops.', { exact: true })
        .count()) === 1
    )
    check(`${tag}: scoreboard does not overflow horizontally`, await noHorizontalOverflow(page))

    // The return task explains the 150 m / team-selfie rule.
    await page.getByRole('button', { name: 'Tasks' }).click()
    await page.getByText(seededReturn.title, { exact: true }).first().click()
    await page.getByText(/within 150 m of start/i).waitFor()
    check(
      `${tag}: return task shows the 150 m + selfie instructions`,
      (await page.getByText(/team selfie/).count()) >= 1
    )
    check(
      `${tag}: task detail does not overflow horizontally`,
      await noHorizontalOverflow(page),
      await overflowReport(page)
    )

    // The start marker is drawn on the map (the return-task anchor).
    await page.getByRole('button', { name: /Back to tasks/ }).click()
    await page.getByRole('button', { name: 'Map' }).click()
    await page.locator('.start-marker').waitFor()
    check(
      `${tag}: the map shows the start marker`,
      (await page.locator('.start-marker').count()) === 1
    )

    await page.clock.setFixedTime(times[0])
    await page.getByRole('button', { name: 'Feed', exact: true }).click()
    const feedTotal = page
      .getByRole('button', { name: /Standings:.*Fixture Team/ })
      .locator('strong')
    await feedTotal.filter({ hasText: /^61$/ }).waitFor()
    await page.clock.setFixedTime(times[1])
    await feedTotal.filter({ hasText: /^40$/ }).waitFor()
    check(`${tag}: Feed StandingsMini leader ticks 61 → 40`, true)

    await page.clock.setFixedTime(times[0])
    await page.getByRole('button', { name: 'Game menu' }).click()
    await page.getByRole('button', { name: 'My team', exact: true }).click()
    const teamTotal = page
      .getByRole('region', { name: 'Standings' })
      .getByRole('listitem')
      .filter({ hasText: 'Fixture Team' })
      .locator('strong')
    await teamTotal.filter({ hasText: /^61$/ }).waitFor()
    await page.clock.setFixedTime(times[1])
    await teamTotal.filter({ hasText: /^40$/ }).waitFor()
    check(`${tag}: TeamCard StandingsMini leader ticks 61 → 40`, true)

    resetFixture({ start: START, hasReturn: false })
    await page.getByRole('button', { name: 'Scores', exact: true }).click()
    await page
      .getByText('No return task is configured. No late return penalty applies.', { exact: true })
      .waitFor()
    await page
      .getByRole('button', { name: /Fixture Team/ })
      .getByText('62', { exact: true })
      .waitFor()
    check(
      `${tag}: no-return notice and no collapsed penalty`,
      (await page.locator('.late-badge').count()) === 0
    )
  } finally {
    await context.close()
  }
}

async function scenarioPenaltyReflow(env) {
  resetFixture({ start: START })
  const now = START + 80 * MINUTE
  const { context, page } = await openFixture(env.type, env.browser, 390, 'dark', 8, now, 16)
  try {
    await page.getByRole('button', { name: 'Scores', exact: true }).click()
    for (const team of [TEAM, TRAIL_TEAM]) {
      const header = page.getByRole('button', { name: new RegExp(team.name) })
      await header.getByText('−22 late return', { exact: true }).waitFor()
      await header.click()
    }

    const rows = page.locator('.late-line')
    for (const font of [16, 32]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}px`
      }, font)
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme })
        for (const width of [320, 360, 390, 393]) {
          await page.setViewportSize({ width, height: 900 })
          const measurements = await rows.evaluateAll((lines) =>
            lines.map((row) => {
              const detail = row.querySelector('.line-detail')
              const label = row.querySelector('.line-name')
              const card = row.closest('.card').getBoundingClientRect()
              const { left, right, top } = detail.getBoundingClientRect()
              return {
                rowFits: row.scrollWidth <= row.clientWidth,
                labelFits: label.scrollWidth <= label.clientWidth,
                detailFits: detail.scrollWidth <= detail.clientWidth,
                insideCard: left >= card.left && right <= card.right,
                belowLabel: top >= label.getBoundingClientRect().bottom,
              }
            })
          )
          const pageFits = await noHorizontalOverflow(page)
          check(
            `${env.type}/${width}/${colorScheme}/${font}px: penalty copy fits below the label in both cards`,
            measurements.length === 2 &&
              measurements.every((row) => Object.values(row).every(Boolean)) &&
              pageFits,
            JSON.stringify({ measurements, pageFits })
          )
        }
      }
    }
  } finally {
    await context.close()
  }
}

// P-1614: every team card's expand caret sits on the same right edge, first
// place included, with a 44px row target and no shift when it expands.
async function scenarioChampCaret(env) {
  resetFixture({ start: START, badge: {} })
  const { context, page } = await openFixture(
    env.type,
    env.browser,
    env.width,
    env.theme,
    8,
    START,
    env.font
  )
  const tag = `${env.type}/${env.width}/${env.theme} caret`
  const measure = () =>
    page.evaluate(() => {
      const caretOf = (row) => {
        const c = row.querySelector('.chev').getBoundingClientRect()
        const r = row.getBoundingClientRect()
        return {
          label: row.textContent.replace(/\s+/g, ' ').trim().slice(0, 20),
          left: Math.round(c.left),
          right: Math.round(c.right),
          top: Math.round(c.top),
          rowRight: Math.round(r.right),
          rowHeight: Math.round(r.height),
          inside: c.left >= r.left - 1 && c.right <= r.right + 1,
        }
      }
      const champ = document.querySelector('.champ-row')
      return {
        champ: champ ? caretOf(champ) : null,
        teams: [...document.querySelectorAll('.team-row')].map(caretOf),
      }
    })
  try {
    await page.getByRole('button', { name: 'Scores', exact: true }).click()
    await page.locator('.champ-row').waitFor()
    const collapsed = await measure()
    check(`${tag}: the first-place card has a caret`, collapsed.champ !== null)
    const carets = [collapsed.champ, ...collapsed.teams]
    check(
      `${tag}: every caret shares one right edge (${carets.map((c) => `${c.label}:${c.right}`).join(', ')})`,
      carets.every((c) => Math.abs(c.right - carets[0].right) <= 1)
    )
    check(
      `${tag}: every caret sits at the row's right edge (${carets.map((c) => `${c.rowRight - c.right}`).join(', ')})`,
      carets.every((c) => c.rowRight - c.right >= 0 && c.rowRight - c.right <= 24)
    )
    check(
      `${tag}: every caret is inside its row button`,
      carets.every((c) => c.inside)
    )
    check(
      `${tag}: every row keeps a 44px tap target (${carets.map((c) => c.rowHeight).join(', ')})`,
      carets.every((c) => c.rowHeight >= 44)
    )

    await page.locator('.champ-row').click()
    await page.locator('.champ-profile .breakdown').waitFor()
    const expanded = await measure()
    check(
      `${tag}: expanding first place does not move its caret (${collapsed.champ.left}->${expanded.champ.left}, ${collapsed.champ.right}->${expanded.champ.right})`,
      collapsed.champ.left === expanded.champ.left && collapsed.champ.right === expanded.champ.right
    )
    check(
      `${tag}: expanding first place does not move the other carets`,
      JSON.stringify(collapsed.teams.map((c) => [c.left, c.right])) ===
        JSON.stringify(expanded.teams.map((c) => [c.left, c.right]))
    )
    console.log(
      `  ${tag}: carets at ${carets.map((c) => c.right).join('/')} (row right ${carets[0].rowRight}), rows ${carets.map((c) => c.rowHeight).join('/')}px`
    )
  } finally {
    await context.close()
  }
}

async function scenarioWinnerBanner(env) {
  resetFixture({ start: START, hasReturn: false })
  const end = START + 59 * MINUTE
  const { context, page, insertRealtime } = await openFixture(
    env.type,
    env.browser,
    env.width,
    env.theme,
    8,
    end,
    env.font
  )
  const tag = `${env.type}/${env.width}/${env.theme} winner banner`
  const tasks = page.getByRole('heading', { name: 'Tasks', level: 1, exact: true })
  const banner = page.getByRole('button', { name: /View scoreboard$/ })
  const menu = page.getByRole('button', { name: 'Game menu' })
  const variant = env.theme === 'dark' ? 'Dark' : 'Light'
  async function showCrest(state, icon) {
    const crest = banner.locator(`.crest image[href*="${icon}${variant}Icon"]`)
    await crest.waitFor()
    if (winnerBannerOnly) {
      await crest.evaluate(async (node) => {
        const image = new Image()
        image.src = node.getAttribute('href')
        await image.decode()
      })
      await page.screenshot({
        path: join(repoRoot, '.playwright-mcp', `banner-${state}-${env.width}-${env.theme}.png`),
      })
    }
  }
  try {
    await tasks.waitFor()
    check(`${tag}: hidden while the game is running`, (await banner.count()) === 0)
    await menu.focus()

    gameState.ended_at = new Date(end).toISOString()
    gameState.votes_open_at = gameState.ended_at
    insertRealtime('game_state', gameState)
    await page.getByRole('timer').filter({ hasText: 'Voting is open' }).waitFor()
    check(`${tag}: hidden while voting is open`, (await banner.count()) === 0)

    gameState.votes_open_at = null
    gameState.results_finalised_at = new Date(end + MINUTE).toISOString()
    insertRealtime('game_state', gameState)
    const winner = page.getByRole('button', {
      name: 'Winner · Fixture Team — 62 pts. View scoreboard',
    })
    await winner.waitFor()
    check(
      `${tag}: announces the winner without taking focus`,
      await menu.evaluate((node) => node === document.activeElement)
    )
    await page.keyboard.press('Tab')
    check(
      `${tag}: keyboard focusable with a visible focus ring`,
      await winner.evaluate((node) => {
        const style = getComputedStyle(node)
        return (
          node === document.activeElement &&
          node.matches(':focus-visible') &&
          style.outlineStyle === 'solid' &&
          parseFloat(style.outlineWidth) >= 3
        )
      })
    )
    await page.waitForFunction(() => {
      const banner = document.querySelector('.top-bar + [role="status"] button')
      const box = banner?.getBoundingClientRect()
      const nav = document.querySelector('.bottom-nav')?.getBoundingClientRect()
      const header = document.querySelector('.top-bar')?.getBoundingClientRect()
      const reserved = parseFloat(
        document.documentElement.style.getPropertyValue('--top-bar-height')
      )
      return (
        box &&
        nav &&
        header &&
        box.height >= 44 &&
        Math.abs(box.top - header.bottom) < 1 &&
        Math.abs(reserved - box.bottom) < 1 &&
        box.bottom < nav.top
      )
    })
    check(`${tag}: fits below the title and above navigation`, await noHorizontalOverflow(page))

    const tasksUrl = page.url()
    await winner.click()
    await page.getByRole('heading', { name: 'Scoreboard', level: 1 }).waitFor()
    check(
      `${tag}: opens the Scoreboard and stays visible there`,
      new URL(page.url()).hash === '#/scoreboard' && (await winner.isVisible())
    )
    await page.goBack()
    await tasks.waitFor()
    check(`${tag}: Back returns to Tasks`, page.url() === tasksUrl)
    await showCrest('winner', 'Santa')

    const award = {
      id: '55555555-5555-5555-5555-555555555552',
      bonus_id: tieBonus.id,
      team_id: RETURNED_TEAM.id,
      awarded_at: new Date(end).toISOString(),
    }
    bonusAwards.push(award)
    insertRealtime('bonus_awards', award)
    const tie = page.getByRole('button', {
      name: 'Tie · Fixture Team & Returned Team — 62 pts. View scoreboard',
    })
    await tie.waitFor()
    check(
      `${tag}: names both tied leaders after a post-game bonus`,
      await noHorizontalOverflow(page)
    )
    await showCrest('tie', 'Trophy')

    const thirdAward = {
      ...award,
      id: '55555555-5555-5555-5555-555555555553',
      team_id: TRAIL_TEAM.id,
    }
    bonusAwards.push(thirdAward)
    insertRealtime('bonus_awards', thirdAward)
    await page
      .getByRole('button', {
        name: 'Tie · Fixture Team & Returned Team & Trail Team — 62 pts. View scoreboard',
      })
      .waitFor()
    check(`${tag}: names a third tied leader without overflow`, await noHorizontalOverflow(page))

    if (!winnerBannerOnly) {
      await banner.click()
      const teamRow = page.locator('.team-row').filter({ hasText: RETURNED_TEAM.name })
      const bonusLine = page
        .locator('.line')
        .filter({ has: page.getByText(tieBonus.name, { exact: true }) })
      await teamRow.click()
      await bonusLine.getByText('+62', { exact: true }).waitFor()
      check(
        `${tag}: the active award contributes to the team total`,
        (await teamRow.locator('.total').textContent()) === '62'
      )

      bonusActive = false
      insertRealtime('bonuses', { ...tieBonus, active: false })
      await bonusLine.getByText('bonus deactivated', { exact: true }).waitFor()
      check(
        `${tag}: the deactivated award remains visible at zero`,
        await bonusLine.getByText('+0', { exact: true }).isVisible()
      )
      check(
        `${tag}: the team total drops when the bonus is deactivated`,
        (await teamRow.locator('.total').textContent()) === '0'
      )
      await page.goBack()
      await tasks.waitFor()
    }

    resetFixture({ started: false })
    await banner.waitFor({ state: 'hidden' })
    check(`${tag}: disappears on clock reset`, (await banner.count()) === 0)

    const longName = 'NorthPoleWinterWonderlandExpeditionCrew'
    resetFixture({
      start: START,
      teams: [
        { ...TEAM, name: longName, color: '#e9d8a6', mascot_key: 'Reindeer' },
        ...TEAMS.slice(1),
      ],
    })
    gameState.ended_at = new Date(end).toISOString()
    gameState.results_finalised_at = new Date(end + MINUTE).toISOString()
    await page.reload()
    const longWinner = page.getByRole('button', {
      name: `Winner · ${longName} — 62 pts. View scoreboard`,
    })
    const lineCount = await longWinner.locator('.team-name').evaluate((node) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      return range.getClientRects().length
    })
    check(`${tag}: wraps a long unbroken name`, lineCount > 1 && (await noHorizontalOverflow(page)))
    await showCrest('long-name', 'Reindeer')
  } finally {
    await context.close()
  }
}

async function scenarioTaskBadgeStates(env) {
  resetFixture({ start: START, badge: {} })
  const greenUntil = 45 * MINUTE - 1000
  const { context, page } = await openFixture(
    env.type,
    env.browser,
    env.width,
    env.theme,
    8,
    START + greenUntil
  )
  const tag = `${env.type}/${env.width}/${env.theme}`
  const card = (id) => page.locator(`[data-task-id="${id}"]`)
  const detail = page.locator('.task-top').filter({ has: page.getByRole('heading', { level: 1 }) })
  const back = () => page.getByRole('button', { name: /Back to tasks/ }).click()
  const open = (id) => card(id).getByRole('button').click()
  const cases = [
    { minute: 59, text: '10 pts', palette: 'success' },
    { minute: 60, text: '10 pts · decaying', palette: 'warn' },
    { minute: 75, text: '5 pts · decaying', palette: 'warn' },
    {
      minute: 89,
      text: '0 pts · decaying',
      palette: 'warn',
      photoMinute: 89,
      unscored: true,
      done: 1,
    },
    { minute: 90, text: 'Closed', palette: 'danger', photoMinute: 75, earned: 5 },
    {
      minute: 91,
      text: 'Closed',
      palette: 'danger',
      photoMinute: 90,
      unscored: true,
      done: 1,
    },
    { minute: 59, text: 'Closed', palette: 'danger', ended: true, unscored: true, done: 0 },
    { minute: 105, text: '10 pts', palette: 'success', testMode: true },
  ]
  const checkClock = async (label, border) => {
    const pill = page.getByRole('timer').filter({ hasText: label })
    await pill.waitFor()
    const correctColors = await pill.evaluate((node, token) => {
      const canvas = document.createElement('canvas').getContext('2d')
      const normalize = (color) => {
        canvas.fillStyle = color
        return canvas.fillStyle
      }
      const style = getComputedStyle(node)
      return (
        normalize(style.borderTopColor) === normalize(style.getPropertyValue(token)) &&
        normalize(style.color) === normalize(style.getPropertyValue('--text')) &&
        style.boxShadow.includes('0px 2px 8px') === (token !== '--border-strong')
      )
    }, border)
    check(`${tag}: clock ${label} uses ${border} without tinting text`, correctColors)
  }
  const checkBadge = async (scope, { minute, text, palette, ended, testMode }, screen) => {
    const badge = scope.getByText(text, { exact: true })
    await badge.waitFor()
    const correctColors = await badge.evaluate((node, tone) => {
      const canvas = document.createElement('canvas').getContext('2d')
      const normalize = (color) => {
        canvas.fillStyle = color
        return canvas.fillStyle
      }
      const style = getComputedStyle(node)
      return (
        normalize(style.backgroundColor) === normalize(style.getPropertyValue(`--${tone}-bg`)) &&
        normalize(style.color) === normalize(style.getPropertyValue(`--${tone}-text`))
      )
    }, palette)
    check(
      `${tag}: ${screen} minute ${minute}${ended ? ' ended' : ''}${testMode ? ' test mode' : ''}: ${text}, ${palette} palette`,
      correctColors &&
        (await scope.getByText(/^(?:Closed|\d+ pts(?: · decaying)?)$/).count()) === 1 &&
        (await noHorizontalOverflow(page))
    )
  }
  const checkPhoto = async (scope, state, screen) => {
    const label = `${tag}: ${screen} photo at minute ${state.minute}`
    if (state.unscored) {
      await checkBadge(scope, state, `${screen} unscored photo`)
      check(
        `${label}: no Approved chip or full value`,
        (await scope.getByText(/^(Approved|10 pts)$/).count()) === 0
      )
      return
    }
    const earned = state.earned ?? 10
    await scope.getByText('Approved', { exact: true }).waitFor()
    check(
      `${label}: retains Approved and ${earned} earned pts`,
      (await scope.getByText(`${earned} pts`, { exact: true }).count()) === 1 &&
        (earned === 10 || (await scope.getByText('10 pts', { exact: true }).count()) === 0) &&
        (await scope.getByText(/Closed|decaying|past the limit/i).count()) === 0
    )
  }

  try {
    await checkClock('15:01 left', '--green-text')
    await page.clock.setFixedTime(START + 45 * MINUTE)
    await checkClock('15:00 left', '--gold')
    await page.clock.setFixedTime(START + 60 * MINUTE)
    await checkClock('0:00 left', '--gold')
    await page.clock.setFixedTime(START + 60 * MINUTE + 1000)
    await checkClock('-0:01 · points decaying', '--red')

    for (const state of cases) {
      await page.clock.setFixedTime(START + state.minute * MINUTE)
      if (state.ended || state.testMode || state.photoMinute !== undefined) {
        badgeFixture = state
        gameState.ended_at = state.ended ? new Date(START + 54 * MINUTE).toISOString() : null
        gameState.test_mode = state.testMode === true
        await page.reload()
      }
      await checkBadge(card(TASK_RETURN), state, 'list')
      await checkPhoto(card(TASK_PHOTO), state, 'list')
      if (state.minute === 90) await checkClock("Time's up", '--border-strong')
      if (state.testMode) await checkClock('Test mode · 105 min', '--border-strong')
      await page
        .getByRole('button', { name: `${TEAM.name}: ${state.done ?? 2} of 3 tasks done` })
        .waitFor()
      check(
        `${tag}: list minute ${state.minute}: done marker matches earned points`,
        (await card(TASK_PHOTO).getByRole('img', { name: 'done' }).count()) ===
          (state.unscored ? 0 : 1)
      )
      await open(TASK_RETURN)
      await checkBadge(detail, state, 'detail')
      if (state === cases[0]) {
        await page.clock.setFixedTime(START + 60 * MINUTE)
        await checkBadge(detail, cases[1], 'detail live')
      }
      if (state.minute === 90) await page.getByText("Time's up — submissions closed.").waitFor()
      if (state.ended) await page.getByText('Submissions closed.', { exact: true }).waitFor()
      if (state.testMode) {
        await page.getByRole('button', { name: 'Take a selfie', exact: true }).waitFor()
        check(
          `${tag}: the seeded return task requests the front camera`,
          (await page.locator('input[type=file][accept="image/*"]').getAttribute('capture')) ===
            'user'
        )
      }
      await back()
      const [approvals] = await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url())
          return (
            url.pathname === '/rest/v1/submissions' &&
            eqParam(url, 'task_id') === TASK_PHOTO &&
            eqParam(url, 'status') === 'approved'
          )
        }),
        open(TASK_PHOTO),
      ])
      await approvals.finished()
      await checkPhoto(detail, state, 'detail')
      await back()
    }
  } finally {
    await context.close()
  }
}

async function scenarioTaskFlagEditor(env) {
  resetFixture({ started: false })
  const { context, page } = await openFixture(env.type, env.browser, 390, env.theme)
  const tag = `${env.type}/390/${env.theme}`
  const panel = page.getByRole('region', { name: 'Host panel' })
  const taskName = /^Find Christmas lights\b/
  const task = panel.getByRole('button', { name: taskName })
  const editor = panel
    .locator('.task-edit')
    .filter({ has: page.getByRole('button', { name: taskName }) })
  const firstTeam = editor.getByRole('checkbox', { name: 'First team +20%', exact: true })
  const returnTaskName = new RegExp(`^${seededReturn.title}\\b`)
  const returnTask = panel.getByRole('button', { name: returnTaskName })
  const returnEditor = panel
    .locator('.task-edit')
    .filter({ has: page.getByRole('button', { name: returnTaskName }) })
  const votable = editor.getByRole('checkbox', { name: 'Votable' })
  const save = editor.getByRole('button', { name: 'Save task' })
  const updates = () =>
    capturedOps.filter((op) => ['update-task', 'set-task-flags'].includes(op.action))

  async function openEditor() {
    const gameMenu = page.getByRole('button', { name: 'Game menu' })
    await gameMenu.or(panel).first().waitFor()
    if (!(await panel.isVisible())) {
      await gameMenu.click()
      await page.getByRole('button', { name: 'Host setup' }).first().click()
    }
    const code = panel.getByLabel('Host code', { exact: true })
    const taskMenu = panel.getByRole('button', { name: /^Tasks\b/ })
    await code.or(taskMenu).waitFor()
    if (await code.isVisible()) {
      await code.fill(HOST_CODE)
      await panel.getByRole('button', { name: 'Unlock' }).click()
    }
    await taskMenu.click()
    await task.click()
  }

  try {
    await openEditor()
    await firstTeam.check()
    const canSave = await save.isEnabled()
    check(
      `${tag}: first-team alone enables Save task without sending an immediate update`,
      canSave && updates().length === 0,
      `Save enabled=${canSave}; task requests=${updates().length}`
    )
    if (!canSave) return
    await votable.check()
    await save.click()
    await editor.getByRole('status').filter({ hasText: 'Task saved.' }).waitFor()
    check(
      `${tag}: first-team and Votable are saved together and shown on the task row`,
      updates().length === 1 &&
        updates()[0].body.patch.first_team === true &&
        updates()[0].body.patch.votable === true &&
        (await task.getByText(/Votable.*First team \+20%/).isVisible()) &&
        (await noHorizontalOverflow(page))
    )

    await page.reload()
    await openEditor()
    check(`${tag}: first-team stays checked after reload`, await firstTeam.isChecked())

    await returnTask.click()
    await returnEditor.getByText(/Seeded return task/).waitFor()
    check(
      `${tag}: the seeded return role is read-only and excluded from task edits`,
      (await panel.getByRole('checkbox', { name: /Return-to-start/ }).count()) === 0 &&
        (await returnEditor.getByRole('checkbox', { name: /First team/ }).count()) === 0 &&
        !('is_return' in updates()[0].body.patch)
    )

    await task.click()
    gameState.game_start = new Date(Date.now() - 5 * MINUTE).toISOString()
    await firstTeam.uncheck()
    await save.click()
    const refusal = editor.getByRole('alert').filter({ hasText: /Task has submissions/ })
    await refusal.waitFor()
    check(
      `${tag}: a frozen task reverts the checkbox and explains the refusal beside Save`,
      (await firstTeam.isChecked()) && (await save.isDisabled())
    )
  } finally {
    await context.close()
  }
}

async function scenarioResetControl(env) {
  resetFixture({ started: true })
  gameState.ended_at = new Date().toISOString()
  gameState.results_finalised_at = gameState.ended_at
  const { context, page } = await openFixture(env.type, env.browser, env.width, env.theme)
  const tag = `${env.type}/${env.width}/${env.theme}`
  page.on('dialog', (d) => void d.accept())
  page.on('pageerror', (e) => console.log('PAGEERROR:', e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('CONSOLE:', m.text())
  })
  try {
    await page.getByRole('button', { name: 'Game menu' }).click()
    await page.getByRole('button', { name: 'Host setup' }).first().click()
    await page.getByLabel('Host code', { exact: true }).fill(HOST_CODE)
    await page.getByRole('button', { name: 'Unlock' }).click()
    await page.getByRole('button', { name: /^Gameplay\b/ }).click()
    await page.getByText(/are\s+WIPED/).waitFor()
    check(
      `${tag}: the ended state states the wipe`,
      (await page.getByText(/are\s+WIPED/).count()) >= 1
    )
    // Issue #17: ONE reset control. The restart-as-a-new-game button and its
    // next-game limits are gone.
    check(
      `${tag}: exactly one reset control`,
      (await page.getByRole('button', { name: /Reset game/ }).count()) === 1
    )
    check(
      `${tag}: the restart button is gone`,
      (await page.getByRole('button', { name: /Restart as a new game/ }).count()) === 0
    )
    check(
      `${tag}: no next-game limit fields`,
      (await page.getByText('Optional limits for the next game:').count()) === 0
    )

    await page.getByRole('button', { name: /Reset game/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Reset for a new game?' })
    await dialog.waitFor()
    // P-1567/P-1611: the export control is one Download button with JSON and
    // Media selectors, not the old "Export results" button.
    check(
      `${tag}: the dialog offers export before any reset attempt`,
      (await dialog.getByRole('button', { name: 'Download', exact: true }).isVisible()) &&
        (await dialog.getByRole('checkbox', { name: 'JSON', exact: true }).isChecked())
    )
    check(
      `${tag}: the dialog names the export first`,
      await dialog.getByText('Export final results before resetting.').isVisible()
    )
    check(
      `${tag}: the dialog explains the full reset from the saved config`,
      await dialog
        .getByText('rebuilt from the saved config — team names, mascots, and colors go back')
        .isVisible()
    )
    // The wipe checkbox is gone; the only checkboxes left are the export
    // selectors (P-1567), so assert the wipe control specifically.
    check(
      `${tag}: there is no wipe checkbox any more`,
      (await dialog.getByRole('checkbox', { name: /wipe/i }).count()) === 0 &&
        (await dialog.getByRole('checkbox').count()) === 2
    )
    check(
      `${tag}: the two-option wipe wording is gone`,
      (await dialog.getByText(/Also wipe all scores/).count()) === 0
    )
    check(
      `${tag}: the plain reset is the primary`,
      await dialog.getByRole('button', { name: 'Reset game', exact: true }).isVisible()
    )
    check(
      `${tag}: the force path is not offered up front`,
      (await dialog.getByRole('button', { name: 'Reset anyway' }).count()) === 0
    )
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.waitFor({ state: 'hidden' })
    check(
      `${tag}: cancelling runs no reset`,
      capturedOps.every((o) => o.action !== 'reset-game')
    )
    check(`${tag}: clock screen does not overflow horizontally`, await noHorizontalOverflow(page))
  } finally {
    await context.close()
  }
}

async function scenarioClockStart(env, accuracy, withoutMarker = false) {
  resetFixture({ started: false })
  const { context, page } = await openFixture(
    env.type,
    env.browser,
    env.width,
    env.theme,
    accuracy,
    undefined,
    env.font,
    withoutMarker
  )
  const tag = `${env.type}/${env.width}/${env.theme}`
  let fallbackPrompt = ''
  let acceptFallback = false
  page.on('dialog', (d) => {
    if (d.message().startsWith('Start without a marker?')) {
      fallbackPrompt = d.message()
      if (!acceptFallback) return void d.dismiss()
    }
    void d.accept()
  })
  page.on('pageerror', (e) => console.log('PAGEERROR:', e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('CONSOLE:', m.text())
  })
  try {
    await page.getByRole('button', { name: 'Game menu' }).click()
    await page.getByRole('button', { name: 'Host setup' }).first().click()
    // The host code lives in memory only: unlock through the gate so the
    // clock section renders (host-op 'ping' is mocked).
    await page.getByLabel('Host code', { exact: true }).fill(HOST_CODE)
    await page.getByRole('button', { name: 'Unlock' }).click()
    await page
      .getByRole('button', { name: /^Gameplay\b/ })
      .click()
      .catch(async (e) => {
        console.log('PAGE TEXT:', (await page.locator('body').innerText()).slice(0, 1200))
        console.log('HAS WIPES NODE:', await page.getByText(/WIPES/).count())
        const html = await page.locator('section.host-panel').innerHTML()
        console.log(
          'HAS RESET BTN:',
          html.includes('Reset game'),
          'HAS WIPES:',
          html.includes('WIPES'),
          'LEN:',
          html.length
        )
        console.log(
          'ERROR BOXES:',
          await page.locator('.error-box').count(),
          JSON.stringify(await page.locator('.error-box').allInnerTexts())
        )
        throw e
      })

    const startBtn = page.getByRole('button', { name: /Start game/ })
    const fallbackBtn = page.getByRole('button', { name: 'Start without a marker', exact: true })
    const noStart = () =>
      gameState.game_start === null &&
      capturedOps.every(({ action }) => action !== 'scoring-start' && action !== 'clock-start')
    if (withoutMarker) {
      await page.evaluate(() => {
        window.__geoMode = 'stall'
      })
    }
    await startBtn.click()
    if (withoutMarker) {
      const pending = page.getByRole('status').filter({ hasText: 'Finding this phone’s location' })
      await pending.waitFor()
      check(`${tag}: a stalled lookup shows progress without writing`, noStart())
      await page.clock.fastForward(15000)
    }
    const failure = page
      .getByRole('alert')
      .filter({ hasText: withoutMarker ? 'Location timed out' : 'allow location' })
    await failure.waitFor()
    check(
      `${tag}: ${withoutMarker ? 'a timed-out' : 'denied'} location leaves the game unstarted`,
      noStart() && (await page.getByText("Game hasn't started.", { exact: true }).isVisible())
    )
    check(
      `${tag}: the failure names the fix and Start is usable`,
      (await failure.innerText()).includes('tap Start again') && (await startBtn.isEnabled())
    )

    if (withoutMarker) {
      await fallbackBtn.click()
      check(
        `${tag}: the fallback confirmation explains review and cancel does not start`,
        fallbackPrompt.includes('location cannot be verified') &&
          fallbackPrompt.includes('host review') &&
          noStart() &&
          (await startBtn.isEnabled())
      )
      acceptFallback = true
      await fallbackBtn.click()
      await page.getByText(/min elapsed/).waitFor()
      check(
        `${tag}: confirmed fallback starts with a null marker`,
        capturedOps.filter((o) => o.action === 'clock-start').length === 1 &&
          capturedOps.every((o) => o.action !== 'scoring-start') &&
          Number.isFinite(Date.parse(gameState.game_start)) &&
          gameState.start_lat === null &&
          gameState.start_lng === null &&
          gameState.start_accuracy === null
      )
      await page.getByRole('button', { name: 'Skip tutorial', exact: true }).click()
      await page.getByRole('button', { name: /Back to game/ }).click()
      await page.locator(`[data-task-id="${TASK_RETURN}"]`).getByRole('button').click()
      const taskWarning = page
        .getByRole('status')
        .filter({ hasText: 'started without a start marker' })
      await taskWarning.waitFor()
      check(
        `${tag}: the return task visibly requires manual host review`,
        (await taskWarning.innerText()).includes('will need host review') &&
          (await page.getByRole('button', { name: 'Take a selfie', exact: true }).isVisible())
      )
      return
    }

    await page.evaluate(() => {
      window.__geoMode = 'ok'
    })
    await startBtn.click()
    await page.getByText(/min elapsed/).waitFor()
    const warning = page.getByText('Location is coarse — the start marker may be off', {
      exact: true,
    })
    check(
      `${tag}: accuracy ${accuracy} m warns only above 150 m`,
      (await warning.isVisible()) === accuracy > 150
    )
    const start = capturedOps.find((o) => o.action === 'scoring-start')
    check(
      `${tag}: starting captures the host position`,
      start != null &&
        start.body.startLat === 32.78 &&
        start.body.startLng === -96.8 &&
        (start.body.startAccuracy ?? null) === accuracy,
      start
        ? JSON.stringify(start.body)
        : `no scoring-start call; ops=${JSON.stringify(capturedOps.map((o) => o.action))} text=${(await page.locator('body').innerText()).slice(0, 500)}`
    )
    check(`${tag}: clock start does not overflow horizontally`, await noHorizontalOverflow(page))
    await page.getByRole('button', { name: 'Skip tutorial', exact: true }).click()
    await page.getByRole('heading', { name: 'Host controls', exact: true }).waitFor()
  } finally {
    await context.close()
  }
}

async function scenarioTestMode(env) {
  resetFixture({ started: false })
  const { context, page } = await openFixture(env.type, env.browser, env.width, env.theme)
  const tag = `${env.type}/${env.width}/${env.theme}`
  page.on('dialog', (d) => void d.accept())
  const openClock = async () => {
    await page.getByRole('button', { name: 'Game menu' }).click()
    await page.getByRole('button', { name: 'Host setup' }).first().click()
    const code = page.getByLabel('Host code', { exact: true })
    await page
      .getByRole('button', { name: /Game clock|Unlock/ })
      .first()
      .waitFor()
    if (await code.isVisible()) {
      await code.fill(HOST_CODE)
      await page.getByRole('button', { name: 'Unlock' }).click()
    }
    await page.getByRole('button', { name: /Game clock/ }).click()
  }
  try {
    await openClock()
    const checkbox = page.getByRole('checkbox', { name: 'Test mode', exact: true })
    check(`${tag}: test mode defaults off`, !(await checkbox.isChecked()))
    const frostbyteField = page.getByLabel('Frostbyte every (min)')
    check(
      `${tag}: the frostbyte interval seeds from the game row`,
      (await frostbyteField.inputValue()) === '10'
    )
    await frostbyteField.fill('61')
    await page.getByRole('button', { name: 'Save settings' }).click()
    await page.getByText(/Frostbyte interval must be a whole number/).waitFor()
    check(
      `${tag}: an out-of-range cadence is rejected before it reaches the server`,
      !capturedOps.some((op) => op.action === 'set-scoring-settings')
    )
    await frostbyteField.fill('15')
    await checkbox.check()
    await page.getByRole('button', { name: 'Save settings' }).click()
    await page.getByText(/Scoring settings updated/).waitFor()
    check(
      `${tag}: saving sends test mode`,
      capturedOps.find((op) => op.action === 'set-scoring-settings')?.body.testMode === true
    )
    check(
      `${tag}: saving sends the frostbyte cadence and confirms it`,
      capturedOps.find((op) => op.action === 'set-scoring-settings')?.body
        .frostbyteIntervalMinutes === 15 &&
        (await page.getByText(/Frostbyte every 15 min/).count()) > 0
    )

    await page.evaluate(() => {
      window.__geoMode = 'ok'
    })
    await page.getByRole('button', { name: /Start game/ }).click()
    await page.getByText('120 min elapsed').waitFor()
    check(
      `${tag}: starting sends test mode and locks settings`,
      capturedOps.find((op) => op.action === 'scoring-start')?.body.testMode === true &&
        (await checkbox.isChecked()) &&
        (await checkbox.isDisabled()) &&
        (await frostbyteField.isDisabled()) &&
        (await page.getByRole('button', { name: 'Save settings' }).isDisabled())
    )
    check(`${tag}: test mode settings do not overflow`, await noHorizontalOverflow(page))
    await page.getByRole('button', { name: /Back to game/ }).click()
    await page.getByRole('timer').filter({ hasText: 'Test mode · 120 min' }).waitFor()
    const card = page.locator(`[data-task-id="${TASK_PHOTO}"]`)
    await card.getByText('10 pts', { exact: true }).waitFor()
    await card.getByRole('img', { name: 'done' }).waitFor()
    check(
      `${tag}: test mode task card keeps full points past hard`,
      (await card.getByText(/past the limit|now worth|closed/).count()) === 0
    )

    await card.getByRole('button', { name: /Find a tree/ }).click()
    await page.getByRole('button', { name: 'Take a photo', exact: true }).waitFor()
    check(
      `${tag}: test mode keeps submissions open past hard`,
      (await page.getByText(/decaying|Time's up/).count()) === 0
    )
    await page.getByRole('button', { name: /Back to tasks/ }).click()
    await openClock()
    await page.getByRole('button', { name: /End game/ }).click()
    await page.getByText('Results finalised.', { exact: true }).waitFor()
    await page.getByRole('button', { name: /Back to game/ }).click()
    await page.getByRole('timer').filter({ hasText: 'Game over' }).waitFor()
    check(
      `${tag}: host ends test mode`,
      capturedOps.some((op) => op.action === 'clock-stop')
    )
  } finally {
    await context.close()
  }
}

const browsers = { chromium, firefox }
const engines = browserFilter ? [browserFilter] : ['chromium']
const envs = []
for (const engine of engines) {
  if (!winnerBannerOnly) {
    for (const width of taskFlagsOnly ? [390] : [320, 360]) {
      envs.push({ type: engine, width, theme: width === 320 ? 'light' : 'dark' })
    }
  }
  // P-1614 acceptance: the caret matrix at 390px in both themes.
  if (!taskFlagsOnly || winnerBannerOnly)
    for (const theme of ['light', 'dark']) envs.push({ type: engine, width: 390, theme, font: 16 })
}

for (const env of envs) {
  env.browser = await browsers[env.type].launch({
    executablePath: env.type === 'chromium' ? process.env.CHROME_BIN : undefined,
  })
  try {
    if (winnerBannerOnly) {
      await scenarioWinnerBanner(env)
      continue
    }
    if (taskFlagsOnly) {
      await scenarioTaskFlagEditor(env)
      continue
    }
    if (env.font) {
      await scenarioChampCaret(env)
      await scenarioWinnerBanner(env)
      if (!phase1Only && env.theme === 'light') await scenarioClockStart(env, 8, true)
      continue
    }
    if (env.width === 320) await scenarioPenaltyReflow(env)
    await scenarioBadgesAndPenalty(env)
    await scenarioTaskBadgeStates(env)
    if (!phase1Only) {
      if (env.width === 360) await scenarioTaskFlagEditor(env)
      await scenarioClockStart(env, 120000)
      await scenarioClockStart(env, 151)
      await scenarioClockStart(env, null)
      await scenarioResetControl(env)
      await scenarioTestMode({ ...env, width: env.width === 360 ? 393 : env.width })
    }
  } finally {
    await env.browser.close()
  }
}

server.close()
if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log(
  `\nscoring browser suite${winnerBannerOnly ? ' (winner banner)' : taskFlagsOnly ? ' (task flags)' : phase1Only ? ' (Phase 1)' : ''}: passed`
)
