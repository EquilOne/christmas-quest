// Browser regression for the P-1523 team card: captain identity edits (live on
// the scoreboard), post-draft free-agent pickup (live roster), the 5-seat cap,
// and the non-captain view. Fixture build plus mocked Supabase REST, RPC,
// functions, and realtime (no live backend). Runs at 320, 360, and 393 CSS px
// with 32px root text (200%), light and dark.
//
// Fixture build (the harness intercepts Supabase; never build against a real project):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/team-identity.browser.mjs
//   TEAM_SCENARIO='top three standings' TEAM_STANDINGS_SCREENSHOT_DIR=/path/to/evidence node tests/browser/team-identity.browser.mjs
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
  for (const p of globSync(
    join(
      os.homedir(),
      '.cache/pnpm/dlx/*/node_modules/.pnpm/playwright@*/node_modules/playwright/index.mjs'
    )
  )) {
    try {
      return await import(pathToFileURL(p).href)
    } catch {}
  }
  throw new Error('playwright module not found')
}

const { chromium } = await loadPlaywright()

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
const standingsScreenshotDir = process.env.TEAM_STANDINGS_SCREENSHOT_DIR

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function check(name, value) {
  if (!value) throw new Error(name)
}

const TEAM_A = '11111111-2323-2323-2323-232323232323'
const TEAM_B = '11111111-2323-2323-2323-232323232324'
const CAPTAIN = '99999999-2323-2323-2323-232323232321'
const MEMBER = '99999999-2323-2323-2323-232323232322'
const RIVAL_CAPTAIN = '99999999-2323-2323-2323-232323232323'
const FREE_ONE = '99999999-2323-2323-2323-232323232324'
const FREE_TWO = '99999999-2323-2323-2323-232323232325'
const FILLER = ['0a', '0b', '0c', '0d', '0e', '0f'].map(
  (n) => `99999999-2323-2323-2323-2323232323${n}`
)

let state
function resetState() {
  state = {
    phase: 'complete',
    teams: [
      {
        id: TEAM_A,
        join_code: 'ABCD',
        color: '#1d3a63',
        name: 'Blue Team',
        captain_person_id: CAPTAIN,
        mascot_key: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: TEAM_B,
        join_code: 'EFGH',
        color: '#a61b1b',
        name: 'Red Team',
        captain_person_id: RIVAL_CAPTAIN,
        mascot_key: 'Santa',
        created_at: '2026-12-01T00:00:01Z',
      },
    ],
    people: [
      {
        id: CAPTAIN,
        name: 'Ada Captain',
        team_id: TEAM_A,
        small_team: false,
        created_at: '2026-12-01T10:00:00Z',
      },
      {
        id: MEMBER,
        name: 'Bo Member',
        team_id: TEAM_A,
        small_team: false,
        created_at: '2026-12-01T10:00:01Z',
      },
      {
        id: RIVAL_CAPTAIN,
        name: 'Cy Rival',
        team_id: TEAM_B,
        small_team: false,
        created_at: '2026-12-01T10:00:02Z',
      },
      {
        id: FREE_ONE,
        name: 'Dee Late',
        team_id: null,
        small_team: false,
        created_at: '2026-12-23T10:00:00Z',
      },
      {
        id: FREE_TWO,
        name: 'Eli Late',
        team_id: null,
        small_team: false,
        created_at: '2026-12-23T10:00:01Z',
      },
    ],
    tasks: [],
    submissions: [],
  }
}
resetState()

const MASCOTS = [
  'Santa',
  'Reindeer',
  'Snowman',
  'Elf',
  'Penguin',
  'PolarBear',
  'Gingerbread',
  'Nutcracker',
]
const COLORS = {
  Holly: '#a61b1b',
  Cranberry: '#7e1f2e',
  Pine: '#1e4e36',
  Evergreen: '#2f6b4f',
  Mistletoe: '#5e7f2e',
  Gold: '#a67c00',
  Eggnog: '#e9d8a6',
  Icicle: '#9cc5dc',
  Midnight: '#1d3a63',
  Sugarplum: '#5b2e7e',
}
const hostCalls = []
let emitter = null

