// Browser regression for the P-1520 onboarding UI: trivia, captain offers,
// onboarding routing, and the host trivia and captain controls. Fixture build
// plus mocked Supabase REST/RPC/functions/realtime (no live backend). Every
// scenario runs at 320, 360, and 393 CSS px with 32px root text (200%),
// alternating light and dark; keyboard-only trivia runs too. Layout checks
// compare documentElement.scrollWidth with clientWidth.
//
// P-1571 review (question + pick + key, green/red/gold, text verdicts) and
// P-1568 short-height reachability (420/350/260px tall viewports and a
// viewport-locked shell, quiz and review both scrollable) run as their own
// scenarios; the host scenario covers the P-1569/P-1574 ranked pool with
// per-player completion. The mock proves the rendered state and the requests;
// it cannot prove the real Firefox Android chrome behavior — the locked-shell
// case simulates it by pinning #app's height.
//
// Fixture build (the harness intercepts Supabase; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/onboarding.browser.mjs
//   node tests/browser/onboarding.browser.mjs --browser chromium|firefox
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
const sameIds = (a, b) =>
  a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|')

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
const LONG_ID = '99999999-4321-4321-4321-432143214323'
const OFFER_ROW_ID = '33333333-3333-3333-3333-333333333331'
const HOST_CODE = 'fixture-host-code-123'
const QUESTIONS = Array.from({ length: 12 }, (_, i) => ({
  id: `22222222-2222-4222-8222-2222222222${String(i + 1).padStart(2, '0')}`,
  ordinal: i + 1,
  prompt: `Fixture question ${i + 1}?`,
  options: ['Red', 'Green', 'Blue'],
}))
const QUESTION_IDS = QUESTIONS.map((q) => q.id)
const CHASE_DRAFT_KEY = `cq:trivia-draft:${CHASE_ID}`
const readDraft = (page) => page.evaluate((key) => localStorage.getItem(key), CHASE_DRAFT_KEY)

// Mutable mock state, reset before every run.
let peopleRows = new Map()
let ob = blankOnboarding()
let teamCaptain = null
let capturedOps = []
let faults = blankFaults()
// P-1569/P-1574: host progress rows keyed by person id ({submitted, score,
// place}); people with no entry are unplayed.
let progressState = new Map()

// The fixture answer key is Red for every question, so a pick that is not
// "Red" reviews as wrong and the computed score stays coherent with the
// review the screen renders.
const CORRECT_OPTION = 'Red'

function blankOnboarding() {
  return {
    cycle: 1,
    phase: 'none',
    attempt: null,
    questions: QUESTIONS,
    offer: null,
    candidatesExhausted: false,
    clockRunning: false,
    offerLoop: 1,
    autoCaptains: [],
  }
}
function blankFaults() {
  return {
    state: 0,
    fetch: null,
    submit: 0,
    submitDelayMs: 0,
    submitConflict: null,
    respond: 0,
    respondDelayMs: 0,
    respondResult: null,
    skip: false,
    gameStateDelayMs: 0,
    teamCount: 'ok',
    review: false,
  }
}
function resetMockState() {
  peopleRows = new Map()
  ob = blankOnboarding()
  teamCaptain = null
  capturedOps = []
  faults = blankFaults()
  progressState = new Map()
}
const captured = (kind) => capturedOps.filter((c) => c.kind === kind)
const reviewScore = (answers) => QUESTIONS.filter((q) => answers[q.id] === CORRECT_OPTION).length
// Every known person, with the completion state the scenario set for them.
const progressRows = () =>
  [...peopleRows.values()].map((p) => {
    const entry = progressState.get(p.id)
    const submitted = entry?.submitted === true
    return {
      personId: p.id,
      name: p.name,
      teamId: p.team_id,
      smallTeam: p.small_team === true,
      submitted,
      score: submitted ? (entry.score ?? 0) : null,
      total: QUESTIONS.length,
      rank: null,
      place: submitted ? (entry.place ?? null) : null,
    }
  })
const mkPerson = (id, name, extra = {}) => ({
  id,
  name,
  name_key: name.toLowerCase(),
  team_id: null,
  small_team: false,
  created_at: '2026-12-09T00:00:00Z',
  ...extra,
})
const eqParam = (url, key) => {
  const v = url.searchParams.get(key)
  return v?.startsWith('eq.') ? v.slice(3) : null
}
function setOfferPending() {
  const now = Date.now()
  ob = {
    ...ob,
    phase: 'offers',
    attempt: {
      startedAt: new Date(now - 120000).toISOString(),
      submittedAt: new Date(now - 60000).toISOString(),
      score: 6,
      total: QUESTIONS.length,
      rank: 2,
    },
    offer: {
      status: 'pending',
      teamId: null,
      offeredAt: new Date(now - 86_400_000).toISOString(),
    },
  }
}

// Host-op edge function: mirrors the response shapes the app consumes.
async function hostOp(body, fulfill) {
  capturedOps.push({ kind: body.action, body })
  const pause = (ms) => (ms ? sleep(ms) : Promise.resolve())
  switch (body.action) {
    case 'join-person': {
      const row = peopleRows.get(CHASE_ID) ?? mkPerson(CHASE_ID, 'Chase K.')
      peopleRows.set(CHASE_ID, row)
      return fulfill({
        ok: true,
        action: body.action,
        personId: row.id,
        name: row.name,
        teamId: row.team_id,
        created: true,
      })
    }
    case 'ping':
      return fulfill({ ok: true, action: body.action })
    case 'trivia-questions': {
      if (faults.fetch) {
        const message = faults.fetch
        faults.fetch = null
        return fulfill({ ok: false, error: message }, 409)
      }
      if (ob.attempt?.submittedAt) {
        return fulfill(
          { ok: false, error: 'Trivia already submitted — one attempt per person' },
          409
        )
      }
      if (ob.phase === 'idle' && !ob.attempt) {
        ob = { ...ob, attempt: { startedAt: new Date().toISOString(), submittedAt: null } }
      }
      return fulfill({
        ok: true,
        action: body.action,
        personId: body.personId,
        cycle: ob.cycle,
        startedAt: ob.attempt?.startedAt,
        questions: ob.questions,
      })
    }
    case 'submit-trivia': {
      await pause(faults.submitDelayMs)
      if (faults.submit > 0) {
        faults.submit -= 1
        return fulfill({ ok: false, error: 'Network hiccup' }, 500)
      }
      if (faults.submitConflict) {
        const message = faults.submitConflict
        faults.submitConflict = null
        return fulfill({ ok: false, error: message }, 409)
      }
      const submittedAt = new Date().toISOString()
      const score = reviewScore(body.answers ?? {})
      const result = { submittedAt, score, total: QUESTIONS.length }
      ob = {
        ...ob,
        answers: body.answers ?? {},
        attempt: { startedAt: ob.attempt?.startedAt ?? submittedAt, ...result },
      }
      return fulfill({
        ok: true,
        action: body.action,
        personId: body.personId,
        status: 'submitted',
        ...result,
      })
    }
    // P-1571: the player's own key-resolved review. Refused before submission,
    // exactly like the SQL contract.
    case 'trivia-review': {
      if (faults.review || !ob.attempt?.submittedAt) {
        return fulfill({ ok: false, error: 'Submit your answers before the review' }, 409)
      }
      const answers = ob.answers ?? {}
      const questions = QUESTIONS.map((q) => {
        const picked = typeof answers[q.id] === 'string' ? answers[q.id] : null
        return {
          id: q.id,
          ordinal: q.ordinal,
          prompt: q.prompt,
          picked,
          correct: CORRECT_OPTION,
          isCorrect: picked === CORRECT_OPTION,
        }
      })
      return fulfill({
        ok: true,
        action: body.action,
        personId: body.personId,
        cycle: ob.cycle,
        score: reviewScore(answers),
        total: QUESTIONS.length,
        questions,
      })
    }
    // P-1569/P-1574: host-only per-player completion and score.
    case 'trivia-progress':
      return fulfill({ ok: true, action: body.action, progress: progressRows() })
    case 'respond-captain-offer': {
      await pause(faults.respondDelayMs)
      if (faults.respond > 0) {
        faults.respond -= 1
        return fulfill({ ok: false, error: 'Network hiccup' }, 500)
      }
      const result = faults.respondResult ?? { status: 'accepted', teamId: TEAM.id }
      if (result.status === 'accepted')
        ob = { ...ob, offer: { ...ob.offer, status: 'accepted', teamId: TEAM.id } }
      // A passed offer stays readable (P-1594), exactly like the SQL contract,
      // so the decline copy is the same after a reload.
      if (result.status === 'passed')
        ob = {
          ...ob,
          offer: {
            status: 'passed',
            teamId: null,
            offeredAt: ob.offer?.offeredAt ?? new Date().toISOString(),
          },
        }
      return fulfill({ ok: true, action: body.action, personId: body.personId, ...result })
    }
    case 'skip-current-offer': {
      if (faults.skip || ob.offer?.status !== 'pending') {
        faults.skip = false
        return fulfill({ ok: false, error: 'No pending offer for this player' }, 409)
      }
      ob = { ...ob, offer: null }
      return fulfill({
        ok: true,
        action: body.action,
        offered: 0,
        pending: 0,
        captainless: 3,
        phase: ob.phase,
        candidatesExhausted: false,
      })
    }
    case 'start-trivia':
      ob = { ...ob, phase: 'idle', attempt: null, offer: null }
      return fulfill({
        ok: true,
        action: body.action,
        status: 'created',
        cycle: 1,
        phase: 'idle',
        teamCount: 4,
      })
    case 'close-trivia':
      ob = { ...ob, phase: 'offers' }
      return fulfill({ ok: true, action: body.action, cycle: 1, ranked: 6, phase: 'offers' })
    case 'get-trivia-scores':
      return fulfill({
        ok: true,
        scores: [
          { personId: PAT_ID, name: 'Pat M.', rank: 1, score: 12, total: QUESTIONS.length },
          { personId: CHASE_ID, name: 'Chase K.', rank: 2, score: 6, total: QUESTIONS.length },
        ],
      })
    case 'restart-captains':
      ob = { ...ob, phase: 'idle', attempt: null, offer: null }
      return fulfill({
        ok: true,
        action: body.action,
        status: 'restarted',
        cycle: 1,
        phase: 'idle',
        teamCount: 4,
      })
    case 'set-team-count': {
      if (faults.teamCount === 'locked' && !body.force) {
        return fulfill(
          {
            ok: false,
            error: 'Teams are locked while captain offers, the draft, or a live game are running',
            code: 'team_count_locked',
          },
          409
        )
      }
      if (faults.teamCount === 'artifact') {
        return fulfill(
          {
            ok: false,
            error:
              "Can't shrink to 2 teams — Fixture Team has submissions — they must be preserved for scoring",
          },
          409
        )
      }
      if (body.force) faults.teamCount = 'ok'
      return fulfill({
        ok: true,
        action: body.action,
        added: 1,
        removed: 0,
        joinCodes: ['NEWA'],
        removedCodes: [],
      })
    }
    case 'set-small-team': {
      const row = peopleRows.get(body.personId)
      if (row) row.small_team = body.small === true
      return fulfill({
        ok: true,
        action: body.action,
        personId: body.personId,
        smallTeam: body.small === true,
      })
    }
    default:
      return fulfill({ ok: false, error: `Unknown action: ${body.action}` })
  }
}

