// Browser regression for the P-1529 quiz ballot. Fixture build + mocked
// Supabase REST/functions/realtime; what the unit and SQL suites cannot cover:
//   - the feed entry point appears only while the host's ballot is open;
//   - the ballot is a modal dialog (Escape works, the page behind is inert);
//   - one set per step: progress text, per-set picking, Back/Next, and the
//     final submit disabled until the set is picked;
//   - every candidate can be inspected BEFORE picking: a photo opens at full
//     size, a video plays with its own controls, both from their own 44px
//     button (a tap on a thumbnail never casts a vote);
//   - the final confirm, the request body, the submitted state, and the feed
//     closing its own entry point afterwards.
//
// Fixture build (the harness intercepts Supabase; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/ballot.browser.mjs
//   node tests/browser/ballot.browser.mjs --browser chromium|firefox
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

const { chromium, firefox } = await loadPlaywright()

const APP_PATH = '/quest/'
const VOTES_OPEN_AT = '2026-12-23T14:00:00Z'
const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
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
const origin = `http://127.0.0.1:${server.address().port}`
const appUrl = `${origin}${APP_PATH}`
const SUPABASE_ORIGIN = 'http://127.0.0.1:46150'

function check(name, value) {
  if (!value) throw new Error(name)
}

const RED = '11111111-4321-4321-4321-432143214321'
const SNOW = '22222222-4321-4321-4321-432143214321'
const ME = 'a1111111-4321-4321-4321-432143214321'
const RIVAL = 'b2222222-4321-4321-4321-432143214321'
const SECOND = 'b2222222-4321-4321-4321-000000000002'
const TASK_A = 'c1111111-4321-4321-4321-000000000001'
const TASK_B = 'c1111111-4321-4321-4321-000000000002'
const BONUS_A = 'd1111111-4321-4321-4321-000000000001'
const BONUS_B = 'd1111111-4321-4321-4321-000000000002'
const SUB_OWN = 'e1111111-4321-4321-4321-000000000001'
const SUB_A = 'e1111111-4321-4321-4321-000000000002'
const SUB_B = 'e1111111-4321-4321-4321-000000000003'
const PHOTO = 'f1111111-4321-4321-4321-000000000001'
const VIDEO = 'f1111111-4321-4321-4321-000000000002'

const TEAMS = [
  {
    id: RED,
    join_code: 'FIXT',
    color: '#2563eb',
    name: 'Fixture Team',
    captain_person_id: null,
    mascot_key: 'elf',
    created_at: '2026-12-01T00:00:00Z',
  },
  {
    id: SNOW,
    join_code: 'SCND',
    color: '#a61b1b',
    name: 'Second Team',
    captain_person_id: null,
    mascot_key: 'elf',
    created_at: '2026-12-01T00:00:00Z',
  },
]
const PEOPLE = [
  { id: ME, name: 'Ada', name_key: 'ada', team_id: RED },
  { id: RIVAL, name: 'Rita', name_key: 'rita', team_id: SNOW },
  { id: SECOND, name: 'Rory', name_key: 'rory', team_id: SNOW },
]
const task = (id, title) => ({
  id,
  title,
  category: 'sightings',
  difficulty: 'easy',
  points: 10,
  description: '',
  votable: true,
  lat: null,
  lng: null,
  created_at: '2026-12-01T00:00:00Z',
})
const TASKS = [task(TASK_A, 'Best decoration'), task(TASK_B, 'Best snowman')]
const SUBMISSIONS = [
  {
    id: SUB_OWN,
    team_id: RED,
    task_id: TASK_A,
    person_id: ME,
    person_name: 'Ada',
    status: 'approved',
    revision: 1,
    created_at: '2026-12-23T12:01:00Z',
  },
  {
    id: SUB_A,
    team_id: SNOW,
    task_id: TASK_A,
    person_id: RIVAL,
    person_name: 'Rita',
    status: 'approved',
    revision: 1,
    created_at: '2026-12-23T12:05:00Z',
  },
  {
    id: SUB_B,
    team_id: SNOW,
    task_id: TASK_B,
    person_id: SECOND,
    person_name: 'Rory',
    status: 'approved',
    revision: 1,
    created_at: '2026-12-23T12:06:00Z',
  },
]
const MEDIA = [
  {
    id: PHOTO,
    submission_id: SUB_A,
    type: 'image',
    storage_path: 'evidence/rita/decoration.jpg',
    created_at: '2026-12-23T12:05:00Z',
  },
  {
    id: VIDEO,
    submission_id: SUB_B,
    type: 'video',
    storage_path: 'evidence/rory/snowman.mp4',
    created_at: '2026-12-23T12:06:00Z',
  },
]
const BONUSES = [
  {
    id: 'd1111111-4321-4321-4321-000000000003',
    name: 'Best decoration (automatic)',
    description: '',
    points: 10,
    rule_type: 'vote',
    active: true,
    automatic_vote: true,
    ballot_selected: false,
    creation_order: 1,
    config: { task_id: TASK_A },
    vote_round: 0,
  },
  {
    id: BONUS_A,
    name: 'Decoration winner',
    description: '',
    points: 25,
    rule_type: 'vote',
    active: true,
    automatic_vote: false,
    ballot_selected: true,
    creation_order: 3,
    config: { task_id: TASK_A },
    vote_round: 1,
  },
  {
    id: BONUS_B,
    name: 'Best snowman',
    description: '',
    points: 10,
    rule_type: 'vote',
    active: true,
    automatic_vote: true,
    ballot_selected: true,
    creation_order: 2,
    config: { task_id: TASK_B },
    vote_round: 1,
  },
]

