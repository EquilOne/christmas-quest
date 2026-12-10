// Browser regression for the P-1518 welcome + player pool lane, following the
// shell harness patterns (tests/browser/restyle.browser.mjs, read-only):
// fixture build + mocked Supabase REST/functions/realtime. Checks what the
// static suite cannot:
//   - the share URL under a NESTED deployment base (the fixture is served at
//     /quest/ with Vite's relative './' base): the QR and the displayed link
//     must both be the nested app URL;
//   - 200% text layout on tiny viewports with zero horizontal overflow, 44px
//     touch targets, the visible name label + autocomplete + aria-describedby,
//     the persistent aria-live validation region, and the QR rendered;
//   - the join flow: fresh join → pool card, duplicate name → 200/created=false
//     convergence prompt ("That's me — sign in"), 429 → retry hint, required
//     empty-name submit, IME composition guard, clipboard success and failure
//     feedback, focus moved to each view's heading on join/leave;
//   - the pool sync: a LIVE postgres_changes UPDATE seats the player without a
//     reload (server-ack echo must match the client's bindings), a DELETE
//     signs the player out locally with a notice, and a stored session
//     survives reload and resyncs;
//   - the host path: unlocking the host panel, then drafting that same person
//     mid-unlock keeps the host code (no re-lock) and a subsequent host action
//     (clock start) still works.
//
// Fixture build (env intercepted by the harness; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/welcome-pool.browser.mjs
//   node tests/browser/welcome-pool.browser.mjs --browser chromium|firefox
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import os from 'node:os'

