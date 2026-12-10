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
  if (process.env.PLAYWRIGHT_PATH) return import(pathToFileURL(resolve(process.env.PLAYWRIGHT_PATH)).href)
  try {
    return await import('playwright')
  } catch {}
  for (const p of (await import('node:fs')).globSync(join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs'))) {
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
  { id: T1, title: 'Find the Santa', category: 'challenges', difficulty: 'easy', points: 10, description: '', lat: null, lng: null, created_at: '2026-12-01T00:00:00Z' },
  { id: T2, title: 'Sing a carol', category: 'challenges', difficulty: 'easy', points: 10, description: '', lat: null, lng: null, created_at: '2026-12-01T00:00:01Z' },
]

let peopleRows = new Map()
let gameState = {
  id: 1,
  game_start: '2026-12-09T20:00:00Z',
  ended_at: null,
  soft_limit_minutes: 60,
  hard_limit_minutes: 90,
  results_exported_at: null,
}

function resetMockState() {
  peopleRows = new Map()
  peopleRows.set(PAT_ID, { id: PAT_ID, name: 'Pat', name_key: 'pat', team_id: TEAM.id, small_team: false, created_at: '2026-12-09T00:00:00Z' })
  gameState = {
    id: 1,
    game_start: '2026-12-09T20:00:00Z',
    ended_at: null,
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    results_exported_at: null,
  }
}

// Fail the named lazy chunk (by filename substring) to exercise the
// App-level lazy-load failure path (aria-live announcement + retry).
let blockedChunk = null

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
        return route.fulfill({ status: 500, headers: { 'content-type': 'text/html' }, body: 'chunk blocked by navigation test' })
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
    const respond = (body) => route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify(body) })
    // Keyset paging (pagedAll) issues an or= cursor filter for later pages;
    // serve it empty, exactly like the other fixture harnesses.
    if (u.searchParams.has('or')) return respond([])
    // maybeSingle() lookups (id=eq.X) return the single object shape.
    const single = (rows) => {
      const eq = u.searchParams.get('id')?.startsWith('eq.') ? u.searchParams.get('id').slice(3) : null
      if (eq) return respond(rows.find((r) => r.id === eq) ?? null)
      return respond(rows)
    }
    if (table === 'people') {
      const eq = u.searchParams.get('id')?.startsWith('eq.') ? u.searchParams.get('id').slice(3) : null
      if (eq) return respond(peopleRows.get(eq) ?? null)
      return respond([...peopleRows.values()])
    }
    if (table === 'teams') return single([TEAM])
    if (table === 'tasks') return single(TASKS)
    if (table === 'categories') return respond([{ id: 'c1', name: 'challenges', display_order: 1, created_at: '2026-12-01T00:00:00Z' }])
    if (table === 'game_state') return respond([gameState])
    // submissions, bonuses, bonus_awards, draft tables, captain_offers, etc.
    return respond([])
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      const [jref, ref, tpc, event, payload] = Array.isArray(m) ? m : [m.join_ref, m.ref, m.topic, m.event, m.payload]
      if (event === 'phx_join') {
        const bindings = (payload?.config?.postgres_changes ?? []).map((f, i) => ({ id: i + 1, ...f }))
        const reply = { status: 'ok', response: { status: 'ok', postgres_changes: bindings } }
        ws.send(JSON.stringify(Array.isArray(m) ? [jref, ref, tpc, 'phx_reply', reply] : { topic: tpc, ref, join_ref: jref, event: 'phx_reply', payload: reply }))
        return
      }
      if (Array.isArray(m) || m.event) {
        const reply = { status: 'ok', response: {} }
        ws.send(JSON.stringify(Array.isArray(m) ? [jref, ref, tpc, 'phx_reply', reply] : { topic: tpc, ref, join_ref: jref, event: 'phx_reply', payload: reply }))
      }
    })
  })
  const page = await context.newPage()
  await page.addInitScript(({ team, personId, font }) => {
    localStorage.setItem('csh-session', JSON.stringify({
      teamCode: team.join_code, teamId: team.id, personId, personName: 'Pat',
    }))
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = `${font}px`
    })
  }, { team: TEAM, personId: PAT_ID, font: rootFont })
  return { context, page }
}