// 1x1 transparent PNG so the full-size viewer gets real bytes.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64'
)

function tableRows(path, emptyBallot, hostClock) {
  switch (path) {
    case '/rest/v1/teams':
      return TEAMS
    case '/rest/v1/people':
      return PEOPLE
    case '/rest/v1/tasks':
      return TASKS
    case '/rest/v1/submissions':
      return emptyBallot ? [] : SUBMISSIONS
    case '/rest/v1/media':
      return emptyBallot ? [] : MEDIA
    case '/rest/v1/bonuses':
      return BONUSES
    case '/rest/v1/bonus_awards':
      return []
    case '/rest/v1/vote_ballots':
      return []
    case '/rest/v1/categories':
      return [{ name: 'sightings', display_order: 1 }]
    case '/rest/v1/notification_events':
      return emptyBallot
        ? [
            {
              id: 1,
              kind: 'vote-open',
              title: 'Voting is open',
              body: 'Best decoration',
              route: 'feed',
              audience: 'seated',
              person_id: null,
              team_id: null,
              exclude_person_id: null,
              important: true,
              sticky: true,
              created_at: VOTES_OPEN_AT,
              expires_at: 'infinity',
            },
          ]
        : []
    case '/rest/v1/bug_reports':
    case '/rest/v1/narrator_posts':
      return []
    case '/rest/v1/game_state':
      return [
        {
          id: 1,
          game_start: '2026-12-23T12:00:00Z',
          ended_at: '2026-12-23T13:00:00Z',
          soft_limit_minutes: 60,
          hard_limit_minutes: 90,
          max_penalty: 50,
          test_mode: false,
          votes_open_at: VOTES_OPEN_AT,
          results_exported_at: null,
          ...hostClock,
        },
      ]
    default:
      return []
  }
}

// PostgREST `eq.` filters matter here: the app re-reads its own person row
// with maybeSingle(), which errors if the fixture answers with every row.
function restBody(path, u, emptyBallot, hostClock) {
  if (u.searchParams.has('or') && path !== '/rest/v1/notification_events') return []
  return tableRows(path, emptyBallot, hostClock).filter((row) =>
    [...u.searchParams].every(([key, value]) => {
      if (!value.startsWith('eq.')) return true
      return String(row[key]) === value.slice(3).replace(/^"|"$/g, '')
    })
  )
}