async function openFixture(browserType, browser, width, colorScheme) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme,
  })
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
    const fulfill = (body, status = 200) =>
      route.fulfill({
        status,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
    if (u.pathname === '/functions/v1/host-op') return hostOp(req.postDataJSON() ?? {}, fulfill)
    if (u.pathname === '/rest/v1/rpc/get_onboarding_state') {
      if (faults.state > 0) {
        faults.state -= 1
        return fulfill({ message: 'mock state down', code: 'P0001' }, 500)
      }
      return fulfill({
        cycle: ob.cycle,
        phase: ob.phase,
        version: 1,
        teamCount: 4,
        currentPickIndex: 0,
        serverTime: new Date().toISOString(),
        clockRunning: ob.clockRunning,
        attempt: ob.attempt,
        offer: ob.offer,
        offerLoop: ob.offerLoop,
        autoCaptains: ob.autoCaptains,
        candidatesExhausted: ob.candidatesExhausted,
      })
    }
    if (u.pathname === '/rest/v1/people') {
      const pid = eqParam(u, 'id')
      if (pid) return fulfill(peopleRows.get(pid) ?? null)
      if (u.searchParams.has('or')) return fulfill([])
      return fulfill([...peopleRows.values()])
    }
    if (u.pathname === '/rest/v1/draft_state') {
      return fulfill(
        ob.phase === 'none'
          ? []
          : [
              {
                cycle: 1,
                phase: ob.phase,
                started_at: null,
                turn_seq: ob.phase === 'complete' ? 2 : 1,
                version: 1,
                current_team_id: null,
                current_pick_index: 0,
              },
            ]
      )
    }
    if (u.pathname === '/rest/v1/captain_offers') {
      return fulfill(
        ob.offer?.status === 'pending'
          ? [
              {
                id: OFFER_ROW_ID,
                person_id: CHASE_ID,
                rank: 2,
                status: 'pending',
                team_id: null,
              },
            ]
          : []
      )
    }
    if (u.pathname === '/rest/v1/teams') {
      if (u.searchParams.has('or')) return fulfill([])
      const team = { ...TEAM, captain_person_id: teamCaptain }
      return fulfill(eqParam(u, 'id') ? team : [team])
    }
    if (u.pathname === '/rest/v1/game_state') {
      if (faults.gameStateDelayMs) await sleep(faults.gameStateDelayMs)
      return fulfill([
        {
          id: 1,
          game_start: null,
          ended_at: null,
          soft_limit_minutes: 60,
          hard_limit_minutes: 90,
          results_exported_at: null,
        },
      ])
    }
    return fulfill([])
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    const joined = new Map()
    let nextRef = 1
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      const [jref, ref, tpc, event, payload] = Array.isArray(m)
        ? m
        : [m.join_ref, m.ref, m.topic, m.event, m.payload]
      if (event === 'phx_join') {
        joined.set(tpc, jref)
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
    deliver = (personId, record) => {
      const topic = `realtime:pool:${personId}`
      const joinRef = joined.get(topic)
      if (!joinRef) throw new Error('pool realtime channel not joined')
      const columns = [
        { name: 'id', type: 'uuid' },
        { name: 'name', type: 'text' },
        { name: 'team_id', type: 'uuid' },
      ]
      const data = {
        type: 'UPDATE',
        schema: 'public',
        table: 'people',
        commit_timestamp: new Date().toISOString(),
        columns,
        record,
        old_record: { id: record.id },
        errors: null,
      }
      ws.send(
        JSON.stringify([
          joinRef,
          String(nextRef++),
          topic,
          'postgres_changes',
          { ids: [1], data, errors: null },
        ])
      )
    }
  })
  const page = await context.newPage()
  await page.addInitScript(
    ({ font }) => {
      // The session is cleared only on the first navigation of a context; the
      // reload scenarios depend on the stored session surviving.
      if (!sessionStorage.getItem('csh-onboarding-boot')) {
        sessionStorage.setItem('csh-onboarding-boot', '1')
        localStorage.removeItem('csh-session')
      }
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${font}px`
      })
    },
    { font: 32 }
  )
  await page.goto(appUrl)
  return { context, page, getDeliver: () => deliver }
}

async function open(env) {
  const opened = await openFixture(env.type, env.browser, env.width, env.theme)
  opened.page.on('dialog', (d) => {
    env.dialogs += 1
    void d.accept()
  })
  return opened
}

const focusedText = (page) => page.evaluate(() => document.activeElement?.textContent ?? '')
const liveText = (page) =>
  page.evaluate(() => document.querySelector('.sr-only')?.textContent ?? '')
const questionHeading = (page, n) =>
  page.getByRole('heading', { name: new RegExp(`Fixture question ${n}\\?`) })

async function waitFocus(page, text) {
  await page.waitForFunction((t) => (document.activeElement?.textContent ?? '').includes(t), text)
}

async function waitQuestion(page, n) {
  await questionHeading(page, n).waitFor()
  await waitFocus(page, `Fixture question ${n}?`)
}

async function answerAll(page, pick = () => 'Red') {
  for (let n = 1; n <= QUESTIONS.length; n++) {
    await waitQuestion(page, n)
    await page.getByRole('button', { name: pick(n), exact: true }).click()
  }
}

async function sendAll(page, pick) {
  await answerAll(page, pick)
  await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
  await page.getByRole('button', { name: 'Send my answers' }).click()
  await page.getByRole('heading', { name: 'Answers in!' }).waitFor()
}

async function targetsOk(page, selector) {
  return page.$$eval(
    selector,
    (els) =>
      els.length > 0 &&
      els.every((el) => {
        const r = el.getBoundingClientRect()
        return r.height >= 44 && r.width >= 44
      })
  )
}

async function fits(page, where) {
  const r = await page.evaluate(() => {
    const limit = document.documentElement.clientWidth
    const over = [...document.querySelectorAll('body *')]
      .filter((el) => {
        const b = el.getBoundingClientRect()
        return b.width > 0 && b.right > limit + 0.5
      })
      .slice(0, 3)
      .map(
        (el) =>
          `${el.tagName.toLowerCase()}.${String(el.getAttribute('class') ?? '').split(' ')[0]}`
      )
    return { scroll: document.documentElement.scrollWidth, client: limit, over }
  })
  check(
    `${where}: no horizontal overflow (scrollWidth ${r.scroll}, clientWidth ${r.client}; ${r.over.join(' ')})`,
    r.scroll <= r.client
  )
}

async function joinChase(page, where) {
  await page.fill('#person-name', 'Chase K.')
  await page.click('main form button[type="submit"]')
  await page.waitForFunction(() => localStorage.getItem('csh-session') !== null)
  await fits(page, `${where}: joined`)
}

// -------------------------------------------------------------------------
// Scenarios. Each receives env { type, browser, width, theme, tag, dialogs }.
// -------------------------------------------------------------------------

async function scenarioTrivia(env) {
  const { tag } = env
  ob = { ...ob, phase: 'idle' }
  const { context, page } = await open(env)
  try {
    await joinChase(page, tag)
    await waitQuestion(page, 1)
    check(
      `${tag}: joining a seeded round opens trivia without host action`,
      captured('join-person').length === 1 && captured('start-trivia').length === 0
    )
    check(
      `${tag}: progress reads 1 / 12`,
      (await page.getByText('Question 1 / 12', { exact: true }).count()) === 1
    )
    check(`${tag}: twelve progress dots`, (await page.locator('.dot').count()) === 12)
    check(`${tag}: option targets are at least 44px`, await targetsOk(page, '.option'))
    await fits(page, `${tag}: question`)
    for (let n = 1; n <= 12; n++) {
      await waitQuestion(page, n)
      check(
        `${tag}: progress reads ${n} / 12`,
        (await page.getByText(`Question ${n} / 12`, { exact: true }).count()) === 1
      )
      await page
        .getByRole('button', { name: n === 3 ? 'Green' : n === 5 ? 'Blue' : 'Red', exact: true })
        .click()
      await page.waitForFunction(
        (t) => document.querySelector('.sr-only')?.textContent === t,
        `Answer ${n} saved.`
      )
      if (n === 3) {
        await waitQuestion(page, 4)
        await page.reload()
        await waitQuestion(page, 4)
        await page.getByRole('button', { name: /Back/ }).click()
        await waitQuestion(page, 3)
        await page.reload()
        await waitQuestion(page, 3)
        check(
          `${tag}: reload preserves the previously selected answer`,
          (await page
            .getByRole('button', { name: 'Green', exact: true })
            .getAttribute('aria-pressed')) === 'true'
        )
        await page.getByRole('button', { name: 'Green', exact: true }).click()
      }
    }
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    await page.reload()
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    await page.getByText('12 of 12 answered.').waitFor()
    check(`${tag}: review lists twelve rows`, (await page.locator('.review-row').count()) === 12)
    await fits(page, `${tag}: review`)
    await page.getByRole('button', { name: /Fixture question 3\?/ }).click()
    await waitQuestion(page, 3)
    await page.reload()
    await waitQuestion(page, 3)
    await page.getByRole('button', { name: 'Blue', exact: true }).click()
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    check(`${tag}: an edit from review returns to review`, true)
    check(`${tag}: no score before submit`, (await page.getByText(/^Score:/).count()) === 0)
    const score = page.getByRole('status').filter({ hasText: /^Score: 10\/12$/ })
    faults.state = Infinity
    const draftBeforeSubmit = await readDraft(page)
    check(`${tag}: draft exists before submission`, draftBeforeSubmit !== null)
    await page.getByRole('button', { name: 'Send my answers' }).click()
    await page.getByRole('heading', { name: 'Answers in!' }).waitFor()
    await score.waitFor()
    // P-1571: the completion screen carries the review under the score.
    await page.getByRole('heading', { name: 'Your answers' }).waitFor()
    check(
      `${tag}: the review lists all twelve questions with the two wrong picks`,
      (await page.locator('.answer-row').count()) === 12 &&
        (await page.locator('.answer-row:not(.correct)').count()) === 2
    )
    check(`${tag}: successful submission clears the draft`, (await readDraft(page)) === null)
    await page.getByText('Waiting for others.', { exact: true }).waitFor()
    await fits(page, `${tag}: waiting`)
    const subs = captured('submit-trivia')
    check(`${tag}: exactly one submit`, subs.length === 1)
    const answers = subs[0].body.answers
    check(
      `${tag}: payload keys are exactly the twelve question ids`,
      sameIds(Object.keys(answers), QUESTION_IDS)
    )
    check(`${tag}: the edited answer is in the payload`, answers[QUESTIONS[2].id] === 'Blue')
    check(
      `${tag}: the other answers match the picks`,
      QUESTIONS.every((q, i) => answers[q.id] === ([2, 4].includes(i) ? 'Blue' : 'Red'))
    )
    faults.state = 0
    await page.evaluate(
      ([key, draft]) => localStorage.setItem(key, draft),
      [CHASE_DRAFT_KEY, draftBeforeSubmit]
    )
    const questionFetches = captured('trivia-questions').length
    await page.reload()
    await page.getByRole('heading', { name: 'Answers in!' }).waitFor()
    await score.waitFor()
    check(
      `${tag}: resume lands on waiting without refetching`,
      captured('trivia-questions').length === questionFetches
    )
    check(
      `${tag}: a submitted server attempt clears a leftover draft`,
      (await readDraft(page)) === null
    )
    ob = { ...ob, phase: 'offers' }
    await page.getByRole('heading', { name: 'Stage 1: Choose captains' }).waitFor()
    await page.getByText('Trivia score: 10/12', { exact: true }).waitFor()
    check(
      `${tag}: no captain choice for an unoffered player`,
      (await page.getByRole('button', { name: 'Accept', exact: true }).count()) === 0
    )
  } finally {
    await context.close()
  }
}

async function scenarioTriviaRetry(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    ob = { ...ob, phase: 'idle' }
    faults.submit = 1
    faults.submitDelayMs = 900
    await joinChase(page, tag)
    await answerAll(page, (n) => (n === 5 ? 'Blue' : 'Red'))
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    await page.getByRole('button', { name: 'Send my answers' }).click()
    const sending = page.getByRole('button', { name: 'Sending…' })
    await sending.waitFor()
    check(`${tag}: send is disabled in flight`, await sending.isDisabled())
    check(
      `${tag}: review rows are locked in flight`,
      await page.$$eval('.review-row', (els) => els.every((el) => el.disabled))
    )
    check(
      `${tag}: change-answer is locked in flight`,
      await page.getByRole('button', { name: /Change last answer/ }).isDisabled()
    )
    await page
      .locator('.submit')
      .click({ force: true, timeout: 1500 })
      .catch(() => {})
    check(
      `${tag}: a forced click in flight sends nothing new`,
      captured('submit-trivia').length === 1
    )
    await page.getByText('Network hiccup').waitFor()
    check(
      `${tag}: rows stay locked after a failed send`,
      await page.$$eval('.review-row', (els) => els.every((el) => el.disabled))
    )
    await page.reload()
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    check(
      `${tag}: reload keeps the sent answers locked for retry`,
      await page.$$eval('.review-row', (els) => els.every((el) => el.disabled))
    )
    faults.submitDelayMs = 0
    await page.getByRole('button', { name: 'Send my answers' }).click()
    await page.getByRole('heading', { name: 'Answers in!' }).waitFor()
    const subs = captured('submit-trivia')
    check(`${tag}: the retry is a second request`, subs.length === 2)
    check(
      `${tag}: the retry re-sends the identical payload`,
      JSON.stringify(subs[0].body.answers) === JSON.stringify(subs[1].body.answers)
    )
    check(
      `${tag}: payload keys are exactly the twelve question ids`,
      sameIds(Object.keys(subs[1].body.answers), QUESTION_IDS)
    )
    check(
      `${tag}: the retried payload carries the edit`,
      subs[1].body.answers[QUESTIONS[4].id] === 'Blue'
    )
  } finally {
    await context.close()
  }
}

async function scenarioTriviaShuffle(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    ob = { ...ob, phase: 'idle' }
    await joinChase(page, tag)
    const firstPicks = []
    for (let n = 1; n <= QUESTIONS.length; n++) {
      await waitQuestion(page, n)
      const rendered = (await page.locator('.option').allTextContents()).map((s) => s.trim())
      check(
        `${tag}: question ${n} renders every stored option`,
        sameIds(rendered, QUESTIONS[n - 1].options)
      )
      firstPicks.push(rendered[0])
      await page.locator('.option').first().click()
    }
    check(
      `${tag}: rendered order is not the stored order for every question`,
      firstPicks.some((pick, i) => pick !== QUESTIONS[i].options[0])
    )
    // The fixture key is Red for every question. A blind first-option tap is
    // only perfect if the shuffle put Red first everywhere.
    const expectedScore = firstPicks.filter((pick) => pick === CORRECT_OPTION).length
    check(`${tag}: a blind first tap is not a full score`, expectedScore < QUESTIONS.length)
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    await page.getByRole('button', { name: 'Send my answers' }).click()
    await page.getByRole('heading', { name: 'Answers in!' }).waitFor()
    await page
      .getByRole('status')
      .filter({ hasText: new RegExp(`^Score: ${expectedScore}\\/12$`) })
      .waitFor()
    const answers = captured('submit-trivia')[0].body.answers
    check(
      `${tag}: the submitted values are the clicked options, not their indices`,
      QUESTIONS.every((q, i) => answers[q.id] === firstPicks[i])
    )
  } finally {
    await context.close()
  }
}

async function scenarioTriviaConflicts(env) {
  const { tag } = env
  const cases = [
    [
      'already submitted on fetch',
      'Trivia already submitted — one attempt per person',
      'Answers in!',
      'Trivia is closed',
    ],
    [
      'round closed on fetch',
      'Trivia is closed (phase: offers)',
      'Trivia is closed',
      'Answers in!',
    ],
  ]
  for (const [label, message, expected, forbidden] of cases) {
    const { context, page } = await open(env)
    try {
      ob = { ...ob, phase: 'idle' }
      faults.fetch = message
      await joinChase(page, `${tag} ${label}`)
      await page.getByRole('heading', { name: expected }).waitFor()
      check(`${tag} ${label}: shows ${expected}`, true)
      check(
        `${tag} ${label}: never shows ${forbidden}`,
        (await page.getByRole('heading', { name: forbidden }).count()) === 0
      )
    } finally {
      await context.close()
    }
  }
  const { context, page } = await open(env)
  try {
    ob = { ...ob, phase: 'idle' }
    await joinChase(page, `${tag} submit conflict`)
    await answerAll(page)
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    faults.submitConflict = 'Trivia answers already submitted — one attempt per person'
    await page.getByRole('button', { name: 'Send my answers' }).click()
    await page.getByRole('heading', { name: 'Answers in!' }).waitFor()
    check(
      `${tag}: an already-submitted conflict clears the draft`,
      (await readDraft(page)) === null
    )
    check(
      `${tag} submit conflict: answers in, not closed`,
      (await page.getByRole('heading', { name: 'Trivia is closed' }).count()) === 0
    )
  } finally {
    await context.close()
  }
}

async function scenarioPollFailure(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    ob = { ...ob, phase: 'idle' }
    await joinChase(page, tag)
    await waitQuestion(page, 1)
    await page.getByRole('button', { name: 'Red', exact: true }).click()
    await waitQuestion(page, 2)
    faults.state = 2
    await sleep(7500)
    await waitQuestion(page, 2)
    check(
      `${tag}: still on question 2 after failed polls`,
      (await page.getByText('Question 2 / 12', { exact: true }).count()) === 1
    )
    check(
      `${tag}: no pool fallback after failed polls`,
      (await page.getByRole('heading', { name: /in the pool/ }).count()) === 0
    )
    for (let n = 2; n <= 12; n++) {
      await waitQuestion(page, n)
      await page.getByRole('button', { name: 'Red', exact: true }).click()
    }
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    check(
      `${tag}: the answer given before the failure is kept`,
      (await page.locator('.review-row').first().innerText()).includes('Red')
    )
  } finally {
    await context.close()
  }
}

async function scenarioRoundReset(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    ob = { ...ob, phase: 'idle' }
    await joinChase(page, tag)
    await waitQuestion(page, 1)
    await page.getByRole('button', { name: 'Blue', exact: true }).click()
    await waitQuestion(page, 2)
    ob = { ...ob, attempt: null }
    await page.reload()
    await waitQuestion(page, 1)
    check(
      `${tag}: a restart with the same cycle and questions clears the draft`,
      (await readDraft(page)) === null
    )
    await sendAll(page)
    await sleep(3500)
    ob = { ...blankOnboarding(), phase: 'idle' }
    await waitQuestion(page, 1)
    check(`${tag}: a restart between reads returns to question 1`, true)
    await sendAll(page, () => 'Blue')
    ob = { ...blankOnboarding(), phase: 'idle' }
    await waitQuestion(page, 1)
    check(`${tag}: an immediate restart after submit returns to question 1`, true)
  } finally {
    await context.close()
  }
}

async function scenarioDraftInvalidation(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    ob = { ...ob, phase: 'idle' }
    await joinChase(page, tag)
    await waitQuestion(page, 1)
    await page.getByRole('button', { name: 'Blue', exact: true }).click()
    await waitQuestion(page, 2)
    const draft = await readDraft(page)
    check(`${tag}: original player has a saved draft`, draft !== null)
    const session = await page.evaluate(() => JSON.parse(localStorage.getItem('csh-session')))
    peopleRows.set(PAT_ID, mkPerson(PAT_ID, 'Pat M.'))
    await page.evaluate((next) => localStorage.setItem('csh-session', JSON.stringify(next)), {
      ...session,
      personId: PAT_ID,
      personName: 'Pat M.',
    })
    await page.reload()
    await waitQuestion(page, 1)
    check(
      `${tag}: another player neither restores nor removes Chase's draft`,
      (await readDraft(page)) === draft
    )
    await page.evaluate(
      (next) => localStorage.setItem('csh-session', JSON.stringify(next)),
      session
    )
    await page.reload()
    await waitQuestion(page, 2)

    const original = ob
    const invalidDraft = JSON.parse(draft)
    invalidDraft.answers[QUESTIONS[0].id] = 'Not an option'
    for (const [label, round, stored] of [
      ['changed cycle', { ...original, cycle: original.cycle + 1 }, draft],
      [
        'changed question IDs',
        {
          ...original,
          questions: [...QUESTIONS.slice(0, -1), { ...QUESTIONS.at(-1), id: OFFER_ROW_ID }],
        },
        draft,
      ],
      ['invalid answer', original, JSON.stringify(invalidDraft)],
      ['malformed JSON', original, '{'],
    ]) {
      ob = round
      await page.evaluate(
        ([key, value]) => localStorage.setItem(key, value),
        [CHASE_DRAFT_KEY, stored]
      )
      await page.reload()
      await waitQuestion(page, 1)
      check(`${tag}: ${label} discards the draft`, (await readDraft(page)) === null)
    }
  } finally {
    await context.close()
  }
}

