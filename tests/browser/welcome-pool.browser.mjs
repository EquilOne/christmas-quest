// Browser regression for the P-1518 welcome + player pool lane, following the
// shell harness patterns (tests/browser/restyle.browser.mjs, read-only):
// fixture build + mocked Supabase REST/functions/realtime. Checks what the
// static suite cannot: the welcome screen (logo, game title, share affordance
// with a client-generated QR of the base URL) at 200% root text on tiny
// viewports with zero horizontal overflow, 44px touch targets, the visible
// name label + autocomplete + aria-describedby wiring, the aria-live
// validation region, the join flow (fresh join → pool card; duplicate name →
// role=alert conflict + "That's me — sign in"; 429 → retry hint; busy state
// resets via try/finally), session survival across reload with a server
// resync, and the pool → app transition once people.team_id is set.
//
// Fixture build (env intercepted by the harness):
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

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.svg': 'image/svg+xml' }
const server = createServer(async (req, res) => {
  const path = req.url?.split('?')[0] ?? '/'
  const file = join(distDir, path === '/' ? 'index.html' : path)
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

// Mutable script state: the person row the REST mock serves, and how the
// host-op join-person action answers.
let personRow = null
let joinMode = 'ok' // ok | dup | ratelimited

const JOIN_OK = {
  ok: true, action: 'join-person', personId: PERSON_ID, name: 'Chase K.', teamId: null, created: true,
}
const JOIN_DUP = {
  ok: true, action: 'join-person', personId: PERSON_ID, name: 'Chase K.', teamId: null, created: false,
}

async function openWelcome(browserType, browser, width, rootFont, colorScheme) {
  const context = await browser.newContext({
    viewport: { width, height: 760 },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme,
  })
  context.setDefaultTimeout(10_000)
  await context.route('**/*', async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    if (u.origin === origin) return route.continue()
    if (u.origin !== SUPABASE_ORIGIN) return route.abort()
    const h = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    if (u.pathname === '/functions/v1/host-op') {
      const body = req.postDataJSON() ?? {}
      if (body.action !== 'join-person') {
        return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify({ ok: false, error: `Unknown action: ${body.action}` }) })
      }
      if (joinMode === 'ratelimited') {
        return route.fulfill({ status: 429, headers: h, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Too many joins — try again in a minute' }) })
      }
      personRow ??= { id: PERSON_ID, name: 'Chase K.', name_key: 'chase k.', team_id: null, small_team: false, created_at: '2026-12-09T00:00:00Z' }
      if (joinMode === 'dup') personRow.name = 'Chase K.'
      const payload = joinMode === 'dup' ? JOIN_DUP : JOIN_OK
      return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify(payload) })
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
    return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify([]) })
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (Array.isArray(m)) {
        const [j, r, t] = m
        ws.send(JSON.stringify([j, r, t, 'phx_reply', { status: 'ok', response: { postgres_changes: [] } }]))
      } else if (m.event) {
        ws.send(JSON.stringify({ topic: m.topic, ref: m.ref, join_ref: m.join_ref, event: 'phx_reply', payload: { status: 'ok', response: { postgres_changes: [] } } }))
      }
    })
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
  await page.goto(origin)
  return { context, page }
}

const targetOk = (page, sel) =>
  page.$eval(sel, (el) => {
    const r = el.getBoundingClientRect()
    return r.height >= 44 && r.width >= 44
  })

