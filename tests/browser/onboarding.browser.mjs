// Browser regression for the P-1520 onboarding UI: trivia, captain offers,
// onboarding routing, and the host trivia and captain controls. Fixture build
// plus mocked Supabase REST/RPC/functions/realtime (no live backend). Every
// scenario runs at 320, 360, and 393 CSS px with 32px root text (200%),
// alternating light and dark; keyboard-only trivia runs too. Layout checks
// compare documentElement.scrollWidth with clientWidth.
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
const QUESTIONS = Array.from({ length: 8 }, (_, i) => ({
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
    teamCount: 'ok',
  }
}
function resetMockState() {
  peopleRows = new Map()
  ob = blankOnboarding()
  teamCaptain = null
  capturedOps = []
  faults = blankFaults()
}
const captured = (kind) => capturedOps.filter((c) => c.kind === kind)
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
      const result = { submittedAt, score: 6, total: QUESTIONS.length }
      ob = { ...ob, attempt: { startedAt: ob.attempt?.startedAt ?? submittedAt, ...result } }
      return fulfill({
        ok: true,
        action: body.action,
        personId: body.personId,
        status: 'submitted',
        ...result,
      })
    }
    case 'respond-captain-offer': {
      await pause(faults.respondDelayMs)
      if (faults.respond > 0) {
        faults.respond -= 1
        return fulfill({ ok: false, error: 'Network hiccup' }, 500)
      }
      const result = faults.respondResult ?? { status: 'accepted', teamId: TEAM.id }
      if (result.status === 'accepted')
        ob = { ...ob, offer: { ...ob.offer, status: 'accepted', teamId: TEAM.id } }
      if (result.status === 'passed') ob = { ...ob, offer: null }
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
          { personId: PAT_ID, name: 'Pat M.', rank: 1, score: 8, total: QUESTIONS.length },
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
      `${tag}: progress reads 1 / 8`,
      (await page.getByText('Question 1 / 8', { exact: true }).count()) === 1
    )
    check(`${tag}: eight progress dots`, (await page.locator('.dot').count()) === 8)
    check(`${tag}: option targets are at least 44px`, await targetsOk(page, '.option'))
    await fits(page, `${tag}: question`)
    for (let n = 1; n <= 8; n++) {
      await waitQuestion(page, n)
      check(
        `${tag}: progress reads ${n} / 8`,
        (await page.getByText(`Question ${n} / 8`, { exact: true }).count()) === 1
      )
      await page.getByRole('button', { name: n === 3 ? 'Green' : 'Red', exact: true }).click()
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
    await page.getByText('8 of 8 answered.').waitFor()
    check(`${tag}: review lists eight rows`, (await page.locator('.review-row').count()) === 8)
    await fits(page, `${tag}: review`)
    await page.getByRole('button', { name: /Fixture question 3\?/ }).click()
    await waitQuestion(page, 3)
    await page.reload()
    await waitQuestion(page, 3)
    await page.getByRole('button', { name: 'Blue', exact: true }).click()
    await page.getByRole('heading', { name: 'Ready to send?' }).waitFor()
    check(`${tag}: an edit from review returns to review`, true)
    check(`${tag}: no score before submit`, (await page.getByText(/^Score:/).count()) === 0)
    const score = page.getByRole('status').filter({ hasText: /^Score: 6\/8$/ })
    faults.state = Infinity
    const draftBeforeSubmit = await readDraft(page)
    check(`${tag}: draft exists before submission`, draftBeforeSubmit !== null)
    await page.getByRole('button', { name: 'Send my answers' }).click()
    await page.getByRole('heading', { name: 'Answers in!' }).waitFor()
    await score.waitFor()
    check(`${tag}: successful submission clears the draft`, (await readDraft(page)) === null)
    await page.getByText('Waiting for others.', { exact: true }).waitFor()
    await fits(page, `${tag}: waiting`)
    const subs = captured('submit-trivia')
    check(`${tag}: exactly one submit`, subs.length === 1)
    const answers = subs[0].body.answers
    check(
      `${tag}: payload keys are exactly the eight question ids`,
      sameIds(Object.keys(answers), QUESTION_IDS)
    )
    check(`${tag}: the edited answer is in the payload`, answers[QUESTIONS[2].id] === 'Blue')
    check(
      `${tag}: the other answers match the picks`,
      QUESTIONS.every((q, i) => i === 2 || answers[q.id] === 'Red')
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
    await page.getByText('Trivia score: 6/8', { exact: true }).waitFor()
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
      `${tag}: payload keys are exactly the eight question ids`,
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
      (await page.getByText('Question 2 / 8', { exact: true }).count()) === 1
    )
    check(
      `${tag}: no pool fallback after failed polls`,
      (await page.getByRole('heading', { name: /in the pool/ }).count()) === 0
    )
    for (let n = 2; n <= 8; n++) {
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
    for (let n = 1; n <= 8; n++) {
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
      `${tag}: keyboard-only play submits all eight`,
      sameIds(Object.keys(captured('submit-trivia')[0].body.answers), QUESTION_IDS)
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
    await page.getByText('Trivia score: 6/8', { exact: true }).waitFor()
    check(`${tag}: accept target is at least 44px`, await targetsOk(page, '.accept'))
    await fits(page, `${tag}: offer`)
    await page.getByRole('button', { name: 'Accept', exact: true }).click()
    await page.getByRole('heading', { name: /You.re the captain!/ }).waitFor()
    await page.getByRole('status').filter({ hasText: 'Waiting for the other captains.' }).waitFor()
    const resps = captured('respond-captain-offer')
    check(
      `${tag}: the day-old offer accepts in one request`,
      resps.length === 1 && resps[0].body.accept === true
    )
    await sleep(1200)
    const row = { ...mkPerson(CHASE_ID, 'Chase K.'), team_id: TEAM.id }
    peopleRows.set(CHASE_ID, row)
    if (viaRealtime) getDeliver()(CHASE_ID, row)
    await page.waitForFunction(
      (team) => JSON.parse(localStorage.getItem('csh-session')).teamId === team,
      TEAM.id
    )
    check(
      `${tag}: the seated captain stays in stage 1`,
      await page.getByRole('heading', { name: 'Stage 1: Choose captains' }).isVisible()
    )
    ob = { ...ob, phase: 'draft' }
    await page.getByRole('heading', { name: 'Stage 2: Pick teammates' }).waitFor()
    await page.getByText('Captains are set. Waiting for the host to start picks.').waitFor()
    await page.getByText('Trivia score: 6/8', { exact: true }).waitFor()
    ob = { ...ob, phase: 'complete' }
    await page.locator('.bottom-nav').waitFor()
    await page.evaluate(() => (location.hash = '#/scoreboard'))
    await page.getByText('Your trivia score: 6/8', { exact: true }).waitFor()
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
    await page.getByRole('heading', { name: 'Maybe next time' }).waitFor()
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
    await page.getByRole('heading', { name: 'Maybe next time' }).waitFor()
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
    peopleRows.set(PAT_ID, mkPerson(PAT_ID, 'Pat M.', { team_id: TEAM.id }))
    peopleRows.set(LONG_ID, mkPerson(LONG_ID, longName, { small_team: true }))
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
    const patRow = rows.filter({ hasText: 'Pat M.' })
    const patFlag = patRow.getByRole('checkbox')
    await patFlag.waitFor()
    check(`${tag}: the pre-draft checkbox starts unchecked`, !(await patFlag.isChecked()))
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
    const derived = page.getByText(/Recommended: 3 players \+ 2 small-team ÷ 4 =/)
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
    await page.getByLabel('Team count').fill('3')
    check(
      `${tag}: a typed count is marked as an override`,
      await page.getByText(/· overriding with 3/).isVisible()
    )
    await page.getByRole('button', { name: 'Use recommended' }).click()
    check(
      `${tag}: use recommended restores the derived count`,
      (await page.getByLabel('Team count').inputValue()) === '2'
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
        'Pat M.: 8/8 · Fixture Team|Chase K.: 6/8 · In the pool'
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
    await page.getByLabel('Team count').fill('3')
    await page.getByRole('button', { name: 'Apply', exact: true }).click()
    await page.getByText(/Added 1 team/).waitFor()
    const counts = captured('set-team-count')
    check(
      `${tag}: a locked count confirms, then retries forced`,
      env.dialogs >= 1 && counts.some((c) => !c.body.force) && counts.at(-1).body.force === true
    )

    const dialogsBefore = env.dialogs
    faults.teamCount = 'artifact'
    await page.getByLabel('Team count').fill('2')
    await page.getByRole('button', { name: 'Apply', exact: true }).click()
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
  ['trivia-retry', scenarioTriviaRetry],
  ['trivia-conflicts', scenarioTriviaConflicts],
  ['trivia-poll-failure', scenarioPollFailure],
  ['trivia-round-reset', scenarioRoundReset],
  ['trivia-draft-invalidation', scenarioDraftInvalidation],
  ['trivia-keyboard', scenarioKeyboard],
  ['offer-accept-realtime', (env) => scenarioAccept(env, true)],
  ['offer-accept-poll', (env) => scenarioAccept(env, false)],
  ['offer-pass-retry', scenarioPassRetry],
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
  'offer-accept-poll',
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