async function openFixture(
  browserType,
  browser,
  width,
  colorScheme,
  { emptyBallot = false, hostClock } = {}
) {
  const captured = []
  const context = await browser.newContext({
    viewport: { width, height: 844 },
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
    if (u.pathname.startsWith('/storage/v1/object/public/')) {
      const video = u.pathname.endsWith('.mp4')
      return route.fulfill({
        status: 200,
        headers,
        contentType: video ? 'video/mp4' : 'image/png',
        body: video ? Buffer.alloc(0) : PIXEL,
      })
    }
    if (u.pathname === '/functions/v1/host-op') {
      const body = req.postDataJSON() ?? {}
      captured.push(body)
      if (body.action === 'join-person') {
        return fulfill({
          ok: true,
          action: body.action,
          personId: ME,
          name: 'Ada',
          teamId: RED,
          created: false,
        })
      }
      if (body.action === 'submit-ballot') {
        return fulfill({
          ok: true,
          action: 'submit-ballot',
          picks: body.picks?.length ?? 0,
          tasks: 2,
        })
      }
      if (body.action === 'clock-stop' && hostClock) {
        hostClock.ended_at = '2026-12-23T13:00:00Z'
        hostClock.votes_open_at = VOTES_OPEN_AT
        return fulfill({ ok: true, action: body.action, ended_at: hostClock.ended_at })
      }
      if (body.action === 'close-votes' && hostClock) {
        hostClock.votes_open_at = null
        hostClock.results_finalised_at = '2026-12-23T13:10:00Z'
        return fulfill({ ok: true, action: body.action, closed: 2, ballots: 0, results: [] })
      }
      return fulfill({ ok: true, action: body.action })
    }
    if (u.pathname.startsWith('/rest/v1/'))
      return fulfill(restBody(u.pathname, u, emptyBallot, hostClock))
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
        const reply = { status: 'ok', response: { status: 'ok', postgres_changes: bindings } }
        return ws.send(
          JSON.stringify(
            Array.isArray(m)
              ? [jref, ref, tpc, 'phx_reply', reply]
              : { topic: tpc, ref, join_ref: jref, event: 'phx_reply', payload: reply }
          )
        )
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
  if (!emptyBallot && !hostClock) {
    await context.addInitScript(
      ({ teamId, personId, personName }) => {
        localStorage.setItem(
          'csh-session',
          JSON.stringify({ teamCode: null, teamId, personId, personName })
        )
      },
      { teamId: RED, personId: ME, personName: 'Ada' }
    )
  }
  const page = await context.newPage()
  await page.clock.setFixedTime(new Date('2026-12-23T14:11:00Z'))
  // A thrown component error is invisible in a bare assertion message; keep
  // the last few page errors so a failure says why.
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('/realtime/v1/websocket')) {
      pageErrors.push(m.text())
    }
  })
  await page.goto(appUrl)
  if (emptyBallot) {
    await page.getByLabel('Your name').fill('Ada')
    await page.getByRole('button', { name: 'Join', exact: true }).click()
    await page.getByRole('button', { name: /That's me.*sign in/ }).click()
  }
  if (!hostClock) await page.getByRole('button', { name: 'Skip tutorial', exact: true }).click()
  return { context, page, captured, pageErrors }
}

const targetOk = (page, sel) =>
  page.$eval(sel, (el) => {
    const r = el.getBoundingClientRect()
    return r.height >= 44 && r.width >= 44
  })

async function scenarioBallot(env) {
  const { tag } = env
  const { context, page, captured } = await openFixture(env.type, env.browser, env.width, env.theme)
  try {
    // ---- entry point -----------------------------------------------------
    await page.locator('button.nav-item', { hasText: 'Feed' }).click()
    await page.locator('[data-thread-key]').first().waitFor()
    await page.reload()
    const take = page.getByRole('button', { name: 'Take the ballot' })
    await take.waitFor()
    check(
      `${tag}: the feed offers the ballot while the host has it open`,
      await targetOk(page, '.ballot-call .btn')
    )
    await take.click()

    const panel = page.locator('dialog.ballot')
    await panel.waitFor()
    check(
      `${tag}: the ballot is a modal dialog (Escape + focus containment)`,
      await panel.evaluate((el) => el.matches(':modal'))
    )
    const behind = page.locator('button.nav-item', { hasText: 'Feed' })
    check(
      `${tag}: the background navigation cannot take focus`,
      await behind.evaluate((el) => {
        el.focus()
        return Boolean(document.activeElement?.closest('dialog.ballot'))
      })
    )
    await behind.evaluate((el) => {
      el.addEventListener('click', () => (el.dataset.ballotClick = 'true'), { once: true })
    })
    const navBox = await behind.boundingBox()
    check(`${tag}: the background navigation has a touch target`, navBox !== null)
    await page.mouse.click(navBox.x + navBox.width / 2, navBox.y + navBox.height / 2)
    check(
      `${tag}: the modal blocks pointer input to background navigation`,
      (await behind.getAttribute('data-ballot-click')) === null
    )
    check(
      `${tag}: the panel starts on set 1 of 2`,
      (await page.locator('.ballot [role="status"]').first().innerText()).includes('Set 1 of 2')
    )

    // ---- photo preview, then pick ---------------------------------------
    const viewer = page.locator('dialog.preview')
    check(
      `${tag}: the unopened preview is present but hidden`,
      await viewer.evaluate((el) => !el.open && getComputedStyle(el).display === 'none')
    )
    const viewPhoto = page.getByRole('button', { name: /View photo from Rita, full size/ })
    check(`${tag}: the photo has its own preview target`, await targetOk(page, '.media-btn'))
    await viewPhoto.click()
    await viewer.waitFor()
    const photo = await page.evaluate(() => {
      const img = document.querySelector('dialog.preview img.preview-media')
      return img ? { src: img.currentSrc || img.src, alt: img.alt } : null
    })
    check(`${tag}: the photo opens at full size`, Boolean(photo))
    check(`${tag}: the full-size photo is the candidate's evidence`, /rita/i.test(photo.src))
    check(`${tag}: the full-size photo is described`, /Evidence from Rita/.test(photo.alt))
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
    check(
      `${tag}: Escape closes and hides the preview`,
      await viewer.evaluate((el) => !el.open && getComputedStyle(el).display === 'none')
    )
    check(
      `${tag}: inspecting an entry never picks it`,
      (await page.locator('.pick[aria-pressed="true"]').count()) === 0
    )

    const pickA = page.locator('.pick').first()
    await pickA.click()
    check(`${tag}: the pick marks the entry`, (await pickA.getAttribute('aria-pressed')) === 'true')
    check(
      `${tag}: progress counts the pick`,
      (await page.locator('.ballot [role="status"]').first().innerText()).includes('1 of 2 picked')
    )
    await page.getByRole('button', { name: 'Next set', exact: true }).click()
    check(
      `${tag}: the next step is set 2 of 2`,
      (await page.locator('.ballot [role="status"]').first().innerText()).includes('Set 2 of 2')
    )

    // ---- video preview --------------------------------------------------
    const playVideo = page.getByRole('button', { name: /Play video from Rory, full size/ })
    await playVideo.click()
    await viewer.waitFor()
    const video = await page.evaluate(() => {
      const el = document.querySelector('dialog.preview video.preview-media')
      return el ? { controls: el.controls, label: el.getAttribute('aria-label') } : null
    })
    check(`${tag}: the video opens in the viewer`, Boolean(video))
    check(`${tag}: the viewer video has its own controls`, video.controls === true)
    check(`${tag}: the viewer video is described`, /Evidence from Rory/.test(video.label))
    await page.getByRole('button', { name: 'Close preview', exact: true }).click()
    await viewer.waitFor({ state: 'hidden' })
    check(
      `${tag}: Close preview hides the closed video dialog`,
      await viewer.evaluate((el) => !el.open && getComputedStyle(el).display === 'none')
    )

    // ---- submit --------------------------------------------------------
    const next = page.getByRole('button', { name: 'Submit ballot', exact: true })
    check(`${tag}: the final step offers submit`, await next.isVisible())
    check(`${tag}: submit waits for the last set`, await next.isDisabled())
    await page.locator('.pick').first().click()
    check(`${tag}: submit unlocks once every set is picked`, await next.isEnabled())
    check(`${tag}: nothing submitted before the take`, captured.length === 0)
    page.once('dialog', (dialog) => dialog.accept())
    await next.click()
    await page.getByText('Your ballot is in. Thanks!').waitFor()
    const sent = captured.filter((body) => body.action === 'submit-ballot')
    check(`${tag}: one submit reached the server`, sent.length === 1)
    check(
      `${tag}: the ballot uses the selected bonus instead of the automatic fallback (${JSON.stringify(sent[0].picks)})`,
      sent[0].picks.length === 2 &&
        sent[0].picks.some((p) => p.bonusId === BONUS_A && p.submissionId === SUB_A) &&
        sent[0].picks.some((p) => p.bonusId === BONUS_B && p.submissionId === SUB_B)
    )
    check(`${tag}: the submitted person is the voter`, sent[0].personId === ME)

    // ---- submitted state -----------------------------------------------
    await page.getByRole('button', { name: 'Back to the feed', exact: true }).click()
    await page.locator('dialog.ballot').waitFor({ state: 'detached' })
    await page.getByText('Your ballot is in — thanks for voting.').waitFor()
    check(
      `${tag}: the feed stops offering the ballot`,
      (await page.getByRole('button', { name: 'Take the ballot' }).count()) === 0
    )
  } finally {
    await context.close()
  }
}

async function scenarioEmptyBallot(env) {
  const { context, page, captured } = await openFixture(
    env.type,
    env.browser,
    env.width,
    env.theme,
    {
      emptyBallot: true,
    }
  )
  try {
    const alert = page.getByRole('button', { name: 'Open Voting is open' })
    const explanation = page
      .locator('.ballot-call')
      .getByText('No entries to pick. Submit an empty ballot to mark yourself done.')
    await alert.tap()
    await page.waitForURL('**/#/feed')
    await explanation.waitFor()
    check(
      `${env.tag}: the alert brings the voting explanation into view`,
      await explanation.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return box.top >= 0 && box.bottom <= window.innerHeight
      })
    )
    await page.reload()
    await explanation.waitFor()
    await alert.tap()
    await page.waitForFunction(() => document.activeElement === document.querySelector('main h1'))

    await page.evaluate(() => localStorage.setItem('cq:alert-level', 'muted'))
    await page.reload()
    await explanation.waitFor()
    check(
      `${env.tag}: the empty voting card needs no alert to be visible`,
      !(await alert.isVisible())
    )
    await page.getByRole('button', { name: 'Take the ballot' }).click()
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByRole('button', { name: 'Submit empty ballot' }).click()
    await page.getByText('Your ballot is in. Thanks!').waitFor()
    check(
      `${env.tag}: a player with no eligible entries can still submit`,
      captured.some((r) => r.action === 'submit-ballot' && r.picks.length === 0)
    )
  } finally {
    await context.close()
  }
}