async function welcomeCheck(page, width, rootFont, theme) {
  const tag = `welcome ${width}px ${rootFont}px ${theme}`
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
    describedBy: document.querySelector('#person-name')?.getAttribute('aria-describedby') ?? '',
    label: document.querySelector('label[for="person-name"]')?.offsetParent !== null,
  }))
  check(`${tag}: root font is ${rootFont}px (${m.root})`, Math.abs(m.root - rootFont) < 0.5)
  check(`${tag}: no horizontal overflow (${m.scroll} > ${m.inner})`, m.scroll <= m.inner)
  check(`${tag}: h1 is the game title (${m.h1})`, m.h1.trim() === 'Christmas Quest')
  check(`${tag}: logo visible`, m.logo)
  check(`${tag}: QR rendered (${m.qr?.width}×${m.qr?.height})`, m.qr && m.qr.width > 80 && m.qr.height > 80)
  check(`${tag}: share URL is the page's base URL (${m.link})`, m.link === `${origin}/`)
  check(`${tag}: input autocomplete=name (${m.autocomplete})`, m.autocomplete === 'name')
  check(`${tag}: input described by hint (${m.describedBy})`, m.describedBy.includes('name-hint'))
  check(`${tag}: label visible (not sr-only)`, m.label)
  check(`${tag}: accessible name from label`, (await page.getByLabel('Your name').count()) === 1)
  for (const [sel, name] of [['#person-name', 'name input'], ['.share button', 'copy button'], ['main form button[type="submit"]', 'join button']]) {
    check(`${tag}: 44px target — ${name}`, await targetOk(page, sel))
  }

  // Live validation region: a shape-invalid name announces politely.
  await page.fill('#person-name', 'Bob\u200b')
  await page.locator('#name-rule').waitFor()
  check(`${tag}: aria-live rule region`, (await page.getAttribute('#name-rule', 'aria-live')) === 'polite')
  check(`${tag}: invalid shape disables Join`, await page.locator('main form button[type="submit"]').isDisabled())

  // 429 surfaces the retry hint through a role=alert region.
  joinMode = 'ratelimited'
  await page.fill('#person-name', 'Chase K.')
  await page.click('main form button[type="submit"]')
  const alert429 = page.locator('main .error-box[role="alert"]')
  await alert429.waitFor()
  check(`${tag}: 429 retry hint`, (await alert429.textContent()).includes('wait a minute'))
  check(`${tag}: busy resets after failure`, await page.locator('main form button[type="submit"]').isEnabled())

  // Duplicate name: clear conflict message + recovery sign-in.
  joinMode = 'dup'
  await page.fill('#person-name', 'Chase K.')
  await page.click('main form button[type="submit"]')
  const dup = page.locator('main .error-box[role="alert"]')
  await dup.waitFor()
  check(`${tag}: duplicate conflict names the person`, (await dup.textContent()).includes('Chase K.'))
  await page.getByRole('button', { name: "That's me — sign in" }).click()
  await poolCheck(page, tag)

  // Fresh join on a clean page (session was cleared by the sign-out below).
  joinMode = 'ok'
  personRow = null
  await page.evaluate(() => localStorage.removeItem('csh-session'))
  await page.reload()
  await page.locator('#person-name').waitFor()
  await page.fill('#person-name', 'Chase K.')
  await page.click('main form button[type="submit"]')
  await poolCheck(page, tag)
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('csh-session') ?? 'null'))
  check(`${tag}: session stores personId`, stored?.personId === PERSON_ID && stored?.personName === 'Chase K.')

  // Session survives reload and resyncs against the server (row with no team).
  await page.reload()
  await poolCheck(page, tag)

  // The draft seats the person server-side: a reload lands in the app shell.
  personRow = { ...personRow, team_id: TEAM.id }
  await page.reload()
  await page.locator('header.top-bar').waitFor()
  check(`${tag}: drafted player lands in the app shell`, (await page.locator('header .brand-name').textContent()) === 'Christmas Quest')
  check(`${tag}: pool card gone after draft`, (await page.getByText("You're in the pool").count()) === 0)
}

async function poolCheck(page, tag) {
  // The welcome card is also a .card — wait for the pool HEADING so the
  // branch swap has landed before asserting.
  await page.getByRole('heading', { name: /You're in the pool/ }).waitFor()
  const h1 = await page.locator('main h1').textContent()
  check(`${tag}: pool card addresses the player (${h1})`, h1.includes("You're in the pool") && h1.includes('Chase K.'))
  check(`${tag}: 44px target — Leave button`, await targetOk(page, 'main .card button'))
  check(`${tag}: host setup reachable from the pool`, (await page.getByRole('button', { name: 'Host setup' }).count()) === 1)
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
          { w: 320, font: 32, theme: 'dark' },
          { w: 360, font: 32, theme: 'light' },
          { w: 393, font: 32, theme: 'light' },
        ]
      : [{ w: 320, font: 32, theme: 'light' }]
    for (const { w, font, theme } of matrix) {
      const label = `${type} ${w}px ${font}px ${theme}`
      let pageRef = null
      try {
        personRow = null
        joinMode = 'ok'
        const { context, page } = await openWelcome(type, browser, w, font, theme)
        pageRef = page
        await welcomeCheck(page, w, font, theme)
        await context.close()
        console.log(`ok ${label}`)
      } catch (e) {
        failed++
        console.error(`FAIL ${label}: ${e.message.split('\n')[0]}`)
        try {
          const p = pageRef
          if (p) {
            console.error('  url:', p.url())
            console.error('  h1s:', JSON.stringify(await p.locator('main h1').allTextContents()))
            console.error('  session:', await p.evaluate(() => localStorage.getItem('csh-session')))
            console.error('  personRow.team_id:', personRow?.team_id)
            await p.screenshot({ path: `/tmp/opencode/p1518-fail-${label.replace(/\W+/g, '-')}.png` })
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
