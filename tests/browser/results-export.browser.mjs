// Browser regression for the P-1526 results export and acknowledgement (fixture
// build, mocked Supabase REST and host-op).
//
// Fixture build:
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/results-export.browser.mjs [--browser chromium|firefox]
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function check(name, value) {
  if (!value) throw new Error(name)
}

const HOST_CODE = 'fixture-host-code-123'
const PERSON_ID = '99999999-4321-4321-4321-432143214321'
const FP = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
const GUARD_MESSAGE =
  'Results were not exported after the game ended — export first, or call reset with force'
const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString()

// Mutable mock state, reset before every scenario.
let game = null
let acked = false
let guardOn = false
let exportFailures = 0
let ackFailures = 0
let ackChanged = false
let scoreboardMissing = false
let mediaFiles = []
let capturedOps = []

const ARCHIVE_FOLDER = 'archive/2026-12-23T0130Z'
const MEDIA_SUBMISSION = '11111111-1111-4111-8111-111111111111'
const VIDEO_SUBMISSION = '22222222-2222-4222-8222-222222222222'
const BROKEN_SUBMISSION = '33333333-3333-4333-8333-333333333333'
// One photo, one extensionless video (real storage drops the extension), and
// one object the fixture serves as a 404 to exercise the per-file failure.
const ARCHIVED = [
  {
    bucket: 'images',
    path: `${ARCHIVE_FOLDER}/evidence/${MEDIA_SUBMISSION}/photo.jpg`,
    size: 2048,
    contentType: 'image/jpeg',
  },
  {
    bucket: 'media',
    path: `${ARCHIVE_FOLDER}/evidence/${VIDEO_SUBMISSION}/video`,
    size: 4096,
    contentType: 'video/webm',
  },
  {
    bucket: 'images',
    path: `${ARCHIVE_FOLDER}/evidence/${BROKEN_SUBMISSION}/photo.jpg`,
    size: 512,
    contentType: 'image/jpeg',
  },
]

function resetMockState() {
  game = null
  acked = false
  guardOn = false
  exportFailures = 0
  ackFailures = 0
  ackChanged = false
  scoreboardMissing = false
  mediaFiles = []
  capturedOps = []
}

function archive() {
  return {
    schema_version: '1',
    exported_at: new Date().toISOString(),
    fingerprint: FP,
    game: {
      game_start: game?.game_start ?? null,
      ended_at: game?.ended_at ?? null,
      soft_limit_minutes: 60,
      hard_limit_minutes: 90,
    },
    teams: [],
    people: [],
    categories: [],
    tasks: [],
    bonuses: [],
    submissions: [],
    bonus_awards: [],
    bonus_votes: [],
    vote_decisions: [],
    scoreboard: scoreboardMissing ? null : { teams: [], sweeps: [] },
  }
}

function expectedFilename() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `christmas-quest-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`
}

async function hostOp(body, fulfill) {
  capturedOps.push({ kind: body.action, body })
  switch (body.action) {
    case 'join-person':
      return fulfill({
        ok: true,
        action: body.action,
        personId: PERSON_ID,
        name: 'Chase K.',
        teamId: null,
        created: true,
      })
    case 'ping':
      return fulfill({ ok: true, action: body.action })
    case 'export-results':
      if (exportFailures > 0) {
        exportFailures -= 1
        return fulfill({ ok: false, error: 'Network hiccup' }, 500)
      }
      return fulfill({ ok: true, action: body.action, results: archive() })
    case 'archive-media':
      // P-1567: the same tap sweeps the buckets. Scenarios that are not about
      // media leave `mediaFiles` empty so the step reports an empty archive.
      return fulfill({
        ok: true,
        action: body.action,
        folder: mediaFiles.length ? ARCHIVE_FOLDER : null,
        moved: mediaFiles.length,
        failed: [],
        files: mediaFiles,
      })
    case 'acknowledge-results-export': {
      if (ackFailures > 0) {
        ackFailures -= 1
        return fulfill({ ok: false, error: 'Network hiccup' }, 500)
      }
      if (ackChanged) {
        return fulfill(
          {
            ok: false,
            error: 'Results changed since the export — export again',
            code: 'results_changed',
          },
          409
        )
      }
      if (body.fingerprint !== FP) {
        return fulfill(
          { ok: false, error: 'fingerprint must be the md5 returned by export-results' },
          400
        )
      }
      acked = true
      return fulfill({
        ok: true,
        action: body.action,
        exported_at: new Date().toISOString(),
        fingerprint: FP,
      })
    }
    case 'reset-game': {
      // Full reset from the stored setup: same P-1526 guard, then every
      // per-game row (people included) is gone.
      if (guardOn && game?.ended_at && !acked && body.force !== true) {
        return fulfill({ ok: false, error: GUARD_MESSAGE, code: 'results_not_exported' }, 409)
      }
      game = { ...game, game_start: null, ended_at: null, results_exported_at: null }
      acked = false
      return fulfill({
        ok: true,
        action: body.action,
        forced: body.force === true,
        teams: 0,
        categories: 0,
        tasks: 0,
        bonuses: 0,
        trivia: 8,
        phase: 'idle',
      })
    }
    default:
      return fulfill({ ok: false, error: `Unknown action: ${body.action}` })
  }
}

