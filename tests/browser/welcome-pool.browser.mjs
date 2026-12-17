// Browser regression for the P-1518 welcome + player pool lane, following the
// shell harness patterns (tests/browser/restyle.browser.mjs, read-only):
// fixture build + mocked Supabase REST/functions/realtime. Checks what the
// static suite cannot:
//   - the share URL under a NESTED deployment base (the fixture is served at
//     /quest/ with Vite's relative './' base): the QR and the displayed link
//     must both be the nested app URL, and the rendered QR must be exactly
//     uqr's encoding of that string with a 4-module quiet zone;
//   - 200% text layout on tiny viewports with zero horizontal overflow, 44px
//     touch targets, the visible name label + autocomplete + aria-describedby,
//     the persistent aria-live validation region, and the QR rendered;
//   - the join flow: fresh join → pool card, duplicate name → 200/created=false
//     convergence prompt ("That's me — sign in"), 429 → retry hint, required
//     empty-name submit, IME composition guard, clipboard success and failure
//     feedback, focus moved to each view's heading on join/leave;
//   - the people-sync state machine: a LIVE postgres_changes UPDATE seats the
//     player without a reload; a DELAYED snapshot racing a seat event must
//     NOT unseat them (per-field version guard); a failed-then-retried
//     snapshot must never overwrite a newer event with older data; a snapshot
//     that keeps failing surfaces a retryable error state; a roster DELETE
//     signs the player out locally with a notice; switching players while a
//     snapshot is in flight cannot leak the previous session (the Pat/Chase
//     case — epoch guard); a stored session survives reload and resyncs;
//   - the host path: unlocking the host panel, then drafting that same person
//     mid-unlock keeps the host code (no re-lock) and a subsequent host action
//     (clock start) still works;
//   - welcome fit (owner, 390×844 / 430×932 / 1280×800, light and dark): the
//     page never scrolls vertically and never overflows horizontally, the
//     card is not smaller than its floors (QR ≥ 140px square, logo ≥ 56px,
//     input/Join ≥ 44px), and "Host setup" + "Report a bug" share ONE row
//     (same top within 2px, both hit-testable, both open their surface).
//     360×640 may scroll a little, but the Join button and both footer links
//     stay reachable with no horizontal overflow.
//
// Screenshots of the welcome page are written only when
// WELCOME_FIT_SCREENSHOT_DIR is set (same convention as
// HEADERS_PILL_SCREENSHOT_DIR in restyle.browser.mjs).
//
// Fixture build (env intercepted by the harness; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/welcome-pool.browser.mjs
//   node tests/browser/welcome-pool.browser.mjs --browser chromium|firefox
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import os from 'node:os'
import { renderSVG } from 'uqr'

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
const FIT_SHOT_DIR = process.env.WELCOME_FIT_SCREENSHOT_DIR ?? null
if (FIT_SHOT_DIR) await mkdir(FIT_SHOT_DIR, { recursive: true })

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_PATH) {
    return import(pathToFileURL(resolve(process.env.PLAYWRIGHT_PATH)).href)
  }
  try {
    return await import('playwright')
  } catch {}
  const candidates = (await import('node:fs')).globSync
    ? (await import('node:fs')).globSync(
        join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs')
      )
    : []
  for (const p of candidates) {
    try {
      return await import(pathToFileURL(p).href)
    } catch {}
  }
  throw new Error('playwright module not found — see the loader in restyle.browser.mjs')
}

const { chromium, firefox } = await loadPlaywright()

// The app is served under a nested path so the relative './' base must
// resolve against the document URL, not the origin.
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
const CHASE_ID = '99999999-4321-4321-4321-432143214321'
const PAT_ID = '99999999-4321-4321-4321-432143214322'
const HOST_CODE = 'fixture-host-code-123'

// Mutable script state: the people rows the REST mock serves (per id), how
// the host-op join-person action answers, a response delay / failure counter
// for the people endpoint (the delayed-snapshot races), and the game_state
// row the clock actions write.
let peopleRows = new Map()
let joinMode = 'ok' // ok | dup | ratelimited | conflict
let dupAs = null // { id, name } — who a duplicate converges onto
let peopleDelayMs = 0
let peopleFailures = 0
// When set, every people GET returns this frozen payload — the mock shape of
// replication lag (a snapshot captured before a newer event).
let peopleFreeze = null
let gameState = {
  id: 1,
  game_start: null,
  ended_at: null,
  soft_limit_minutes: 60,
  hard_limit_minutes: 90,
  results_exported_at: null,
}

function makePerson(id, name) {
  return {
    id,
    name,
    name_key: name.toLowerCase(),
    team_id: null,
    small_team: false,
    created_at: '2026-12-09T00:00:00Z',
  }
}

function resetMockState() {
  peopleRows = new Map()
  joinMode = 'ok'
  dupAs = null
  peopleDelayMs = 0
  peopleFailures = 0
  peopleFreeze = null
  gameState = {
    id: 1,
    game_start: null,
    ended_at: null,
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    results_exported_at: null,
  }
}

function openFixture(browserType, browser, width, rootFont, colorScheme, clipboard, height = 900) {
  return openInner(browserType, browser, width, rootFont, colorScheme, clipboard, height)
}