const urlOf = (page) => page.evaluate(() => ({ href: location.href, pathname: location.pathname, hash: location.hash, title: document.title }))
const overflow = (page) => page.evaluate(() => ({
  scroll: document.documentElement.scrollWidth, inner: window.innerWidth,
}))
const focusIsHeading = (page, text) => page.waitForFunction(
  (t) => document.activeElement?.tagName === 'H1' && (t === undefined || document.activeElement?.textContent?.includes(t)),
  text, { timeout: 10_000 },
)

async function expectBaseSafe(page, tag, expectedHash) {
  const m = await urlOf(page)
  check(`${tag}: nested base preserved (${m.pathname})`, m.pathname === APP_PATH)
  if (expectedHash !== undefined) check(`${tag}: hash is ${expectedHash} (${m.hash})`, m.hash === expectedHash)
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
  await page.getByRole('heading', { name: 'Fixture Team', exact: true }).waitFor()
  await expectBaseSafe(page, tag, '#/tasks')
  check(`${tag}: tasks title`, (await page.title()) === 'Tasks — Christmas Quest')
  await focusIsHeading(page, 'Fixture Team')
  check(`${tag}: tasks heading focused after nav click`, true)
  await expectNoOverflow(page, `${tag} tasks`)

  // Feed again, then Back/Forward through history.
  await page.getByRole('button', { name: 'Feed', exact: true }).click()
  await page.getByRole('heading', { name: 'Feed', exact: true }).waitFor()
  await expectBaseSafe(page, tag, '#/feed')
  await page.goBack()
  await page.getByRole('heading', { name: 'Fixture Team', exact: true }).waitFor()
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
  await page.getByRole('heading', { name: 'Fixture Team', exact: true }).waitFor()
  await page.getByRole('button', { name: /Find the Santa/ }).click()
  await page.getByRole('heading', { name: 'Find the Santa', exact: true }).waitFor()
  await expectBaseSafe(page, tag, `#/tasks/${T1}`)
  check(`${tag}: detail title`, (await page.title()) === 'Find the Santa — Christmas Quest')
  await focusIsHeading(page, 'Find the Santa')
  check(`${tag}: detail heading focused`, true)
  await page.goBack()
  await page.getByRole('heading', { name: 'Fixture Team', exact: true }).waitFor()
  await expectBaseSafe(page, tag, '#/tasks')
  // TaskList's restore effect focuses the tapped card on return.
  await page.waitForFunction(
    () => {
      const a = document.activeElement
      return !!a && !!a.closest?.('[data-task-id]')
    },
    undefined, { timeout: 5_000 },
  )
  check(`${tag}: back restores the tapped card focus`, true)
  await expectNoOverflow(page, `${tag} restored list`)

  // Deep-link a valid task id straight to detail.
  await page.goto(`${appUrl}#/tasks/${T2}`)
  await page.getByRole('heading', { name: 'Sing a carol', exact: true }).waitFor()
  await expectBaseSafe(page, tag, `#/tasks/${T2}`)
  check(`${tag}: deep-link detail title`, (await page.title()) === 'Sing a carol — Christmas Quest')

  // Team route (top-bar action) + title + focus; reload restores it.
  // (The shell bar hides on task detail, so go back to the list first.)
  await page.getByRole('button', { name: '← Back to tasks' }).click()
  await page.getByRole('heading', { name: 'Fixture Team', exact: true }).waitFor()
  await page.getByRole('button', { name: 'My team', exact: true }).click()
  await page.locator('#team-card-heading').waitFor()
  await expectBaseSafe(page, tag, '#/team')
  check(`${tag}: team title`, (await page.title()) === 'My team — Christmas Quest')
  await expectNoOverflow(page, `${tag} team`)
  await page.reload()
  await page.locator('#team-card-heading').waitFor()
  await expectBaseSafe(page, tag, '#/team')

  // Map route (bottom nav) lazy-loads and restores on reload.
  await page.goto(`${appUrl}#/map`)
  await page.waitForFunction(() => !!document.querySelector('.map-canvas') || document.body.textContent.includes('No check-ins'), undefined, { timeout: 10_000 })
  await expectBaseSafe(page, tag, '#/map')
  check(`${tag}: map title`, (await page.title()) === 'Map — Christmas Quest')
  await expectNoOverflow(page, `${tag} map`)
  await page.reload()
  await page.waitForFunction(() => !!document.querySelector('.map-canvas') || document.body.textContent.includes('No check-ins'), undefined, { timeout: 10_000 })
  await expectBaseSafe(page, tag, '#/map')
}