async function openFixture(browser, width) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    acceptDownloads: true,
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
    const fulfill = (body, status = 200) =>
      route.fulfill({
        status,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
    if (u.pathname === '/functions/v1/host-op') return hostOp(req.postDataJSON() ?? {}, fulfill)
    // P-1567: the archived media the phone saves. The broken object answers
    // 404 so the per-file failure path runs for real.
    if (u.pathname.startsWith('/storage/v1/object/public/')) {
      if (u.pathname.includes(BROKEN_SUBMISSION)) {
        return route.fulfill({ status: 404, headers: h, body: 'not found' })
      }
      const file = ARCHIVED.find((f) => u.pathname.endsWith(`/${f.bucket}/${f.path}`))
      return route.fulfill({
        status: file ? 200 : 404,
        headers: h,
        contentType: file?.contentType ?? 'application/octet-stream',
        body: file ? `bytes:${file.size}` : 'not found',
      })
    }
    if (u.pathname === '/rest/v1/rpc/get_onboarding_state') {
      return fulfill({
        cycle: 1,
        phase: 'none',
        version: 1,
        teamCount: 0,
        currentPickIndex: 0,
        serverTime: new Date().toISOString(),
        clockRunning: game?.game_start != null && game?.ended_at == null,
        attempt: null,
        offer: null,
        candidatesExhausted: false,
      })
    }
    const single = (req.headers().accept ?? '').includes('vnd.pgrst.object')
    if (u.pathname === '/rest/v1/game_state') {
      if (!game) return fulfill(single ? null : [])
      return fulfill(single ? game : [game])
    }
    if (u.pathname === '/rest/v1/people') {
      const person = { id: PERSON_ID, name: 'Chase K.', team_id: null }
      return fulfill(single ? person : [person])
    }
    return fulfill([])
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      const [jref, ref, topic, event] = Array.isArray(m) ? m : [m.join_ref, m.ref, m.topic, m.event]
      if (Array.isArray(m) || m.event) {
        const reply = { status: 'ok', response: { status: 'ok', postgres_changes: [] } }
        ws.send(
          JSON.stringify(
            Array.isArray(m)
              ? [jref, ref, topic, 'phx_reply', reply]
              : { topic, ref, join_ref: jref, event: 'phx_reply', payload: reply }
          )
        )
      }
    })
  })
  const page = await context.newPage()
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('csh-results-boot')) {
      sessionStorage.setItem('csh-results-boot', '1')
      localStorage.removeItem('csh-session')
    }
    // P-1567: record the media saves instead of letting the browser fire N
    // downloads (their names are what iOS saves). Off unless a scenario opts in.
    const realClick = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      if (Array.isArray(window.__mediaSaves) && this.hasAttribute('download')) {
        window.__mediaSaves.push({ name: this.download, href: this.href })
        return
      }
      return realClick.call(this)
    }
  })
  await page.goto(appUrl)
  return { context, page }
}

async function joinAndOpenClock(page) {
  await page.fill('#person-name', 'Chase K.')
  await page.click('main form button[type="submit"]')
  await page.waitForFunction(() => localStorage.getItem('csh-session') !== null)
  await page.getByRole('button', { name: 'Host setup' }).click()
  await page.locator('input[placeholder="Host code"]').waitFor()
  await page.fill('input[placeholder="Host code"]', HOST_CODE)
  await page.getByRole('button', { name: 'Unlock' }).click()
  await page.getByRole('button', { name: /^Gameplay\b/ }).click()
  await page.getByRole('heading', { name: 'Game clock', level: 3 }).waitFor()
}

async function saveDownload(download) {
  check(
    'download is named by the local export date',
    download.suggestedFilename() === expectedFilename()
  )
  const doc = JSON.parse(await readFile(await download.path(), 'utf8'))
  check(
    'download is the archive document',
    doc.schema_version === '1' && typeof doc.exported_at === 'string'
  )
  return doc
}

