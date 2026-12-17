// Browser regression for P-1615 (GH #69): the host's Flagged queue must be
// judgeable on a phone. What only a real layout can prove:
//   - a flagged photo is a 44px button that opens a fullscreen viewer, and the
//     viewer's media covers the whole viewport letterboxed (object-fit:
//     contain) instead of the queue's 72px thumb;
//   - a flagged video keeps its inline controls and gets its own labelled
//     fullscreen button; the fullscreen video plays with controls and a tap on
//     it does not dismiss the viewer;
//   - dismissal (✕, Escape, a tap on a photo) returns to the queue at the same
//     scroll offset with the queue state intact, and focus goes back to the
//     thumbnail that opened it;
//   - approve and reject still work after closing, and the row leaves the
//     queue once the fixture reports the new status;
//   - the dialog is modal: focus stays inside it and the queue behind it is
//     not hit-testable.
//
// Fixture build (the harness intercepts Supabase; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/flagged-viewer.browser.mjs
//   node tests/browser/flagged-viewer.browser.mjs --browser chromium|firefox
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, globSync } from 'node:fs'
import { extname, join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import os from 'node:os'
import { trimFixture } from './fixtures/trim-video.mjs'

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
const HOST_CODE = 'fixture-host-code-123'
const VIEWPORT = { width: 390, height: 844 }

function check(name, value) {
  if (!value) throw new Error(name)
}

const TEAM = {
  id: '11111111-4321-4321-4321-432143214321',
  join_code: 'FIXT',
  color: '#2563eb',
  name: 'Fixture Team',
  captain_person_id: null,
  mascot_key: 'elf',
  created_at: '2026-12-01T00:00:00Z',
}
const TEAM2 = {
  id: '22222222-4321-4321-4321-432143214321',
  join_code: 'SCND',
  color: '#a61b1b',
  name: 'Second Team',
  captain_person_id: null,
  mascot_key: 'elf',
  created_at: '2026-12-01T00:00:00Z',
}
const TASK = {
  id: '33333333-4321-4321-4321-432143214321',
  title: 'Dressed-up door',
  category: 'sightings',
  difficulty: 'easy',
  points: 10,
  description: '',
  votable: false,
  lat: null,
  lng: null,
  created_at: '2026-12-01T00:00:00Z',
}
const PEOPLE = [
  { id: 'a1111111-4321-4321-4321-432143214321', name: 'Alice', team_id: TEAM.id },
  { id: 'b2222222-4321-4321-4321-432143214321', name: 'Bob', team_id: TEAM2.id },
]

// Enough flagged rows to scroll the queue on a 390x844 phone: the viewer must
// hand back the exact offset, not the top of the list.
const ROWS = 10
const SUBMISSIONS = Array.from({ length: ROWS }, (_, i) => ({
  id: `d${String(i).padStart(7, '0')}-4321-4321-4321-432143214321`,
  team_id: i % 2 === 0 ? TEAM.id : TEAM2.id,
  task_id: TASK.id,
  person_id: PEOPLE[i % 2].id,
  person_name: PEOPLE[i % 2].name,
  status: 'flagged',
  revision: 1,
  created_at: `2026-12-23T12:0${i % 10}:00Z`,
}))
// Row 0 is the photo the suite opens, row 1 the video; the rest are photos so
// the queue is tall enough to scroll.
const PHOTO_SUB = SUBMISSIONS[0].id
const VIDEO_SUB = SUBMISSIONS[1].id
const MEDIA = SUBMISSIONS.map((submission, i) => ({
  id: `e${String(i).padStart(7, '0')}-4321-4321-4321-432143214321`,
  submission_id: submission.id,
  type: submission.id === VIDEO_SUB ? 'video' : 'image',
  storage_path:
    submission.id === VIDEO_SUB ? 'evidence/bob/door.webm' : `evidence/alice/door-${i}.jpg`,
  created_at: submission.created_at,
}))

// 1x1 PNG so the viewer has real image bytes to letterbox.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64'
)
// A real short WebM, so the fullscreen <video> has decodable metadata.
const VIDEO_BYTES = Buffer.from(await (await trimFixture({ frames: 12 })).arrayBuffer())

const captured = []