async function scenarioKeyboard(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    ob = { ...ob, phase: 'idle' }
    await joinChase(page, tag)
    for (let n = 1; n <= 12; n++) {
      await waitQuestion(page, n)
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
    }
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    await waitFocus(page, 'Ready to send?')
    await page.getByRole('button', { name: 'Send my answers' }).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('heading', { name: 'Answers in!' }).waitFor()
    check(
      `${tag}: keyboard-only play submits all twelve`,
      sameIds(Object.keys(captured('submit-trivia')[0].body.answers), QUESTION_IDS)
    )
  } finally {
    await context.close()
  }
}

async function scenarioReview(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    ob = { ...ob, phase: 'idle' }
    await joinChase(page, tag)
    // Q1 wrong (Green), every other question right (Red).
    await answerAll(page, (n) => (n === 1 ? 'Green' : 'Red'))
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    await page.getByRole('button', { name: 'Send my answers' }).click()

    // P-1571: completion is the review — score, then every question with the
    // player's pick, the verdict, and the correct answer for the misses.
    await page.getByRole('heading', { name: 'Answers in!' }).waitFor()
    await page
      .getByRole('status')
      .filter({ hasText: /^Score: 11\/12$/ })
      .waitFor()
    await page.getByRole('heading', { name: 'Your answers' }).waitFor()
    const rows = page.locator('.answer-row')
    check(`${tag}: review lists all twelve questions`, (await rows.count()) === 12)
    check(
      `${tag}: eleven rows are correct`,
      (await page.locator('.answer-row.correct').count()) === 11
    )
    check(
      `${tag}: one row is wrong`,
      (await page.locator('.answer-row:not(.correct)').count()) === 1
    )

    const first = rows.nth(0)
    check(
      `${tag}: the wrong row names the picked option`,
      (await first.locator('.answer-pick').innerText()).includes('Your answer: Green')
    )
    check(
      `${tag}: the wrong row is labelled in text, not only in color`,
      /Wrong/.test(await first.locator('.answer-verdict').innerText())
    )
    check(
      `${tag}: the wrong row carries the correct answer`,
      /Answer: Red/.test(await first.locator('.answer-correct').innerText())
    )
    const second = rows.nth(1)
    check(
      `${tag}: the right row is labelled Correct with no correction`,
      /Correct/.test(await second.locator('.answer-verdict').innerText()) &&
        (await second.locator('.answer-correct').count()) === 0
    )
    check(
      `${tag}: both verdicts are visible text`,
      /Correct/.test(await second.innerText()) && /Wrong/.test(await first.innerText())
    )
    await fits(page, `${tag}: review`)
    check(
      `${tag}: waiting copy stays on the review screen`,
      (await page.getByText('Waiting for others.', { exact: true }).count()) === 1
    )

    // The review survives a reload (it is server state, not a local draft).
    const before = captured('trivia-review').length
    await page.reload()
    await page.getByRole('heading', { name: 'Your answers' }).waitFor()
    check(
      `${tag}: reload restores eleven correct rows`,
      (await page.locator('.answer-row.correct').count()) === 11
    )
    check(`${tag}: reload refetches the review`, captured('trivia-review').length > before)

    // A failed review fetch keeps the screen usable with a retry.
    faults.review = true
    await page.reload()
    await page.getByText('Submit your answers before the review').waitFor()
    faults.review = false
    await page.getByRole('button', { name: 'Try again' }).click()
    await page.getByRole('heading', { name: 'Your answers' }).waitFor()

    // P-1571: the quiz screen unmounts when the host closes the round, so the
    // review has to survive the phase change. Draft mode 'captains' wins over
    // the pool card, so the affordance rides on the draft screen.
    const beforeClose = captured('trivia-review').length
    ob = { ...ob, phase: 'offers', offer: null }
    await page.getByRole('heading', { name: 'Stage 1: Choose captains' }).waitFor()
    await page.getByText('Trivia score: 11/12', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Review your answers' }).click()
    await page.getByRole('heading', { name: 'Your answers' }).waitFor()
    check(
      `${tag}: the draft screen reopens the review with the wrong row marked`,
      (await page.locator('.answer-row:not(.correct)').count()) === 1
    )
    check(
      `${tag}: opening it from the draft fetches the review`,
      captured('trivia-review').length > beforeClose
    )
    await fits(page, `${tag}: draft review`)

    // P-1571: restart_captains keeps the cycle, so the cache key includes the
    // submission identity — the next round refetches instead of reusing it.
    const beforeRestart = captured('trivia-review').length
    ob = {
      ...ob,
      attempt: {
        startedAt: '2026-12-15T00:08:00.000Z',
        submittedAt: '2026-12-15T00:09:00.000Z',
        score: 12,
        total: 12,
      },
      answers: Object.fromEntries(QUESTIONS.map((q) => [q.id, CORRECT_OPTION])),
    }
    await page.getByText('Trivia score: 12/12', { exact: true }).waitFor()
    check(
      `${tag}: the previous round's review is not left on screen`,
      (await page.getByRole('heading', { name: 'Your answers' }).count()) === 0
    )
    await page.getByRole('button', { name: 'Review your answers' }).click()
    await page.getByRole('heading', { name: 'Your answers' }).waitFor()
    check(
      `${tag}: a restart refetches the review instead of reusing the cache`,
      captured('trivia-review').length > beforeRestart
    )
    check(
      `${tag}: the restarted review shows the new attempt`,
      (await page.locator('.answer-row').count()) === 12 &&
        (await page.locator('.answer-row.correct').count()) === 12
    )
    await fits(page, `${tag}: restarted review`)
  } finally {
    await context.close()
  }
}