async function scenarioHostGate(env) {
  const hostClock = { ended_at: null, votes_open_at: null }
  const { context, page, captured } = await openFixture(
    env.type,
    env.browser,
    env.width,
    env.theme,
    {
      hostClock,
    }
  )
  try {
    const setup = page.getByRole('button', { name: 'Host setup', exact: true })
    const bonuses = page.getByRole('button', { name: /Bonuses & awards/ })
    const open = page.getByRole('button', { name: 'Open votes', exact: true })
    const close = page.getByRole('button', { name: 'Close votes & finalise', exact: true })
    const hint = page.getByText(/Voting opens automatically at the hard limit/)
    const openStatus = page.getByText(/Ballots are open\. Results finalise/)
    const closedStatus = page.getByText('Voting is closed. Results are finalised.', { exact: true })
    await setup.click()
    await page.getByLabel('Host code', { exact: true }).fill('fixture-host-code')
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await bonuses.click()
    await hint.waitFor()
    check(`${env.tag}: no manual voting switch before the clock stops`, (await open.count()) === 0)

    await page.getByRole('button', { name: /Host menu/ }).click()
    await page.getByRole('button', { name: /Gameplay/ }).click()
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByRole('button', { name: 'End game', exact: true }).click()
    await page.getByRole('button', { name: 'Manage voting' }).click()
    await openStatus.waitFor()
    check(
      `${env.tag}: clock-stop opens voting without an extra request`,
      (await close.isEnabled()) && !captured.some((r) => r.action === 'open-votes')
    )

    page.once('dialog', (dialog) => dialog.accept())
    await close.click()
    await closedStatus.waitFor()
    check(`${env.tag}: finalised voting cannot reopen`, (await open.count()) === 0)

    await page.reload()
    await setup.click()
    await bonuses.click()
    await closedStatus.waitFor()
    check(`${env.tag}: reload keeps voting finalised`, (await close.count()) === 0)
  } finally {
    await context.close()
  }
}

