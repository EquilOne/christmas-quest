// Browser regression for P-1613: the post-join notification opt-in prompt.
// Fixture builds + mocked Supabase REST/functions/realtime; what the unit
// suite cannot cover:
//   - the prompt appears after joining (not on first paint, not before), at
//     390px with 44px targets and clearing the bottom nav;
//   - Enable requests permission from the click, subscribes through the
//     existing web-push path, saves the subscription with the current level,
//     and the Notifications panel reflects it;
//   - declining is remembered across reload (the prompt does not come back),
//     while the Notifications panel stays available;
//   - no prompt renders, and no service worker is registered, when the build
//     has no VAPID public key;
//   - a blocked permission shows the plain explanation instead of an Enable
//     button, and in-app toasts + unread dots keep working.
//
// Fixture build (the harness intercepts Supabase; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   VITE_VAPID_PUBLIC_KEY=fixture-vapid-public-key \
//   pnpm build
// QUEST_TEST_DIST, when set, must be a build WITHOUT VITE_VAPID_PUBLIC_KEY
// (the verify build); otherwise this suite builds one itself.
// Run:
//   node tests/browser/push-prompt.browser.mjs
//   node tests/browser/push-prompt.browser.mjs --browser chromium|firefox
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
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

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_PATH)
    return import(pathToFileURL(resolve(process.env.PLAYWRIGHT_PATH)).href)
  try {
    return await import('playwright')
  } catch {}
  const { globSync } = await import('node:fs')
  for (const p of globSync(join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs'))) {
    try {
      return await import(pathToFileURL(p).href)
    } catch {}
  }
  throw new Error('playwright module not found')
}

const { chromium, firefox } = await loadPlaywright()

const SUPABASE_ORIGIN = 'http://127.0.0.1:46150'
const run = promisify(execFile)
const cache = join(repoRoot, 'node_modules/.cache')
const tempDirs = []

async function fixtureBuild(vapidKey) {
  const out = mkdtempSync(join(cache, 'push-prompt-'))
  tempDirs.push(out)
  await run('pnpm', ['build', '--outDir', out], {
    cwd: repoRoot,
    env: {
      ...process.env,
      VITE_SUPABASE_URL: SUPABASE_ORIGIN,
      VITE_SUPABASE_PUBLISHABLE_KEY: 'fixture-anon-key',
      VITE_VAPID_PUBLIC_KEY: vapidKey,
      QUEST_DEPLOY: '0',
      QUEST_BUNDLE_REPORT: '0',
    },
    maxBuffer: 8 * 1024 * 1024,
  })
  return out
}

const pushDist = await fixtureBuild('fixture-vapid-public-key')
const noKeyDist = process.env.QUEST_TEST_DIST ?? (await fixtureBuild(''))

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
}
const MOUNTS = [
  ['/quest/', pushDist],
  ['/quest-nokey/', noKeyDist],
]

