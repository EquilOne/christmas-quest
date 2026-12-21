// Browser check for issue #16: the host code persists in localStorage for an
// hour of inactivity, so reloading or leaving and returning keeps the host
// panel unlocked, while an expired entry re-gates it.
//
// Fixture build (the harness intercepts Supabase; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/host-code.browser.mjs
//   node tests/browser/host-code.browser.mjs --browser chromium|firefox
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

const HOST_CODE = 'fixture-host-code-123'
const HOST_KEY = 'csh-host-code'
const HOUR = 60 * 60 * 1000
const VOTE_BONUS_FROZEN = 'That vote has already opened. Change the bonus before the ballot opens.'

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
const BONUS_TASK = {
  id: '33333333-4321-4321-4321-432143214321',
  title: 'Votable task',
  category: 'sightings',
  difficulty: 'easy',
  points: 10,
  description: '',
  votable: true,
  lat: null,
  lng: null,
  created_at: '2026-12-01T00:00:00Z',
}
const NON_VOTABLE_TASK = {
  ...BONUS_TASK,
  id: 'c3333333-4321-4321-4321-432143214322',
  title: 'Display task',
  votable: false,
}
const CATEGORIES = [
  { name: 'sightings', display_order: 1 },
  { name: 'challenges', display_order: 2 },
]
const PEOPLE = [
  { id: 'a1111111-4321-4321-4321-432143214321', name: 'Alice', team_id: TEAM.id },
  { id: 'b2222222-4321-4321-4321-432143214321', name: 'Bob', team_id: TEAM2.id },
  { id: 'c3333333-4321-4321-4321-432143214321', name: 'Pool', team_id: null },
]
const SUBMISSIONS = [
  {
    id: 'd4444444-4321-4321-4321-432143214321',
    team_id: TEAM2.id,
    task_id: BONUS_TASK.id,
    person_id: PEOPLE[1].id,
    person_name: 'Rival Rita',
    status: 'approved',
    revision: 1,
    created_at: '2026-12-23T12:00:00Z',
  },
  {
    id: 'e5555555-4321-4321-4321-432143214321',
    team_id: TEAM.id,
    task_id: BONUS_TASK.id,
    person_id: PEOPLE[0].id,
    person_name: 'Own Olive',
    status: 'approved',
    revision: 1,
    created_at: '2026-12-23T12:01:00Z',
  },
]
const BONUSES = [
  {
    id: 'f6666666-4321-4321-4321-432143214321',
    name: 'Best photo',
    description: '',
    points: 10,
    rule_type: 'vote',
    active: true,
    automatic_vote: true,
    ballot_selected: true,
    creation_order: 1,
    config: { task_id: BONUS_TASK.id },
    vote_round: 1,
  },
  {
    id: 'a7777777-4321-4321-4321-432143214321',
    name: 'Spirit',
    description: '',
    points: 10,
    rule_type: 'manual',
    active: true,
    config: {},
    vote_round: 0,
  },
]

// Minimal REST surface for the setup-mode scoreboard + host panel mount.
// The ballot switch is swappable so a scenario can move between closed and
// open voting (P-1529).
let fixtureVotesOpenAt = null