let failed = 0
for (const browserName of browserFilter ? [browserFilter] : ['chromium', 'firefox']) {
  const browserType = browserName === 'chromium' ? chromium : firefox
  const executablePath = browserName === 'chromium' ? process.env.CHROME_BIN : null
  const browser = await browserType.launch(executablePath ? { executablePath } : {})
  try {
    for (const width of [390]) {
      for (const theme of ['light']) {
        const env = {
          type: browserName,
          browser,
          width,
          theme,
          tag: `${browserName} ${width} ${theme}`,
          pageErrors: [],
        }
        try {
          await scenarioBallot(env)
          console.log(`✔ ${env.tag}: quiz ballot`)
          await scenarioEmptyBallot(env)
          console.log(`✔ ${env.tag}: fresh sign-in, sticky alert, and empty ballot after reload`)
          await scenarioHostGate(env)
          console.log(`✔ ${env.tag}: post-game host gate and immediate open/close status`)
        } catch (e) {
          failed += 1
          // Page errors explain an assertion far better than the assertion.
          const why = env.pageErrors.filter((t) => !/Failed to load resource/.test(t)).slice(-3)
          console.error(
            `✖ ${env.tag}: quiz ballot: ${e.message}${why.length ? ` [page: ${why.join(' | ')}]` : ''}`
          )
        }
      }
    }
  } finally {
    await browser.close()
  }
}
server.close()
if (failed > 0) {
  console.error(`${failed} check(s) failed`)
  process.exit(1)
}
console.log('quiz ballot: all checks passed')