const server = createServer(async (req, res) => {
  const path = req.url?.split('?')[0] ?? '/'
  const mount = MOUNTS.find(([prefix]) => path.startsWith(prefix))
  if (!mount) {
    res.writeHead(404)
    res.end('not found')
    return
  }
  const [prefix, dist] = mount
  const rel = path.slice(prefix.length)
  const file = join(dist, rel === '' ? 'index.html' : rel)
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
const pushUrl = `${origin}/quest/`
const noKeyUrl = `${origin}/quest-nokey/`

function check(name, value) {
  if (!value) throw new Error(name)
}

const PERSON_ID = '99999999-4321-4321-4321-432143214321'
const TEAM = {
  id: '11111111-4321-4321-4321-432143214321',
  join_code: 'FIXT',
  color: '#2563eb',
  name: 'Fixture Team',
  captain_person_id: null,
  created_at: '2026-12-01T00:00:00Z',
}
const ENDPOINT = 'https://push.example/fixture-endpoint'

let peopleRows = new Map()
let pushSaves = []
let notificationEvents = []
let joinedName = 'Chase K.'

function resetMockState() {
  peopleRows = new Map()
  pushSaves = []
  notificationEvents = []
  joinedName = 'Chase K.'
  joinTeamId = TEAM.id
}

// A scenario can join without a seat (joinTeamId = null) to land on the pool
// screen, which is where the footer action row lives.
let joinTeamId = TEAM.id

function makePerson(id, name) {
  return {
    id,
    name,
    name_key: name.toLowerCase(),
    team_id: joinTeamId,
    small_team: false,
    created_at: '2026-12-09T00:00:00Z',
  }
}

const gameState = {
  id: 1,
  game_start: null,
  ended_at: null,
  votes_open_at: null,
  soft_limit_minutes: 60,
  hard_limit_minutes: 90,
  max_penalty: 50,
  test_mode: false,
  start_lat: null,
  start_lng: null,
  start_accuracy: null,
  frostbyte_interval_minutes: 10,
  results_exported_at: null,
}

// A score alert that is always eligible: future-dated so it beats the store's
// join watermark, sticky-free so it toasts, and never expired.
function scoreEvent() {
  return {
    id: 1,
    kind: 'score-update',
    title: 'Scores updated',
    body: 'Fixture Team scored 10.',
    route: 'scoreboard',
    audience: 'all',
    person_id: null,
    team_id: null,
    exclude_person_id: null,
    important: true,
    sticky: false,
    created_at: new Date(Date.now() + 5000).toISOString(),
    expires_at: 'infinity',
  }
}

async function openApp(browser, url, { permission = 'default', grant = true, userAgent } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    colorScheme: 'light',
    ...(userAgent ? { userAgent } : {}),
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
      'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    if (u.pathname === '/functions/v1/host-op') {
      const body = req.postDataJSON() ?? {}
      if (body.action === 'join-person') {
        joinedName = body.name ?? joinedName
        const row = peopleRows.get(PERSON_ID) ?? makePerson(PERSON_ID, joinedName)
        row.name = joinedName
        peopleRows.set(PERSON_ID, row)
        return route.fulfill({
          status: 200,
          headers: h,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            action: 'join-person',
            personId: PERSON_ID,
            name: row.name,
            teamId: row.team_id,
            created: true,
          }),
        })
      }
      if (body.action === 'save-push-subscription') {
        pushSaves.push(body)
        return route.fulfill({
          status: 200,
          headers: h,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, action: body.action }),
        })
      }
      return route.fulfill({
        status: 200,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, action: body.action }),
      })
    }
    if (u.pathname === '/rest/v1/people') {
      return route.fulfill({
        status: 200,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify(peopleRows.get(PERSON_ID) ?? null),
      })
    }
    if (u.pathname === '/rest/v1/teams') {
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
      return route.fulfill({
        status: 200,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify([gameState]),
      })
    }
    if (u.pathname === '/rest/v1/notification_events') {
      return route.fulfill({
        status: 200,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify(notificationEvents),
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
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      const [jref, ref, tpc, event, payload] = Array.isArray(m)
        ? m
        : [m.join_ref, m.ref, m.topic, m.event, m.payload]
      const reply = { status: 'ok', response: {} }
      if (event === 'phx_join') {
        // The server ack must echo the client's postgres_changes bindings.
        const bindings = (payload?.config?.postgres_changes ?? []).map((f, i) => ({
          id: i + 1,
          ...f,
        }))
        reply.response = { status: 'ok', postgres_changes: bindings }
      }
      ws.send(
        JSON.stringify(
          Array.isArray(m)
            ? [jref, ref, tpc, 'phx_reply', reply]
            : { topic: tpc, ref, join_ref: jref, event: 'phx_reply', payload: reply }
        )
      )
    })
  })
  const page = await context.newPage()
  await page.addInitScript(
    ({ permission, grant }) => {
      // One boot per context: the reload scenarios exist to prove persistence.
      if (!sessionStorage.getItem('csh-push-prompt-boot')) {
        sessionStorage.setItem('csh-push-prompt-boot', '1')
        localStorage.removeItem('csh-session')
      }
      const probe = { permission, grant, requested: 0, subscribed: 0, registered: 0 }
      window.__push = probe
      let subscription = null
      const makeSubscription = () => ({
        endpoint: 'https://push.example/fixture-endpoint',
        toJSON: () => ({
          endpoint: 'https://push.example/fixture-endpoint',
          keys: { p256dh: 'fixture-p256dh', auth: 'fixture-auth' },
        }),
        unsubscribe: async () => {
          subscription = null
          return true
        },
      })
      const registration = {
        scope: '/quest/',
        pushManager: {
          getSubscription: async () => subscription,
          subscribe: async () => {
            probe.subscribed++
            subscription = makeSubscription()
            return subscription
          },
        },
      }
      const serviceWorker = {
        register: async () => {
          probe.registered++
          return registration
        },
        ready: Promise.resolve(registration),
        getRegistration: async () => registration,
        addEventListener() {},
        removeEventListener() {},
      }
      Object.defineProperty(Navigator.prototype, 'serviceWorker', {
        configurable: true,
        get: () => serviceWorker,
      })
      Object.defineProperty(window, 'PushManager', {
        configurable: true,
        value: function PushManager() {},
      })
      Object.defineProperty(window, 'Notification', {
        configurable: true,
        value: {
          get permission() {
            return probe.permission
          },
          requestPermission: async () => {
            probe.requested++
            probe.permission = probe.grant ? 'granted' : 'denied'
            return probe.permission
          },
        },
      })
      // The in-app alert path re-syncs on a visibility change; drive that
      // without a real background tab.
      window.__docHidden = false
      Object.defineProperty(Document.prototype, 'hidden', {
        configurable: true,
        get: () => Boolean(window.__docHidden),
      })
    },
    { permission, grant }
  )
  await page.goto(url)
  return { context, page }
}