async function scenarioShortHeight(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    ob = { ...ob, phase: 'idle' }
    await joinChase(page, tag)

    // A quiz card taller than the visible height must stay fully scrollable:
    // nothing is painted outside the document's scroll range, the first option
    // is never above the fold, and the last one is reachable.
    for (const height of [420, 350, 260]) {
      await page.setViewportSize({ width: env.width, height })
      await page.evaluate(() => window.scrollTo(0, 0))
      await waitQuestion(page, 1)
      const top = await page.evaluate(() => {
        const button = document.querySelector('.option')
        const bar = document.querySelector('.setup-bar.footer-links')
        return {
          optionTop: button?.getBoundingClientRect().top ?? -1,
          barTop: bar?.getBoundingClientRect().top ?? -1,
        }
      })
      check(
        `${tag} h${height}: the first option is not above the viewport (${top.optionTop})`,
        top.optionTop >= 0
      )
      check(`${tag} h${height}: Leave/Report stay at the top (${top.barTop})`, top.barTop >= 0)
      const clipped = await page.evaluate(() => {
        const limit = document.scrollingElement.scrollHeight + 1
        return [...document.querySelectorAll('body *')]
          .filter((el) => {
            const b = el.getBoundingClientRect()
            return b.width > 0 && b.height > 0 && b.bottom + window.scrollY > limit
          })
          .slice(0, 3)
          .map(
            (el) =>
              `${el.tagName.toLowerCase()}.${String(el.getAttribute('class') ?? '').split(' ')[0]}`
          )
      })
      check(
        `${tag} h${height}: no content is painted outside the scroll range (${clipped.join(' ')})`,
        clipped.length === 0
      )
      const bottom = await page.evaluate(() => {
        window.scrollTo(0, document.scrollingElement.scrollHeight)
        const options = [...document.querySelectorAll('.option')]
        const last = options[options.length - 1].getBoundingClientRect()
        const footer = document.querySelector('.report-footer')?.getBoundingClientRect()
        return {
          lastTop: last.top,
          lastBottom: last.bottom,
          footerBottom: footer ? footer.bottom : -1,
          innerHeight: window.innerHeight,
        }
      })
      check(
        `${tag} h${height}: the last option scrolls into view (${bottom.lastTop}-${bottom.lastBottom} of ${bottom.innerHeight})`,
        bottom.lastTop >= 0 && bottom.lastBottom <= bottom.innerHeight + 0.5
      )
      check(
        `${tag} h${height}: the report controls are reachable (${bottom.footerBottom})`,
        bottom.footerBottom > 0 && bottom.footerBottom <= bottom.innerHeight + 0.5
      )
      await fits(page, `${tag} h${height}: quiz`)
      await page.evaluate(() => window.scrollTo(0, 0))
    }

    // Firefox Android can hold the shell at a viewport-locked height while its
    // chrome animates (the reported clipping). Simulate that: a shell shorter
    // than the card must scroll the quiz INSIDE the stage.
    await page.setViewportSize({ width: env.width, height: 350 })
    await page.addStyleTag({ content: '#app { height: 320px; overflow: hidden }' })
    await page.evaluate(() => {
      const stage = document.querySelector('.stage')
      stage.scrollTop = 0
    })
    const locked = await page.evaluate(() => {
      const stage = document.querySelector('.stage')
      return {
        overflowY: getComputedStyle(stage).overflowY,
        justifyContent: getComputedStyle(stage).justifyContent,
        scrollHeight: stage.scrollHeight,
        clientHeight: stage.clientHeight,
      }
    })
    check(`${tag}: a locked shell leaves the quiz scrollable`, locked.overflowY === 'auto')
    check(
      `${tag}: the quiz is top-aligned, never centered out of reach (${locked.justifyContent})`,
      !/center/.test(locked.justifyContent)
    )
    check(
      `${tag}: the stage overflows and scrolls (${locked.scrollHeight} > ${locked.clientHeight})`,
      locked.scrollHeight > locked.clientHeight
    )
    const inside = await page.evaluate(() => {
      const stage = document.querySelector('.stage')
      stage.scrollTop = stage.scrollHeight
      const options = [...document.querySelectorAll('.option')]
      const last = options[options.length - 1].getBoundingClientRect()
      return { top: last.top, bottom: last.bottom, innerHeight: window.innerHeight }
    })
    check(
      `${tag}: the last option is reachable inside a locked shell (${inside.top}-${inside.bottom} of ${inside.innerHeight})`,
      inside.top >= 0 && inside.bottom <= inside.innerHeight + 0.5
    )

    // The submitted review uses the same stage: its last row must reach too.
    await answerAll(page)
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    await page.getByRole('button', { name: 'Send my answers' }).click()
    await page.getByRole('heading', { name: 'Your answers' }).waitFor()
    await page.evaluate(() => {
      const stage = document.querySelector('.stage')
      stage.scrollTop = stage.scrollHeight
    })
    const lastRow = await page.evaluate(() => {
      const rows = document.querySelectorAll('.answer-row')
      const b = rows[rows.length - 1].getBoundingClientRect()
      const stage = document.querySelector('.stage')
      return {
        top: b.top,
        bottom: b.bottom,
        height: b.height,
        innerHeight: window.innerHeight,
        viewport: stage.clientHeight,
      }
    })
    // A row can be taller than the scroll box at 200% text; what matters is
    // that its end is inside the viewport once scrolled to the end.
    check(
      `${tag}: the last review row is reachable (${lastRow.top}-${lastRow.bottom} of ${lastRow.innerHeight})`,
      lastRow.bottom <= lastRow.innerHeight + 0.5 &&
        lastRow.bottom > 0 &&
        (lastRow.top >= 0 || lastRow.height > lastRow.viewport)
    )
  } finally {
    await context.close()
  }
}