function hostOp(body, headers) {
  hostCalls.push({ body, headers })
  const hostPath = Boolean(headers['x-host-code'])
  if (body.action === 'update-team-identity') {
    const team = state.teams.find((t) => t.id === body.teamId)
    if (!team) return [404, { ok: false, error: 'Team not found' }]
    if (!hostPath && team.captain_person_id !== body.personId) {
      return [403, { ok: false, error: "Only this team's captain can change its identity" }]
    }
    const name = String(body.name ?? '').trim()
    if (
      !name ||
      name.length > 40 ||
      !MASCOTS.includes(body.mascotKey) ||
      !Object.values(COLORS).includes(String(body.color).toLowerCase())
    ) {
      return [400, { ok: false, error: 'invalid identity' }]
    }
    if (state.rejectIdentity) return [503, { ok: false, error: 'Team save unavailable' }]
    Object.assign(team, {
      name,
      mascot_key: body.mascotKey,
      color: String(body.color).toLowerCase(),
    })
    if (!hostPath) emitter?.('teams', 'UPDATE', team)
    return [
      200,
      {
        ok: true,
        action: body.action,
        teamId: team.id,
        name,
        mascotKey: body.mascotKey,
        color: team.color,
      },
    ]
  }
  if (body.action === 'pickup-free-agent') {
    const person = state.people.find((p) => p.id === body.personId)
    const team = hostPath
      ? state.teams.find((t) => t.id === body.teamId)
      : state.teams.find((t) => t.captain_person_id === body.captainPersonId)
    if (!person || person.team_id)
      return [
        409,
        {
          ok: false,
          code: 'already_seated',
          error: 'already_seated: this person already has a team',
        },
      ]
    if (!team) return [403, { ok: false, error: 'Only a team captain can add free agents' }]
    const members = state.people.filter((p) => p.team_id === team.id)
    const small = members.some((p) => p.small_team)
    if ((small && person.small_team) || members.length >= (small || person.small_team ? 4 : 5))
      return [
        409,
        { ok: false, code: 'full', error: 'full: this team has no seat for this person' },
      ]
    person.team_id = team.id
    emitter?.('people', 'UPDATE', person)
    return [200, { ok: true, action: body.action, teamId: team.id, personId: person.id }]
  }
  return [200, { ok: true, action: body.action }]
}

function eqParam(u, key) {
  const v = u.searchParams.get(key)
  return v?.startsWith('eq.') ? v.slice(3) : null
}

function singleOr(req, rows, row) {
  return (req.headers().accept ?? '').includes('vnd.pgrst.object') ? row : rows
}

async function openFixture(browser, width, colorScheme, rootFont) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    isMobile: true,
    hasTouch: true,
    colorScheme,
  })
  context.setDefaultTimeout(10_000)
  const joined = new Map()
  let nextRef = 1
  let deliverTo = null
  emitter = (table, type, record) => {
    for (const [topic, { jref, bindings }] of joined) {
      bindings.forEach((b) => {
        if (b.table !== table || (b.event !== '*' && b.event !== type)) return
        const f = /^(\w+)=eq\.(.+)$/.exec(b.filter ?? '')
        if (f && String(record[f[1]]) !== f[2]) return
        const data = {
          type,
          schema: 'public',
          table,
          commit_timestamp: new Date().toISOString(),
          columns: [],
          record,
          old_record: { id: record.id },
          errors: null,
        }
        deliverTo?.(
          JSON.stringify([
            jref,
            String(nextRef++),
            topic,
            'postgres_changes',
            { ids: [b.id], data, errors: null },
          ])
        )
      })
    }
  }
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
      const [status, body] = hostOp(req.postDataJSON() ?? {}, req.headers())
      return fulfill(body, status)
    }
    if (u.pathname === '/rest/v1/rpc/get_onboarding_state') {
      return fulfill({
        cycle: 1,
        phase: state.phase,
        version: 1,
        teamCount: state.teams.length,
        currentPickIndex: 0,
        serverTime: new Date().toISOString(),
        clockRunning: false,
        attempt: null,
        offer: null,
        candidatesExhausted: false,
      })
    }
    if (u.pathname === '/rest/v1/teams') {
      if (u.searchParams.has('or')) return fulfill([])
      const id = eqParam(u, 'id')
      if (id)
        return fulfill(
          singleOr(
            req,
            [state.teams.find((t) => t.id === id)].filter(Boolean),
            state.teams.find((t) => t.id === id) ?? null
          )
        )
      return fulfill(state.teams)
    }
    if (u.pathname === '/rest/v1/people') {
      if (u.searchParams.has('or')) return fulfill([])
      const id = eqParam(u, 'id')
      if (id) {
        const row = state.people.find((p) => p.id === id) ?? null
        return fulfill(singleOr(req, row ? [row] : [], row))
      }
      return fulfill(state.people)
    }
    if (u.pathname === '/rest/v1/tasks') return fulfill(u.searchParams.has('or') ? [] : state.tasks)
    if (u.pathname === '/rest/v1/submissions')
      return fulfill(u.searchParams.has('or') ? [] : state.submissions)
    if (u.pathname === '/rest/v1/game_state') {
      const row = {
        id: 1,
        game_start: null,
        ended_at: null,
        soft_limit_minutes: 60,
        hard_limit_minutes: 90,
        results_exported_at: null,
      }
      return fulfill(singleOr(req, [row], row))
    }
    return fulfill([])
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    deliverTo = (raw) => ws.send(raw)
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
        joined.set(tpc, { jref, bindings })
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
  })
  const page = await context.newPage()
  await page.addInitScript((font) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = `${font}px`
    })
  }, rootFont)
  return { context, page }
}