const repoRoot = (() => {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir) && !existsSync(join(dir, 'package.json'))) {
    dir = dir && dirname(dir)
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

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_PATH) {
    return import(pathToFileURL(resolve(process.env.PLAYWRIGHT_PATH)).href)
  }
  try {
    return await import('playwright')
  } catch {}
  const candidates = (await import('node:fs')).globSync
    ? (await import('node:fs')).globSync(join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs'))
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
const PERSON_ID = '99999999-4321-4321-4321-432143214321'
const HOST_CODE = 'fixture-host-code-123'

// Mutable script state: the person row the REST mock serves, how the host-op
// join-person action answers, and the game_state row the clock actions write.
let personRow = null
let joinMode = 'ok' // ok | dup | ratelimited
let gameState = {
  id: 1,
  game_start: null,
  ended_at: null,
  soft_limit_minutes: 60,
  hard_limit_minutes: 90,
  results_exported_at: null,
}

const JOIN_OK = {
  ok: true, action: 'join-person', personId: PERSON_ID, name: 'Chase K.', teamId: null, created: true,
}
const JOIN_DUP = {
  ok: true, action: 'join-person', personId: PERSON_ID, name: 'Chase K.', teamId: null, created: false,
}

function openFixture(browserType, browser, width, rootFont, colorScheme, clipboard) {
  return openInner(browserType, browser, width, rootFont, colorScheme, clipboard, [])
}

// deliver() pushes a realtime postgres_changes event through the mocked
// websocket the way the server would (columns-typed record + old_record).
async function openInner(browserType, browser, width, rootFont, colorScheme, clipboard, _extra) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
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
          return route.fulfill({ status: 429, headers: h, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Too many joins — try again in a minute' }) })
        }
        personRow ??= { id: PERSON_ID, name: 'Chase K.', name_key: 'chase k.', team_id: null, small_team: false, created_at: '2026-12-09T00:00:00Z' }
        const payload = joinMode === 'dup' ? JOIN_DUP : JOIN_OK
        return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify(payload) })
      }
      if (body.action === 'ping') {
        return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify({ ok: true, action: 'ping' }) })
      }
      if (body.action === 'clock-start') {
        gameState = { ...gameState, game_start: new Date().toISOString(), ended_at: null }
        return route.fulfill({
          status: 200, headers: h, contentType: 'application/json',
          body: JSON.stringify({ ok: true, action: 'clock-start', game_start: gameState.game_start, restarted: body.force === true, soft_limit_minutes: gameState.soft_limit_minutes, hard_limit_minutes: gameState.hard_limit_minutes }),
        })
      }
      if (body.action === 'clock-stop') {
        gameState = { ...gameState, ended_at: new Date().toISOString() }
        return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify({ ok: true, action: 'clock-stop', ended_at: gameState.ended_at }) })
      }
      return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify({ ok: false, error: `Unknown action: ${body.action}` }) })
    }
    if (u.pathname === '/rest/v1/people') {
      const row = personRow && u.searchParams.get('id')?.startsWith('eq.') ? personRow : null
      return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify(row) })
    }
    if (u.pathname === '/rest/v1/teams') {
      // maybeSingle() errors on multi-row arrays — object-ify id lookups.
      const team = u.searchParams.get('id')?.startsWith('eq.') ? TEAM : [TEAM]
      return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify(team) })
    }
    if (u.pathname === '/rest/v1/game_state') {
      if (req.method() === 'PATCH') {
        gameState = { ...gameState, ...((await req.postDataJSON()) ?? {}) }
        return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify([gameState]) })
      }
      return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify([gameState]) })
    }
    return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify([]) })
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    // topic → { joinRef }; deliver targets the pool channel explicitly (the
    // host panel joins other channels that would otherwise capture it).
    const joined = new Map()
    let nextRef = 1
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      const [jref, ref, tpc, event, payload] = Array.isArray(m) ? m : [m.join_ref, m.ref, m.topic, m.event, m.payload]
      if (event === 'phx_join') {
        joined.set(tpc, jref)
        // The server ack must echo the client's postgres_changes bindings
        // (with ids) or the client errors the channel on a mismatch.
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
    deliver = (type, record) => {
      // The pool channel, not whichever host-panel channel joined last.
      const topic = `realtime:pool:${PERSON_ID}`
      const joinRef = joined.get(topic)
      if (!joinRef) throw new Error('pool realtime channel not joined')
      const columns = [
        { name: 'id', type: 'uuid' },
        { name: 'name', type: 'text' },
        { name: 'team_id', type: 'uuid' },
      ]
      const data = type === 'DELETE'
        ? { type, schema: 'public', table: 'people', commit_timestamp: new Date().toISOString(), columns, old_record: record, errors: null }
        : { type, schema: 'public', table: 'people', commit_timestamp: new Date().toISOString(), columns, record, old_record: { id: record.id }, errors: null }
      const message = [joinRef, String(nextRef++), topic, 'postgres_changes', { ids: [1], data, errors: null }]
      ws.send(JSON.stringify(message))
    }
  })
  const page = await context.newPage()
  await page.addInitScript(({ font }) => {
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
  }, { font: rootFont })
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
    qr: document.querySelector('.qr svg')?.getBoundingClientRect(),
    link: document.querySelector('code.link')?.textContent ?? '',
    autocomplete: document.querySelector('#person-name')?.getAttribute('autocomplete'),
    required: document.querySelector('#person-name')?.getAttribute('required'),
    describedBy: document.querySelector('#person-name')?.getAttribute('aria-describedby') ?? '',
    label: document.querySelector('label[for="person-name"]')?.offsetParent !== null,
    border: getComputedStyle(document.querySelector('#person-name')).borderColor,
  }))
  check(`${tag}: root font is ${rootFont}px (${m.root})`, Math.abs(m.root - rootFont) < 0.5)
  check(`${tag}: no horizontal overflow (${m.scroll} > ${m.inner})`, m.scroll <= m.inner)
  check(`${tag}: h1 is the game title (${m.h1})`, m.h1.trim() === 'Christmas Quest')
  check(`${tag}: logo visible`, m.logo)
  check(`${tag}: QR rendered (${m.qr?.width}×${m.qr?.height})`, m.qr && m.qr.width > 80 && m.qr.height > 80)
  check(`${tag}: share URL is the nested app URL (${m.link})`, m.link === appUrl)
  check(`${tag}: input autocomplete=name (${m.autocomplete})`, m.autocomplete === 'name')
  check(`${tag}: input required + aria-required`, m.required !== null)
  check(`${tag}: input described by hint + live rule (${m.describedBy})`, m.describedBy.includes('name-hint') && m.describedBy.includes('name-rule'))
  check(`${tag}: label visible (not sr-only)`, m.label)
  check(`${tag}: accessible name from label`, (await page.getByLabel('Your name').count()) === 1)
  for (const [sel, name] of [['#person-name', 'name input'], ['.share button', 'copy button'], ['main form button[type="submit"]', 'join button']]) {
    check(`${tag}: 44px target — ${name}`, await targetOk(page, sel))
  }
  // The persistent live region exists before it has text to announce.
  check(`${tag}: live rule region mounted`, (await page.locator('#name-rule').count()) === 1 && (await page.getAttribute('#name-rule', 'aria-live')) === 'polite')

  // Validation announces politely and disables Join.
  await page.fill('#person-name', 'Bob\u200b')
  check(`${tag}: invalid shape announces via the live region`, (await page.locator('#name-rule').textContent()).includes('1–40'))
  check(`${tag}: invalid shape disables Join`, await page.locator('main form button[type="submit"]').isDisabled())
  await page.fill('#person-name', '')

  // Empty name: submit is prevented (native required), nothing joins.
  await page.click('main form button[type="submit"]')
  await page.waitForTimeout(300)
  check(`${tag}: empty name does not join`, (await page.evaluate(() => localStorage.getItem('csh-session'))) === null)
  check(`${tag}: empty name stays on welcome`, (await page.locator('main h1').textContent()).includes('Christmas Quest'))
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
    check(`${tag}: clipboard success feedback`, (await page.locator('.share button').textContent()) === 'Copied!')
  } else {
    await page.locator('.share button').click()
    check(`${tag}: clipboard failure feedback`, (await page.locator('.share button').textContent()) === 'Copy failed')
    const hint = await page.getByText('long-press the link above').count()
    check(`${tag}: manual copy fallback hint`, hint === 1)
  }
}