async function scenarioAccept(env, viaRealtime) {
  const { tag } = env
  const { context, page, getDeliver } = await open(env)
  try {
    setOfferPending()
    await joinChase(page, tag)
    await page.getByRole('heading', { name: 'Stage 1: Choose captains' }).waitFor()
    await page.getByRole('heading', { name: /be a captain\?/ }).waitFor()
    check(
      `${tag}: draft owns the document title`,
      (await page.title()) === 'Draft — Christmas Quest'
    )
    check(`${tag}: no countdown`, (await page.getByRole('timer').count()) === 0)
    await page.getByText('Trivia score: 6/12', { exact: true }).waitFor()
    check(`${tag}: accept target is at least 44px`, await targetsOk(page, '.accept'))
    await fits(page, `${tag}: offer`)
    await page.getByRole('button', { name: 'Accept', exact: true }).click()
    await page.getByRole('heading', { name: /You.re the captain of Fixture Team/ }).waitFor()
    await page.getByRole('status').filter({ hasText: 'Waiting for the other captains.' }).waitFor()
    const resps = captured('respond-captain-offer')
    check(
      `${tag}: the day-old offer accepts in one request`,
      resps.length === 1 && resps[0].body.accept === true
    )
    await sleep(1200)
    faults.gameStateDelayMs = 500
    const row = { ...mkPerson(CHASE_ID, 'Chase K.'), team_id: TEAM.id }
    peopleRows.set(CHASE_ID, row)
    if (viaRealtime) getDeliver()(CHASE_ID, row)
    await page.waitForFunction(
      (team) => JSON.parse(localStorage.getItem('csh-session')).teamId === team,
      TEAM.id
    )
    // Seating hands the session a teamId while the game-clock read is still in
    // flight (delayed here to cover the whole round trip). Stage 1 must stay on
    // screen; the clock-check placeholder must not replace the draft.
    const seating = await page.evaluate(async () => {
      const seen = { stageOne: 0, checking: 0 }
      const until = performance.now() + 250
      while (performance.now() < until) {
        if (document.body.innerText.includes('Stage 1: Choose captains')) seen.stageOne++
        if (document.body.innerText.includes('Checking the game clock')) seen.checking++
        await new Promise((resolve) => requestAnimationFrame(resolve))
      }
      return seen
    })
    check(
      `${tag}: the seated captain stays in stage 1 while the clock check is pending`,
      seating.stageOne > 0 && seating.checking === 0
    )
    const stageOne = page.getByRole('heading', { name: 'Stage 1: Choose captains' })
    check(`${tag}: the seated captain stays in stage 1`, await stageOne.isVisible())
    faults.gameStateDelayMs = 0
    ob = { ...ob, phase: 'draft' }
    await page.getByRole('heading', { name: 'Stage 2: Pick teammates' }).waitFor()
    await page
      .getByText(
        'Captains are set. Waiting for the host to start picks, then each captain picks teammates in turn.'
      )
      .waitFor()
    await page.getByText('Trivia score: 6/12', { exact: true }).waitFor()
    ob = { ...ob, phase: 'complete' }
    await page.locator('.bottom-nav').waitFor()
    await page.evaluate(() => (location.hash = '#/scoreboard'))
    await page.getByText('Your trivia score: 6/12', { exact: true }).waitFor()
  } finally {
    await context.close()
  }
}