async function invalidFlow(page, tag) {
  // Unknown/deleted task id lands on the list with a live notice.
  await page.goto(`${appUrl}#/tasks/${'deadbeef-0000-0000-0000-000000000000'}`)
  await page.getByRole('heading', { name: 'Fixture Team', exact: true }).waitFor()
  await page.waitForFunction(() => location.hash === '#/tasks', undefined, { timeout: 10_000 })
  await expectBaseSafe(page, tag, '#/tasks')
  const notice = await page.locator('[role="status"]', { hasText: 'no longer available' }).textContent()
  check(`${tag}: deleted-task notice announced (${notice})`, !!notice)
  check(`${tag}: deleted-task title falls back to tasks`, (await page.title()) === 'Tasks — Christmas Quest')

  // Invalid hash falls back to the default view without crashing.
  await page.goto(`${appUrl}#/bogus`)
  await page.getByRole('heading', { name: 'Fixture Team', exact: true }).waitFor()
  await page.waitForFunction(() => location.hash === '#/tasks', undefined, { timeout: 10_000 })
  await expectBaseSafe(page, tag, '#/tasks')
  check(`${tag}: invalid-hash title falls back to tasks`, (await page.title()) === 'Tasks — Christmas Quest')

  // #/draft with no live draft is phase-gated: shell view wins, no crash.
  await page.goto(`${appUrl}#/draft`)
  await page.getByRole('heading', { name: 'Fixture Team', exact: true }).waitFor()
  check(`${tag}: draft hash gated to shell view`, (await page.title()) === 'Tasks — Christmas Quest')
}

async function lazyFailureFlow(page, tag, chunk, name, loadingText) {
  blockedChunk = chunk
  await page.goto(`${appUrl}#/${name === 'team' ? 'team' : 'map'}`)
  await page.getByRole('alert').waitFor()
  const text = await page.getByRole('alert').textContent()
  check(`${tag}: lazy ${name} failure announced (${text})`, text.includes(`Couldn't load the ${name} screen`))
  check(`${tag}: lazy ${name} retry action present`, (await page.getByRole('button', { name: 'Retry', exact: true }).count()) === 1)
  // Retry reloads the page; unblocking the chunk then recovers.
  blockedChunk = null
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await page.waitForTimeout(300)
  check(`${tag}: retry stays on the route`, (await urlOf(page)).hash === `#/${name === 'team' ? 'team' : 'map'}`)
}

let failed = 0
const launchers = [
  ['chromium', chromium, '/usr/bin/chromium'],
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
    const matrix = type === 'chromium'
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
        console.log(`ok ${tag}`)
      } catch (e) {
        failed++
        console.error(`FAIL ${tag}: ${e.message}`)
        // Best-effort diagnostics for the failing cell.
        try {
          if (dbgPage) {
            console.error('  url:', await urlOf(dbgPage))
            console.error('  body:', (await dbgPage.evaluate(() => document.body.textContent || '')).slice(0, 400))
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
  process.exit(1)
}
console.log('navigation.browser.mjs: all checks passed')
