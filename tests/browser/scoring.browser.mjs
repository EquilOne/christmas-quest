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
// Run:
//   node tests/browser/scoring.browser.mjs
//   node tests/browser/scoring.browser.mjs --browser chromium|firefox
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, globSync } from 'node:fs'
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

const { chromium, firefox } = await loadPlaywright()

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
const SUBMISSION_ID = '44444444-4444-4444-4444-444444444444'
// The run starts at 75 of the 60/90 window: penalty = 50 × (15/30)² → 13.
const STARTED_MIN_AGO = 75

const TEAM = {
  id: TEAM_ID,
  join_code: 'FIXT',
  color: '#a61b1b',
  name: 'Fixture Team',
  captain_person_id: null,
  created_at: '2026-12-09T00:00:00Z',
}
const PERSON = {
  id: PERSON_ID,
  name: 'Fixture Player',
  name_key: 'fixture player',
  team_id: TEAM_ID,
  small_team: false,
  created_at: '2026-12-09T00:00:00Z',
}

function fixtureTasks() {
  return [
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
      id: TASK_RETURN,
      title: 'Back to base',
      description: 'The finish line.',
      category: 'challenges',
      difficulty: 'easy',
      points: 10,
      lat: null,
      lng: null,
      is_return: true,
      first_team: false,
      created_at: '2026-12-09T00:00:00Z',
    },
  ]
}

let gameState
let capturedOps
function resetFixture({ started = true } = {}) {
  capturedOps = []
  const start = started ? Date.now() - STARTED_MIN_AGO * 60_000 : null
  gameState = {
    id: 1,
    game_start: start === null ? null : new Date(start).toISOString(),
    ended_at: null,
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    max_penalty: 50,
    test_mode: false,
    start_lat: started ? 32.78 : null,
    start_lng: started ? -96.8 : null,
    start_accuracy: started ? 8 : null,
    results_exported_at: null,
  }
}
function fixtureSubmissions() {
  if (!gameState.game_start) return []
  const at = new Date(
    Date.parse(gameState.game_start) + (gameState.test_mode ? 100 : 70) * 60_000
  ).toISOString()
  return [
    {
      id: SUBMISSION_ID,
      task_id: TASK_PHOTO,
      team_id: TEAM_ID,
      person_id: PERSON_ID,
      person_name: PERSON.name,
      lat: 32.78,
      lng: -96.8,
      status: 'approved',
      revision: 0,
      created_at: at,
    },
  ]
}

const eqParam = (url, key) => {
  const v = url.searchParams.get(key)
  return v?.startsWith('eq.') ? v.slice(3) : null
}

// Host-op edge function: records the action, answers with the shapes the app
// consumes, and mutates the fixture clock for scoring-start.
function hostOp(body, fulfill) {
  capturedOps.push({ action: body.action, body })
  switch (body.action) {
    case 'ping':
      return fulfill({ ok: true, action: body.action })
    case 'scoring-start':
      gameState.test_mode = body.testMode ?? gameState.test_mode
      gameState.game_start = new Date(
        Date.now() - (gameState.test_mode ? 120.5 * 60_000 : 0)
      ).toISOString()
      gameState.start_lat = body.startLat
      gameState.start_lng = body.startLng
      gameState.start_accuracy = body.startAccuracy <= 50000 ? body.startAccuracy : null
      return fulfill({ ok: true, action: body.action })
    case 'set-scoring-settings':
      gameState.test_mode = body.testMode
      return fulfill({ ok: true, action: body.action })
    case 'clock-stop':
      gameState.ended_at = new Date().toISOString()
      return fulfill({ ok: true, action: body.action })
    default:
      return fulfill({ ok: true, action: body.action })
  }
}

// --- Harness ---------------------------------------------------------------