async function scenarioPassRetry(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    setOfferPending()
    faults.respond = 1
    faults.respondResult = { status: 'passed' }
    await joinChase(page, tag)
    await page.getByRole('button', { name: 'Pass', exact: true }).click()
    await page.getByText('Network hiccup').waitFor()
    check(
      `${tag}: a failed pass offers a retry, not accept`,
      (await page.getByRole('button', { name: 'Accept', exact: true }).count()) === 0
    )
    await page.getByRole('button', { name: 'Try again', exact: true }).click()
    await page.getByRole('heading', { name: 'You passed on being a captain' }).waitFor()
    const resps = captured('respond-captain-offer')
    check(`${tag}: two pass requests`, resps.length === 2)
    check(
      `${tag}: the retry resends accept=false both times`,
      resps.every((r) => r.body.accept === false)
    )
  } finally {
    await context.close()
  }
}

// P-1594: the offer names no team until accept, the waiting screens name the
// team, the decline survives a reload, the offer heading takes focus ahead of
// the review link, and every reload lands in the draft instead of the shell.
async function scenarioCaptainWait(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    setOfferPending()
    await joinChase(page, tag)
    await page.getByRole('heading', { name: /be a captain\?/ }).waitFor()
    await waitFocus(page, 'be a captain?')
    check(`${tag}: the offer heading takes focus`, true)
    check(
      `${tag}: the offer says it does not expire`,
      (await page.getByText("this offer doesn't expire").count()) === 1
    )
    // P-1616: Accept/Pass use the app's minimal link treatment, not heavy
    // bordered buttons, in the same row as the footer actions (P-1595).
    const offerButtons = await page.evaluate(() => {
      const boxes = ['Accept', 'Pass'].map((label) => {
        const b = [...document.querySelectorAll('button')].find(
          (el) => el.textContent?.trim() === label
        )
        const r = b.getBoundingClientRect()
        const s = getComputedStyle(b)
        return {
          label,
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
      return { boxes }
    })
    check(
      `${tag}: Accept and Pass are quiet links (${offerButtons.boxes.map((b) => `${b.label} ${Math.round(b.width)}x${Math.round(b.height)} ${b.underline}/${b.border}`).join(', ')})`,
      offerButtons.boxes.every(
        (b) =>
          b.underline === 'underline' &&
          b.border === '0px' &&
          b.background === 'rgba(0, 0, 0, 0)' &&
          b.minHeight === '48px' &&
          b.height >= 44
      )
    )
    check(
      `${tag}: Accept and Pass share one row with an even 12px gap (tops ${offerButtons.boxes.map((b) => b.top).join('/')}, gap ${Math.round(offerButtons.boxes[1].left - offerButtons.boxes[0].right)})`,
      offerButtons.boxes[0].top === offerButtons.boxes[1].top &&
        Math.round(offerButtons.boxes[1].left - offerButtons.boxes[0].right) === 12
    )

    const beforeReview = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('button')]
      const accept = buttons.find((b) => b.textContent?.trim() === 'Accept')
      const review = buttons.find((b) => /Review your answers/.test(b.textContent ?? ''))
      return (
        !!accept &&
        !!review &&
        !!(accept.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING)
      )
    })
    check(`${tag}: Accept precedes Review your answers in the tab order`, beforeReview)

    faults.respondResult = { status: 'passed' }
    await page.getByRole('button', { name: 'Pass', exact: true }).click()
    await page.getByRole('heading', { name: 'You passed on being a captain' }).waitFor()
    await page.getByText('The next ranked candidate is being offered the spot.').waitFor()
    await page.reload()
    await page.getByRole('heading', { name: 'You passed on being a captain' }).waitFor()
    check(
      `${tag}: the decline copy survives a reload`,
      (await page.locator('.bottom-nav').count()) === 0
    )

    // The next loop re-offers the same player; accepting names the team and
    // opens the My team editor right on the waiting screen.
    faults.respondResult = null
    ob = {
      ...ob,
      offer: { status: 'pending', teamId: null, offeredAt: new Date().toISOString() },
    }
    await page.getByRole('button', { name: 'Accept', exact: true }).click()
    await page.getByRole('heading', { name: /You.re the captain of Fixture Team/ }).waitFor()
    await page.getByRole('heading', { name: 'My team: Fixture Team' }).waitFor()
    await page.getByLabel('Team name', { exact: true }).waitFor()
    check(`${tag}: the waiting screen carries the My team editor`, true)
    await fits(page, `${tag}: captain waiting`)
    await page.reload()
    await page.getByRole('heading', { name: /You.re the captain of Fixture Team/ }).waitFor()
    check(
      `${tag}: reload after accept stays on the captain screen`,
      (await page.locator('.bottom-nav').count()) === 0
    )

    // Stage 2 waiting, then a reload: the draft screen, never the app shell.
    ob = { ...ob, phase: 'draft' }
    await page.getByRole('heading', { name: 'Stage 2: Pick teammates' }).waitFor({ timeout: 8000 })
    await page.getByText('then each captain picks teammates in turn.').waitFor()
    await page.reload()
    await page.getByRole('heading', { name: 'Draft', level: 1 }).waitFor()
    check(
      `${tag}: reload during the draft lands on the draft screen`,
      (await page.locator('.bottom-nav').count()) === 0 &&
        (await page.getByRole('heading', { name: /in the pool/ }).count()) === 0
    )
    await page.getByRole('heading', { name: 'Stage 2: Pick teammates' }).waitFor()
  } finally {
    await context.close()
  }
}

