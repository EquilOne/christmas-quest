// Browser regression for the P-1509 navigation lane, following the shell
// harness patterns (tests/browser/welcome-pool.browser.mjs, read-only):
// fixture build + mocked Supabase REST/functions/realtime under a NESTED
// base (/quest/), so every check also proves base-safe hash construction.
// Seeded seated session at 320/360px with 32px root text (200%).
//
// What is checked:
//   - each route (#/tasks, #/feed, #/map, #/scoreboard, #/team,
//     #/tasks/<id>) restores the right view on direct load/reload, with a
//     meaningful document.title per view;
//   - Back/Forward restore views; nav clicks push history + hash;
//   - deliberate transitions move focus to the destination heading, while
//     returning from task detail restores the tapped card (TaskList's
//     saved-scroll/card effect survives the route change);
//   - invalid hashes fall back to #/tasks without a crash, and unknown /
//     deleted task ids land on the list with a role=status notice;
//   - #/draft with no live draft is phase-gated (shell view wins, no
//     crash); welcome/pool phases stay untouched;
//   - a failing lazy chunk (map + team) announces via role=alert with a
//     working Retry (reload) action;
//   - the shell keeps working under the nested base (URL pathname never
//     leaves /quest/) with no horizontal overflow at 320/360 @32px.
//
// Session/upload survival and pending-offer-beats-draft precedence are
// covered by the existing suites (welcome-pool / draft) and by the
// in-app guard logic; see the P-1509 evidence comment for the matrix.
//
// Fixture build (env intercepted by the harness; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/navigation.browser.mjs
//   node tests/browser/navigation.browser.mjs --browser chromium|firefox
import { createServer } from 'node:http'
import { readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import os from 'node:os'

const repoRoot = (() => {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir) && !existsSync(join(dir, 'package.json'))) dir = dirname(dir)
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
  if (process.env.PLAYWRIGHT_PATH)
    return import(pathToFileURL(resolve(process.env.PLAYWRIGHT_PATH)).href)
  try {
    return await import('playwright')
  } catch {}
  for (const p of (await import('node:fs')).globSync(
    join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs')
  )) {
    try {
      return await import(pathToFileURL(p).href)
    } catch {}
  }
  throw new Error('playwright module not found — see the loader in restyle.browser.mjs')
}

const { chromium, firefox } = await loadPlaywright()