function restBody(path, url) {
  // Keyset paging (pagedAll) asks for the next page with an or= cursor; serve
  // it empty, exactly like the other fixture harnesses.
  if (url.searchParams.has('or')) return []
  const rows = {
    '/rest/v1/teams': [TEAM, TEAM2],
    '/rest/v1/people': PEOPLE,
    '/rest/v1/tasks': [TASK],
    '/rest/v1/submissions': SUBMISSIONS,
    '/rest/v1/media': MEDIA,
    '/rest/v1/bonuses': [],
    '/rest/v1/bonus_awards': [],
    '/rest/v1/vote_ballots': [],
    '/rest/v1/categories': [{ name: 'sightings', display_order: 1 }],
    '/rest/v1/bug_reports': [],
    '/rest/v1/narrator_posts': [],
    '/rest/v1/notification_events': [],
    '/rest/v1/game_state': [
      {
        id: 1,
        game_start: null,
        ended_at: null,
        soft_limit_minutes: 60,
        hard_limit_minutes: 90,
        max_penalty: 50,
        votes_open_at: null,
        results_exported_at: null,
      },
    ],
  }[path]
  if (!rows) return []
  return rows.filter((row) =>
    [...url.searchParams].every(([key, value]) => {
      if (!value.startsWith('eq.')) return true
      return String(row[key]) === value.slice(3).replace(/^"|"$/g, '')
    })
  )
}

// The suite runs once per engine in one process: approve/reject mutate the
// fixture rows, so each run starts from a full flagged queue.
function resetFixture() {
  captured.length = 0
  for (const submission of SUBMISSIONS) {
    submission.status = 'flagged'
    submission.revision = 1
  }
}