async function openAs(browser, width, theme, personId, teamId, personName, rootFont = 32) {
  const opened = await openFixture(browser, width, theme, rootFont)
  await opened.page.addInitScript(
    ({ personId, teamId, personName }) => {
      localStorage.setItem(
        'csh-session',
        JSON.stringify({ teamCode: null, teamId, personId, personName })
      )
    },
    { personId, teamId, personName }
  )
  await opened.page.goto(appUrl)
  return opened
}

async function noOverflow(page, tag) {
  const { scroll, client, wide } = await page.evaluate(() => {
    const limit = document.documentElement.clientWidth
    return {
      scroll: document.documentElement.scrollWidth,
      client: limit,
      wide: [...document.querySelectorAll('body *')]
        .filter((el) => el.getBoundingClientRect().right > limit + 1)
        .slice(0, 4)
        .map(
          (el) =>
            `${el.tagName}.${String(el.className).slice(0, 30)}:${(el.textContent || '').trim().slice(0, 16)}`
        ),
    }
  })
  check(
    `${tag}: horizontal overflow ${scroll} > ${client} at ${wide.join(' / ')}`,
    scroll <= client + 1
  )
}

async function measureTargets(page, tag, selector) {
  const boxes = await page.evaluate(
    (sel) =>
      [...document.querySelectorAll(sel)].map((el) => {
        const r = el.getBoundingClientRect()
        return {
          w: r.width,
          h: r.height,
          label: (el.getAttribute('aria-label') || el.textContent || el.tagName)
            .trim()
            .slice(0, 24),
        }
      }),
    selector
  )
  const small = boxes.filter((b) => b.w < 44 || b.h < 44)
  check(
    `${tag}: ${boxes.length} targets, under 44px: ${JSON.stringify(small.slice(0, 3))}`,
    boxes.length > 0 && small.length === 0
  )
}

async function openMyTeam(page) {
  await page.getByRole('button', { name: 'Game menu' }).click()
  await page.getByRole('button', { name: 'My team' }).click()
  await page.getByRole('heading', { level: 1 }).filter({ hasText: /Team/ }).first().waitFor()
}