function restBody(path, url, bonuses) {
  // Keyset paging (pagedAll) issues an or= cursor filter for later pages;
  // serve it empty, exactly like the other fixture harnesses.
  if (url.searchParams.has('or')) return []
  switch (path) {
    case '/rest/v1/teams':
      return [TEAM, TEAM2]
    case '/rest/v1/people':
      return PEOPLE
    case '/rest/v1/tasks':
      return [NON_VOTABLE_TASK, BONUS_TASK]
    case '/rest/v1/submissions':
      return SUBMISSIONS
    case '/rest/v1/bonuses': {
      const id = url.searchParams.get('id')?.slice(3)
      const afterName = url.searchParams.get('name')?.slice(3)
      return bonuses
        .filter((b) => (!id || b.id === id) && (afterName == null || b.name > afterName))
        .sort((a, b) => (a.name === b.name ? (a.id < b.id ? -1 : 1) : a.name < b.name ? -1 : 1))
    }
    case '/rest/v1/bonus_awards':
      return []
    case '/rest/v1/vote_ballots':
      return []
    case '/rest/v1/bug_reports':
      return []
    case '/rest/v1/game_state':
      return [
        {
          id: 1,
          game_start: null,
          ended_at: null,
          soft_limit_minutes: 60,
          hard_limit_minutes: 90,
          max_penalty: 50,
          votes_open_at: fixtureVotesOpenAt,
          results_exported_at: null,
        },
      ]
    default:
      return []
  }
}