async function scenarioHostSkip(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    setOfferPending()
    await joinChase(page, tag)
    await page.getByRole('heading', { name: /be a captain\?/ }).waitFor()
    ob = { ...ob, offer: null }
    await page.getByRole('heading', { name: 'Offer withdrawn' }).waitFor({ timeout: 8000 })
    check(
      `${tag}: no accept after a host skip`,
      (await page.getByRole('button', { name: 'Accept', exact: true }).count()) === 0
    )
    check(
      `${tag}: a skipped player stays in stage 1`,
      await page.getByRole('heading', { name: 'Stage 1: Choose captains' }).isVisible()
    )
  } finally {
    await context.close()
  }
}

async function scenarioFull(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    setOfferPending()
    faults.respondResult = { status: 'full' }
    await joinChase(page, tag)
    await page.getByRole('button', { name: 'Accept', exact: true }).click()
    await page.getByRole('heading', { name: 'All teams are set' }).waitFor()
    check(`${tag}: full copy replaces the offer`, true)
  } finally {
    await context.close()
  }
}

async function scenarioReoffer(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    setOfferPending()
    faults.respondResult = { status: 'passed' }
    await joinChase(page, tag)
    await page.getByRole('button', { name: 'Pass', exact: true }).click()
    await page.getByRole('heading', { name: 'You passed on being a captain' }).waitFor()
    // Loop 2 re-offers the same player: a new offeredAt is a new offer and
    // must reopen the choice instead of leaving the pass screen up.
    const now = Date.now()
    ob = {
      ...ob,
      offer: { status: 'pending', teamId: null, offeredAt: new Date(now).toISOString() },
    }
    await page.getByRole('button', { name: 'Accept', exact: true }).waitFor({ timeout: 8000 })
    check(`${tag}: a re-offer after a pass reopens Accept`, true)
    check(
      `${tag}: the reopened offer is not a stale decision`,
      (await page.getByRole('button', { name: 'Pass', exact: true }).count()) === 1
    )
  } finally {
    await context.close()
  }
}

async function scenarioRoutingChrome(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    ob = { ...ob, phase: 'draft' }
    await joinChase(page, tag)
    await page.getByRole('heading', { name: 'Stage 2: Pick teammates' }).waitFor()
    ob = { ...ob, phase: 'complete' }
    await page.getByText('Ask the host for a seat.', { exact: true }).waitFor()
    check(`${tag}: complete phase shows the pool card`, true)
    ob = { ...ob, phase: 'idle' }
    await waitQuestion(page, 1)
    check(
      `${tag}: trivia keeps Leave game`,
      (await page.getByRole('button', { name: 'Leave game', exact: true }).count()) === 1
    )
    check(
      `${tag}: trivia keeps Report a bug`,
      (await page.getByRole('button', { name: 'Report a bug' }).count()) === 1
    )
    await fits(page, `${tag}: trivia header`)
    setOfferPending()
    await page.getByRole('heading', { name: /be a captain\?/ }).waitFor()
    check(
      `${tag}: the offer route keeps Leave game`,
      (await page.getByRole('button', { name: 'Leave game', exact: true }).count()) === 1
    )
    check(
      `${tag}: the offer route keeps Report a bug`,
      (await page.getByRole('button', { name: 'Report a bug' }).count()) === 1
    )
    await fits(page, `${tag}: offer header`)
  } finally {
    await context.close()
  }
}