const SCENARIOS = {
  async 'captain edits identity and the scoreboard follows live'(env) {
    const { page } = await openAs(env.browser, env.width, env.theme, CAPTAIN, TEAM_A, 'Ada Captain')
    await openMyTeam(page)
    await page.locator('#identity-heading').waitFor()
    await page.getByLabel('Team name').fill('Rudolph Crew')
    await page.getByRole('button', { name: 'Reindeer' }).click()
    const swatches = page
      .getByRole('group', { name: 'Team color', exact: true })
      .getByRole('button')
    const palette = await swatches.evaluateAll((buttons) =>
      buttons.map((button) => {
        const rgb = getComputedStyle(button).backgroundColor.match(/\d+/g).map(Number)
        return [
          button.getAttribute('aria-label'),
          '#' + rgb.map((channel) => channel.toString(16).padStart(2, '0')).join(''),
        ]
      })
    )
    check(
      'all ten palette swatches have the expected labels and colors',
      JSON.stringify(palette) === JSON.stringify(Object.entries(COLORS))
    )
    await page.getByRole('button', { name: 'Pine', exact: true }).click()
    await page.getByRole('button', { name: 'Save team' }).click()
    await page.getByText('Team saved.', { exact: true }).waitFor()
    const call = hostCalls.findLast((c) => c.body.action === 'update-team-identity')
    check(
      'identity call carries the captain session, not a host code',
      call && call.body.personId === CAPTAIN && !call.headers['x-host-code']
    )
    check(
      'identity call sends the normalized payload',
      call.body.name === 'Rudolph Crew' &&
        call.body.mascotKey === 'Reindeer' &&
        call.body.color === COLORS.Pine
    )
    await page.locator('#team-card-heading').filter({ hasText: 'Rudolph Crew' }).waitFor()
    await page.getByRole('button', { name: 'View all', exact: true }).click()
    await page.getByText('Rudolph Crew', { exact: false }).first().waitFor()
    await noOverflow(page, `${env.tag} scoreboard`)
  },

  async 'my team and feed preview the top three standings and open the scoreboard'(env) {
    const green = {
      id: '11111111-2323-2323-2323-232323232325',
      join_code: 'IJKL',
      color: COLORS.Pine,
      name: 'Green Team',
      captain_person_id: null,
      mascot_key: 'Elf',
      created_at: '2026-12-01T00:00:02Z',
    }
    state.teams.push(green, {
      ...green,
      id: '11111111-2323-2323-2323-232323232326',
      join_code: 'MNOP',
      color: COLORS.Gold,
      name: 'Gold Team',
      mascot_key: 'Gingerbread',
    })
    for (const [teamId, points] of [
      [TEAM_A, 40],
      [TEAM_B, 25],
      [green.id, 60],
    ]) {
      state.tasks.push({
        id: teamId,
        title: 'Holiday challenge',
        category: 'challenges',
        difficulty: 'easy',
        points,
        first_team: false,
        is_return: false,
        created_at: green.created_at,
      })
      state.submissions.push({
        id: teamId,
        team_id: teamId,
        task_id: teamId,
        person_id: teamId === TEAM_A ? MEMBER : RIVAL_CAPTAIN,
        person_name: teamId === TEAM_A ? 'Bo Member' : 'Cy Rival',
        revision: 0,
        status: 'approved',
        created_at: green.created_at,
      })
    }
    const { context, page } = await openAs(
      env.browser,
      env.width,
      env.theme,
      MEMBER,
      TEAM_A,
      'Bo Member',
      env.screenshotDir ? 16 : 32
    )
    const screenshot = async (name) => {
      if (env.screenshotDir)
        await page.screenshot({ path: join(env.screenshotDir, `${name}-390-dark.png`) })
    }
    const verifyScoreboard = async (viewAll) => {
      await viewAll.click()
      await page.getByRole('heading', { name: 'Scoreboard', exact: true, level: 1 }).waitFor()
      await page.getByText('Gold Team', { exact: true }).waitFor()
      check('View all uses the scoreboard route', new URL(page.url()).hash === '#/scoreboard')
      const champ = page.getByRole('region', { name: 'First place' })
      check(
        'the champion is not the viewer’s team, so it carries no own-team marker',
        (await champ.getByText('Your team', { exact: true }).count()) === 0
      )
      const blueRow = page.locator('.team-row').filter({ hasText: 'Blue Team' })
      await blueRow.getByText('Your team', { exact: true }).waitFor()
      check(
        'exactly the viewer’s ranked row is marked',
        (await page.getByText('Your team', { exact: true }).count()) === 1
      )
      await blueRow.click()
      await page.waitForFunction(
        () => document.querySelector('.team-row[aria-expanded="true"]') !== null
      )
      check(
        'the own-team marker survives expanding the row',
        (await blueRow.getByText('Your team', { exact: true }).count()) === 1
      )
      await blueRow.click()
    }
    let releaseScores
    const scoresReady = new Promise((resolve) => (releaseScores = resolve))
    try {
      await openMyTeam(page)
      const card = page.getByRole('region', { name: 'Standings', exact: true })
      const rows = card.getByRole('listitem')
      await rows.nth(2).waitFor()
      check('only three teams are shown', (await rows.count()) === 3)
      const order = ['Green Team 60 pts', 'Blue Team 40 pts', 'Red Team 25 pts']
      for (const [i, label] of order.entries()) {
        check(
          `place ${i + 1} shows ${label}`,
          (await rows.nth(i).innerText()).replace(/\s+/g, ' ').trim() === label
        )
      }
      const medals = card.locator('img')
      const sources = await medals.evaluateAll((images) =>
        images.map((image) => image.getAttribute('src'))
      )
      check(
        'places 1–3 show the correct themed medals',
        sources.length === 3 &&
          sources.every((src, index) => src.includes(`medal-${index + 1}-${env.theme}`))
      )
      await rows.nth(1).getByRole('img', { name: 'Your team' }).waitFor()

      const viewAll = card.getByRole('button', { name: 'View all', exact: true })
      const cardBox = await card.boundingBox()
      const linkBox = await viewAll.boundingBox()
      check(
        'View all is horizontally centered',
        Math.abs(cardBox.x + cardBox.width / 2 - linkBox.x - linkBox.width / 2) <= 1
      )
      await noOverflow(page, `${env.tag} standings`)
      await screenshot('my-team')
      await verifyScoreboard(viewAll)

      await context.route('**/rest/v1/bonus_awards*', async (route) => {
        await scoresReady
        return route.fallback()
      })
      await page.goto(`${appUrl}#/feed`)
      const feedCard = page.locator('header .accordion').first()
      const toggle = feedCard.getByRole('button', { name: /^Standings:/ })
      await toggle.getByText('Loading standings…', { exact: true }).waitFor()
      const placeholderBox = await toggle.boundingBox()
      check(
        'Feed starts collapsed and its toggle is at least 44px tall',
        (await toggle.getAttribute('aria-expanded')) === 'false' && placeholderBox.height >= 44
      )
      await toggle.press('Enter')
      check(
        'Feed toggle works before scoring loads',
        (await toggle.getAttribute('aria-expanded')) === 'true'
      )
      await toggle.press('Space')
      check(
        'Space collapses the Feed accordion',
        (await toggle.getAttribute('aria-expanded')) === 'false'
      )

      releaseScores()
      await feedCard.getByRole('button', { name: /1st place Green Team 60 pts/ }).waitFor()
      const loadedBox = await toggle.boundingBox()
      check(
        'the leading team replaces the placeholder without resizing the row',
        placeholderBox.height === loadedBox.height
      )
      const panel = feedCard.locator(`[id="${await toggle.getAttribute('aria-controls')}"]`)
      const feedViewAll = panel.getByRole('button', { name: 'View all', exact: true })
      await panel.waitFor({ state: 'hidden' })
      await toggle.getByRole('img', { name: '1st place' }).evaluate((img) => img.decode())
      await page.locator('.feed .thread').first().waitFor()
      await screenshot('feed-collapsed')
      await toggle.tap()
      check(
        'tapping the Feed toggle expands the accordion',
        (await toggle.getAttribute('aria-expanded')) === 'true'
      )
      await feedViewAll.waitFor()
      check(
        'the Feed accordion reveals exactly three rows',
        (await panel.getByRole('listitem').count()) === 3
      )
      await noOverflow(page, `${env.tag} expanded feed`)
      await screenshot('feed-expanded')
      await verifyScoreboard(feedViewAll)
    } finally {
      releaseScores()
      await context.close()
    }
  },

  async 'captain adds a free agent and the roster follows live'(env) {
    const { page } = await openAs(env.browser, env.width, env.theme, CAPTAIN, TEAM_A, 'Ada Captain')
    await openMyTeam(page)
    await page.locator('#agents-heading').waitFor()
    await page
      .getByRole('listitem')
      .filter({ hasText: 'Dee Late' })
      .getByRole('button', { name: 'Add to team' })
      .click()
    await page.getByRole('status').filter({ hasText: 'Dee Late joined your team.' }).waitFor()
    const roster = page.locator('#roster-heading').locator('xpath=following-sibling::ul[1]')
    await roster.getByText('Dee Late', { exact: true }).waitFor()
    check('roster shows three seats', (await roster.locator('li').count()) === 3)
    await noOverflow(page, `${env.tag} roster`)
  },

  async 'a full team disables pickups'(env) {
    for (const n of FILLER.slice(0, 3)) {
      state.people.push({
        id: n,
        name: `Filler ${n.slice(-2)}`,
        team_id: TEAM_A,
        small_team: false,
        created_at: '2026-12-01T11:00:00Z',
      })
    }
    const { page } = await openAs(env.browser, env.width, env.theme, CAPTAIN, TEAM_A, 'Ada Captain')
    await openMyTeam(page)
    await page.locator('#agents-heading').waitFor()
    await page.getByText('Your team is full.', { exact: false }).first().waitFor()
    check(
      'add buttons are disabled at five seats',
      await page.getByRole('button', { name: 'Add to team' }).first().isDisabled()
    )
    await noOverflow(page, `${env.tag} full`)
  },

  async 'a non-captain sees the roster only'(env) {
    state.people.find((p) => p.id === MEMBER).small_team = true
    const { page } = await openAs(env.browser, env.width, env.theme, MEMBER, TEAM_A, 'Bo Member')
    await openMyTeam(page)
    await page.locator('#roster-heading').waitFor()
    check('no identity form for a member', (await page.locator('#identity-heading').count()) === 0)
    check(
      'no free-agent pickups for a member',
      (await page.locator('#agents-heading').count()) === 0
    )
    await page.getByText('(you)', { exact: true }).waitFor()
    const roster = page.locator('#roster-heading').locator('xpath=following-sibling::ul[1]')
    await roster.getByText('Bo Member', { exact: true }).waitFor()
    // P-1618: the flag is host logistics; a player never sees it on their team.
    check(
      'the roster never labels a flagged player',
      (await page.getByText(/Small-team/i).count()) === 0
    )
    await noOverflow(page, `${env.tag} member`)
  },

  async 'host edits a team through the visible identity form'(env) {
    state.teams[1].color = 'red'
    state.people.find((p) => p.id === MEMBER).small_team = true
    state.people.find((p) => p.id === RIVAL_CAPTAIN).small_team = true
    state.people.find((p) => p.id === FREE_TWO).small_team = true
    for (const id of FILLER.slice(0, 2)) {
      state.people.push({
        id,
        name: `Filler ${id.slice(-2)}`,
        team_id: TEAM_A,
        small_team: false,
        created_at: '2026-12-01T11:00:00Z',
      })
    }
    const { page } = await openAs(env.browser, env.width, env.theme, MEMBER, TEAM_A, 'Bo Member')
    await page.getByRole('button', { name: 'Game menu' }).click()
    await page.getByRole('button', { name: 'Host setup' }).click()
    await page.getByLabel('Host code', { exact: true }).fill(HOST_CODE)
    await page.getByRole('button', { name: 'Unlock' }).click()
    await page.getByRole('button', { name: /^Teams & Rosters\b/ }).click()
    const teamsCard = page.locator('.host-panel > .card').filter({
      has: page.getByRole('heading', { name: 'Free agents', exact: true }),
    })
    const plainOptions = teamsCard.getByLabel('Team for Dee Late')
    const flaggedOptions = teamsCard.getByLabel('Team for Eli Late')
    check(
      'host cannot select a fifth seat on a Small-team',
      await plainOptions.locator(`option[value="${TEAM_A}"]`).isDisabled()
    )
    check(
      'host cannot seat a second flagged player even with open seats',
      await flaggedOptions.locator(`option[value="${TEAM_B}"]`).isDisabled()
    )
    check(
      'host can still choose a legal seat',
      await plainOptions.locator(`option[value="${TEAM_B}"]`).isEnabled()
    )
    await page.getByText('Blue Team · Small-team', { exact: true }).waitFor()
    const team = page.getByRole('region', { name: 'Red Team' })
    const mascots = team.getByRole('group', { name: 'Mascot', exact: true })
    await mascots.waitFor()
    check(
      'the host teams section has no free color inputs',
      (await page.locator('input[type="color"]').count()) === 0
    )
    await team.getByRole('button', { name: 'Delete team Red Team' }).waitFor()
    check(
      'save requires a mascot',
      await page
        .getByRole('region', { name: 'Blue Team' })
        .getByRole('button', { name: 'Save team' })
        .isDisabled()
    )
    const save = team.getByRole('button', { name: 'Save team' })
    check('save requires a palette color', await save.isDisabled())
    check(
      'the current mascot is selected',
      (await mascots.getByRole('button', { name: 'Santa' }).getAttribute('aria-pressed')) === 'true'
    )
    await mascots.getByRole('button', { name: 'Elf' }).click()
    await team.getByRole('button', { name: 'Sugarplum', exact: true }).click()
    const name = team.getByLabel('Team name')
    await name.fill('')
    check('save requires a name', await save.isDisabled())
    await name.fill('Host Crew')
    check('save enables with a complete identity', await save.isEnabled())
    state.rejectIdentity = true
    await save.click()
    await team.getByRole('alert').filter({ hasText: 'Team save unavailable' }).waitFor()
    state.rejectIdentity = false
    await save.click()
    const updated = page.getByRole('region', { name: 'Host Crew' })
    await updated.getByText('Team saved.', { exact: true }).waitFor()
    const call = hostCalls.findLast((c) => c.body.action === 'update-team-identity')
    check(
      'identity save uses the host path: code header, no captain id',
      call.headers['x-host-code'] === HOST_CODE && !('personId' in call.body)
    )
    check(
      'identity save carries the palette payload',
      call.body.teamId === TEAM_B &&
        call.body.name === 'Host Crew' &&
        call.body.mascotKey === 'Elf' &&
        call.body.color === COLORS.Sugarplum
    )
    await measureTargets(
      page,
      `${env.tag} host`,
      '.team-edit .swatch, .team-identity button, .team-identity input'
    )
    await noOverflow(page, `${env.tag} host`)
  },

  async 'host assigns a late player from Join names'(env) {
    const openTeam = '11111111-2323-2323-2323-232323232325'
    state.teams.push({
      id: openTeam,
      join_code: 'IJKL',
      color: '#1e4e36',
      name: 'Green Team',
      captain_person_id: null,
      mascot_key: 'Elf',
      created_at: '2026-12-01T00:00:02Z',
    })
    state.people.find((p) => p.id === MEMBER).small_team = true
    for (const [i, id] of FILLER.entries()) {
      state.people.push({
        id,
        name: `Filler ${i}`,
        team_id: i < 2 ? TEAM_A : TEAM_B,
        small_team: false,
        created_at: '2026-12-01T11:00:00Z',
      })
    }

    const { context, page } = await openAs(
      env.browser,
      env.width,
      env.theme,
      MEMBER,
      TEAM_A,
      'Bo Member'
    )
    const pickup = Promise.withResolvers()
    try {
      await page.route('**/functions/v1/host-op', async (route) => {
        if (route.request().postDataJSON()?.action === 'pickup-free-agent') await pickup.promise
        return route.fallback()
      })
      const openHost = async () => {
        await page.getByRole('button', { name: 'Game menu' }).click()
        await page.getByRole('button', { name: 'Host setup' }).click()
      }
      const openTeams = () => page.getByRole('button', { name: /^Teams & Rosters\b/ }).click()
      await openHost()
      await page.getByLabel('Host code', { exact: true }).fill(HOST_CODE)
      await page.getByRole('button', { name: 'Unlock' }).click()
      await openTeams()

      const row = page.locator('.roster-row').filter({
        has: page.getByRole('textbox', { name: 'Name for Dee Late', exact: true }),
      })
      await row.getByText('Unassigned', { exact: true }).waitFor()
      const picker = row.getByLabel('Team for Dee Late', { exact: true })
      const assign = row.getByRole('button', { name: 'Assign Dee Late', exact: true })
      await picker.waitFor()
      check('Assign is disabled before picking a team', await assign.isDisabled())
      check(
        'Small-team has no fifth seat',
        await picker.getByRole('option', { name: 'Blue Team (No seat)' }).isDisabled()
      )
      check(
        'standard team has no sixth seat',
        await picker.getByRole('option', { name: 'Red Team (No seat)' }).isDisabled()
      )
      await noOverflow(page, `${env.tag} roster picker`)

      await picker.selectOption(openTeam)
      await assign.click()
      check('Assign is disabled while the pickup is pending', await assign.isDisabled())
      pickup.resolve()
      await page.getByText('Dee Late assigned to Green Team.', { exact: true }).waitFor()
      await row.getByText('Green Team', { exact: true }).waitFor()
      await picker.waitFor({ state: 'hidden' })
      const call = hostCalls.findLast(({ body }) => body.action === 'pickup-free-agent')
      check(
        'the host seats Dee on the chosen team without a captain',
        call?.body.personId === FREE_ONE &&
          call.body.teamId === openTeam &&
          call.headers['x-host-code'] === HOST_CODE &&
          !('captainPersonId' in call.body)
      )

      await page.reload()
      await openHost()
      await openTeams()
      await row.getByText('Green Team', { exact: true }).waitFor()
      await picker.waitFor({ state: 'hidden' })
    } finally {
      pickup.resolve()
      await context.close()
    }
  },

  async 'join names shows one readable row per player'(env) {
    state.teams[0].name = 'team loser'
    state.teams[1].name = 'Team winner'
    const names = ['Chase', 'Katy', 'Liz', 'Santa Bby', 'Eli Late']
    for (const [i, person] of state.people.entries()) person.name = names[i]
    state.people[3].team_id = TEAM_B

    const { context, page } = await openAs(
      env.browser,
      env.width,
      env.theme,
      MEMBER,
      TEAM_A,
      'Katy'
    )
    try {
      await page.getByRole('button', { name: 'Game menu' }).click()
      await page.getByRole('button', { name: 'Host setup' }).click()
      await page.getByLabel('Host code', { exact: true }).fill(HOST_CODE)
      await page.getByRole('button', { name: 'Unlock' }).click()
      await page.getByRole('button', { name: /^Teams & Rosters\b/ }).click()
      const roster = page.locator('.host-panel > .card').filter({
        has: page.getByRole('heading', { name: 'Join names', exact: true }),
      })
      await roster.getByRole('button', { name: 'Delete Santa Bby', exact: true }).waitFor()
      check(
        'one Save action per player, with no extra rows',
        (await roster.getByRole('button', { name: /^Save\b/ }).count()) === names.length
      )
      const labels = ['team loser', 'team loser', 'Team winner', 'Team winner', 'Unassigned']
      for (const [i, name] of names.entries()) {
        const row = roster.locator('.setup-row').filter({
          has: page.getByRole('button', { name: `Delete ${name}`, exact: true }),
        })
        const input = row.getByRole('textbox')
        check(`one name field for ${name}`, (await input.count()) === 1)
        check(`${name} is prefilled`, (await input.inputValue()) === name)
        const fits = await input.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
        check(`${name} fits in its name field at ${env.width}px`, fits)
        await row.getByText(labels[i], { exact: true }).waitFor()
        await row.getByRole('button', { name: `Save name for ${name}`, exact: true }).waitFor()
      }
      await noOverflow(page, env.tag)
      await roster
        .getByRole('textbox', { name: 'Name for Santa Bby', exact: true })
        .fill('Santa Baby')
      await roster.getByRole('button', { name: 'Save name for Santa Bby', exact: true }).click()
      await page.getByText('Name updated.', { exact: true }).waitFor()
      const call = hostCalls.findLast((c) => c.body.action === 'rename-person')
      check(
        'Santa Bby’s Save renames the right person',
        call?.body.personId === FREE_ONE && call.body.name === 'Santa Baby'
      )

      const supplementary = '𐐀'.repeat(21)
      const renameInput = roster.getByRole('textbox', { name: 'Name for Santa Bby', exact: true })
      await renameInput.fill(supplementary)
      check(
        'supplementary-plane rename keeps all 21 code points',
        (await renameInput.inputValue()) === supplementary
      )
      check(
        'supplementary-plane rename enables Save',
        !(await roster
          .getByRole('button', { name: 'Save name for Santa Bby', exact: true })
          .isDisabled())
      )

      const newNameInput = roster.getByPlaceholder("New person's name")
      await newNameInput.fill(supplementary)
      check(
        'supplementary-plane add keeps all 21 code points',
        (await newNameInput.inputValue()) === supplementary
      )
      const addButton = roster.getByRole('button', { name: 'Add person', exact: true })
      check('supplementary-plane add enables Add', !(await addButton.isDisabled()))
      await addButton.click()
      let joinCall
      for (let i = 0; i < 40; i++) {
        joinCall = hostCalls.findLast((c) => c.body.action === 'join-person')
        if (joinCall) break
        await page.waitForTimeout(25)
      }
      check('supplementary-plane add sends the full name', joinCall?.body.name === supplementary)
    } finally {
      await context.close()
    }
  },

  async 'identity form is keyboard operable with 44px targets'(env) {
    const { page } = await openAs(env.browser, env.width, env.theme, CAPTAIN, TEAM_A, 'Ada Captain')
    await openMyTeam(page)
    await page.locator('#identity-heading').waitFor()
    const focused = () =>
      page.evaluate(() => {
        const el = document.activeElement
        return el ? (el.getAttribute('aria-label') || el.textContent || '').trim() : null
      })
    await page.waitForTimeout(100)
    await page.getByLabel('Team name').focus()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('Keyboard Crew')
    await page.keyboard.press('Tab')
    check('Tab from the name reaches the first mascot', (await focused()) === 'Santa')
    await page.keyboard.press('Space')
    check(
      'Space selects a mascot',
      (await page.getByRole('button', { name: 'Santa' }).getAttribute('aria-pressed')) === 'true'
    )
    for (let i = 0; i < 7; i++) await page.keyboard.press('Tab')
    check('Tab walks the mascots to the last one', (await focused()) === 'Nutcracker')
    await page.keyboard.press('Space')
    check(
      'Space selects the last mascot',
      (await page.getByRole('button', { name: 'Nutcracker' }).getAttribute('aria-pressed')) ===
        'true'
    )
    await page.keyboard.press('Tab')
    check('Tab from the last mascot reaches the first color swatch', (await focused()) === 'Holly')
    await page.keyboard.press('Enter')
    check(
      'Enter selects a color',
      (await page
        .getByRole('button', { name: 'Holly', exact: true })
        .getAttribute('aria-pressed')) === 'true'
    )
    for (let i = 0; i < Object.keys(COLORS).length; i++) await page.keyboard.press('Tab')
    check('Tab reaches Save team', (await focused()) === 'Save team')
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineWidth)
    check(`keyboard focus ring is visible (${outline})`, parseFloat(outline) >= 2)
    await page.keyboard.press('Enter')
    await page.getByText('Team saved.', { exact: true }).waitFor()
    const call = hostCalls.findLast((c) => c.body.action === 'update-team-identity')
    check(
      'keyboard save sends the captain session and the chosen values',
      call.body.personId === CAPTAIN &&
        call.body.color === COLORS.Holly &&
        call.body.mascotKey === 'Nutcracker' &&
        call.body.name === 'Keyboard Crew'
    )
    await measureTargets(page, `${env.tag} keyboard`, 'form.identity button, form.identity input')
    await noOverflow(page, `${env.tag} keyboard`)
  },
}

let failed = 0
const browser = await chromium.launch(
  existsSync('/usr/bin/chromium') ? { executablePath: '/usr/bin/chromium' } : {}
)
try {
  for (const [name, fn] of Object.entries(SCENARIOS)) {
    if (process.env.TEAM_SCENARIO && !name.includes(process.env.TEAM_SCENARIO)) continue
    const screenshotDir = name.includes('top three standings') ? standingsScreenshotDir : undefined
    for (const width of screenshotDir ? [390] : [320, 360, 393]) {
      for (const theme of screenshotDir ? ['dark'] : ['light', 'dark']) {
        const tag = `chromium ${width}px ${theme} ${name}`
        resetState()
        hostCalls.length = 0
        try {
          await fn({ browser, width, theme, tag, screenshotDir })
          console.log(`ok ${tag}`)
        } catch (e) {
          failed++
          const detail = e.message
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(0, 3)
            .join(' | ')
          console.error(`FAIL ${tag}: ${detail.slice(0, 400)}`)
        }
      }
    }
  }
} finally {
  await browser.close()
  server.close()
}
if (failed > 0) {
  console.error(`${failed} run(s) failed`)
  process.exit(1)
}
console.log('team-identity.browser: ALL SCENARIOS PASSED')