// The app is served under a nested path so hash construction must stay
// relative to the document URL, not the origin.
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
  // A same-origin second document so a cross-document Back (beforeunload)
  // can be exercised without opaque-origin localStorage problems.
  if (path === '/prev') {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<!doctype html><title>prev</title><p>previous document</p>')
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

const TEAM = {
  id: '11111111-4321-4321-4321-432143214321',
  join_code: 'FIXT',
  color: '#2563eb',
  name: 'Fixture Team',
  captain_person_id: null,
  created_at: '2026-12-01T00:00:00Z',
}
const PAT_ID = '99999999-4321-4321-4321-432143214322'
const T1 = 'aaaaaaaa-1111-4111-8111-111111111111'
const T2 = 'bbbbbbbb-2222-4222-8222-222222222222'
const TASKS = [
  {
    id: T1,
    title: 'Find the Santa',
    category: 'challenges',
    difficulty: 'easy',
    points: 10,
    description: '',
    lat: null,
    lng: null,
    created_at: '2026-12-01T00:00:00Z',
  },
  {
    id: T2,
    title: 'Sing a carol',
    category: 'challenges',
    difficulty: 'easy',
    points: 10,
    description: '',
    lat: null,
    lng: null,
    created_at: '2026-12-01T00:00:01Z',
  },
]

let peopleRows = new Map()
let gameState = {
  id: 1,
  game_start: new Date(Date.now() - 600_000).toISOString(), // started 10 min ago, well inside hard limit
  ended_at: null,
  soft_limit_minutes: 60,
  hard_limit_minutes: 90,
  results_exported_at: null,
}

function resetMockState() {
  peopleRows = new Map()
  peopleRows.set(PAT_ID, {
    id: PAT_ID,
    name: 'Pat',
    name_key: 'pat',
    team_id: TEAM.id,
    small_team: false,
    created_at: '2026-12-09T00:00:00Z',
  })
  gameState = {
    id: 1,
    game_start: new Date(Date.now() - 600_000).toISOString(), // started 10 min ago, well inside hard limit
    ended_at: null,
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    results_exported_at: null,
  }
}

// Fail the named lazy chunk (by filename substring) to exercise the
// App-level lazy-load failure path (aria-live announcement + retry).
let blockedChunk = null

// P-1509 review probes: a slow prepare_evidence keeps TaskDetail busy so the
// in-flight guard can be exercised; tasksDelayMs keeps a deep-linked detail
// loading so a Back during load is observable.
let slowRpcMs = 0
let tasksDelayMs = 0
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function openFixture(browserType, browser, width, rootFont, colorScheme) {
  resetMockState()
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme,
  })
  context.setDefaultTimeout(10_000)
  await context.route('**/*', async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    if (u.origin === origin) {
      if (blockedChunk && (u.pathname.includes(blockedChunk) || req.url().includes(blockedChunk))) {
        return route.fulfill({
          status: 500,
          headers: { 'content-type': 'text/html' },
          body: 'chunk blocked by navigation test',
        })
      }
      return route.continue()
    }
    if (u.origin !== SUPABASE_ORIGIN) return route.abort()
    const h = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    const table = u.pathname.split('/').pop()?.split('?')[0]
    const respond = (body, status = 200) =>
      route.fulfill({
        status,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
    // Keyset paging (pagedAll) issues an or= cursor filter for later pages;
    // serve it empty, exactly like the other fixture harnesses.
    if (u.searchParams.has('or')) return respond([])
    // A slow evidence prepare keeps TaskDetail busy for the guard probes.
    if (table === 'prepare_evidence') {
      await sleep(slowRpcMs)
      return respond('ok')
    }
    // maybeSingle() lookups (id=eq.X) return the single object shape.
    const single = (rows) => {
      const eq = u.searchParams.get('id')?.startsWith('eq.')
        ? u.searchParams.get('id').slice(3)
        : null
      if (eq) return respond(rows.find((r) => r.id === eq) ?? null)
      return respond(rows)
    }
    if (table === 'people') {
      const eq = u.searchParams.get('id')?.startsWith('eq.')
        ? u.searchParams.get('id').slice(3)
        : null
      if (eq) return respond(peopleRows.get(eq) ?? null)
      return respond([...peopleRows.values()])
    }
    if (table === 'teams') return single([TEAM])
    if (table === 'tasks') {
      if (tasksDelayMs) await sleep(tasksDelayMs)
      const eq = u.searchParams.get('id')?.startsWith('eq.')
        ? u.searchParams.get('id').slice(3)
        : null
      // PostgREST rejects a malformed uuid with 22P02 before it can say
      // "no rows"; the app should never surface this as a connectivity error.
      if (eq && !UUID_RE.test(eq))
        return respond(
          {
            code: '22P02',
            message: 'invalid input syntax for type uuid',
            details: null,
            hint: null,
          },
          400
        )
      return single(TASKS)
    }
    if (table === 'categories')
      return respond([
        { id: 'c1', name: 'challenges', display_order: 1, created_at: '2026-12-01T00:00:00Z' },
      ])
    if (table === 'game_state') return respond([gameState])
    // submissions, bonuses, bonus_awards, draft tables, captain_offers, etc.
    return respond([])
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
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
        const reply = { status: 'ok', response: { status: 'ok', postgres_changes: bindings } }
        ws.send(
          JSON.stringify(
            Array.isArray(m)
              ? [jref, ref, tpc, 'phx_reply', reply]
              : { topic: tpc, ref, join_ref: jref, event: 'phx_reply', payload: reply }
          )
        )
        return
      }
      if (Array.isArray(m) || m.event) {
        const reply = { status: 'ok', response: {} }
        ws.send(
          JSON.stringify(
            Array.isArray(m)
              ? [jref, ref, tpc, 'phx_reply', reply]
              : { topic: tpc, ref, join_ref: jref, event: 'phx_reply', payload: reply }
          )
        )
      }
    })
  })
  const page = await context.newPage()
  const dialogs = []
  page.dialogMode = 'dismiss' // 'accept' confirms in-app leave; 'dismiss' declines
  page.on('dialog', async (d) => {
    dialogs.push(d.message())
    if (page.dialogMode === 'accept') await d.accept()
    else await d.dismiss()
  })
  await page.addInitScript(
    ({ team, personId, font, gameStart }) => {
      try {
        localStorage.setItem(
          'csh-session',
          JSON.stringify({
            teamCode: team.join_code,
            teamId: team.id,
            personId,
            personName: 'Pat',
          })
        )
        localStorage.setItem(`cq:tutorial:${personId}`, `${gameStart}:completed`)
      } catch {}
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${font}px`
      })
    },
    { team: TEAM, personId: PAT_ID, font: rootFont, gameStart: Date.parse(gameState.game_start) }
  )
  return { context, page, dialogs }
}

const urlOf = (page) =>
  page.evaluate(() => ({
    href: location.href,
    pathname: location.pathname,
    hash: location.hash,
    title: document.title,
  }))
const overflow = (page) =>
  page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }))
const focusIsHeading = (page, text) =>
  page.waitForFunction(
    (t) =>
      document.activeElement?.tagName === 'H1' &&
      (t === undefined || document.activeElement?.textContent?.includes(t)),
    text,
    { timeout: 10_000 }
  )

async function expectBaseSafe(page, tag, expectedHash) {
  const m = await urlOf(page)
  check(`${tag}: nested base preserved (${m.pathname})`, m.pathname === APP_PATH)
  if (expectedHash !== undefined)
    check(`${tag}: hash is ${expectedHash} (${m.hash})`, m.hash === expectedHash)
}

async function expectNoOverflow(page, tag) {
  const m = await overflow(page)
  check(`${tag}: no horizontal overflow (${m.scroll} > ${m.inner})`, m.scroll <= m.inner)
}

async function navigationFlow(page, tag) {
  // Direct load on #/feed restores the feed with title + heading focus.
  await page.goto(`${appUrl}#/feed`)
  await page.getByRole('heading', { name: 'Feed', exact: true }).waitFor()
  await expectBaseSafe(page, tag, '#/feed')
  check(`${tag}: feed title`, (await page.title()) === 'Feed — Christmas Quest')
  await focusIsHeading(page, 'Feed')
  check(`${tag}: feed heading focused after direct load`, true)
  await expectNoOverflow(page, `${tag} feed`)

  // Nav click pushes history + hash and focuses the tasks heading.
  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  await page.getByRole('heading', { name: 'Tasks', exact: true }).waitFor()
  await expectBaseSafe(page, tag, '#/tasks')
  check(`${tag}: tasks title`, (await page.title()) === 'Tasks — Christmas Quest')
  await focusIsHeading(page, 'Tasks')
  check(`${tag}: tasks heading focused after nav click`, true)
  await expectNoOverflow(page, `${tag} tasks`)

  // Feed again, then Back/Forward through history.
  await page.getByRole('button', { name: 'Feed', exact: true }).click()
  await page.getByRole('heading', { name: 'Feed', exact: true }).waitFor()
  await expectBaseSafe(page, tag, '#/feed')
  await page.goBack()
  await page.getByRole('heading', { name: 'Tasks', exact: true }).waitFor()
  await expectBaseSafe(page, tag, '#/tasks')
  await page.goForward()
  await page.getByRole('heading', { name: 'Feed', exact: true }).waitFor()
  await expectBaseSafe(page, tag, '#/feed')
  check(`${tag}: feed title after Forward`, (await page.title()) === 'Feed — Christmas Quest')

  // Reload on #/scoreboard restores the scoreboard.
  await page.goto(`${appUrl}#/scoreboard`)
  await page.getByRole('heading', { name: 'Scoreboard', exact: true }).waitFor()
  await expectBaseSafe(page, tag, '#/scoreboard')
  check(`${tag}: scoreboard title`, (await page.title()) === 'Scoreboard — Christmas Quest')

  // Task list -> detail pushes #/tasks/<id>; Back restores the card focus.
  await page.goto(`${appUrl}#/tasks`)
  await page.getByRole('heading', { name: 'Tasks', exact: true }).waitFor()
  await page.getByRole('button', { name: /Find the Santa/ }).click()
  await page.getByRole('heading', { name: 'Find the Santa', exact: true }).waitFor()
  await expectBaseSafe(page, tag, `#/tasks/${T1}`)
  check(`${tag}: detail title`, (await page.title()) === 'Find the Santa — Christmas Quest')
  await focusIsHeading(page, 'Find the Santa')
  check(`${tag}: detail heading focused`, true)
  await page.goBack()
  await page.getByRole('heading', { name: 'Tasks', exact: true }).waitFor()
  await expectBaseSafe(page, tag, '#/tasks')
  // TaskList's restore effect focuses the tapped card on return.
  await page.waitForFunction(
    () => {
      const a = document.activeElement
      return !!a && !!a.closest?.('[data-task-id]')
    },
    undefined,
    { timeout: 5_000 }
  )
  check(`${tag}: back restores the tapped card focus`, true)
  await expectNoOverflow(page, `${tag} restored list`)

  // Deep-link a valid task id straight to detail.
  await page.goto(`${appUrl}#/tasks/${T2}`)
  await page.getByRole('heading', { name: 'Sing a carol', exact: true }).waitFor()
  await expectBaseSafe(page, tag, `#/tasks/${T2}`)
  check(`${tag}: deep-link detail title`, (await page.title()) === 'Sing a carol — Christmas Quest')

  // Team route (game menu action) + title + focus; reload restores it.
  // (The shell bar hides on task detail, so go back to the list first.)
  await page.getByRole('button', { name: '← Back to tasks' }).click()
  await page.getByRole('heading', { name: 'Tasks', exact: true }).waitFor()
  const menu = page.getByRole('button', { name: 'Game menu' })
  const myTeam = page.getByRole('button', { name: 'My team', exact: true })
  await menu.press('Enter')
  await myTeam.waitFor()
  check(
    `${tag}: opening the menu focuses My team`,
    await myTeam.evaluate((el) => el === document.activeElement)
  )
  await page.keyboard.press('Tab')
  check(
    `${tag}: Tab reaches Host setup`,
    await page
      .getByRole('button', { name: 'Host setup' })
      .evaluate((el) => el === document.activeElement)
  )
  await page.keyboard.press('Escape')
  await myTeam.waitFor({ state: 'hidden' })
  check(
    `${tag}: Escape returns focus to the hamburger`,
    await menu.evaluate(
      (el) => el === document.activeElement && el.getAttribute('aria-expanded') === 'false'
    )
  )
  await menu.press('Space')
  await myTeam.waitFor()
  await page.keyboard.press('Enter')
  await page.locator('#team-card-heading').waitFor()
  await focusIsHeading(page)
  await expectBaseSafe(page, tag, '#/team')
  check(`${tag}: team title`, (await page.title()) === 'My team — Christmas Quest')
  await expectNoOverflow(page, `${tag} team`)
  await page.reload()
  await page.locator('#team-card-heading').waitFor()
  await expectBaseSafe(page, tag, '#/team')

  const bottomReport = page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('button', { name: 'Report a bug' })
  const menuReport = page.getByRole('banner').getByRole('button', { name: 'Report a bug' })
  const reportDialog = page.getByRole('dialog', { name: 'Report a bug' })
  for (const [opener, restoreTo] of [
    [bottomReport, bottomReport],
    [menuReport, menu],
  ]) {
    if (opener === menuReport) await menu.click()
    await opener.click()
    await reportDialog.getByText('Team', { exact: true }).waitFor()
    await myTeam.waitFor({ state: 'hidden' })
    await page.keyboard.press('Escape')
    await reportDialog.waitFor({ state: 'hidden' })
    check(
      `${tag}: closing report restores its opener`,
      await restoreTo.evaluate((el) => el === document.activeElement)
    )
  }

  // Map route (bottom nav) lazy-loads and restores on reload.
  await menu.click()
  await myTeam.waitFor()
  await page.evaluate(() => {
    location.hash = '#/map'
  })
  await myTeam.waitFor({ state: 'hidden' })
  await page.waitForFunction(
    () =>
      !!document.querySelector('.map-canvas') || document.body.textContent.includes('No check-ins'),
    undefined,
    { timeout: 10_000 }
  )
  await expectBaseSafe(page, tag, '#/map')
  check(`${tag}: map title`, (await page.title()) === 'Map — Christmas Quest')
  await expectNoOverflow(page, `${tag} map`)
  await page.reload()
  await page.waitForFunction(
    () =>
      !!document.querySelector('.map-canvas') || document.body.textContent.includes('No check-ins'),
    undefined,
    { timeout: 10_000 }
  )
  await expectBaseSafe(page, tag, '#/map')
}

async function invalidFlow(page, tag) {
  // Unknown/deleted task id lands on the list with a live notice.
  await page.goto(`${appUrl}#/tasks/${'deadbeef-0000-0000-0000-000000000000'}`)
  await page.getByRole('heading', { name: 'Tasks', exact: true }).waitFor()
  await page.waitForFunction(() => location.hash === '#/tasks', undefined, { timeout: 10_000 })
  await expectBaseSafe(page, tag, '#/tasks')
  const notice = await page
    .locator('[role="status"]', { hasText: 'no longer available' })
    .textContent()
  check(`${tag}: deleted-task notice announced (${notice})`, !!notice)
  check(
    `${tag}: deleted-task title falls back to tasks`,
    (await page.title()) === 'Tasks — Christmas Quest'
  )

  // Invalid hash falls back to the default view without crashing.
  await page.goto(`${appUrl}#/bogus`)
  await page.getByRole('heading', { name: 'Tasks', exact: true }).waitFor()
  await page.waitForFunction(() => location.hash === '#/tasks', undefined, { timeout: 10_000 })
  await expectBaseSafe(page, tag, '#/tasks')
  check(
    `${tag}: invalid-hash title falls back to tasks`,
    (await page.title()) === 'Tasks — Christmas Quest'
  )

  // A malformed task id is "not found" (list + notice), never a connectivity
  // error with an unwinnable Retry (PostgREST 22P02).
  await page.goto(`${appUrl}#/tasks/not-a-uuid`)
  await page.getByRole('heading', { name: 'Tasks', exact: true }).waitFor()
  await page.waitForFunction(() => location.hash === '#/tasks', undefined, { timeout: 10_000 })
  const malformed = await page.locator('[role="status"]', { hasText: 'not found' }).count()
  check(
    `${tag}: malformed task id shows a not-found notice on the list (${malformed})`,
    malformed === 1
  )
  check(
    `${tag}: malformed task id has no connectivity Retry`,
    (await page.getByRole('button', { name: 'Retry', exact: true }).count()) === 0
  )

  // #/draft with no live draft is phase-gated: shell view wins, no crash.
  await page.goto(`${appUrl}#/draft`)
  await page.getByRole('heading', { name: 'Tasks', exact: true }).waitFor()
  check(
    `${tag}: draft hash gated to shell view`,
    (await page.title()) === 'Tasks — Christmas Quest'
  )
}

async function lazyFailureFlow(page, tag, chunk, name, loadingText) {
  blockedChunk = chunk
  await page.goto(`${appUrl}#/${name === 'team' ? 'team' : 'map'}`)
  await page.getByRole('alert').waitFor()
  const text = await page.getByRole('alert').textContent()
  check(
    `${tag}: lazy ${name} failure announced (${text})`,
    text.includes(`Couldn't load the ${name} screen`)
  )
  check(
    `${tag}: lazy ${name} retry action present`,
    (await page.getByRole('button', { name: 'Retry', exact: true }).count()) === 1
  )
  // Retry reloads the page; unblocking the chunk then recovers.
  blockedChunk = null
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await page.waitForTimeout(300)
  check(
    `${tag}: retry stays on the route`,
    (await urlOf(page)).hash === `#/${name === 'team' ? 'team' : 'map'}`
  )
}

const DETAIL = 'Find the Santa'
const OTHER = 'Sing a carol'

// Trigger a history Back without Playwright waiting for a load: a dismissed
// beforeunload (or a guard that forwards again) cancels the navigation, so
// page.goBack() would time out. Callers wait on the resulting UI instead.
async function browserBack(page) {
  await page.evaluate(() => history.back()).catch(() => {})
}

async function expectList(page) {
  await page.getByRole('heading', { name: 'Tasks', exact: true }).waitFor()
}

async function openDetail(page, title) {
  await page.getByRole('button', { name: new RegExp(title) }).click()
  await page.getByRole('heading', { name: title, exact: true }).waitFor()
}

// Put TaskDetail into its busy (uploading) state via a slow prepare_evidence.
async function startPhotoUpload(page) {
  // TaskDetail renders two image inputs: the camera one (with capture) and the
  // gallery one. "Choose a photo" opens the gallery input.
  await page
    .locator('input[type="file"][accept="image/*"]:not([capture])')
    .setInputFiles({ name: 'x.png', mimeType: 'image/png', buffer: PNG })
  await page.getByRole('button', { name: /^Submit/ }).click()
  // The busy stage renders in TaskDetail's status slot: "Preparing submission…
  // while the slow prepare_evidence is in flight, "Uploading photo…" once the
  // transfer starts, and "Preparing submission…" is the one the slow RPC holds.
  await page
    .getByRole('status')
    .filter({ hasText: /Preparing submission|Uploading photo/ })
    .waitFor({ timeout: 5000 })
}

// (H1) In-app close must pop the detail entry: one Back must not reopen it.
async function backAfterCloseFlow(page, tag) {
  await page.goto(`${appUrl}#/feed`)
  await page.getByRole('heading', { name: 'Feed', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  await expectList(page)
  await openDetail(page, DETAIL)
  await page.getByRole('button', { name: '← Back to tasks' }).click()
  await expectList(page)
  await browserBack(page)
  await page.getByRole('heading', { name: 'Feed', exact: true }).waitFor()
  check(
    `${tag}: Back after in-app close does not reopen the closed task`,
    (await page.getByRole('heading', { name: DETAIL, exact: true }).count()) === 0
  )
  check(
    `${tag}: Back after in-app close returns to the previous view`,
    (await urlOf(page)).hash === '#/feed'
  )
}

// (M2) A declined browser Back must not consume the list entry: a second
// Back must prompt again instead of silently leaving the document.
async function declineReentryFlow(page, tag, dialogs) {
  slowRpcMs = 15000
  await page.goto(`${appUrl}#/tasks`)
  await expectList(page)
  await openDetail(page, DETAIL)
  await startPhotoUpload(page)
  page.dialogMode = 'dismiss'
  const n0 = dialogs.length
  await page.getByRole('button', { name: '← Back to tasks' }).click()
  await sleep(300)
  check(
    `${tag}: in-app Back during upload prompts and keeps detail`,
    dialogs.length === n0 + 1 &&
      (await page.getByRole('heading', { name: DETAIL, exact: true }).count()) === 1,
    `dialogs=${dialogs.length - n0}`
  )
  await browserBack(page)
  await sleep(900)
  const s = await urlOf(page)
  check(
    `${tag}: declined browser Back keeps detail and restores the detail URL`,
    s.hash === `#/tasks/${T1}` &&
      (await page.getByRole('heading', { name: DETAIL, exact: true }).count()) === 1,
    `hash=${s.hash} dialogs=${dialogs.length - n0}`
  )
  const beforeSecond = dialogs.length
  await browserBack(page)
  await sleep(900)
  check(
    `${tag}: second Back after a declined prompt prompts again (does not leave unprompted)`,
    dialogs.length > beforeSecond,
    `prompts=${dialogs.length - n0} url=${page.url().slice(0, 50)}`
  )
  slowRpcMs = 0
}

// (M1) Detail -> detail via manual hash edit must run the in-flight guard.
async function detailToDetailFlow(page, tag, dialogs) {
  slowRpcMs = 15000
  await page.goto(`${appUrl}#/tasks`)
  await expectList(page)
  await openDetail(page, DETAIL)
  await startPhotoUpload(page)
  page.dialogMode = 'dismiss'
  const n0 = dialogs.length
  await page.evaluate((h) => {
    location.hash = h
  }, `#/tasks/${T2}`)
  await sleep(600)
  const stillFirst = (await page.getByRole('heading', { name: DETAIL, exact: true }).count()) === 1
  const secondShown = (await page.getByRole('heading', { name: OTHER, exact: true }).count()) === 1
  const hash = (await urlOf(page)).hash
  check(
    `${tag}: detail-to-detail hash change during upload prompts`,
    dialogs.length === n0 + 1,
    `dialogs=${dialogs.length - n0}`
  )
  check(
    `${tag}: declined detail-to-detail keeps the original task and reverts the hash`,
    stillFirst && !secondShown && hash === `#/tasks/${T1}`,
    `hash=${hash}`
  )
  slowRpcMs = 0
}

// (M3) Leaving the document mid-upload asks beforeunload; dismissing the
// generic browser prompt keeps the player in the app.
async function beforeUnloadFlow(page, tag, dialogs) {
  slowRpcMs = 15000
  await page.goto(`${origin}/prev`)
  await page.goto(`${appUrl}#/tasks/${T1}`)
  await page.getByRole('heading', { name: DETAIL, exact: true }).waitFor()
  await startPhotoUpload(page)
  const n0 = dialogs.length
  page.dialogMode = 'dismiss'
  await browserBack(page)
  await sleep(1200)
  check(
    `${tag}: cross-document Back during upload raises a beforeunload prompt`,
    dialogs.length > n0,
    `prompts=${dialogs.length - n0}`
  )
  check(
    `${tag}: dismissed beforeunload keeps the player in the app`,
    page.url().includes('/quest/'),
    `url=${page.url().slice(0, 60)}`
  )
  slowRpcMs = 0
}

// (L1) A confirmed leave clears the in-flight flag on unmount, so a later
// navigation is not met with a stale "still uploading" prompt.
async function staleBusyFlow(page, tag, dialogs) {
  slowRpcMs = 6000
  await page.goto(`${appUrl}#/tasks`)
  await expectList(page)
  await openDetail(page, DETAIL)
  await startPhotoUpload(page)
  page.dialogMode = 'accept'
  await page.getByRole('button', { name: '← Back to tasks' }).click()
  await expectList(page)
  slowRpcMs = 0
  tasksDelayMs = 3000
  await sleep(7000) // the background upload has finished: nothing in flight
  page.dialogMode = 'dismiss'
  const n0 = dialogs.length
  await page.evaluate((h) => {
    location.hash = h
  }, `#/tasks/${T2}`)
  await sleep(400)
  await browserBack(page)
  await sleep(600)
  check(
    `${tag}: no stale upload prompt after a confirmed leave`,
    dialogs.length === n0,
    `prompts=${JSON.stringify(dialogs.slice(n0))}`
  )
  tasksDelayMs = 0
}

let failed = 0
const launchers = [
  ['chromium', chromium, process.env.CHROME_BIN],
  ['firefox', firefox, undefined],
]
for (const [type, impl, executablePath] of launchers) {
  if (browserFilter && type !== browserFilter) continue
  let browser = null
  try {
    browser = await impl.launch(executablePath ? { executablePath } : {})
  } catch (e) {
    console.error(`FAIL ${type} launch: ${e.message.split('\n')[0]}`)
    failed++
    continue
  }
  try {
    const matrix =
      type === 'chromium'
        ? [
            { w: 320, font: 32, theme: 'light' },
            { w: 360, font: 32, theme: 'dark' },
          ]
        : [{ w: 320, font: 32, theme: 'light' }]
    for (const { w, font, theme } of matrix) {
      const tag = `${type} ${w}px ${font}px ${theme}`
      let dbgPage = null
      try {
        const { context, page } = await openFixture(type, browser, w, font, theme)
        dbgPage = page
        await navigationFlow(page, tag)
        await context.close()

        const f2 = await openFixture(type, browser, w, font, theme)
        await invalidFlow(f2.page, tag)
        await f2.context.close()

        const f3 = await openFixture(type, browser, w, font, theme)
        blockedChunk = null
        // Lazy chunk names straight from the built asset filenames.
        const assetFiles = await readdir(join(distDir, 'assets')).catch(() => [])
        const mapFile = assetFiles.find((n) => /^Map.*\.js$/.test(n)) ?? null
        const teamFile = assetFiles.find((n) => /^TeamCard.*\.js$/.test(n)) ?? null
        if (mapFile) await lazyFailureFlow(f3.page, `${tag} map-chunk`, mapFile, 'map')
        else console.log(`  skip ${tag}: no Map chunk in dist assets`)
        if (teamFile) await lazyFailureFlow(f3.page, `${tag} team-chunk`, teamFile, 'team')
        else console.log(`  skip ${tag}: no TeamCard chunk in dist assets`)
        await f3.context.close()

        // P-1509 review probes: history and in-flight guard regressions.
        // Each runs in a fresh context; mock delays reset before every cell.
        slowRpcMs = 0
        tasksDelayMs = 0
        const f4 = await openFixture(type, browser, w, font, theme)
        await backAfterCloseFlow(f4.page, `${tag} back-close`)
        await f4.context.close()

        slowRpcMs = 0
        tasksDelayMs = 0
        const f5 = await openFixture(type, browser, w, font, theme)
        await declineReentryFlow(f5.page, `${tag} decline`, f5.dialogs)
        await f5.context.close()

        slowRpcMs = 0
        tasksDelayMs = 0
        const f6 = await openFixture(type, browser, w, font, theme)
        await detailToDetailFlow(f6.page, `${tag} detail-detail`, f6.dialogs)
        await f6.context.close()

        slowRpcMs = 0
        tasksDelayMs = 0
        const f7 = await openFixture(type, browser, w, font, theme)
        await beforeUnloadFlow(f7.page, `${tag} beforeunload`, f7.dialogs)
        await f7.context.close()

        slowRpcMs = 0
        tasksDelayMs = 0
        const f8 = await openFixture(type, browser, w, font, theme)
        await staleBusyFlow(f8.page, `${tag} stale-busy`, f8.dialogs)
        await f8.context.close()

        console.log(`ok ${tag}`)
      } catch (e) {
        failed++
        console.error(`FAIL ${tag}: ${e.message}`)
        // Best-effort diagnostics for the failing cell.
        try {
          if (dbgPage) {
            console.error('  url:', await urlOf(dbgPage))
            console.error(
              '  body:',
              (await dbgPage.evaluate(() => document.body.textContent || '')).slice(0, 400)
            )
          }
        } catch {}
      }
    }
  } finally {
    await browser.close()
  }
}

if (failed) {
  console.error(`navigation.browser.mjs: ${failed} failure(s)`)
} else {
  console.log('navigation.browser.mjs: all checks passed')
}

// Close the harness server and every keep-alive socket so the process exits
// cleanly instead of hanging on the open listener (exit 124).
server.closeAllConnections?.()
await new Promise((resolve) => server.close(resolve))
process.exit(failed ? 1 : 0)