async function joinGame(page) {
  await page.locator('#person-name').waitFor()
  await page.fill('#person-name', joinedName)
  await page.click('main form button[type="submit"]')
  await page.locator('header.top-bar').waitFor()
}

// An unseated player lands on the pool screen, which renders no shell bars.
async function joinPool(page) {
  await page.locator('#person-name').waitFor()
  await page.fill('#person-name', joinedName)
  await page.click('main form button[type="submit"]')
  await page.locator('main h1').filter({ hasText: 'in the pool' }).waitFor()
}

async function openNotifications(page) {
  await page.getByRole('button', { name: 'Game menu' }).click()
  await page.getByRole('button', { name: 'Notifications', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Notifications' })
  await dialog.waitFor()
  return dialog
}

// P-1621: the card is fixed over the bottom of the page. While it is up the
// footer action row must step above it, so Notifications and Host setup stay
// fully tappable instead of being covered.
async function footerChecks(page, tag) {
  const layout = await page.evaluate(() => {
    const card = document.querySelector('section.push-prompt')?.getBoundingClientRect()
    const row = document.querySelector('.report-footer')
    const links = [...(row?.querySelectorAll('button') ?? [])]
    const boxes = links.map((el) => {
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return {
        label: el.textContent.trim(),
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        height: Math.round(r.height),
        inViewport: r.top >= 0 && r.bottom <= innerHeight,
        hit: !!hit && (hit === el || el.contains(hit)),
        intercepted: hit
          ? hit.closest('section.push-prompt')
            ? 'the prompt card'
            : hit.tagName
          : 'nothing',
      }
    })
    return {
      labels: boxes.map((b) => b.label),
      boxes,
      cardTop: card ? Math.round(card.top) : null,
      rowBottom: boxes.length ? Math.max(...boxes.map((b) => b.bottom)) : null,
    }
  })
  check(
    `${tag}: the footer row carries Notifications and Host setup (${layout.labels.join(', ')})`,
    ['Notifications', 'Host setup'].every((label) => layout.labels.includes(label))
  )
  for (const box of layout.boxes) {
    check(
      `${tag}: ${box.label} is fully tappable while the prompt is up (${box.hit ? 'hit' : `intercepted by ${box.intercepted}`})`,
      box.hit && box.inViewport
    )
    check(`${tag}: ${box.label} keeps a 44px target (${box.height})`, box.height >= 44)
  }
  check(
    `${tag}: the footer row clears the prompt (${layout.rowBottom} <= ${layout.cardTop})`,
    layout.rowBottom !== null && layout.cardTop !== null && layout.rowBottom <= layout.cardTop
  )
  console.log(
    `  ${tag}: footer row ends at ${layout.rowBottom}px, prompt starts at ${layout.cardTop}px`
  )
}

async function promptChecks(page, tag) {
  const prompt = page.locator('section.push-prompt')
  await prompt.waitFor()
  const probe = await page.evaluate(() => ({ ...window.__push }))
  check(`${tag}: no permission request before the tap (${probe.requested})`, probe.requested === 0)
  check(
    `${tag}: prompt names the opt-in (${await prompt.locator('h2').textContent()})`,
    (await prompt.locator('h2').textContent()).includes('Get alerts when the app is closed')
  )
  const layout = await page.evaluate(() => {
    const card = document.querySelector('section.push-prompt')?.getBoundingClientRect()
    const nav = document.querySelector('footer.bottom-nav')?.getBoundingClientRect()
    const box = (name) => {
      const el = [...document.querySelectorAll('section.push-prompt button')].find(
        (b) => b.textContent.trim() === name
      )
      const r = el?.getBoundingClientRect()
      return r ? { w: r.width, h: r.height } : null
    }
    return {
      scrollW: document.documentElement.scrollWidth,
      innerW: innerWidth,
      card: card && { bottom: card.bottom, left: card.left, right: card.right },
      navTop: nav?.top ?? null,
      enable: box('Enable alerts'),
      later: box('Not now'),
    }
  })
  check(
    `${tag}: no horizontal overflow (${layout.scrollW} > ${layout.innerW})`,
    layout.scrollW <= layout.innerW
  )
  check(
    `${tag}: prompt stays inside the viewport`,
    layout.card.left >= 0 && layout.card.right <= layout.innerW
  )
  check(
    `${tag}: Enable is a 44px target (${layout.enable?.h})`,
    layout.enable && layout.enable.h >= 44
  )
  check(
    `${tag}: Not now is a 44px target (${layout.later?.h})`,
    layout.later && layout.later.h >= 44
  )
  check(
    `${tag}: prompt clears the bottom nav (${layout.card.bottom} <= ${layout.navTop})`,
    layout.navTop === null || layout.card.bottom <= layout.navTop + 1
  )
}

async function enabledChecks(page, tag) {
  const probe = await page.evaluate(() => ({ ...window.__push }))
  check(`${tag}: permission requested from the click (${probe.requested})`, probe.requested === 1)
  check(`${tag}: subscribed (${probe.subscribed})`, probe.subscribed === 1)
  check(`${tag}: one subscription saved (${pushSaves.length})`, pushSaves.length === 1)
  const save = pushSaves[0] ?? {}
  check(
    `${tag}: save carries the subscription and level (${JSON.stringify(save.level)})`,
    save.action === 'save-push-subscription' &&
      save.personId === PERSON_ID &&
      save.level === 'important' &&
      save.host === false &&
      save.subscription?.endpoint === ENDPOINT
  )
  const stored = await page.evaluate(
    (pid) => ({
      level: localStorage.getItem('cq:alert-level'),
      prompt: localStorage.getItem(`cq:push-prompt:${pid}`),
    }),
    PERSON_ID
  )
  check(`${tag}: alert level persisted (${stored.level})`, stored.level === 'important')
  check(`${tag}: the answer is remembered (${stored.prompt})`, stored.prompt === 'pre:enabled')
}

async function panelEnabledChecks(page, tag) {
  const dialog = await openNotifications(page)
  check(
    `${tag}: panel reflects the subscription`,
    (await dialog.getByRole('button', { name: 'Turn off background alerts' }).count()) === 1
  )
  check(
    `${tag}: panel shows the enabled level`,
    (await dialog.locator('select').inputValue()) === 'important'
  )
  await page.getByRole('button', { name: 'Done' }).click()
  await dialog.waitFor({ state: 'detached' })
}

async function declineChecks(page, tag) {
  await page.getByRole('button', { name: 'Not now' }).click()
  await page.locator('section.push-prompt').waitFor({ state: 'detached' })
  const stored = await page.evaluate(
    (pid) => localStorage.getItem(`cq:push-prompt:${pid}`),
    PERSON_ID
  )
  check(`${tag}: decline is remembered (${stored})`, stored === 'pre:declined')
  await page.reload()
  await page.locator('header.top-bar').waitFor()
  await page.waitForTimeout(500)
  check(
    `${tag}: no re-prompt after reload`,
    (await page.locator('section.push-prompt').count()) === 0
  )
  const dialog = await openNotifications(page)
  check(
    `${tag}: settings stay available after a decline`,
    (await dialog.getByRole('button', { name: 'Enable background alerts' }).count()) === 1
  )
  await page.getByRole('button', { name: 'Done' }).click()
}

async function noKeyChecks(page, tag) {
  const probe = await page.evaluate(() => ({ ...window.__push }))
  check(`${tag}: no service worker registered (${probe.registered})`, probe.registered === 0)
  check(
    `${tag}: no prompt without a VAPID key`,
    (await page.locator('section.push-prompt').count()) === 0
  )
  const dialog = await openNotifications(page)
  const text = await dialog.textContent()
  check(
    `${tag}: panel explains the build is unconfigured`,
    text.includes('Background alerts aren’t configured for this build.')
  )
  check(
    `${tag}: panel points at in-app alerts`,
    text.includes('You can still see alerts while the app is open.')
  )
  await page.getByRole('button', { name: 'Done' }).click()
}

async function deniedChecks(page, tag) {
  const prompt = page.locator('section.push-prompt')
  await prompt.waitFor()
  check(
    `${tag}: blocked permission is explained`,
    (await prompt.textContent()).includes('Notifications are blocked for this site')
  )
  check(
    `${tag}: no Enable button when the browser blocks it`,
    (await prompt.getByRole('button', { name: 'Enable alerts' }).count()) === 0
  )
  await prompt.getByRole('button', { name: 'Got it' }).click()
  await prompt.waitFor({ state: 'detached' })
  await page.waitForTimeout(500)
  await page.evaluate(() => {
    window.__docHidden = true
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(100)
  await page.evaluate(() => {
    window.__docHidden = false
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.getByText('Scores updated').waitFor()
  check(`${tag}: in-app toast still arrives`, await page.getByText('Scores updated').isVisible())
  check(
    `${tag}: unread indicator still works`,
    (await page.getByRole('button', { name: 'Scores, unread activity' }).count()) === 1
  )
}

let failed = 0
const launchers = [
  ['chromium', chromium, process.env.CHROME_BIN],
  ['firefox', firefox, undefined],
]
try {
  for (const [type, impl, executablePath] of launchers) {
    if (browserFilter && type !== browserFilter) continue
    const browser = await impl.launch(executablePath ? { executablePath } : {})
    try {
      const scenarios = [
        {
          name: `${type} enable`,
          run: async (tag, page) => {
            notificationEvents = []
            check(
              `${tag}: no prompt before joining`,
              (await page.locator('section.push-prompt').count()) === 0
            )
            await joinGame(page)
            await promptChecks(page, tag)
            await page.getByRole('button', { name: 'Enable alerts' }).click()
            await page.locator('section.push-prompt').waitFor({ state: 'detached' })
            await enabledChecks(page, tag)
            await panelEnabledChecks(page, tag)
            await page.reload()
            await page.locator('header.top-bar').waitFor()
            await page.waitForTimeout(500)
            check(
              `${tag}: no re-prompt after enabling`,
              (await page.locator('section.push-prompt').count()) === 0
            )
          },
        },
        {
          name: `${type} decline`,
          run: async (tag, page) => {
            notificationEvents = []
            await joinGame(page)
            await page.locator('section.push-prompt').waitFor()
            await declineChecks(page, tag)
          },
        },
        {
          name: `${type} install`,
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
          run: async (tag, page) => {
            notificationEvents = []
            await joinGame(page)
            const prompt = page.locator('section.push-prompt')
            await prompt.waitFor()
            const text = await prompt.textContent()
            check(
              `${tag}: iOS guidance instead of a dead button`,
              text.includes('Add to Home Screen')
            )
            check(
              `${tag}: no Enable button in a Safari tab`,
              (await prompt.getByRole('button', { name: 'Enable alerts' }).count()) === 0
            )
          },
        },
        {
          name: `${type} pool footer`,
          run: async (tag, page) => {
            joinTeamId = null
            await joinPool(page)
            await page.locator('section.push-prompt').waitFor()
            await footerChecks(page, `${tag} light`)
            await page.emulateMedia({ colorScheme: 'dark' })
            await page.waitForTimeout(100)
            await footerChecks(page, `${tag} dark`)
            await page.getByRole('button', { name: 'Not now' }).click()
            await page.locator('section.push-prompt').waitFor({ state: 'detached' })
            check(
              `${tag}: the row returns to the bottom once the prompt is dismissed`,
              await page.evaluate(() => {
                const row = document.querySelector('.report-footer')?.getBoundingClientRect()
                return row ? row.bottom > innerHeight - 120 : false
              })
            )
          },
        },
        {
          name: `${type} no key`,
          url: noKeyUrl,
          run: async (tag, page) => {
            notificationEvents = []
            await joinGame(page)
            await page.waitForTimeout(500)
            await noKeyChecks(page, tag)
          },
        },
        {
          name: `${type} denied`,
          permission: 'denied',
          grant: false,
          run: async (tag, page) => {
            notificationEvents = [scoreEvent()]
            await joinGame(page)
            await page.waitForTimeout(800)
            await deniedChecks(page, tag)
          },
        },
      ]
      for (const scenario of scenarios) {
        resetMockState()
        let pageRef = null
        try {
          const { context, page } = await openApp(browser, scenario.url ?? pushUrl, {
            permission: scenario.permission ?? 'default',
            grant: scenario.grant ?? true,
            userAgent: scenario.userAgent,
          })
          pageRef = page
          await scenario.run(scenario.name, page)
          await context.close()
          console.log(`ok ${scenario.name}`)
        } catch (e) {
          failed++
          console.error(`FAIL ${scenario.name}: ${e.message.split('\n')[0]}`)
          try {
            if (pageRef) {
              console.error(
                '  buttons:',
                JSON.stringify(await pageRef.locator('button:visible').allTextContents()).slice(
                  0,
                  400
                )
              )
              console.error(
                '  storage:',
                JSON.stringify(
                  await pageRef.evaluate(() => ({
                    session: localStorage.getItem('csh-session'),
                    prompt: Object.keys(localStorage).filter((k) =>
                      k.startsWith('cq:push-prompt:')
                    ),
                    level: localStorage.getItem('cq:alert-level'),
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
} finally {
  server.close()
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
}
if (failed) {
  console.error(`${failed} scenario(s) failed`)
  process.exit(1)
}
console.log('push-prompt browser suite: passed')
process.exit(0)