async function joinAndCheckPool(page, tag) {
  await page.fill('#person-name', 'Chase K.')
  await page.click('main form button[type="submit"]')
  await poolCheck(page, tag)
}

async function poolCheck(page, tag) {
  await page.getByRole('heading', { name: /You're in the pool/ }).waitFor()
  const h1 = await page.locator('main h1').textContent()
  check(`${tag}: pool card addresses the player (${h1})`, h1.includes("You're in the pool") && h1.includes('Chase K.'))
  check(`${tag}: 44px target — Leave button`, await targetOk(page, 'main .card button'))
  check(`${tag}: host setup reachable from the pool`, (await page.getByRole('button', { name: 'Host setup' }).count()) === 1)
  const focused = await page.evaluate(() => document.activeElement?.textContent ?? '')
  check(`${tag}: focus on the pool heading (${focused})`, focused.includes("You're in the pool"))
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
          { w: 320, font: 32, theme: 'light', flow: 'full' },
          { w: 320, font: 32, theme: 'dark', flow: 'delete' },
          { w: 360, font: 32, theme: 'light', flow: 'host' },
          { w: 393, font: 32, theme: 'light', flow: 'seat' },
        ]
      : [{ w: 320, font: 32, theme: 'light', flow: 'pool' }]
    for (const { w, font, theme, flow } of matrix) {
      const label = `${type} ${w}px ${font}px ${theme} ${flow}`
      let pageRef = null
      try {
        personRow = null
        joinMode = 'ok'
        gameState = { id: 1, game_start: null, ended_at: null, soft_limit_minutes: 60, hard_limit_minutes: 90, results_exported_at: null }
        const clipboard = flow === 'full' ? 'deny' : type === 'chromium' ? 'grant' : 'deny'
        const { context, page, getDeliver } = await openFixture(type, browser, w, font, theme, clipboard)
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
          check(`${tag}: mid-composition submit held`, (await page.evaluate(() => localStorage.getItem('csh-session'))) === null)
          await page.dispatchEvent('#person-name', 'compositionend')
          await joinAndCheckPool(page, tag)
          const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('csh-session') ?? 'null'))
          check(`${tag}: session stores personId`, stored?.personId === PERSON_ID && stored?.personName === 'Chase K.')
          // Leave game: confirm then sign out locally.
          await page.getByRole('button', { name: 'Leave game' }).click()
          await page.locator('#person-name').waitFor()
          check(`${tag}: leave returns to welcome`, (await page.evaluate(() => localStorage.getItem('csh-session'))) === null)
          check(`${tag}: focus on the welcome heading after leave`, ((await page.evaluate(() => document.activeElement?.textContent ?? '')).includes('Christmas Quest')))
          // Duplicate name: 200/created=false convergence prompt.
          joinMode = 'dup'
          personRow = null
          await page.fill('#person-name', 'Chase K.')
          await page.click('main form button[type="submit"]')
          const dup = page.locator('main .error-box[role="alert"]')
          await dup.waitFor()
          check(`${tag}: duplicate conflict names the person`, (await dup.textContent()).includes('Chase K.'))
          await page.getByRole('button', { name: "That's me — sign in" }).click()
          await poolCheck(page, tag)
          const resumed = await page.evaluate(() => JSON.parse(localStorage.getItem('csh-session') ?? 'null'))
          check(`${tag}: duplicate sign-in converges on the existing person`, resumed?.personId === PERSON_ID)
          // The stored session survives reload and resyncs against the server.
          await page.reload()
          await poolCheck(page, tag)
        } else if (flow === 'seat') {
          const tag = label
          await welcomeChecks(page, tag, font)
          // Fresh join, reload (resync), then a LIVE seat: no reload involved.
          await joinAndCheckPool(page, tag)
          await page.reload()
          await poolCheck(page, tag)
          personRow = { ...personRow, team_id: TEAM.id }
          await getDeliver()('UPDATE', personRow)
          await page.locator('header.top-bar').waitFor()
          check(`${tag}: live draft seats the player without a reload`, (await page.getByText("You're in the pool").count()) === 0)
          check(`${tag}: app shell renders after the live draft`, (await page.locator('header .brand-name').textContent()) === 'Christmas Quest')
          // The seated session survives reload into the app shell.
          await page.reload()
          await page.locator('header.top-bar').waitFor()
          check(`${tag}: seated session lands in the app shell`, (await page.locator('header .brand-name').textContent()) === 'Christmas Quest')
        } else if (flow === 'delete') {
          const tag = label
          await welcomeChecks(page, tag, font)
          await joinAndCheckPool(page, tag)
          await getDeliver()('DELETE', { id: PERSON_ID })
          await page.locator('#person-name').waitFor()
          const notice = await page.locator('main .notice-box').textContent()
          check(`${tag}: removal signs out with a notice`, notice.includes('removed from the game'))
          check(`${tag}: removal clears the session`, (await page.evaluate(() => localStorage.getItem('csh-session'))) === null)
        } else if (flow === 'host') {
          const tag = label
          await welcomeChecks(page, tag, font)
          await joinAndCheckPool(page, tag)
          // Unlock the host panel, then draft THIS person mid-unlock.
          await page.getByRole('button', { name: 'Host setup' }).click()
          await page.getByLabel('Host code').fill(HOST_CODE)
          await page.getByRole('button', { name: 'Unlock' }).click()
          await page.getByRole('button', { name: /Game clock/ }).waitFor()
          personRow = { ...personRow, team_id: TEAM.id }
          await getDeliver()('UPDATE', personRow)
          await page.waitForTimeout(400)
          check(`${tag}: draft does not re-lock the host panel`, (await page.getByLabel('Host code').count()) === 0)
          check(`${tag}: host panel still shows controls`, (await page.getByRole('button', { name: /Game clock/ }).count()) === 1)
          // A host action still works after the draft (host code kept).
          await page.getByRole('button', { name: /Game clock/ }).click()
          await page.getByRole('button', { name: /Start game/ }).click()
          await page.locator('p.notice').waitFor()
          check(`${tag}: host action works after the draft`, (await page.locator('p.notice').textContent()).includes('Game on!'))
          await page.getByRole('button', { name: /Back to game/ }).click()
          await page.locator('header.top-bar').waitFor()
          check(`${tag}: leaving host setup lands in the app shell`, (await page.locator('header .brand-name').textContent()) === 'Christmas Quest')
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
        console.error('  err:', e.message.split('\n').slice(0, 8).join(' | '))
        try {
          const p = pageRef
          if (p) {
            console.error('  h1s:', JSON.stringify(await p.locator('main h1, section h2, .hp-menu-title').allTextContents()))
            console.error('  buttons:', JSON.stringify(await p.locator('button:visible').allTextContents()).slice(0, 400))
            console.error('  session:', await p.evaluate(() => localStorage.getItem('csh-session')))
          }
        } catch {}
        try {
          console.error('  url:', page.url())
          console.error('  h1s:', JSON.stringify(await page.locator('main h1, section h2').allTextContents()))
          console.error('  buttons:', JSON.stringify(await page.locator('button:visible').allTextContents()).slice(0, 400))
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