async function openGuardDialog(page) {
  await page.getByRole('button', { name: /Reset game/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Reset for a new game?' })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: 'Reset game', exact: true }).click()
  await dialog.getByText('Results were not exported after the game ended').waitFor()
  return dialog
}

async function guardStands(dialog, tag) {
  check(
    `${tag}: the forced reset is still offered`,
    await dialog.getByRole('button', { name: 'Reset anyway' }).isVisible()
  )
  check(
    `${tag}: the plain reset is not offered`,
    (await dialog.getByRole('button', { name: 'Reset game', exact: true }).count()) === 0
  )
}

async function scenarioExportFromCard(browser, tag) {
  game = {
    id: 1,
    game_start: minutesAgo(30),
    ended_at: null,
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    results_exported_at: null,
  }
  const { context, page } = await openFixture(browser, 393)
  try {
    await joinAndOpenClock(page)
    check(
      `${tag}: media is gated while the clock runs`,
      await page.getByRole('checkbox', { name: 'Media' }).isDisabled()
    )
    check(
      `${tag}: the gate says when it opens`,
      await page.getByText('Media: available after the game ends').first().isVisible()
    )
    const downloaded = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download', exact: true }).click()
    const doc = await saveDownload(await downloaded)
    check(`${tag}: the archive carries the clock`, doc.game.game_start === game.game_start)
    await page.getByText('Results saved to christmas-quest-').waitFor()
    check(
      `${tag}: a running game never sweeps the media`,
      !capturedOps.some((op) => op.kind === 'archive-media')
    )
    const acks = capturedOps.filter((op) => op.kind === 'acknowledge-results-export')
    check(
      `${tag}: the download is acknowledged with its fingerprint`,
      acks.length === 1 && acks[0].body.fingerprint === FP
    )
    check(`${tag}: the acknowledgement stamps the game`, acked)
  } finally {
    await context.close()
  }
}

async function scenarioGuardExport(browser, tag) {
  game = {
    id: 1,
    game_start: minutesAgo(120),
    ended_at: minutesAgo(30),
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    results_exported_at: null,
  }
  guardOn = true
  const { context, page } = await openFixture(browser, 320)
  try {
    await joinAndOpenClock(page)
    const dialog = await openGuardDialog(page)
    check(
      `${tag}: the guard offers export beside force`,
      await dialog.getByRole('button', { name: 'Download', exact: true }).isVisible()
    )
    await guardStands(dialog, `${tag} (guard open)`)

    await page.evaluate(() => {
      const real = URL.createObjectURL.bind(URL)
      URL.createObjectURL = () => {
        URL.createObjectURL = real
        throw new Error('Blob download blocked')
      }
    })
    await dialog.getByRole('button', { name: 'Download', exact: true }).click()
    await dialog.getByText('Blob download blocked').waitFor()
    check(
      `${tag}: a failed download is never acknowledged`,
      !capturedOps.some((op) => op.kind === 'acknowledge-results-export') && !acked
    )
    await guardStands(dialog, `${tag} (after blob failure)`)

    ackFailures = 1
    const firstDownload = page.waitForEvent('download')
    await dialog.getByRole('button', { name: 'Download', exact: true }).click()
    await firstDownload
    await dialog.getByText('Network hiccup').waitFor()
    check(`${tag}: a failed acknowledgement leaves the stamp unset`, !acked)
    await guardStands(dialog, `${tag} (after ack failure)`)

    ackChanged = true
    await dialog.getByRole('button', { name: 'Download', exact: true }).click()
    await dialog.getByText('Results changed since the export').waitFor()
    check(`${tag}: a changed archive refuses the acknowledgement`, !acked)
    await guardStands(dialog, `${tag} (after changed ack)`)
    ackChanged = false

    const downloaded = page.waitForEvent('download')
    await dialog.getByRole('button', { name: 'Download', exact: true }).click()
    await saveDownload(await downloaded)
    await dialog.getByText('Results saved to christmas-quest-').waitFor()
    check(
      `${tag}: the success notice is inside the dialog`,
      await dialog.getByText('Results saved to christmas-quest-').isVisible()
    )
    check(
      `${tag}: the guard prompt clears after acknowledgement`,
      !(await dialog.getByText('Results were not exported').isVisible())
    )
    check(
      `${tag}: force is no longer offered after acknowledgement`,
      (await dialog.getByRole('button', { name: 'Reset anyway' }).count()) === 0
    )
    check(
      `${tag}: the plain reset is offered after acknowledgement`,
      await dialog.getByRole('button', { name: 'Reset game', exact: true }).isVisible()
    )

    await dialog.getByRole('button', { name: 'Reset game', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    const resets = capturedOps.filter((op) => op.kind === 'reset-game')
    check(
      `${tag}: the reset ran unforced after acknowledgement`,
      resets.length === 2 && resets.every((op) => op.body.force === false)
    )
    // A full reset deletes every people row, so the host panel closes, this
    // device is signed out, and the join screen carries the notice. The host
    // code survives (#16) for the next setup session.
    await page.getByText('Game reset — everyone rejoins at the start.').waitFor()
    check(
      `${tag}: the full reset clears the local player session`,
      await page.evaluate(() => localStorage.getItem('csh-session') === null)
    )
    check(
      `${tag}: the host code survives the reset`,
      await page.evaluate(() => localStorage.getItem('csh-host-code') !== null)
    )
    check(`${tag}: the join screen is back`, await page.locator('#person-name').isVisible())
  } finally {
    await context.close()
  }
}

async function scenarioStandingsWarning(browser, tag) {
  game = {
    id: 1,
    game_start: minutesAgo(120),
    ended_at: minutesAgo(30),
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    results_exported_at: null,
  }
  guardOn = true
  scoreboardMissing = true
  const { context, page } = await openFixture(browser, 360)
  try {
    await joinAndOpenClock(page)
    const dialog = await openGuardDialog(page)
    const downloaded = page.waitForEvent('download')
    await dialog.getByRole('button', { name: 'Download', exact: true }).click()
    await saveDownload(await downloaded)
    await dialog.getByText('the standings could not be computed').waitFor()
    check(
      `${tag}: the standings warning is visible inside the dialog`,
      await dialog.getByText('Results saved to christmas-quest-').isVisible()
    )
    check(`${tag}: the acknowledged archive still allows the reset`, acked)
  } finally {
    await context.close()
  }
}

// Issue #17: the guard's force path is the only way to discard an unexported
// archive, so it must ask first and a dismissed confirm must change nothing.
async function scenarioForceRequiresConfirm(browser, tag) {
  game = {
    id: 1,
    game_start: minutesAgo(120),
    ended_at: minutesAgo(30),
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    results_exported_at: null,
  }
  guardOn = true
  const { context, page } = await openFixture(browser, 360)
  try {
    await joinAndOpenClock(page)
    await page.getByRole('button', { name: /Reset game/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Reset for a new game?' })
    await dialog.waitFor()
    check(
      `${tag}: the dialog offers export before any reset attempt`,
      await dialog.getByRole('button', { name: 'Download', exact: true }).isVisible()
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
      `${tag}: the dialog says everyone rejoins at the start`,
      await dialog.getByText('Everyone rejoins by name at the start.').isVisible()
    )
    check(
      `${tag}: the export checkboxes are the only checkboxes (no wipe toggle)`,
      (await dialog.locator('input[type="checkbox"]').count()) === 2 &&
        (await dialog.getByRole('checkbox', { name: 'Media' }).isChecked()) &&
        (await dialog.getByRole('checkbox', { name: 'JSON' }).isChecked())
    )
    check(
      `${tag}: the two-option wipe wording is gone`,
      (await dialog.getByText(/Also wipe all scores/).count()) === 0
    )
    check(
      `${tag}: the force path is not offered up front`,
      (await dialog.getByRole('button', { name: 'Reset anyway' }).count()) === 0
    )

    await dialog.getByRole('button', { name: 'Reset game', exact: true }).click()
    await dialog.getByText('Results were not exported after the game ended').waitFor()
    await guardStands(dialog, `${tag} (guarded)`)

    let confirmMessage = null
    page.once('dialog', (d) => {
      confirmMessage = d.message()
      void d.dismiss()
    })
    await dialog.getByRole('button', { name: 'Reset anyway' }).click()
    check(
      `${tag}: the forced reset names the loss before discarding`,
      (confirmMessage ?? '').includes('resetting discards them permanently'),
      `confirm said: ${confirmMessage}`
    )
    check(
      `${tag}: a dismissed confirm runs no forced reset`,
      capturedOps.filter((op) => op.kind === 'reset-game' && op.body.force === true).length === 0
    )
    await guardStands(dialog, `${tag} (after a dismissed confirm)`)

    page.once('dialog', (d) => void d.accept())
    await dialog.getByRole('button', { name: 'Reset anyway' }).click()
    await dialog.waitFor({ state: 'hidden' })
    const resets = capturedOps.filter((op) => op.kind === 'reset-game')
    check(
      `${tag}: the accepted confirm forces the reset`,
      resets.length === 2 && resets[1].body.force === true
    )
    await page.getByText('Game reset — everyone rejoins at the start.').waitFor()
  } finally {
    await context.close()
  }
}

// P-1567: the media tap sweeps, then saves each archived file from the
// fixture's public URLs — one object 404s, so the per-file failure path and
// the fallback list run too.
async function scenarioMediaDownload(browser, tag) {
  game = {
    id: 1,
    game_start: minutesAgo(120),
    ended_at: minutesAgo(30),
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    results_exported_at: null,
  }
  mediaFiles = ARCHIVED
  guardOn = true
  const { context, page } = await openFixture(browser, 393)
  try {
    await joinAndOpenClock(page)
    check(
      `${tag}: media is offered once the game ends`,
      await page.getByRole('checkbox', { name: 'Media' }).isEnabled()
    )
    await page.getByRole('checkbox', { name: 'JSON' }).uncheck()
    await page.evaluate(() => {
      window.__mediaSaves = []
    })
    await page.getByRole('button', { name: 'Download', exact: true }).click()

    await page.getByText('3 file(s) archived to ' + ARCHIVE_FOLDER).waitFor()
    await page.getByText('2 of 3 media file(s) saved.').waitFor()
    const problems = page.getByText('1 media file(s) could not be saved to this phone')
    await problems.waitFor()

    const saves = await page.evaluate(() => window.__mediaSaves)
    check(
      `${tag}: each saved file is one anchor with a blob url`,
      saves.length === 2 && saves.every((save) => save.href.startsWith('blob:')),
      JSON.stringify(saves)
    )
    check(
      `${tag}: the photo keeps its name`,
      saves.some((save) => save.name === `2026-12-23T0130Z-11111111-photo.jpg`),
      JSON.stringify(saves)
    )
    check(
      `${tag}: the extensionless video is saved with a type extension`,
      saves.some((save) => save.name === '2026-12-23T0130Z-22222222-video.webm'),
      JSON.stringify(saves)
    )
    check(
      `${tag}: the failing object is not saved`,
      !saves.some((save) => save.name.includes('33333333')),
      JSON.stringify(saves)
    )

    await page.getByText('On a phone: tap a file below').waitFor()
    const links = page.locator('.media-list a')
    const listed = await links.evaluateAll((nodes) =>
      nodes.map((node) => ({
        name: node.getAttribute('download'),
        href: node.getAttribute('href'),
        text: (node.textContent ?? '').trim(),
      }))
    )
    check(`${tag}: every archived object has a fallback link`, listed.length === 3)
    check(
      `${tag}: the links point at that game's archived objects`,
      listed.every(
        (link) =>
          link.href.includes('/storage/v1/object/public/') && link.href.includes(ARCHIVE_FOLDER)
      ),
      JSON.stringify(listed)
    )
    const videoLink = listed.find((link) => link.text.includes('(video)'))
    check(
      `${tag}: the video link is labelled and named for saving`,
      videoLink?.name === '2026-12-23T0130Z-22222222-video.webm',
      JSON.stringify(listed)
    )
    check(
      `${tag}: the media tap exports no results`,
      !capturedOps.some((op) => op.kind === 'export-results')
    )
  } finally {
    await context.close()
  }
}

const SCENARIOS = [
  ['export-from-card', scenarioExportFromCard],
  ['guard-export', scenarioGuardExport],
  ['force-confirm', scenarioForceRequiresConfirm],
  ['standings-warning', scenarioStandingsWarning],
  ['media-download', scenarioMediaDownload],
]

let failed = 0
const launchers = [
  ['chromium', chromium, process.env.CHROME_BIN ?? '/usr/bin/chromium'],
  ['firefox', firefox, undefined],
]
for (const [type, impl, executablePath] of launchers) {
  if (browserFilter && type !== browserFilter) continue
  let browser
  try {
    browser = await impl.launch(executablePath ? { executablePath } : {})
  } catch (e) {
    console.error(`FAIL ${type} launch: ${e.message.split('\n')[0]}`)
    failed++
    continue
  }
  try {
    for (const [name, fn] of SCENARIOS) {
      const tag = `${type} ${name}`
      resetMockState()
      try {
        await fn(browser, tag)
        console.log(`ok ${tag}`)
      } catch (e) {
        failed++
        console.error(`FAIL ${tag}: ${e.message.split('\n')[0]}`)
      }
    }
  } finally {
    await browser.close()
  }
}

server.close()
if (failed > 0) {
  console.error(`${failed} run(s) failed`)
  process.exit(1)
}
console.log('results-export.browser: ALL SCENARIOS PASSED')