// getDeliver() pushes a realtime postgres_changes event through the mocked
// websocket the way the server would (columns-typed record + old_record),
// addressed to this person's pool channel — not whichever host-panel channel
// joined last.
async function openInner(
  browserType,
  browser,
  width,
  rootFont,
  colorScheme,
  clipboard,
  height = 900
) {
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme,
  })
  if (clipboard === 'grant') {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  }
  context.setDefaultTimeout(10_000)
  let deliver = null
  await context.route('**/*', async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    if (u.origin === origin) return route.continue()
    if (u.origin !== SUPABASE_ORIGIN) return route.abort()
    const h = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    if (u.pathname === '/functions/v1/host-op') {
      const body = req.postDataJSON() ?? {}
      if (body.action === 'join-person') {
        if (joinMode === 'ratelimited') {
          return route.fulfill({
            status: 429,
            headers: h,
            contentType: 'application/json',
            body: JSON.stringify({ ok: false, error: 'Too many joins — try again in a minute' }),
          })
        }
        if (joinMode === 'conflict') {
          // Defensive 409: the UI must offer the same recovery affordance as
          // a converged duplicate.
          return route.fulfill({
            status: 409,
            headers: h,
            contentType: 'application/json',
            body: JSON.stringify({ ok: false, error: 'That name is already taken' }),
          })
        }
        const who =
          joinMode === 'dup'
            ? (dupAs ?? { id: CHASE_ID, name: 'Chase K.' })
            : { id: CHASE_ID, name: 'Chase K.' }
        // join_person converges: created reflects whether the identity row
        // pre-existed, not the request mode.
        const created = !peopleRows.has(who.id)
        peopleRows.set(who.id, peopleRows.get(who.id) ?? makePerson(who.id, who.name))
        const row = peopleRows.get(who.id)
        return route.fulfill({
          status: 200,
          headers: h,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            action: 'join-person',
            personId: row.id,
            name: row.name,
            teamId: row.team_id,
            created,
          }),
        })
      }
      if (body.action === 'ping') {
        return route.fulfill({
          status: 200,
          headers: h,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, action: 'ping' }),
        })
      }
      if (body.action === 'scoring-start') {
        gameState = {
          ...gameState,
          game_start: new Date().toISOString(),
          ended_at: null,
          start_lat: body.startLat,
          start_lng: body.startLng,
        }
        return route.fulfill({
          status: 200,
          headers: h,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            action: 'scoring-start',
            game_start: gameState.game_start,
            restarted: body.force === true,
            soft_limit_minutes: gameState.soft_limit_minutes,
            hard_limit_minutes: gameState.hard_limit_minutes,
            max_penalty: gameState.max_penalty,
            start_lat: body.startLat,
            start_lng: body.startLng,
          }),
        })
      }
      if (body.action === 'clock-stop') {
        gameState = { ...gameState, ended_at: new Date().toISOString() }
        return route.fulfill({
          status: 200,
          headers: h,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, action: 'clock-stop', ended_at: gameState.ended_at }),
        })
      }
      return route.fulfill({
        status: 200,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: `Unknown action: ${body.action}` }),
      })
    }
    if (u.pathname === '/rest/v1/people') {
      // Capture the row at REQUEST time — a delayed response must reflect the
      // read instant, exactly like a real snapshot. peopleFreeze overrides it
      // with a pre-captured (stale) payload for the replication-lag race.
      const pid = u.searchParams.get('id')?.startsWith('eq.')
        ? u.searchParams.get('id').slice(3)
        : null
      const row = peopleFreeze ?? (pid ? (peopleRows.get(pid) ?? null) : null)
      const respond = () => {
        if (peopleFailures > 0) {
          peopleFailures--
          return route.fulfill({
            status: 500,
            headers: h,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'mock people endpoint down', code: 'P0001' }),
          })
        }
        return route.fulfill({
          status: 200,
          headers: h,
          contentType: 'application/json',
          body: JSON.stringify(row),
        })
      }
      if (peopleDelayMs > 0) {
        await new Promise((r) => setTimeout(r, peopleDelayMs))
      }
      return respond()
    }
    if (u.pathname === '/rest/v1/teams') {
      // maybeSingle() errors on multi-row arrays — object-ify id lookups.
      const team = u.searchParams.get('id')?.startsWith('eq.')
        ? TEAM
        : u.searchParams.has('or')
          ? []
          : [TEAM]
      return route.fulfill({
        status: 200,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify(team),
      })
    }
    if (u.pathname === '/rest/v1/game_state') {
      if (req.method() === 'PATCH') {
        gameState = { ...gameState, ...((await req.postDataJSON()) ?? {}) }
        return route.fulfill({
          status: 200,
          headers: h,
          contentType: 'application/json',
          body: JSON.stringify([gameState]),
        })
      }
      return route.fulfill({
        status: 200,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify([gameState]),
      })
    }
    return route.fulfill({
      status: 200,
      headers: h,
      contentType: 'application/json',
      body: JSON.stringify([]),
    })
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    // topic → { joinRef }; deliver targets the pool channel explicitly (the
    // host panel joins other channels that would otherwise capture it).
    const joined = new Map()
    let nextRef = 1
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      const [jref, ref, tpc, event, payload] = Array.isArray(m)
        ? m
        : [m.join_ref, m.ref, m.topic, m.event, m.payload]
      if (event === 'phx_join') {
        joined.set(tpc, jref)
        // The server ack must echo the client's postgres_changes bindings
        // (with ids) or the client errors the channel on a mismatch.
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
    deliver = (personId, type, record) => {
      const topic = `realtime:pool:${personId}`
      const joinRef = joined.get(topic)
      if (!joinRef) throw new Error('pool realtime channel not joined')
      const columns = [
        { name: 'id', type: 'uuid' },
        { name: 'name', type: 'text' },
        { name: 'team_id', type: 'uuid' },
      ]
      const data =
        type === 'DELETE'
          ? {
              type,
              schema: 'public',
              table: 'people',
              commit_timestamp: new Date().toISOString(),
              columns,
              old_record: record,
              errors: null,
            }
          : {
              type,
              schema: 'public',
              table: 'people',
              commit_timestamp: new Date().toISOString(),
              columns,
              record,
              old_record: { id: record.id },
              errors: null,
            }
      const message = [
        joinRef,
        String(nextRef++),
        topic,
        'postgres_changes',
        { ids: [1], data, errors: null },
      ]
      ws.send(JSON.stringify(message))
    }
  })
  const page = await context.newPage()
  await page.addInitScript(
    ({ font }) => {
      // Clear the session only on the FIRST navigation of this context —
      // addInitScript re-runs on every reload, and the lane's reload scenarios
      // exist precisely to prove the stored session survives.
      if (!sessionStorage.getItem('csh-welcome-boot')) {
        sessionStorage.setItem('csh-welcome-boot', '1')
        localStorage.removeItem('csh-session')
      }
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${font}px`
      })
      // The host start captures this phone's position (P-1527). Headless has no
      // real geolocation, so answer with a fixed fix.
      const position = {
        coords: { latitude: 32.78, longitude: -96.8, accuracy: 8 },
        timestamp: Date.now(),
      }
      Object.defineProperty(Navigator.prototype, 'geolocation', {
        configurable: true,
        get: () => ({
          getCurrentPosition: (ok) => ok(position),
          watchPosition: () => 1,
          clearWatch: () => {},
        }),
      })
    },
    { font: rootFont }
  )
  await page.goto(appUrl)
  return { context, page, getDeliver: () => deliver }
}

const targetOk = (page, sel) =>
  page.$eval(sel, (el) => {
    const r = el.getBoundingClientRect()
    return r.height >= 44 && r.width >= 44
  })

async function welcomeChecks(page, tag, rootFont) {
  await page.locator('#person-name').waitFor()
  const m = await page.evaluate(() => ({
    root: parseFloat(getComputedStyle(document.documentElement).fontSize),
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
    h1: document.querySelector('main h1')?.textContent ?? '',
    logo: !!document.querySelector('main img.logo'),
    qrSvg: (() => {
      const r = document.querySelector('.qr svg')?.getBoundingClientRect()
      return r ? { width: r.width, height: r.height } : null
    })(),
    link: document.querySelector('code.link')?.textContent ?? '',
    placeholder: document.querySelector('#person-name')?.getAttribute('placeholder'),
    autocomplete: document.querySelector('#person-name')?.getAttribute('autocomplete'),
    required: document.querySelector('#person-name')?.getAttribute('required'),
    describedBy: document.querySelector('#person-name')?.getAttribute('aria-describedby') ?? '',
    label: document.querySelector('label[for="person-name"]')?.offsetParent !== null,
  }))
  check(`${tag}: root font is ${rootFont}px (${m.root})`, Math.abs(m.root - rootFont) < 0.5)
  check(`${tag}: no horizontal overflow (${m.scroll} > ${m.inner})`, m.scroll <= m.inner)
  check(`${tag}: h1 is the game title (${m.h1})`, m.h1.trim() === 'Christmas Quest')
  check(`${tag}: logo visible`, m.logo)
  const qrBox = m.qrSvg
  check(
    `${tag}: QR rendered (${qrBox?.width}×${qrBox?.height})`,
    qrBox && qrBox.width > 80 && qrBox.height > 80
  )
  // The rendered QR must be exactly uqr's encoding of the DISPLAYED URL.
  const expected = renderSVG(appUrl, { ecc: 'M', border: 4 })
  const dom = await page.evaluate(() => ({
    d: document.querySelector('.qr svg path')?.getAttribute('d') ?? '',
    viewBox: document.querySelector('.qr svg')?.getAttribute('viewBox') ?? '',
  }))
  const exD = /d="([^"]+)"/.exec(expected)?.[1]
  const exViewBox = /viewBox="([^"]+)"/.exec(expected)?.[1]
  check(
    `${tag}: QR encodes the displayed URL (uqr equality)`,
    dom.d === exD && dom.viewBox === exViewBox
  )
  // uqr scales modules to 10 units: border 4 → the first module sits at 40.
  check(
    `${tag}: QR quiet zone is 4 modules`,
    dom.d.startsWith('M40,40h') && exD.startsWith('M40,40h')
  )
  check(`${tag}: share URL is the nested app URL (${m.link})`, m.link === appUrl)
  check(`${tag}: festive example placeholder (${m.placeholder})`, m.placeholder === 'e.g. Holly N.')
  check(`${tag}: input autocomplete=name (${m.autocomplete})`, m.autocomplete === 'name')
  check(`${tag}: input required + aria-required`, m.required !== null)
  check(
    `${tag}: input described by hint + live rule (${m.describedBy})`,
    m.describedBy.includes('name-hint') && m.describedBy.includes('name-rule')
  )
  check(`${tag}: label visible (not sr-only)`, m.label)
  check(`${tag}: accessible name from label`, (await page.getByLabel('Your name').count()) === 1)
  for (const [sel, name] of [
    ['#person-name', 'name input'],
    ['.share button', 'copy button'],
    ['main form button[type="submit"]', 'join button'],
  ]) {
    check(`${tag}: 44px target — ${name}`, await targetOk(page, sel))
  }
  // The persistent live region exists before it has text to announce.
  check(
    `${tag}: live rule region mounted`,
    (await page.locator('#name-rule').count()) === 1 &&
      (await page.getAttribute('#name-rule', 'aria-live')) === 'polite'
  )
  // #11: the heading takes programmatic focus (so the view is announced) but
  // carries no focus ring — it is not an interactive control.
  const headingFocus = await page.evaluate(() => {
    const h1 = document.querySelector('main h1')
    const s = getComputedStyle(h1)
    return {
      active: document.activeElement === h1,
      style: s.outlineStyle,
      width: parseFloat(s.outlineWidth),
    }
  })
  check(`${tag}: welcome heading holds programmatic focus`, headingFocus.active)
  check(
    `${tag}: welcome heading has no focus ring (${headingFocus.style} ${headingFocus.width}px)`,
    headingFocus.style === 'none' || headingFocus.width === 0
  )
  // #12/#13: copy sits under the address, and both footer actions stay inside
  // the card's column instead of spanning the wider shell.
  const share = await page.evaluate(() => {
    const link = document.querySelector('code.link')?.getBoundingClientRect()
    const copy = document.querySelector('.share button')?.getBoundingClientRect()
    const card = document.querySelector('main form.card')?.getBoundingClientRect()
    const host = [...document.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Host setup'
    )
    const report = [...document.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Report a bug'
    )
    const hostBox = host?.getBoundingClientRect()
    const reportBox = report?.getBoundingClientRect()
    const inside = (box) =>
      card && box ? box.left >= card.left - 1 && box.right <= card.right + 1 : false
    return {
      copyBelow: link && copy ? copy.top >= link.bottom - 1 : false,
      copyInsideCard:
        link && copy ? copy.left >= link.left - 1 && copy.right <= link.right + 1 : false,
      hostInsideCard: inside(hostBox),
      reportInsideCard: inside(reportBox),
      hostWidth: hostBox?.width ?? null,
      reportWidth: reportBox?.width ?? null,
      cardWidth: card?.width ?? null,
      gap: card && hostBox ? Math.min(hostBox.top, reportBox?.top ?? Infinity) - card.bottom : null,
      hostStyle: host
        ? {
            underline: getComputedStyle(host).textDecorationLine,
            minHeight: getComputedStyle(host).minHeight,
          }
        : null,
      explanation: document.body.textContent.includes('type this address into their browser'),
    }
  })
  check(`${tag}: copy button sits under the share link`, share.copyBelow)
  check(`${tag}: copy button within the share column`, share.copyInsideCard)
  check(`${tag}: host action stays inside the card column`, share.hostInsideCard)
  check(`${tag}: report action stays inside the card column`, share.reportInsideCard)
  check(
    `${tag}: host action is content-width, not full-width (${share.hostWidth} of ${share.cardWidth})`,
    share.hostWidth !== null && share.hostWidth < 160 && share.hostWidth < share.cardWidth * 0.75
  )
  check(
    `${tag}: report action is content-width, not full-width (${share.reportWidth} of ${share.cardWidth})`,
    share.reportWidth !== null && share.reportWidth < share.cardWidth * 0.75
  )
  console.log(
    `  ${tag}: footer actions ${Math.round(share.hostWidth)}+${Math.round(share.reportWidth)}px in a ${Math.round(share.cardWidth)}px card column`
  )
  check(
    `${tag}: host action reads as a quiet link (${share.hostStyle?.underline}, ${share.hostStyle?.minHeight})`,
    share.hostStyle?.underline === 'underline' && share.hostStyle.minHeight === '48px'
  )
  check(`${tag}: host action clears the card (gap ${share.gap}px)`, share.gap >= 8)
  check(`${tag}: share explanation text removed`, !share.explanation)

  // Validation announces politely and disables Join.
  await page.fill('#person-name', 'Bob\u200b')
  check(
    `${tag}: invalid shape announces via the live region`,
    (await page.locator('#name-rule').textContent()).includes('1–40')
  )
  check(
    `${tag}: invalid shape disables Join`,
    await page.locator('main form button[type="submit"]').isDisabled()
  )
  await page.fill('#person-name', '')

  // Empty name: submit is prevented (native required), nothing joins.
  await page.click('main form button[type="submit"]')
  await page.waitForTimeout(300)
  check(
    `${tag}: empty name does not join`,
    (await page.evaluate(() => localStorage.getItem('csh-session'))) === null
  )
  check(
    `${tag}: empty name stays on welcome`,
    (await page.locator('main h1').textContent()).includes('Christmas Quest')
  )
}

async function copyChecks(page, tag, clipboard) {
  if (clipboard === 'deny') {
    // Force the rejection path — headless engines may allow writes anyway.
    await page.evaluate(() => {
      Object.defineProperty(Navigator.prototype, 'clipboard', {
        configurable: true,
        value: { writeText: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) },
      })
    })
  }
  if (clipboard === 'grant') {
    await page.locator('.share button').click()
    check(
      `${tag}: clipboard success feedback`,
      (await page.locator('.share button').textContent()) === 'Copied!'
    )
  } else {
    await page.locator('.share button').click()
    check(
      `${tag}: clipboard failure feedback`,
      (await page.locator('.share button').textContent()) === 'Copy failed'
    )
    const hint = await page.getByText('long-press the link above').count()
    check(`${tag}: manual copy fallback hint`, hint === 1)
  }
}

async function joinAndCheckPool(page, tag, name = 'Chase K.') {
  await page.fill('#person-name', name)
  await page.click('main form button[type="submit"]')
  await poolCheck(page, tag, name)
}

// Welcome fit (owner): the whole page fits the window at phone and desktop
// sizes, the card keeps its floors, and the two footer actions share one row.
// `allowScroll` is only for 360×640, where a small scroll is accepted as long
// as everything stays reachable without horizontal overflow.
async function fitChecks(page, tag, { allowScroll = false } = {}) {
  await page.locator('#person-name').waitFor()
  const m = await page.evaluate(() => {
    const doc = document.documentElement
    const box = (sel) => document.querySelector(sel)?.getBoundingClientRect() ?? null
    const qr = box('.qr')
    const qrSvg = box('.qr svg')
    const logo = box('img.logo')
    const input = box('#person-name')
    const join = box('main form button[type="submit"]')
    const card = box('main form.card')
    return {
      docH: doc.scrollHeight,
      clientH: doc.clientHeight,
      scrollW: doc.scrollWidth,
      innerW: window.innerWidth,
      card: card && { top: card.top, bottom: card.bottom, w: card.width },
      qr: qr && { w: qr.width, h: qr.height },
      qrSvg: qrSvg && { w: qrSvg.width, h: qrSvg.height },
      logo: logo && { w: logo.width, h: logo.height },
      input: input && { h: input.height },
      join: join && { h: join.height, w: join.width },
    }
  })
  check(`${tag}: no horizontal overflow (${m.scrollW} > ${m.innerW})`, m.scrollW <= m.innerW)
  if (allowScroll) {
    check(
      `${tag}: page scroll stays small (${m.docH - m.clientH}px over ${m.clientH})`,
      m.docH - m.clientH <= 160
    )
  } else {
    check(`${tag}: page fits the window (${m.docH} > ${m.clientH})`, m.docH <= m.clientH)
  }
  check(
    `${tag}: QR is at least 140px and square (${m.qr?.w}×${m.qr?.h}, svg ${m.qrSvg?.w}×${m.qrSvg?.h})`,
    m.qr &&
      m.qr.w >= 140 &&
      Math.abs(m.qr.w - m.qr.h) < 2 &&
      m.qrSvg &&
      Math.abs(m.qrSvg.w - m.qrSvg.h) < 2
  )
  check(
    `${tag}: logo is at least 56px (${m.logo?.w}×${m.logo?.h})`,
    m.logo && m.logo.w >= 56 && Math.abs(m.logo.w - m.logo.h) < 2
  )
  check(`${tag}: name input keeps a 44px target (${m.input?.h})`, m.input && m.input.h >= 44)
  check(`${tag}: Join keeps a 44px target (${m.join?.h})`, m.join && m.join.h >= 44)

  // The footer row sits below the card; scroll it into view (360×640) so the
  // hit tests measure what a player can actually tap.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  const row = await page.evaluate(() => {
    const byText = (t) =>
      [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === t)
    const host = byText('Host setup')
    const report = byText('Report a bug')
    const hit = (el) => {
      if (!el) return false
      const r = el.getBoundingClientRect()
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return !!top && (top === el || el.contains(top))
    }
    const box = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      const s = getComputedStyle(el)
      return {
        top: r.top,
        left: r.left,
        right: r.right,
        w: r.width,
        h: r.height,
        visible: r.width > 0 && r.height > 0 && s.visibility === 'visible',
        minHeight: s.minHeight,
        hit: hit(el),
      }
    }
    return { host: box(host), report: box(report) }
  })
  const { host, report } = row
  check(`${tag}: host setup action present`, host && host.visible)
  check(`${tag}: report action present`, report && report.visible)
  check(
    `${tag}: footer actions share a row (tops ${host?.top} / ${report?.top})`,
    Math.abs(host.top - report.top) <= 2
  )
  check(
    `${tag}: footer actions sit side by side (host right ${host.right} <= report left ${report.left})`,
    host.right <= report.left
  )
  check(
    `${tag}: each footer action keeps its own tap target (${host.h}/${report.h})`,
    host.h >= 44 && report.h >= 44 && host.minHeight === '48px' && report.minHeight === '48px'
  )
  check(`${tag}: host setup is tappable where it is drawn`, host.hit)
  check(`${tag}: report is tappable where it is drawn`, report.hit)
  await page.evaluate(() => window.scrollTo(0, 0))
}

// Both footer actions actually open their surface (they are real controls, not
// just present in the DOM).
async function fitActionChecks(page, tag) {
  const report = page.getByRole('button', { name: 'Report a bug' })
  await report.click()
  const dialog = page.getByRole('dialog', { name: 'Report a bug' })
  await dialog.waitFor()
  check(`${tag}: report action opens the dialog`, await dialog.isVisible())
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Host setup' }).click()
  await page.locator('header.setup-bar').waitFor()
  check(
    `${tag}: host setup opens the setup view`,
    await page.locator('header.setup-bar').isVisible()
  )
}

// P-1595: the pool screen's two action rows (the card's Leave game / Report a
// bug and the footer's Notifications / Host setup) are the shared .footer-links
// row of quiet text links, so the destructive Leave game is not promoted.
async function footerLinks(page, tag) {
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('.footer-links')].map((row) => {
      const boxes = [...row.querySelectorAll('button')].map((b) => {
        const r = b.getBoundingClientRect()
        const s = getComputedStyle(b)
        return {
          label: b.textContent.trim(),
          top: Math.round(r.top),
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height,
          underline: s.textDecorationLine,
          border: s.borderTopWidth,
          background: s.backgroundColor,
          minHeight: s.minHeight,
        }
      })
      const gaps = []
      for (let i = 1; i < boxes.length; i++)
        if (boxes[i].top === boxes[i - 1].top)
          gaps.push(Math.round(boxes[i].left - boxes[i - 1].right))
      return {
        labels: boxes.map((b) => b.label),
        boxes,
        gaps,
        columnGap: getComputedStyle(row).columnGap,
        width: row.getBoundingClientRect().width,
      }
    })
  )
  check(`${tag}: the pool renders two shared footer rows (${rows.length})`, rows.length === 2)
  const labels = rows.flatMap((row) => row.labels)
  check(
    `${tag}: footer rows carry Leave game, Report a bug, Notifications and Host setup (${labels.join(', ')})`,
    ['Leave game', 'Report a bug', 'Notifications', 'Host setup'].every((label) =>
      labels.includes(label)
    )
  )
  for (const row of rows) {
    check(
      `${tag}: every footer action is the same quiet link (${row.labels.join(', ')})`,
      row.boxes.every(
        (b) =>
          b.underline === 'underline' &&
          b.border === '0px' &&
          b.background === 'rgba(0, 0, 0, 0)' &&
          b.minHeight === '48px' &&
          b.height >= 44
      )
    )
    check(
      `${tag}: no footer action is promoted to a full-width button (${row.boxes.map((b) => `${b.label} ${Math.round(b.width)}/${Math.round(row.width)}`).join(', ')})`,
      row.boxes.every((b) => b.width < row.width - 1)
    )
    check(`${tag}: the footer row keeps its even 12px gap`, row.columnGap === '12px')
    check(
      `${tag}: footer gaps are even (${row.gaps.join(',') || 'stacked'})`,
      row.gaps.every((gap) => gap === 12)
    )
  }
  console.log(
    `  ${tag}: footer rows ${rows.map((r) => `${r.labels.join('+')} (${r.boxes.length === 1 ? 1 : new Set(r.boxes.map((b) => b.top)).size} line(s))`).join(' / ')}`
  )
}

async function poolCheck(page, tag, name = 'Chase K.') {
  await page.getByRole('heading', { name: /You're in the pool/ }).waitFor()
  const h1 = await page.locator('main h1').textContent()
  check(
    `${tag}: pool card addresses the player (${h1})`,
    h1.includes("You're in the pool") && h1.includes(name)
  )
  await footerLinks(page, tag)
  check(`${tag}: 44px target — Leave button`, await targetOk(page, 'main .card button'))
  check(
    `${tag}: host setup reachable from the pool`,
    (await page.getByRole('button', { name: 'Host setup' }).count()) === 1
  )
  // P-1595: the footer row is centred as a row (Notifications + Host setup),
  // and each link stays content-width inside it.
  const poolHost = await page.evaluate(() => {
    const el = [...document.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Host setup'
    )
    const row = el?.closest('.footer-links')
    if (!el || !row) return null
    const r = el.getBoundingClientRect()
    const rr = row.getBoundingClientRect()
    return {
      width: r.width,
      rowOffset: Math.abs((rr.left + rr.right) / 2 - innerWidth / 2),
      viewport: innerWidth,
    }
  })
  check(
    `${tag}: the pool footer row is centred (${poolHost?.rowOffset}px off) with a content-width host link (${poolHost?.width}px)`,
    poolHost !== null && poolHost.width < poolHost.viewport * 0.75 && poolHost.rowOffset < 2
  )
  if (poolHost)
    console.log(
      `  ${tag}: pool host setup link ${Math.round(poolHost.width)}px in a ${poolHost.viewport}px viewport`
    )
  const focused = await page.evaluate(() => document.activeElement?.textContent ?? '')
  check(`${tag}: focus on the pool heading (${focused})`, focused.includes("You're in the pool"))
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
            { w: 320, font: 32, theme: 'light', flow: 'full' },
            { w: 320, font: 32, theme: 'dark', flow: 'delete' },
            { w: 360, font: 32, theme: 'light', flow: 'host' },
            { w: 393, font: 32, theme: 'light', flow: 'race' },
            { w: 360, font: 32, theme: 'dark', flow: 'resync' },
            { w: 393, font: 32, theme: 'dark', flow: 'switch' },
          ]
        : [{ w: 320, font: 32, theme: 'light', flow: 'pool' }]
    for (const { w, font, theme, flow } of matrix) {
      const label = `${type} ${w}px ${font}px ${theme} ${flow}`
      let pageRef = null
      try {
        resetMockState()
        const clipboard = flow === 'full' ? 'deny' : type === 'chromium' ? 'grant' : 'deny'
        const { context, page, getDeliver } = await openFixture(
          type,
          browser,
          w,
          font,
          theme,
          clipboard
        )
        pageRef = page
        page.on('dialog', (d) => void d.accept())

        if (flow === 'full') {
          const tag = label
          await welcomeChecks(page, tag, font)
          await copyChecks(page, tag, clipboard)
          // IME guard: a submit that fires mid-composition is held.
          await page.fill('#person-name', 'Chase K.')
          await page.dispatchEvent('#person-name', 'compositionstart')
          await page.click('main form button[type="submit"]')
          await page.waitForTimeout(300)
          check(
            `${tag}: mid-composition submit held`,
            (await page.evaluate(() => localStorage.getItem('csh-session'))) === null
          )
          await page.dispatchEvent('#person-name', 'compositionend')
          // 429 surfaces a retry hint through a role=alert region.
          joinMode = 'ratelimited'
          await page.fill('#person-name', 'Chase K.')
          await page.click('main form button[type="submit"]')
          const alert429 = page.locator('main .error-box[role="alert"]')
          await alert429.waitFor()
          check(`${tag}: 429 retry hint`, (await alert429.textContent()).includes('wait a minute'))
          check(
            `${tag}: busy resets after 429`,
            await page.locator('main form button[type="submit"]').isEnabled()
          )
          joinMode = 'ok'
          await joinAndCheckPool(page, tag)
          const stored = await page.evaluate(() =>
            JSON.parse(localStorage.getItem('csh-session') ?? 'null')
          )
          check(
            `${tag}: session stores personId`,
            stored?.personId === CHASE_ID && stored?.personName === 'Chase K.'
          )
          // Leave game: confirm then sign out locally.
          await page.getByRole('button', { name: 'Leave game' }).click()
          await page.locator('#person-name').waitFor()
          check(
            `${tag}: leave returns to welcome`,
            (await page.evaluate(() => localStorage.getItem('csh-session'))) === null
          )
          check(
            `${tag}: focus on the welcome heading after leave`,
            (await page.evaluate(() => document.activeElement?.textContent ?? '')).includes(
              'Christmas Quest'
            )
          )
          // Defensive 409: the same recovery affordance appears, and
          // confirming re-runs the join (the mock stops 409ing), which
          // converges straight in.
          joinMode = 'conflict'
          await page.fill('#person-name', 'Chase K.')
          await page.click('main form button[type="submit"]')
          const conflict = page.locator('main .error-box[role="alert"]')
          await conflict.waitFor()
          check(
            `${tag}: 409 shows the recovery affordance`,
            (await page.getByRole('button', { name: "That's me — sign in" }).count()) === 1
          )
          joinMode = 'dup'
          await page.getByRole('button', { name: "That's me — sign in" }).click()
          await poolCheck(page, tag)
          const via409 = await page.evaluate(() =>
            JSON.parse(localStorage.getItem('csh-session') ?? 'null')
          )
          check(`${tag}: 409 recovery converges`, via409?.personId === CHASE_ID)
          await page.getByRole('button', { name: 'Leave game' }).click()
          await page.locator('#person-name').waitFor()
          // Duplicate name: 200/created=false convergence prompt.
          await page.fill('#person-name', 'Chase K.')
          await page.click('main form button[type="submit"]')
          const dup = page.locator('main .error-box[role="alert"]')
          await dup.waitFor()
          check(
            `${tag}: duplicate conflict names the person`,
            (await dup.textContent()).includes('Chase K.')
          )
          await page.getByRole('button', { name: "That's me — sign in" }).click()
          await poolCheck(page, tag)
          const resumed = await page.evaluate(() =>
            JSON.parse(localStorage.getItem('csh-session') ?? 'null')
          )
          check(
            `${tag}: duplicate sign-in converges on the existing person`,
            resumed?.personId === CHASE_ID
          )
          // The stored session survives reload and resyncs against the server.
          await page.reload()
          await poolCheck(page, tag)
        } else if (flow === 'race') {
          const tag = label
          await welcomeChecks(page, tag, font)
          await joinAndCheckPool(page, tag)
          // Delayed snapshot racing a seat event: the event lands first and
          // the late snapshot must not unseat the player.
          peopleDelayMs = 2500
          await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
          await page.waitForTimeout(200)
          const chase = peopleRows.get(CHASE_ID)
          chase.team_id = TEAM.id
          await getDeliver()(CHASE_ID, 'UPDATE', chase)
          await page.locator('header.top-bar').waitFor()
          check(
            `${tag}: seat event lands without a reload`,
            (await page.getByText("You're in the pool").count()) === 0
          )
          // The delayed snapshot (captured pre-seat: team_id null) must lose
          // to the newer event.
          await page.waitForTimeout(3000)
          check(
            `${tag}: delayed snapshot does not unseat`,
            await page.locator('header.top-bar').isVisible()
          )
          const kept = await page.evaluate(() =>
            JSON.parse(localStorage.getItem('csh-session') ?? 'null')
          )
          check(`${tag}: session keeps the drafted team`, kept?.teamId === TEAM.id)
        } else if (flow === 'resync') {
          const tag = label
          await welcomeChecks(page, tag, font)
          await joinAndCheckPool(page, tag)
          // Failed-then-retried snapshot with a newer event in the middle:
          // attempt 1 reads the pre-seat row and fails; the seat event lands
          // live; attempts 2-3 return the frozen STALE payload — the version
          // guard must skip it and the newer team must win.
          peopleFailures = 2
          await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
          await page.waitForTimeout(150)
          const chase = peopleRows.get(CHASE_ID)
          chase.team_id = TEAM.id
          await getDeliver()(CHASE_ID, 'UPDATE', chase)
          peopleFreeze = { ...chase, team_id: null }
          await page.waitForTimeout(1600)
          check(
            `${tag}: seat event lands without a reload`,
            await page.locator('header.top-bar').isVisible()
          )
          check(
            `${tag}: stale snapshot does not overwrite the newer event`,
            await page.locator('header.top-bar').isVisible()
          )
          const kept = await page.evaluate(() =>
            JSON.parse(localStorage.getItem('csh-session') ?? 'null')
          )
          check(`${tag}: session keeps the newer team`, kept?.teamId === TEAM.id)
          // Persistent failure surfaces a retryable error state on the pool.
          await getDeliver()(CHASE_ID, 'UPDATE', { ...chase, team_id: null })
          await page.getByRole('heading', { name: /You're in the pool/ }).waitFor()
          peopleFailures = 9
          await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
          const err = page.locator('main .error-box[role="alert"]')
          await err.waitFor()
          check(
            `${tag}: snapshot failure surfaces an error state`,
            (await err.textContent()).includes("Can't reach the game")
          )
          peopleFailures = 0
          await page.getByRole('button', { name: 'Retry' }).click()
          await err.waitFor({ state: 'detached' })
          check(
            `${tag}: retry clears the error state`,
            (await page.locator('main .error-box').count()) === 0
          )
        } else if (flow === 'switch') {
          const tag = label
          await welcomeChecks(page, tag, font)
          await joinAndCheckPool(page, tag)
          // A snapshot for CHASE is in flight while the player leaves and PAT
          // signs in — the old session's buffer/snapshot cannot leak.
          peopleDelayMs = 2000
          await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
          await page.waitForTimeout(200)
          await page.getByRole('button', { name: 'Leave game' }).click()
          await page.locator('#person-name').waitFor()
          joinMode = 'dup'
          dupAs = { id: PAT_ID, name: 'Pat Lee' }
          peopleRows.set(PAT_ID, makePerson(PAT_ID, 'Pat Lee'))
          await page.fill('#person-name', 'Pat Lee')
          await page.click('main form button[type="submit"]')
          const dup = page.locator('main .error-box[role="alert"]')
          await dup.waitFor()
          check(`${tag}: duplicate prompt for Pat`, (await dup.textContent()).includes('Pat Lee'))
          await page.getByRole('button', { name: "That's me — sign in" }).click()
          await poolCheck(page, tag, 'Pat Lee')
          const pat = await page.evaluate(() =>
            JSON.parse(localStorage.getItem('csh-session') ?? 'null')
          )
          check(
            `${tag}: Pat is signed in`,
            pat?.personId === PAT_ID && pat?.personName === 'Pat Lee'
          )
          // The delayed CHASE snapshot lands now — the epoch guard drops it.
          await page.waitForTimeout(2600)
          const after = await page.evaluate(() =>
            JSON.parse(localStorage.getItem('csh-session') ?? 'null')
          )
          check(
            `${tag}: old snapshot cannot leak across sessions`,
            after?.personId === PAT_ID && after?.personName === 'Pat Lee' && after?.teamId === null
          )
          await poolCheck(page, tag, 'Pat Lee')
        } else if (flow === 'delete') {
          const tag = label
          await welcomeChecks(page, tag, font)
          await joinAndCheckPool(page, tag)
          await getDeliver()(CHASE_ID, 'DELETE', { id: CHASE_ID })
          await page.locator('#person-name').waitFor()
          const notice = await page.locator('main .notice-box').textContent()
          check(`${tag}: removal signs out with a notice`, notice.includes('removed from the game'))
          check(
            `${tag}: removal clears the session`,
            (await page.evaluate(() => localStorage.getItem('csh-session'))) === null
          )
        } else if (flow === 'host') {
          const tag = label
          await welcomeChecks(page, tag, font)
          await joinAndCheckPool(page, tag)
          // Unlock the host panel, then draft THIS person mid-unlock.
          await page.getByRole('button', { name: 'Host setup' }).click()
          await page.getByLabel('Host code', { exact: true }).fill(HOST_CODE)
          await page.getByRole('button', { name: 'Unlock' }).click()
          await page.getByRole('button', { name: /^Gameplay\b/ }).waitFor()
          const chase = peopleRows.get(CHASE_ID)
          chase.team_id = TEAM.id
          await getDeliver()(CHASE_ID, 'UPDATE', chase)
          await page.waitForTimeout(400)
          check(
            `${tag}: draft does not re-lock the host panel`,
            (await page.getByLabel('Host code', { exact: true }).count()) === 0
          )
          check(
            `${tag}: host panel still shows controls`,
            (await page.getByRole('button', { name: /^Gameplay\b/ }).count()) === 1
          )
          // A host action still works after the draft (host code kept).
          await page.getByRole('button', { name: /^Gameplay\b/ }).click()
          await page.getByRole('button', { name: /Start game/ }).click()
          await page.getByRole('button', { name: 'Skip tutorial', exact: true }).click()
          await page.getByRole('button', { name: /Back to game/ }).click()
          await page.locator('header.top-bar').waitFor()
          check(
            `${tag}: leaving host setup lands in the app shell`,
            (await page.locator('header .brand-name').textContent()) === 'Christmas Quest'
          )
        } else {
          // pool: welcome + join + reload resync.
          const tag = label
          await welcomeChecks(page, tag, font)
          await joinAndCheckPool(page, tag)
          await page.reload()
          await poolCheck(page, tag)
        }
        await context.close()
        console.log(`ok ${label}`)
      } catch (e) {
        failed++
        console.error(`FAIL ${label}: ${e.message.split('\n')[0]}`)
        try {
          const p = pageRef
          if (p) {
            console.error(
              '  h1s:',
              JSON.stringify(
                await p.locator('main h1, section h2, .hp-menu-title').allTextContents()
              )
            )
            console.error(
              '  buttons:',
              JSON.stringify(await p.locator('button:visible').allTextContents()).slice(0, 400)
            )
            console.error('  session:', await p.evaluate(() => localStorage.getItem('csh-session')))
          }
        } catch {}
      }
    }
    // Welcome fit: page height vs window, card floors, and the shared footer
    // row — at 100% text only (the fit target is the real device size).
    const fitScenarios =
      type === 'chromium'
        ? [
            { w: 390, h: 844, theme: 'light', click: true, shot: true },
            { w: 390, h: 844, theme: 'dark', shot: true },
            { w: 430, h: 932, theme: 'light' },
            { w: 430, h: 932, theme: 'dark' },
            { w: 1280, h: 800, theme: 'light', shot: true },
            { w: 1280, h: 800, theme: 'dark', shot: true },
            { w: 360, h: 640, theme: 'light', allowScroll: true },
          ]
        : [
            { w: 390, h: 844, theme: 'light', click: true, shot: true },
            { w: 1280, h: 800, theme: 'dark', shot: true },
          ]
    for (const fit of fitScenarios) {
      const label = `${type} ${fit.w}x${fit.h} ${fit.theme} fit`
      let pageRef = null
      try {
        resetMockState()
        const { context, page } = await openFixture(
          type,
          browser,
          fit.w,
          16,
          fit.theme,
          type === 'chromium' ? 'grant' : 'deny',
          fit.h
        )
        pageRef = page
        await fitChecks(page, label, { allowScroll: fit.allowScroll === true })
        if (fit.shot && FIT_SHOT_DIR) {
          await page.screenshot({
            path: `${FIT_SHOT_DIR}/welcome-${fit.w}x${fit.h}-${fit.theme}.png`,
          })
        }
        if (fit.click) await fitActionChecks(page, label)
        await context.close()
        console.log(`ok ${label}`)
      } catch (e) {
        failed++
        console.error(`FAIL ${label}: ${e.message.split('\n')[0]}`)
        try {
          if (pageRef) {
            console.error(
              '  geometry:',
              JSON.stringify(
                await pageRef.evaluate(() => ({
                  docH: document.documentElement.scrollHeight,
                  clientH: document.documentElement.clientHeight,
                  scrollW: document.documentElement.scrollWidth,
                  innerW: innerWidth,
                }))
              )
            )
          }
        } catch {}
      }
    }
  } finally {
    await browser.close()
  }
}
server.close()
if (failed) {
  console.error(`${failed} scenario(s) failed`)
  process.exit(1)
}
console.log('welcome-pool browser suite: passed')
process.exit(0)