async function scenarioHost(env) {
  const { tag } = env
  const { context, page } = await open(env)
  try {
    const longName = 'Maximilianusbartholomewjohnsonsmithington'
    await joinChase(page, tag)
    await page.getByRole('button', { name: 'Host setup' }).click()
    await page.locator('input[placeholder="Host code"]').waitFor()
    await fits(page, `${tag}: host gate`)
    await page.fill('input[placeholder="Host code"]', HOST_CODE)
    await page.getByRole('button', { name: 'Unlock' }).click()
    await page.getByRole('button', { name: /^Gameplay\b/ }).click()
    await page.getByRole('heading', { name: 'Trivia & captains', level: 3 }).waitFor()
    await fits(page, `${tag}: section`)

    const card = page.locator('.onboarding-card')
    const rows = card.locator('.player-row')
    const countInput = card.getByLabel('Team count')
    const applyCount = card.getByRole('button', { name: 'Apply', exact: true })
    const useRecommended = card.getByRole('button', { name: 'Use recommended' })
    await card.getByText(/Recommended: \(1 players \+ 0 small-team\)/).waitFor()
    check(
      `${tag}: the one-player roster recommends two teams`,
      (await countInput.inputValue()) === '2'
    )
    check(`${tag}: the input minimum is two`, (await countInput.getAttribute('min')) === '2')
    await countInput.fill('1')
    await card.getByText(/need at least 2 teams.*1 is too few/).waitFor()
    await applyCount.click()
    await page.getByText('Team count must be a whole number from 2 to 8.').waitFor()
    check(`${tag}: applying one team sends no resize`, captured('set-team-count').length === 0)
    await useRecommended.click()

    peopleRows.set(PAT_ID, mkPerson(PAT_ID, 'Pat M.', { team_id: TEAM.id }))
    peopleRows.set(LONG_ID, mkPerson(LONG_ID, longName, { small_team: true }))

    // P-1569/P-1574: Pool and seats read as ONE ranking by trivia score (the
    // host sees who leads before captains are chosen), so a seated captain can
    // sort above or below a pool player; the unplayed player is always last.
    // The section polls, so a player finishing appears without a reload.
    progressState = new Map([
      [PAT_ID, { submitted: true, score: 12, place: 1 }],
      [CHASE_ID, { submitted: true, score: 6, place: 2 }],
    ])
    await page.getByText('2 of 3 players finished trivia').waitFor()
    const progressRowsUi = page.locator('label.player-row')
    check(`${tag}: one row per player`, (await progressRowsUi.count()) === 3)
    const ranked = await progressRowsUi.allInnerTexts()
    check(
      `${tag}: the seated captain ranks 1st at 12/12, above the pool`,
      ranked[0].includes('Pat M.') && /1st/.test(ranked[0]) && /12\/12/.test(ranked[0])
    )
    check(
      `${tag}: the pool player follows in place order at 2nd`,
      ranked[1].includes('Chase K.') && /2nd/.test(ranked[1]) && /6\/12/.test(ranked[1])
    )
    check(
      `${tag}: the unplayed player sorts last with a marker`,
      ranked[2].includes('Maximilianus') && /Not played yet/.test(ranked[2])
    )
    check(
      `${tag}: completion is text, not only color`,
      (await page.locator('.trivia-badge.done').count()) === 2
    )
    progressState.set(LONG_ID, { submitted: true, score: 4, place: 3 })
    await page.getByText('3 of 3 players finished trivia').waitFor()
    check(
      `${tag}: a finishing player updates live with their place`,
      /3rd/.test(await page.locator('label.player-row', { hasText: 'Maximilianus' }).innerText())
    )
    await fits(page, `${tag}: ranked pool`)

    const patRow = rows.filter({ hasText: 'Pat M.' })
    const patFlag = patRow.getByRole('checkbox')
    await patFlag.waitFor()
    check(`${tag}: the pre-draft checkbox starts unchecked`, !(await patFlag.isChecked()))
    check(
      `${tag}: the unchecked player is not labeled small-team`,
      (await patRow.getByText(/small team \(max 4\)/).count()) === 0
    )
    await patFlag.check()
    await page.getByText('Pat M.: small team, max 4 players.', { exact: true }).waitFor()
    check(`${tag}: an accepted write keeps the new value`, await patFlag.isChecked())
    const edits = captured('set-small-team')
    check(
      `${tag}: one pre-draft write targets Pat`,
      edits.length === 1 && edits[0].body.personId === PAT_ID && edits[0].body.small === true
    )
    check(
      `${tag}: no obsolete lock footnote`,
      (await card
        .getByText('Small-team flags lock when the draft starts.', { exact: true })
        .count()) === 0
    )
    await fits(page, `${tag}: long player name`)

    async function checkLockedRows(phaseLabel) {
      await card.getByText(phaseLabel, { exact: true }).waitFor()
      check(
        `${tag}: no checkboxes in ${phaseLabel}`,
        (await card.locator('input[type="checkbox"]').count()) === 0
      )
      await patRow.getByText('Fixture Team · small team (max 4)', { exact: true }).waitFor()
      await rows
        .filter({ hasText: longName })
        .getByText('In the pool · small team (max 4)', { exact: true })
        .waitFor()
      await rows.filter({ hasText: 'Chase K.' }).getByText('In the pool', { exact: true }).waitFor()
      check(
        `${tag}: text fills each player row in ${phaseLabel}`,
        await rows.evaluateAll((nodes) =>
          nodes.every((row) => row.firstElementChild?.clientWidth === row.clientWidth)
        )
      )
      await fits(page, `${tag}: ${phaseLabel}`)
    }

    // P-1573: the count input follows the roster-derived recommendation. Pat
    // and Long are both flagged small-team here: 3 players + 2 ÷ 4 → 2 teams.
    const derived = page.getByText(/Recommended: \(3 players \+ 2 small-team\) ÷ 4/)
    await derived.waitFor()
    check(`${tag}: the team count shows the roster derivation`, (await derived.count()) === 1)
    check(
      `${tag}: the derivation names the derived total`,
      (await derived.textContent())?.includes('2 teams') === true
    )
    check(
      `${tag}: an untouched count follows the roster`,
      await page.getByText(/· following the roster/).isVisible()
    )
    await countInput.fill('3')
    check(
      `${tag}: a typed count is marked as an override`,
      await page.getByText(/· overriding with 3/).isVisible()
    )
    await useRecommended.click()
    check(
      `${tag}: use recommended restores the derived count`,
      (await countInput.inputValue()) === '2'
    )

    await page.getByRole('button', { name: 'Open trivia' }).click()
    await page.locator('strong', { hasText: 'Trivia open' }).waitFor()
    check(`${tag}: flags stay visible during trivia`, await patFlag.isChecked())
    check(
      `${tag}: no leaderboard before close`,
      (await page.getByRole('list', { name: 'Top trivia scores' }).count()) === 0
    )
    teamCaptain = PAT_ID
    await page.getByRole('button', { name: 'Close trivia & choose captains' }).click()
    await checkLockedRows('Draft stage 1: Choose captains')
    const scores = page.getByRole('list', { name: 'Top trivia scores' }).getByRole('listitem')
    await scores.last().waitFor()
    check(
      `${tag}: leaderboard shows the ranked names, scores, and team labels`,
      (await scores.allTextContents()).join('|').replace(/\s+/g, ' ').trim() ===
        'Pat M.: 12/12 · Fixture Team|Chase K.: 6/12 · In the pool'
    )
    setOfferPending()
    await page.locator('.setup-row', { hasText: 'Chase K., rank 2 · In the pool' }).waitFor()
    const skip = page.getByRole('button', { name: 'Skip the offer to Chase K.' })
    await skip.waitFor()
    faults.skip = true
    await skip.click()
    await page.getByText('No pending offer for this player').waitFor()
    check(`${tag}: a rejected skip keeps the offer listed`, await skip.isVisible())
    await skip.click()
    await skip.waitFor({ state: 'detached' })
    const skips = captured('skip-current-offer')
    check(
      `${tag}: skip targets the pending person`,
      skips.length === 2 && skips.at(-1).body.personId === CHASE_ID
    )

    await page
      .locator('.setup-row', { hasText: 'Fixture Team' })
      .filter({ hasText: 'Pat M.' })
      .waitFor()
    check(`${tag}: captains come from team rows, not offers`, true)

    // P-1575: the host sees the offer loop and who the loop auto-assigned.
    ob = {
      ...ob,
      offerLoop: 3,
      autoCaptains: [{ personId: PAT_ID, teamId: TEAM.id }],
    }
    await page.getByText('· offer loop 3 of 3').waitFor()
    check(`${tag}: the host sees the offer loop`, true)
    await page.getByText('Auto-assigned captains (third offer loop): Pat M.').waitFor()
    check(`${tag}: the auto-assigned captain is named`, true)
    ob = { ...ob, offerLoop: 1, autoCaptains: [] }

    ob = { ...ob, candidatesExhausted: true }
    await page.getByText('No eligible ranked candidates remain').waitFor()
    ob = { ...ob, candidatesExhausted: false }

    ob = { ...ob, phase: 'draft' }
    await checkLockedRows('Draft stage 2: Pick teammates')
    ob = { ...ob, phase: 'complete' }
    await checkLockedRows('Selection done')
    check(`${tag}: no locked-phase writes`, captured('set-small-team').length === 1)

    await page.getByRole('button', { name: 'Restart captains' }).click()
    await page.getByText('Trivia reopened').waitFor()
    await page.getByRole('list', { name: 'Top trivia scores' }).waitFor({ state: 'detached' })
    await patFlag.waitFor()
    check(`${tag}: restart sent once`, captured('restart-captains').length === 1)

    faults.teamCount = 'locked'
    await countInput.fill('3')
    await applyCount.click()
    await page.getByText(/Added 1 team/).waitFor()
    const counts = captured('set-team-count')
    check(
      `${tag}: a locked count confirms, then retries forced`,
      env.dialogs >= 1 && counts.some((c) => !c.body.force) && counts.at(-1).body.force === true
    )

    const dialogsBefore = env.dialogs
    faults.teamCount = 'artifact'
    await countInput.fill('2')
    await applyCount.click()
    await page.getByText('has submissions').waitFor()
    check(
      `${tag}: an artifact blocker shows the real error with no force prompt`,
      env.dialogs === dialogsBefore && captured('set-team-count').at(-1).body.force !== true
    )
    await fits(page, `${tag}: after the controls ran`)
  } finally {
    await context.close()
  }
}

const SCENARIOS = [
  ['trivia', scenarioTrivia],
  ['trivia-shuffle', scenarioTriviaShuffle],
  ['trivia-retry', scenarioTriviaRetry],
  ['trivia-conflicts', scenarioTriviaConflicts],
  ['trivia-poll-failure', scenarioPollFailure],
  ['trivia-round-reset', scenarioRoundReset],
  ['trivia-draft-invalidation', scenarioDraftInvalidation],
  ['trivia-keyboard', scenarioKeyboard],
  ['trivia-review', scenarioReview],
  ['trivia-short-height', scenarioShortHeight],
  ['offer-accept-realtime', (env) => scenarioAccept(env, true)],
  ['offer-accept-poll', (env) => scenarioAccept(env, false)],
  ['offer-pass-retry', scenarioPassRetry],
  ['offer-captain-wait', scenarioCaptainWait],
  ['offer-host-skip', scenarioHostSkip],
  ['offer-full', scenarioFull],
  ['offer-loop-reoffer', scenarioReoffer],
  ['routing-chrome', scenarioRoutingChrome],
  ['host-controls', scenarioHost],
]
const CHROMIUM_RUNS = [
  { width: 320, theme: 'light' },
  { width: 360, theme: 'dark' },
  { width: 393, theme: 'light' },
]
const FIREFOX_SCENARIOS = new Set([
  'trivia',
  'trivia-keyboard',
  'trivia-review',
  'trivia-short-height',
  'offer-accept-poll',
  'offer-captain-wait',
  'host-controls',
])
const FIREFOX_RUNS = [{ width: 320, theme: 'light' }]

let failed = 0
const launchers = [
  ['chromium', chromium, process.env.CHROME_BIN],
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
      if (type === 'firefox' && !FIREFOX_SCENARIOS.has(name)) continue
      for (const run of type === 'chromium' ? CHROMIUM_RUNS : FIREFOX_RUNS) {
        const tag = `${type} ${run.width}px ${run.theme} ${name}`
        resetMockState()
        try {
          await fn({ type, browser, width: run.width, theme: run.theme, tag, dialogs: 0 })
          console.log(`ok ${tag}`)
        } catch (e) {
          failed++
          console.error(`FAIL ${tag}: ${e.message.split('\n')[0]}`)
        }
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
console.log('onboarding.browser: ALL SCENARIOS PASSED')