async function openFixture(browserType, browser, width, colorScheme, accuracy = 8) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme,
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
      return fulfill(eqParam(u, 'id') ? TEAM : [TEAM])
    }
    if (u.pathname === '/rest/v1/people') {
      const pid = eqParam(u, 'id')
      return fulfill(pid ? (pid === PERSON_ID ? PERSON : null) : [PERSON])
    }
    if (u.pathname === '/rest/v1/tasks') return fulfill(fixtureTasks())
    if (u.pathname === '/rest/v1/submissions') return fulfill(fixtureSubmissions())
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
      if (Array.isArray(m) || m.event) {
        ws.send(JSON.stringify([jref, ref, tpc, 'phx_reply', { status: 'ok', response: {} }]))
      }
    })
  })

  const page = await context.newPage()
  await page.addInitScript(
    ({ person, accuracy, gameStart }) => {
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
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '32px'
      })
      // Mock geolocation for the clock-start scenarios: window.__geoMode is
      // 'ok' (resolve with the fixture position) or 'deny' (permission error).
      window.__geoMode = 'deny'
      const position = {
        coords: { latitude: 32.78, longitude: -96.8, accuracy },
        timestamp: Date.now(),
      }
      const geoMock = {
        getCurrentPosition(ok, err) {
          if (window.__geoMode === 'ok') return ok(position)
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
    { person: PERSON, accuracy, gameStart: gameState.game_start }
  )
  await page.goto(appUrl)
  return { context, page }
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
  resetFixture({ started: true })
  const { context, page } = await openFixture(env.type, env.browser, env.width, env.theme)
  const tag = `${env.type}/${env.width}/${env.theme}`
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
      (await page.getByText('Return to start').count()) === 1
    )
    check(`${tag}: task list does not overflow horizontally`, await noHorizontalOverflow(page))

    // The scoreboard shows the live accruing penalty (champion line + total).
    await page.getByRole('button', { name: 'Scores', exact: true }).click()
    await page
      .getByText(/late return/)
      .first()
      .waitFor()
    const penaltyText = await page
      .getByText(/late return/)
      .first()
      .textContent()
    check(
      `${tag}: scoreboard shows the accruing penalty`,
      /^−\d+ late return$/.test((penaltyText ?? '').trim()),
      `got "${penaltyText}"`
    )
    await page.getByRole('button', { name: /Fixture Team/ }).click()
    await page.getByText('Late return penalty').waitFor()
    check(
      `${tag}: breakdown explains the penalty`,
      (await page.getByText('Stops when return is approved.', { exact: true }).count()) === 1
    )
    check(`${tag}: scoreboard does not overflow horizontally`, await noHorizontalOverflow(page))

    // The return task explains the 150 m / team-selfie rule.
    await page.getByRole('button', { name: 'Tasks' }).click()
    await page.getByText('Back to base').first().click()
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
  } finally {
    await context.close()
  }
}

async function scenarioResetControl(env) {
  resetFixture({ started: true })
  gameState.ended_at = new Date().toISOString()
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
    check(
      `${tag}: the dialog offers export before any reset attempt`,
      await dialog.getByRole('button', { name: 'Export results', exact: true }).isVisible()
    )
    check(
      `${tag}: the dialog names the export first`,
      await dialog.getByText('Export the results before resetting an ended game').isVisible()
    )
    check(
      `${tag}: the dialog explains the full reset from the saved config`,
      await dialog
        .getByText('rebuilt from the saved config — team names, mascots, and colors go back')
        .isVisible()
    )
    check(
      `${tag}: there is no wipe checkbox any more`,
      (await dialog.locator('input[type="checkbox"]').count()) === 0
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

async function scenarioClockStart(env, accuracy) {
  resetFixture({ started: false })
  const { context, page } = await openFixture(env.type, env.browser, env.width, env.theme, accuracy)
  const tag = `${env.type}/${env.width}/${env.theme}`
  page.on('dialog', (d) => void d.accept())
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

    // Failure path: location denied must block the start with an actionable
    // message and never call scoring-start.
    await page.getByRole('button', { name: /Start game/ }).click()
    await page.getByText(/allow location/i).waitFor()
    check(
      `${tag}: denied location blocks the start`,
      capturedOps.every((o) => o.action !== 'scoring-start')
    )
    check(
      `${tag}: the failure names the fix`,
      (await page.getByText(/tap Start again/i).count()) >= 1
    )

    await page.evaluate(() => {
      window.__geoMode = 'ok'
    })
    const startBtn = page.locator('button', { hasText: 'Start game' })
    await startBtn.first().click()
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
    await checkbox.check()
    await page.getByRole('button', { name: 'Save settings' }).click()
    await page.getByText(/Scoring settings updated/).waitFor()
    check(
      `${tag}: saving sends test mode`,
      capturedOps.find((op) => op.action === 'set-scoring-settings')?.body.testMode === true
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
    await page.getByRole('button', { name: 'Take / pick a photo' }).waitFor()
    check(
      `${tag}: test mode keeps submissions open past hard`,
      (await page.getByText(/decaying|Time's up/).count()) === 0
    )
    await page.getByRole('button', { name: /Back to tasks/ }).click()
    await openClock()
    await page.getByRole('button', { name: /End game/ }).click()
    await page.getByText('Ended.', { exact: true }).waitFor()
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
  for (const width of [320, 360]) {
    envs.push({ type: engine, width, theme: width === 320 ? 'light' : 'dark' })
  }
}

for (const env of envs) {
  env.browser = await browsers[env.type].launch({
    executablePath:
      process.env.CHROME_BIN ?? (env.type === 'chromium' ? '/usr/bin/chromium' : undefined),
  })
  try {
    await scenarioBadgesAndPenalty(env)
    await scenarioClockStart(env, 120000)
    await scenarioClockStart(env, 151)
    await scenarioClockStart(env, null)
    await scenarioResetControl(env)
    await scenarioTestMode({ ...env, width: env.width === 360 ? 393 : env.width })
  } finally {
    await env.browser.close()
  }
}

server.close()
if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nscoring browser suite: passed')