async function openFixture(browserType, browser, width, colorScheme, seed) {
  const bonuses = [...BONUSES]
  const bonusInserts = []
  const bonusUpdates = []
  const bonusFixture = { rows: bonuses, failRefresh: false, failUpdate: false }
  const categoryFixture = { rows: CATEGORIES, stalled: null, fail: false }
  const context = await browser.newContext({
    viewport: { width, height: 400 },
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
    if (u.pathname === '/functions/v1/host-op') {
      const body = req.postDataJSON() ?? {}
      if (body.action === 'ping') {
        return req.headers()['x-host-code'] === HOST_CODE
          ? fulfill({ ok: true, action: 'ping' })
          : fulfill({ ok: false, error: 'Invalid host code' }, 401)
      }
      if (body.action === 'insert-bonus') {
        bonusInserts.push(body)
        if (body.name === 'Rejected bonus')
          return fulfill({ ok: false, error: 'This bonus could not be added.' }, 409)
        if (
          body.ruleType === 'sweep_category' &&
          !categoryFixture.rows.some((row) => row.name === body.config.category)
        ) {
          return fulfill({ ok: false, error: 'Category no longer exists.' }, 409)
        }
        const id = crypto.randomUUID()
        bonuses.push({
          ...body,
          id,
          rule_type: body.ruleType,
          active: true,
          automatic_vote: false,
          ballot_selected: false,
          creation_order: bonuses.length + 1,
        })
        return fulfill({ ok: true, action: 'insert-bonus', bonusId: id })
      }
      if (body.action === 'update-bonus') {
        bonusUpdates.push(body)
        if (bonusFixture.failUpdate)
          return fulfill({ ok: false, error: 'Bonus update unavailable.' }, 503)
        const index = bonuses.findIndex((b) => b.id === body.bonusId)
        if (index === -1) return fulfill({ ok: false, error: 'Bonus not found' }, 404)
        if (bonuses[index].ballot_selected) {
          return fulfill({ ok: false, code: 'P17VF', error: VOTE_BONUS_FROZEN }, 409)
        }
        bonuses[index] = { ...bonuses[index], ...body.patch }
        return fulfill({ ok: true, action: body.action, bonusId: body.bonusId, update: body.patch })
      }
      return fulfill({ ok: true, action: body.action })
    }
    if (u.pathname === '/rest/v1/categories') {
      await categoryFixture.stalled
      return categoryFixture.fail ? fulfill({}, 503) : fulfill(categoryFixture.rows)
    }
    // 500 (not 503: postgrest-js retries that with a multi-second backoff),
    // with a message: a message-less error body makes postgrest-js return an
    // empty error object, which pagedAll reports as a silent success.
    if (u.pathname === '/rest/v1/bonuses' && bonusFixture.failRefresh)
      return fulfill({ message: 'Bonus list unavailable.' }, 500)
    if (u.pathname.startsWith('/rest/v1/')) return fulfill(restBody(u.pathname, u, bonuses))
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
  const page = await context.newPage()
  await page.addInitScript(
    ({ font, seedRecord }) => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${font}px`
      })
      // A seeded record lands before the app boots; otherwise the first
      // navigation starts from an empty store.
      if (!sessionStorage.getItem('csh-host-code-boot')) {
        sessionStorage.setItem('csh-host-code-boot', '1')
        if (seedRecord) localStorage.setItem('csh-host-code', JSON.stringify(seedRecord))
        else localStorage.removeItem('csh-host-code')
      }
    },
    { font: 32, seedRecord: seed ?? null }
  )
  await page.goto(appUrl)
  return { context, page, bonusInserts, bonusUpdates, bonusFixture, categoryFixture }
}

const gateInput = (page) => page.locator('.host-panel .gate input[aria-label="Host code"]')
const gate = (page) => page.locator('.host-panel .gate')
const menuHeading = (page) => page.getByRole('heading', { name: 'Host controls' })

async function openHostSetup(page) {
  await page.getByRole('button', { name: 'Host setup', exact: true }).click()
  await page.locator('.host-panel').waitFor()
}

async function unlock(page) {
  await gateInput(page).fill(HOST_CODE)
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await menuHeading(page).waitFor()
}

function storedRecord(page) {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  }, HOST_KEY)
}

async function scenarioUnlockReloadReturn(env) {
  const { tag } = env
  const { context, page } = await openFixture(env.type, env.browser, env.width, env.theme)
  try {
    await openHostSetup(page)
    check(`${tag}: the gate is up before unlocking`, await gate(page).isVisible())
    await unlock(page)
    check(`${tag}: unlocking hides the gate`, (await gate(page).count()) === 0)

    const record = await storedRecord(page)
    check(`${tag}: the code is persisted`, record?.code === HOST_CODE)
    const left = record ? record.expiresAt - Date.now() : -1
    check(
      `${tag}: expiry is ~1 hour ahead (${Math.round(left / 60000)} min)`,
      left > 55 * 60 * 1000 && left <= HOUR
    )

    await page.reload()
    await openHostSetup(page)
    await menuHeading(page).waitFor()
    check(`${tag}: a reload keeps the panel unlocked`, (await gate(page).count()) === 0)

    await page.getByRole('button', { name: '← Back to join' }).click()
    await openHostSetup(page)
    await menuHeading(page).waitFor()
    check(`${tag}: returning keeps the panel unlocked`, (await gate(page).count()) === 0)

    // The explicit Lock button still clears it.
    await page.getByRole('button', { name: 'Lock host panel', exact: true }).click()
    await gate(page).waitFor()
    check(`${tag}: Lock re-gates the panel`, (await storedRecord(page)) === null)
  } finally {
    await context.close()
  }
}

async function scenarioExpired(env) {
  const { tag } = env
  const seed = { code: HOST_CODE, expiresAt: Date.now() - 60_000 }
  const { context, page } = await openFixture(env.type, env.browser, env.width, env.theme, seed)
  try {
    await openHostSetup(page)
    await gate(page).waitFor()
    check(`${tag}: an expired entry re-gates the panel`, await gateInput(page).isVisible())
    check(`${tag}: the expired entry is removed`, (await storedRecord(page)) === null)
  } finally {
    await context.close()
  }
}

async function scenarioSeededLive(env) {
  const { tag } = env
  const seed = { code: HOST_CODE, expiresAt: Date.now() + HOUR - 60_000 }
  const { context, page } = await openFixture(env.type, env.browser, env.width, env.theme, seed)
  try {
    await openHostSetup(page)
    await menuHeading(page).waitFor()
    check(`${tag}: a live stored code unlocks without typing`, (await gate(page).count()) === 0)
  } finally {
    await context.close()
  }
}

// GH #48: award pickers name both person and team.
async function scenarioBonusLabels(env) {
  const { tag } = env
  const seed = { code: HOST_CODE, expiresAt: Date.now() + HOUR - 60_000 }
  const { context, page } = await openFixture(env.type, env.browser, env.width, env.theme, seed)
  try {
    await openHostSetup(page)
    await menuHeading(page).waitFor()
    await page.getByRole('button', { name: /Bonuses/ }).click()
    await page.getByRole('heading', { name: 'Bonuses & awards', level: 2 }).waitFor()

    await page
      .locator('label.select-field', { hasText: 'Bonus to award' })
      .locator('select')
      .selectOption(BONUSES[1].id)
    await page
      .locator('label.select-field', { hasText: 'Team receiving award' })
      .locator('select')
      .selectOption(TEAM2.id)
    const awardOptions = await page
      .locator('label.select-field', { hasText: 'Award submission' })
      .locator('select')
      .locator('option')
      .allTextContents()
    check(
      `${tag}: award submission options name person and team`,
      awardOptions.includes('Rival Rita — Second Team — Votable task')
    )
  } finally {
    await context.close()
  }
}

async function openBonuses(page) {
  await openHostSetup(page)
  await menuHeading(page).waitFor()
  await page.getByRole('button', { name: /Bonuses/ }).click()
  await page.getByRole('heading', { name: 'Bonuses & awards', level: 2 }).waitFor()
}

async function scenarioToggleBonus(env) {
  const { tag } = env
  const seed = { code: HOST_CODE, expiresAt: Date.now() + HOUR - 60_000 }
  const { context, page, bonusUpdates, bonusFixture } = await openFixture(
    env.type,
    env.browser,
    env.width,
    env.theme,
    seed
  )
  try {
    await openBonuses(page)
    const [vote, manual] = BONUSES
    const row = page.getByRole('listitem').filter({ hasText: manual.name })
    const voteRow = page.getByRole('listitem').filter({ hasText: vote.name })
    const option = page
      .getByRole('combobox', { name: 'Bonus to award' })
      .getByRole('option', { name: 'Spirit (10 pts)' })
    const deactivate = row.getByRole('button', { name: 'Deactivate Spirit (Manual: 10 pts)' })
    const reactivate = row.getByRole('button', { name: 'Reactivate Spirit (Manual: 10 pts)' })
    const checkUpdate = (index, bonusId, active) =>
      check(
        `${tag}: update ${index + 1} only sets active to ${active}`,
        JSON.stringify(bonusUpdates[index]) ===
          JSON.stringify({ action: 'update-bonus', bonusId, patch: { active } })
      )
    let cancelledPrompt
    page.once('dialog', (dialog) => {
      cancelledPrompt = dialog.message()
      return dialog.dismiss()
    })
    await deactivate.click()
    check(`${tag}: cancellation sends no update`, bonusUpdates.length === 0)
    check(`${tag}: deactivation warns about new awards`, cancelledPrompt.includes('new awards'))
    check(
      `${tag}: deactivation explains that stored awards stop counting`,
      cancelledPrompt.includes('Existing awards are kept but no longer count')
    )
    check(
      `${tag}: manual bonus deactivation does not mention the vote fallback`,
      !cancelledPrompt.includes('automatic 10-point vote bonus')
    )

    bonusFixture.failRefresh = true
    page.once('dialog', (dialog) => dialog.accept())
    await deactivate.click()
    await row
      .getByRole('alert')
      .filter({ hasText: "saved, but the list couldn't refresh" })
      .waitFor()
    check(
      `${tag}: a failed refresh disables stale controls without showing a success message`,
      (await deactivate.isDisabled()) && (await row.getByRole('status').count()) === 0
    )
    bonusFixture.failRefresh = false
    await row.getByRole('button', { name: 'Retry refresh' }).click()
    await row.getByText('Deactivated', { exact: true }).waitFor()
    await row.getByRole('status').filter({ hasText: 'Bonus “Spirit” deactivated.' }).waitFor()
    await option.waitFor({ state: 'detached' })
    checkUpdate(0, manual.id, false)
    check(`${tag}: retry refresh does not repeat the write`, bonusUpdates.length === 1)

    let reactivatePrompt
    page.once('dialog', (dialog) => {
      reactivatePrompt = dialog.message()
      return dialog.accept()
    })
    await reactivate.click()
    await row.getByText('Active', { exact: true }).waitFor()
    await row.getByRole('status').filter({ hasText: 'Bonus “Spirit” reactivated.' }).waitFor()
    await option.waitFor({ state: 'attached' })
    check(
      `${tag}: reactivation confirmation names the bonus`,
      reactivatePrompt?.startsWith('Reactivate “Spirit”')
    )
    checkUpdate(1, manual.id, true)

    page.once('dialog', (dialog) => dialog.accept())
    await voteRow
      .getByRole('button', { name: `Deactivate Best photo (Task: ${BONUS_TASK.title})` })
      .click()
    await voteRow.getByRole('alert').filter({ hasText: VOTE_BONUS_FROZEN }).waitFor()
    check(`${tag}: the refused row stays active`, await voteRow.getByText('Active').isVisible())
    checkUpdate(2, vote.id, false)

    bonusFixture.failUpdate = true
    page.once('dialog', (dialog) => dialog.accept())
    await deactivate.click()
    await row.getByRole('alert').filter({ hasText: 'Bonus update unavailable.' }).waitFor()
    check(
      `${tag}: non-conflict errors leave the row active`,
      await row.getByText('Active').isVisible()
    )
  } finally {
    await context.close()
  }
}

async function scenarioCreateVoteBonus(env) {
  const { tag } = env
  const seed = { code: HOST_CODE, expiresAt: Date.now() + HOUR - 60_000 }
  const { context, page, bonusInserts, bonusFixture } = await openFixture(
    env.type,
    env.browser,
    env.width,
    env.theme,
    seed
  )
  try {
    await openBonuses(page)
    const config = page.getByPlaceholder('Config JSON', { exact: false })
    const rule = page.getByRole('combobox', { name: 'Bonus rule' })
    const task = page.getByRole('combobox', { name: 'Vote task' })
    const judged = page.getByRole('checkbox', { name: 'Judged by the host' })
    const tiebreak = page.getByRole('combobox', { name: 'Vote tiebreak' })
    const name = page.getByPlaceholder('Name (e.g. Best Spirit)')
    const add = page.getByRole('button', { name: 'Add bonus', exact: true })

    await config.fill('{"category":"sightings"}')
    await rule.selectOption('vote')
    check(`${tag}: vote config uses no JSON field`, (await config.count()) === 0)
    await rule.selectOption('manual')
    check(`${tag}: changing rules clears old JSON`, (await config.inputValue()) === '')
    await rule.selectOption('vote')
    const labels = await task.locator('option').allTextContents()
    check(
      `${tag}: votable tasks are first and non-votable tasks are marked`,
      labels[1] === BONUS_TASK.title && labels[2] === `${NON_VOTABLE_TASK.title} (not votable)`
    )

    await name.fill('Rejected bonus')
    await add.click()
    await page.getByRole('alert').filter({ hasText: 'Pick the task this vote decides.' }).waitFor()
    check(`${tag}: no request without a task`, bonusInserts.length === 0)

    await task.selectOption({ label: BONUS_TASK.title })
    await page.getByText(/This replaces “Best photo” \(10 pts\) for this task/).waitFor()
    await add.click()
    await page.getByText('This bonus could not be added.', { exact: true }).waitFor()
    check(`${tag}: judging is off by default`, bonusInserts[0]?.config?.judged === false)
    check(`${tag}: earliest tiebreak by default`, bonusInserts[0]?.config?.tiebreak === 'earliest')

    await name.fill('Latest wins')
    await tiebreak.selectOption('latest')
    await add.click()
    await page.getByText('Bonus “Latest wins” added.', { exact: true }).waitFor()
    check(
      `${tag}: replacement with latest tiebreak is saved`,
      bonusInserts[1]?.config?.tiebreak === 'latest'
    )
    await task.selectOption({ label: BONUS_TASK.title })
    await page.getByText(/This replaces “Latest wins” \(25 pts\) for this task/).waitFor()

    await name.fill('Latest wins')
    await task.selectOption({ label: `${NON_VOTABLE_TASK.title} (not votable)` })
    await add.click()
    await page
      .getByRole('alert')
      .filter({ hasText: 'Pick a votable task, or turn on host judging.' })
      .waitFor()
    check(`${tag}: non-votable player vote is not sent`, bonusInserts.length === 2)
    await judged.check()
    await add.click()
    await page
      .getByRole('combobox', { name: 'Bonus to award' })
      .getByRole('option', { name: 'Latest wins (25 pts)' })
      .waitFor({ state: 'attached' })
    const sent = bonusInserts[2]
    check(
      `${tag}: picker sends the selected task id and judging flag`,
      sent?.ruleType === 'vote' &&
        sent.config?.task_id === NON_VOTABLE_TASK.id &&
        sent.config.judged === true
    )

    const namedRows = page
      .getByRole('listitem')
      .filter({ has: page.getByText('Latest wins', { exact: true }) })
    await namedRows.getByText(`Task: ${BONUS_TASK.title}`, { exact: true }).waitFor()
    await namedRows.getByText(`Task: ${NON_VOTABLE_TASK.title}`, { exact: true }).waitFor()
    const automaticIndex = bonusFixture.rows.findIndex((bonus) => bonus.automatic_vote)
    bonusFixture.rows[automaticIndex] = { ...bonusFixture.rows[automaticIndex], active: false }
    let votePrompt
    page.once('dialog', (dialog) => {
      votePrompt = dialog.message()
      return dialog.accept()
    })
    await namedRows
      .getByRole('button', {
        name: `Deactivate Latest wins (Task: ${BONUS_TASK.title})`,
        exact: true,
      })
      .click()
    check(
      `${tag}: the confirmation identifies the selected task for a duplicate name`,
      votePrompt?.includes(`“Latest wins” (Task: ${BONUS_TASK.title})`)
    )
    check(
      `${tag}: explicit vote bonus deactivation explains the automatic fallback`,
      votePrompt?.includes('this task will use the automatic 10-point vote bonus instead')
    )
    check(
      `${tag}: a still-votable task is not reported missing`,
      !(await page.getByText(/No votable tasks yet/).count())
    )
    await page
      .getByText('Tasks without an active vote bonus use the automatic 10-point vote bonus.')
      .waitFor()

    await name.fill('Judged favorite')
    await task.selectOption({ label: BONUS_TASK.title })
    await judged.check()
    await add.click()
    await page.getByText('Bonus “Judged favorite” added.', { exact: true }).waitFor()
    const judgedRow = page
      .getByRole('listitem')
      .filter({ has: page.getByText('Judged favorite', { exact: true }) })
    let judgedPrompt
    page.once('dialog', (dialog) => {
      judgedPrompt = dialog.message()
      return dialog.accept()
    })
    await judgedRow
      .getByRole('button', {
        name: `Deactivate Judged favorite (Task: ${BONUS_TASK.title})`,
        exact: true,
      })
      .click()
    check(
      `${tag}: judged vote bonus deactivation does not promise an automatic fallback`,
      judgedPrompt?.includes(`Deactivate “Judged favorite” (Task: ${BONUS_TASK.title})`) === true &&
        !judgedPrompt.includes('automatic 10-point vote bonus')
    )
  } finally {
    await context.close()
  }
}

async function scenarioCreateSweepBonus(env) {
  const { tag } = env
  const seed = { code: HOST_CODE, expiresAt: Date.now() + HOUR - 60_000 }
  const { context, page, bonusInserts } = await openFixture(
    env.type,
    env.browser,
    env.width,
    env.theme,
    seed
  )
  try {
    await openBonuses(page)
    const rule = page.getByRole('combobox', { name: 'Bonus rule' })
    const category = page.getByRole('combobox', { name: 'Sweep category' })
    const categoryError = page
      .getByRole('alert')
      .filter({ hasText: 'Pick the category this sweep covers.' })
    const add = page.getByRole('button', { name: 'Add bonus', exact: true })

    await rule.selectOption('sweep_category')
    const config = page.getByPlaceholder('Config JSON', { exact: false })
    check(`${tag}: sweep config uses no JSON field`, (await config.count()) === 0)
    await category.waitFor()
    const labels = await category.locator('option').allTextContents()
    check(
      `${tag}: picker uses loaded categories`,
      labels.slice(1).join(',') === 'sightings,challenges (no tasks yet)'
    )

    const name = page.getByPlaceholder('Name (e.g. Best Spirit)')
    await name.fill('Z Sweep')
    await add.click()
    await categoryError.waitFor()
    check(`${tag}: no request without a category`, bonusInserts.length === 0)

    await category.selectOption('challenges')
    await categoryError.waitFor({ state: 'hidden' })
    await rule.selectOption('vote')
    await rule.selectOption('sweep_category')
    check(`${tag}: changing rules clears the old category`, (await category.inputValue()) === '')

    await category.selectOption('sightings')
    await add.click()
    const award = page.getByRole('combobox', { name: 'Bonus to award' })
    const option = award.getByRole('option', { name: 'Z Sweep (automatic)' })
    await option.waitFor({ state: 'attached' })
    check(`${tag}: sweeps cannot be manually awarded`, await option.isDisabled())
    const [sent] = bonusInserts
    check(
      `${tag}: picker sends the selected category name`,
      bonusInserts.length === 1 &&
        sent?.ruleType === 'sweep_category' &&
        JSON.stringify(sent.config) === '{"category":"sightings"}'
    )
    await name.fill('A Sweep')
    await category.selectOption('sightings')
    await page
      .getByText('“A Sweep” sorts before “Z Sweep” and will take over this category.')
      .waitFor()
    await add.click()
    await award.getByRole('option', { name: 'A Sweep (automatic)' }).waitFor({ state: 'attached' })
    check(`${tag}: duplicate warning does not block saving`, bonusInserts.length === 2)

    await name.fill('M Sweep')
    await category.selectOption('sightings')
    await page
      .getByText('“A Sweep” already covers this category and will keep the award.')
      .waitFor()
  } finally {
    await context.close()
  }
}

async function scenarioSweepCategoryStates(env) {
  const { tag } = env
  const seed = { code: HOST_CODE, expiresAt: Date.now() + HOUR - 60_000 }
  const { context, page, bonusInserts, categoryFixture } = await openFixture(
    env.type,
    env.browser,
    env.width,
    env.theme,
    seed
  )
  const { promise, resolve } = Promise.withResolvers()
  categoryFixture.stalled = promise
  categoryFixture.fail = true
  try {
    await openBonuses(page)
    await page.getByRole('combobox', { name: 'Bonus rule' }).selectOption('sweep_category')
    await page.getByPlaceholder('Name (e.g. Best Spirit)').fill('Stale Sweep')
    const category = page.getByRole('combobox', { name: 'Sweep category' })
    const add = page.getByRole('button', { name: 'Add bonus', exact: true })
    await page.getByRole('status').filter({ hasText: 'Loading categories…' }).waitFor()
    check(`${tag}: cannot add a sweep while categories load`, await add.isDisabled())
    resolve()
    await page.getByRole('alert').filter({ hasText: 'Could not load categories.' }).waitFor()
    check(`${tag}: cannot add a sweep after lookup fails`, await add.isDisabled())

    categoryFixture.fail = false
    categoryFixture.rows = []
    await page.getByRole('button', { name: 'Retry categories' }).click()
    await page.getByText('No categories yet — add one in Setup.', { exact: true }).waitFor()
    check(`${tag}: cannot add a sweep with an empty category list`, await add.isDisabled())

    categoryFixture.rows = CATEGORIES
    const refresh = page.getByRole('button', { name: 'Refresh categories' })
    await refresh.click()
    await category.selectOption('challenges')
    categoryFixture.rows = CATEGORIES.slice(0, 1)
    await add.click()
    await page.getByText('Category no longer exists.', { exact: true }).waitFor()
    await page
      .getByRole('alert')
      .filter({ hasText: 'That category was removed. Pick another category.' })
      .waitFor()
    check(
      `${tag}: a rejected stale selection is cleared on refresh`,
      (await category.inputValue()) === ''
    )
    await add.click()
    check(`${tag}: no second request with the stale category`, bonusInserts.length === 1)
  } finally {
    resolve()
    await context.close()
  }
}

async function scenarioBallotSwitch(env) {
  const { tag } = env
  const seed = { code: HOST_CODE, expiresAt: Date.now() + HOUR - 60_000 }

  fixtureVotesOpenAt = null
  try {
    const { context, page } = await openFixture(env.type, env.browser, env.width, env.theme, seed)
    try {
      await openBonuses(page)
      check(
        `${tag}: the panel explains automatic voting`,
        await page.getByText(/Voting opens automatically at the hard limit/).isVisible()
      )
      check(
        `${tag}: the panel lists the votable task on the ballot`,
        (await page.locator('.ballot-tasks li').allTextContents()).includes('Votable task')
      )
    } finally {
      await context.close()
    }
  } finally {
    fixtureVotesOpenAt = null
  }

  fixtureVotesOpenAt = new Date().toISOString()
  try {
    const { context, page } = await openFixture(env.type, env.browser, env.width, env.theme, seed)
    try {
      await openBonuses(page)
      check(
        `${tag}: an open ballot offers close & finalise`,
        (await page
          .getByRole('button', { name: 'Close votes & finalise', exact: true })
          .count()) === 1
      )
      check(
        `${tag}: no open action while it is already open`,
        (await page.getByRole('button', { name: 'Open votes', exact: true }).count()) === 0
      )
    } finally {
      await context.close()
    }
  } finally {
    fixtureVotesOpenAt = null
  }
}

const scenarios = [
  ['unlock, reload, return', scenarioUnlockReloadReturn],
  ['expired entry', scenarioExpired],
  ['seeded live entry', scenarioSeededLive],
  ['bonus picker labels', scenarioBonusLabels],
  ['toggle bonus activity and show a ballot freeze inline', scenarioToggleBonus],
  ['create vote bonus', scenarioCreateVoteBonus],
  ['create sweep bonus', scenarioCreateSweepBonus],
  ['sweep category loading, retry, empty and stale states', scenarioSweepCategoryStates],
  ['ballot switch', scenarioBallotSwitch],
]

let failed = 0
for (const browserName of browserFilter ? [browserFilter] : ['chromium', 'firefox']) {
  const browserType = browserName === 'chromium' ? chromium : firefox
  const executablePath = browserName === 'chromium' ? process.env.CHROME_BIN : undefined
  const browser = await browserType.launch({ executablePath })
  try {
    for (const width of [320, 393]) {
      for (const theme of ['light', 'dark']) {
        const env = {
          type: browserName,
          browser,
          width,
          theme,
          tag: `${browserName} ${width} ${theme}`,
        }
        for (const [name, run] of scenarios) {
          try {
            await run(env)
            console.log(`✔ ${env.tag}: ${name}`)
          } catch (e) {
            failed += 1
            console.error(`✖ ${env.tag}: ${name}: ${e.message}`)
          }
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
console.log('host code persistence: all checks passed')