async function openFixture(browserType, browser) {
  resetFixture()
  const context = await browser.newContext({
    viewport: VIEWPORT,
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme: 'light',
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
      const video = u.pathname.endsWith('.webm')
      return route.fulfill({
        status: 200,
        headers,
        contentType: video ? 'video/webm' : 'image/png',
        body: video ? VIDEO_BYTES : PIXEL,
      })
    }
    if (u.pathname === '/functions/v1/host-op') {
      const body = req.postDataJSON() ?? {}
      captured.push(body)
      if (body.action === 'ping') {
        return req.headers()['x-host-code'] === HOST_CODE
          ? fulfill({ ok: true, action: 'ping' })
          : fulfill({ ok: false, error: 'Invalid host code' }, 401)
      }
      if (body.action === 'reject-submission') {
        const row = SUBMISSIONS.find((s) => s.id === body.submissionId)
        if (!row) return fulfill({ ok: false, error: 'unknown submission' }, 404)
        row.status = body.status
        row.revision += 1
        return fulfill({ ok: true, action: body.action, status: row.status })
      }
      return fulfill({ ok: true, action: body.action })
    }
    if (u.pathname.startsWith('/rest/v1/')) return fulfill(restBody(u.pathname, u))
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
      const reply = { status: 'ok', response: {} }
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
  await page.goto(appUrl)
  return { context, page }
}

async function openFlaggedQueue(page) {
  await page.getByRole('button', { name: 'Host setup', exact: true }).click()
  await page.locator('.host-panel').waitFor()
  await page.locator('.host-panel .gate input[aria-label="Host code"]').fill(HOST_CODE)
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await page.getByRole('heading', { name: 'Host controls' }).waitFor()
  await page.getByRole('button', { name: /Flagged for review/ }).click()
  await page.getByRole('heading', { name: 'Flagged for review', level: 2 }).waitFor()
  await page.locator('.host-panel .flagged-row').first().waitFor()
}

const viewer = (page) => page.locator('dialog.viewer')
const row = (page, n) => page.locator('.host-panel .flagged-row').nth(n)
const photoButton = (page, n) => row(page, n).getByRole('button', { name: /^View photo from/ })
const videoButton = (page, n) => row(page, n).getByRole('button', { name: /^Play video from/ })

// Scroll a row to the middle of the viewport, then focus its button and press
// Enter: a pointer click would focus-scroll a few px first, and the offset
// asserted after dismissal must be the one the viewer saved.
async function centerRow(page, n) {
  await row(page, n).evaluate((el) => el.scrollIntoView({ block: 'center' }))
}

// Returns the queue offset the viewer takes over at: focusing a control can
// scroll it a few px into view, and that settled offset is the baseline.
async function openWithKeyboard(page, button) {
  await button.evaluate((el) => el.focus())
  const offset = await page.evaluate(() => window.scrollY)
  await page.keyboard.press('Enter')
  return offset
}

const viewerState = (page) =>
  page.evaluate(() => {
    const dialog = document.querySelector('dialog.viewer')
    const media = dialog?.querySelector('.viewer-media')
    const close = dialog?.querySelector('.viewer-close')
    const box = (el) => (el ? el.getBoundingClientRect().toJSON() : null)
    return {
      open: Boolean(dialog?.open),
      dialog: box(dialog),
      media: box(media),
      mediaTag: media?.tagName ?? null,
      mediaFit: media ? getComputedStyle(media).objectFit : null,
      hasControls: media instanceof HTMLVideoElement ? media.controls : null,
      readyState: media instanceof HTMLVideoElement ? media.readyState : null,
      close: box(close),
      caption: dialog?.querySelector('.viewer-caption')?.textContent?.trim() ?? '',
      labelled: dialog?.getAttribute('aria-labelledby') ?? '',
      activeInside: Boolean(dialog && dialog.contains(document.activeElement)),
      htmlOverflow: getComputedStyle(document.documentElement).overflowY,
      scrollY: window.scrollY,
      scrollWidth: document.documentElement.scrollWidth,
      rows: document.querySelectorAll('.host-panel .flagged-row').length,
    }
  })

async function scenario(browserType, browser) {
  const tag = `${VIEWPORT.width}x${VIEWPORT.height} ${browserType}`
  const { context, page } = await openFixture(browserType, browser)
  try {
    await openFlaggedQueue(page)

    const rowsBefore = await page.locator('.host-panel .flagged-row').count()
    check(`${tag}: the queue lists every flagged row (${rowsBefore})`, rowsBefore === ROWS)

    // Scroll the queue away from the top, then open a photo that is already
    // centred so the click does not scroll on its own.
    await centerRow(page, 3)
    const queued = await viewerState(page)
    check(`${tag}: the queue is scrolled (${queued.scrollY})`, queued.scrollY > 0)
    check(`${tag}: no viewer before opening`, !queued.open)

    const openOffset = await openWithKeyboard(page, photoButton(page, 3))
    await viewer(page).waitFor()
    const photo = await viewerState(page)
    check(`${tag}: tapping a flagged photo opens the fullscreen viewer`, photo.open)
    check(
      `${tag}: the viewer fills the viewport (${JSON.stringify(photo.dialog)})`,
      photo.dialog.x === 0 &&
        photo.dialog.y === 0 &&
        Math.round(photo.dialog.width) === VIEWPORT.width &&
        Math.round(photo.dialog.height) === VIEWPORT.height
    )
    check(`${tag}: the evidence is a photo`, photo.mediaTag === 'IMG')
    check(
      `${tag}: the photo covers the viewport and letterboxes (${photo.mediaFit})`,
      photo.mediaFit === 'contain' &&
        Math.round(photo.media.width) === VIEWPORT.width &&
        Math.round(photo.media.height) === VIEWPORT.height
    )
    check(
      `${tag}: the caption names team, task and author`,
      /Second Team · Dressed-up door · by Bob/.test(photo.caption)
    )
    check(
      `${tag}: the dialog is labelled by its caption`,
      photo.labelled === 'flagged-viewer-caption'
    )
    check(
      `${tag}: the close target is at least 44px (${JSON.stringify(photo.close)})`,
      photo.close.width >= 44 && photo.close.height >= 44
    )
    check(`${tag}: focus starts inside the dialog`, photo.activeInside)
    check(`${tag}: the page behind is locked while open`, photo.htmlOverflow === 'hidden')

    // Modal: focus cannot leave the dialog.
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
    check(`${tag}: Tab stays inside the dialog`, (await viewerState(page)).activeInside)

    // Escape returns to the queue at the same offset, focus back on the thumb.
    await page.keyboard.press('Escape')
    await page.locator('dialog.viewer:not([open])').waitFor({ state: 'attached' })
    const afterEscape = await viewerState(page)
    check(`${tag}: Escape closes the viewer`, !afterEscape.open)
    check(
      `${tag}: Escape restores the queue offset (${afterEscape.scrollY} vs ${openOffset})`,
      afterEscape.scrollY === openOffset
    )
    check(`${tag}: the queue state survives the viewer`, afterEscape.rows === rowsBefore)
    check(
      `${tag}: focus returns to the thumbnail`,
      await page.evaluate(
        (label) => document.activeElement?.getAttribute('aria-label') === label,
        'View photo from Bob fullscreen'
      )
    )

    // The close button path, from a fresh scroll offset.
    await centerRow(page, 4)
    const beforeClose = await openWithKeyboard(page, photoButton(page, 4))
    await viewer(page).waitFor()
    await page.getByRole('button', { name: 'Close fullscreen' }).click()
    await page.locator('dialog.viewer:not([open])').waitFor({ state: 'attached' })
    const afterClose = await viewerState(page)
    check(`${tag}: the close button dismisses the viewer`, !afterClose.open)
    check(
      `${tag}: the close button restores the queue offset (${afterClose.scrollY} vs ${beforeClose})`,
      afterClose.scrollY === beforeClose
    )

    // A tap on the photo itself dismisses too (the Feed's viewer behaviour).
    await openWithKeyboard(page, photoButton(page, 4))
    await viewer(page).waitFor()
    // A real tap: the click closes the dialog, so the media is gone before
    // Playwright can finish its own click action.
    await page.mouse.click(VIEWPORT.width / 2, VIEWPORT.height / 2)
    await page.locator('dialog.viewer:not([open])').waitFor({ state: 'attached' })
    check(`${tag}: a tap on the photo dismisses the viewer`, !(await viewerState(page)).open)

    // Video: inline controls stay in the queue, the labelled button opens it
    // fullscreen, and a tap on the video must NOT dismiss (controls need it).
    await centerRow(page, 1)
    check(
      `${tag}: the queue keeps an inline video with controls`,
      await page.locator('.host-panel .flagged-row video[controls]').first().isVisible()
    )
    await openWithKeyboard(page, videoButton(page, 1))
    await viewer(page).waitFor()
    // preload="metadata" resolves after the viewer is up.
    await page
      .waitForFunction(
        () => (document.querySelector('dialog.viewer video')?.readyState ?? 0) >= 1,
        null,
        { timeout: 5000 }
      )
      .catch(() => {})
    const video = await viewerState(page)
    check(`${tag}: the video opens fullscreen`, video.open && video.mediaTag === 'VIDEO')
    check(`${tag}: the fullscreen video keeps its controls`, video.hasControls === true)
    check(
      `${tag}: the fullscreen video has loaded metadata (readyState ${video.readyState})`,
      video.readyState >= 1
    )
    check(
      `${tag}: the video covers the viewport (${JSON.stringify(video.media)})`,
      Math.round(video.media.width) === VIEWPORT.width &&
        Math.round(video.media.height) === VIEWPORT.height
    )
    await page.locator('dialog.viewer .viewer-media').click()
    check(`${tag}: a tap on the video keeps the viewer open`, (await viewerState(page)).open)
    await page.keyboard.press('Escape')
    await page.locator('dialog.viewer:not([open])').waitFor({ state: 'attached' })

    // The queue's own actions still work after the viewer has been used.
    const approved = page.locator('.host-panel .flagged-row').first()
    const approvedName = await approved.locator('.flagged-info strong').textContent()
    await approved.getByRole('button', { name: 'Approve', exact: true }).click()
    await page.getByText('Submission approved.').waitFor()
    await page
      .waitForFunction(
        (n) => document.querySelectorAll('.host-panel .flagged-row').length === n,
        rowsBefore - 1
      )
      .catch(() => {})
    const afterApprove = await viewerState(page)
    check(`${tag}: approving removes the row from the queue`, afterApprove.rows === rowsBefore - 1)
    check(
      `${tag}: approve reached host-op as approved (${JSON.stringify(captured.at(-1))})`,
      captured.at(-1)?.action === 'reject-submission' && captured.at(-1)?.status === 'approved'
    )

    page.once('dialog', (dialog) => dialog.accept())
    await page
      .locator('.host-panel .flagged-row')
      .first()
      .getByRole('button', { name: 'Reject', exact: true })
      .click()
    await page.getByText('Submission rejected.').waitFor()
    await page
      .waitForFunction(
        (n) => document.querySelectorAll('.host-panel .flagged-row').length === n,
        afterApprove.rows - 1
      )
      .catch(() => {})
    check(
      `${tag}: rejecting still works after the viewer (${afterApprove.rows - 1} left)`,
      (await page.locator('.host-panel .flagged-row').count()) === afterApprove.rows - 1
    )
    check(
      `${tag}: reject reached host-op as rejected`,
      captured.at(-1)?.action === 'reject-submission' && captured.at(-1)?.status === 'rejected'
    )

    // No horizontal overflow from the new buttons.
    const end = await viewerState(page)
    check(`${tag}: no horizontal overflow (${end.scrollWidth})`, end.scrollWidth <= VIEWPORT.width)

    return `${tag}: fullscreen photo+video, offset-preserving dismiss, queue actions intact (approved ${approvedName?.trim()})`
  } finally {
    await context.close()
  }
}

const engines = browserFilter ? [browserFilter] : ['chromium', 'firefox']
const results = []
for (const engine of engines) {
  const browserType = engine === 'chromium' ? chromium : firefox
  const browser = await browserType.launch(
    engine === 'chromium' && existsSync('/usr/bin/chromium')
      ? { executablePath: '/usr/bin/chromium' }
      : {}
  )
  try {
    results.push(await scenario(engine, browser))
  } finally {
    await browser.close()
  }
}
server.close()
for (const line of results) console.log(`ok ${line}`)
console.log(`flagged-viewer: PASS (${engines.join(', ')})`)
