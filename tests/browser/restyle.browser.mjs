// Browser regression for the P-1513 restyle lane, reusing the shell harness
// patterns (tests/browser/shell-touch-regression.mjs, read-only): fixture
// build + mocked Supabase REST/storage/realtime. Checks what the static
// suite cannot: computed 36rem shell geometry at each viewport (with a root
// font-size readback — a scenario that silently ran at 16px instead of 32px
// fails), zero horizontal overflow measured against the configured viewport
// width (innerWidth can grow with the overflow itself), feed media truly
// edge-to-edge inside its card, the champion profile rendered without
// expansion — wrapping flex reflow verified with 100-point, 1000-point and
// (via --champ-points N) six-digit champions — the joined host-setup action
// round trip with focus management, fresh scroll-padding while the shell
// bars are unmounted, keyboard operability, and the safe-area token floors
// AND a faked 44px notch (the app reads insets through overridable --inset-*
// custom properties; env() itself cannot be emulated, so the fixture
// overrides the tokens — see app.css). Also asserts only the displayed mascot
// chunks are fetched at runtime (lazy import.meta.glob, no eager icons) and
// that a failed chunk import clears the stale icon and recovers via the
// bounded retry timer / connectivity event.
//
// Run (after the fixture build from tests/browser/README.md):
//   node tests/browser/restyle.browser.mjs
//   node tests/browser/restyle.browser.mjs --browser chromium|firefox
//   node tests/browser/restyle.browser.mjs --champ-points 100000
import { createServer } from 'node:http'
import { readFile, realpath } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, join, resolve, dirname, sep } from 'node:path'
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
const champFlagIndex = args.indexOf('--champ-points')
const champPointsFlag = champFlagIndex !== -1 ? Number(args[champFlagIndex + 1]) : null
if (champFlagIndex !== -1 && (!Number.isInteger(champPointsFlag) || champPointsFlag < 0)) {
  console.error('--champ-points requires a non-negative integer')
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
  throw new Error(
    'playwright module not found — set PLAYWRIGHT_PATH to a playwright/index.mjs ' +
      '(e.g. from `npm i -g playwright`) or install it resolvable from the repo',
  )
}

const { chromium, firefox } = await loadPlaywright()

const dist = resolve(await realpath(repoRoot), 'dist')
if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/index.html missing — fixture-env pnpm build first (tests/browser/README.md)')
  process.exit(1)
}

const team = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Fixture Team',
  color: '#14532d',
  join_code: 'DEMO',
  mascot_key: 'Reindeer',
}
const otherTeam = {
  id: '22222222-1111-4111-8111-111111111112',
  name: 'Rival Team',
  color: '#7f1d1d',
  join_code: 'RIVAL',
  mascot_key: 'Santa',
}
const people = [
  { id: '33333333-3333-4333-8333-333333333301', name: 'Fixture Player', name_key: 'fixture player', team_id: team.id, small_team: false },
  { id: '33333333-3333-4333-8333-333333333302', name: 'Second Player', name_key: 'second player', team_id: team.id, small_team: false },
  { id: '33333333-3333-4333-8333-333333333303', name: 'Rival Player', name_key: 'rival player', team_id: otherTeam.id, small_team: false },
]
const task = (n) => ({
  id: `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`,
  title: `Task ${String(n).padStart(2, '0')}`,
  description: 'Find a Christmas decoration.',
  category: 'sightings',
  difficulty: 'easy',
  points: 10,
})
const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString()
const sub = (n, teamId, taskId, status) => ({
  id: `${String(n).padStart(8, '0')}-2222-4222-8222-222222222222`,
  team_id: teamId,
  task_id: taskId,
  person_name: people[n % 3].name,
  status,
  revision: 1,
  created_at: minutesAgo(30 + n),
  lat: null,
  lng: null,
})
const media = (n, submissionId) => ({
  id: `${String(n).padStart(8, '0')}-4444-4444-8444-444444444444`,
  submission_id: submissionId,
  type: 'photo',
  storage_path: `fixture-${n}.png`,
  created_at: minutesAgo(29 + n),
})
const sub1 = sub(1, team.id, task(1).id, 'approved')
const sub2 = sub(2, team.id, task(2).id, 'flagged')
const sub3 = sub(3, team.id, task(3).id, 'approved')
const sub4 = sub(4, otherTeam.id, task(1).id, 'approved')

// Fixture for a champion worth exactly `points`: 20 base from approved tasks
// 1+3 (10 from task 1 alone, 0 with neither), topped up by a manual bonus
// award. Big totals (100, 1000, 100000000) force the champion profile to
// survive wide scores at 320px with 200% text; small ones (0) keep the score
// assertion honest. Only the full-submission variant keeps the four-thread
// inventory the feed checks count on.
function buildTables(points) {
  const base = points >= 20 ? 20 : points >= 10 ? 10 : 0
  const submissions = base === 20 ? [sub1, sub2, sub3, sub4] : base === 10 ? [sub1, sub2] : [sub2]
  const mediaRows =
    base === 20
      ? [media(1, sub1.id), media(2, sub1.id), media(3, sub3.id), media(4, sub4.id)]
      : base === 10
        ? [media(1, sub1.id), media(2, sub1.id)]
        : []
  const bonusPoints = points - base
  return {
    teams: [team, otherTeam],
    people,
    tasks: [task(1), task(2), task(3)],
    // Threads are one per (team, task): two photos, no photos, one photo, one photo.
    submissions,
    media: mediaRows,
    categories: [{ name: 'sightings', display_order: 1 }],
    game_state: [{ game_start: null, ended_at: null, soft_limit_minutes: 60, hard_limit_minutes: 90 }],
    bonuses: bonusPoints > 0 ? [{
      id: '44444444-9999-4999-8999-999999999999',
      name: 'Host bonus',
      description: '',
      points: bonusPoints,
      rule_type: 'manual',
      active: true,
      config: {},
      vote_round: 0,
    }] : [],
    bonus_awards: bonusPoints > 0 ? [{
      id: '44444444-8888-4888-8888-888888888888',
      bonus_id: '44444444-9999-4999-8999-999999999999',
      team_id: team.id,
      is_vote: false,
      submission_id: null,
      superseded_at: null,
      awarded_at: minutesAgo(10),
    }] : [],
  }
}
// Valid 1×1 opaque pixel (Firefox rejects PNGs with bad CRCs — Chromium
// silently tolerates them, which turns every image into a broken alt box).
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNgYGAAAAAEAAHI6uv5AAAAAElFTkSuQmCC',
  'base64',
)

const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname
    const file = resolve(dist, path === '/' ? 'index.html' : path.slice(1))
    if (!file.startsWith(dist + sep)) {
      res.writeHead(400).end()
      return
    }
    const bytes = await readFile(await realpath(file))
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp' }[
      extname(file)
    ]
    res.writeHead(200, { 'content-type': mime ?? 'application/octet-stream' }).end(bytes)
  } catch {
    res.writeHead(404).end()
  }
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
process.on('SIGTERM', () => server.close())
const origin = `http://127.0.0.1:${server.address().port}`
const SUPABASE_ORIGIN = 'http://127.0.0.1:46150' // baked into the fixture build

function check(name, value) {
  if (!value) throw new Error(name)
}

async function openRestyle(browserType, browser, width, rootFont, colorScheme, forcedColors = false, points = 20, block = { mascots: false }) {
  const tables = buildTables(points)
  const context = await browser.newContext({
    viewport: { width, height: 760 },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme,
  })
  context.setDefaultTimeout(10_000)
  const assetRequests = []
  await context.route('**/*', async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    if (u.origin === origin) {
      // Mascot-chunk blocker for the failed-import recovery scenario.
      if (block.mascots && /Icon-[A-Za-z0-9_-]+\.js$/.test(u.pathname) &&
        /Santa|Reindeer|Snowman|Elf|Penguin|PolarBear|Gingerbread|Nutcracker/.test(u.pathname)) {
        return route.abort()
      }
      assetRequests.push(u.pathname)
      return route.continue()
    }
    if (u.origin === SUPABASE_ORIGIN) {
      const h = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
      }
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
      if (u.pathname.startsWith('/storage/v1/')) {
        return route.fulfill({ status: 200, headers: h, contentType: 'image/png', body: pixel })
      }
      if (process.env.RESTYLE_DEBUG) console.error('SUPA', u.pathname.split('/').pop(), u.search.slice(0, 140))
      const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
      // Keyset paging issues an or= filter for later pages; serve it empty.
      const list = u.searchParams.has('or') ? [] : (tables[u.pathname.split('/').pop()] ?? [])
      // maybeSingle() (e.g. fetchTeam's teams?id=eq…) sends Accept: */* but
      // still errors on a multi-row array — object-ify id-filtered lookups.
      const objectified = single || (u.searchParams.get('id')?.startsWith('eq.') ?? false)
      return route.fulfill({
        status: 200,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify(objectified ? (list[0] ?? null) : list),
      })
    }
    return route.abort()
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (Array.isArray(m)) {
        const [j, r, t] = m
        ws.send(JSON.stringify([j, r, t, 'phx_reply', { status: 'ok', response: { postgres_changes: [] } }]))
      } else if (m.event) {
        ws.send(
          JSON.stringify({
            topic: m.topic,
            ref: m.ref,
            join_ref: m.join_ref,
            event: 'phx_reply',
            payload: { status: 'ok', response: { postgres_changes: [] } },
          }),
        )
      }
    })
  })

  const page = await context.newPage()
  const cdp = browserType === 'chromium' ? await context.newCDPSession(page) : null
  await page.addInitScript(({ team: t, rootFont: font, forcedColors: forced }) => {
    // P-1517: identity is personId — a session without it is discarded.
    localStorage.setItem('csh-session', JSON.stringify({
      personId: '33333333-3333-4333-8333-333333333301',
      teamId: t.id,
      teamCode: t.join_code,
      personName: 'Fixture Player',
    }))
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = `${font}px`
    })
  }, { team, rootFont, forcedColors })
  if (forcedColors) {
    await page.emulateMedia({ forcedColors: 'active', colorScheme })
  }
  await page.goto(origin)
  await page.locator('.task-open').last().waitFor()
  return { context, page, assetRequests, cdp }
}

// The 36rem cap is rem-based: at 200% root text the computed max-width is
// 36rem×32px (1152px) and still cannot force page overflow.
async function shellCheck(page, width, rootFont, theme, label) {
  const m = await page.evaluate(() => ({
    max: parseFloat(getComputedStyle(document.querySelector('#app')).maxWidth),
    root: parseFloat(getComputedStyle(document.documentElement).fontSize),
    scroll: document.documentElement.scrollWidth,
  }))
  const tag = `${label} ${width}px ${rootFont}px ${theme}`
  // The scenario must actually run at the requested root size — a 200% pass
  // that silently renders at 16px proves nothing.
  check(`${tag}: root font is ${rootFont}px (${m.root})`, Math.abs(m.root - rootFont) < 0.5)
  check(`${tag}: #app max-width is 36rem (${m.max})`, Math.abs(m.max - 36 * m.root) < 0.5)
  // Overflow is measured against the CONFIGURED viewport width: innerWidth
  // grows with the overflow itself, so it can never catch one.
  check(`${tag}: no horizontal overflow (${m.scroll} > viewport ${width})`, m.scroll <= width)
}

async function feedCheck(page, width, theme, label, rootFont = 16) {
  await page.getByRole('button', { name: 'Feed', exact: true }).click()
  await page.locator('.thread').first().waitFor()
  const tag = `${label} feed ${width}px ${theme}`
  const s = await page.evaluate(async () => {
    const content = (card) => {
      const cs = getComputedStyle(card)
      return { left: card.getBoundingClientRect().left + parseFloat(cs.borderLeftWidth), right: card.getBoundingClientRect().right - parseFloat(cs.borderRightWidth) }
    }
    const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const out = []
    // Skipped (off-screen) content-visibility:auto cards report approximate
    // geometry in Firefox — scroll each card into view, then measure it while
    // it is the visible one.
    for (const card of document.querySelectorAll('.thread')) {
      card.scrollIntoView({ block: 'nearest' })
      await frames()
      const box = content(card)
      out.push({
        photos: [...card.querySelectorAll('.photo')].map((p) => {
          const r = p.getBoundingClientRect()
          return { left: r.left, right: r.right, width: r.width }
        }),
        content: box,
        time: Boolean(card.querySelector('.thread-time')),
        flag: Boolean(card.querySelector('.flag-btn')),
        badges: [...card.querySelectorAll('.badge')].map((b) => b.textContent.trim()),
      })
    }
    return out
  })
  check(`${tag}: four threads (one per team+task)`, s.length === 4)
  for (const card of s) {
    check(`${tag}: header shows a relative time`, card.time)
    // Only approved rows carry a flag action; flagged/rejected ones don't.
    check(`${tag}: approved rows keep the flag action`, card.badges.some((b) => b.startsWith('approved')) === card.flag)
    for (const p of card.photos) {
      check(`${tag}: photo bleeds to the card edges (l=${p.left} c=${card.content.left})`, p.left >= card.content.left - 1)
      check(`${tag}: photo bleeds to the card edges (r=${p.right} c=${card.content.right})`, p.right <= card.content.right + 1)
    }
  }
  const singles = s.filter((c) => c.photos.length === 1)
  const doubles = s.filter((c) => c.photos.length === 2)
  check(`${tag}: two single-photo threads`, singles.length === 2)
  check(`${tag}: one 2-up thread`, doubles.length === 1)
  for (const card of singles) {
    const span = card.content.right - card.content.left
    check(`${tag}: single photo spans the full card width (${card.photos[0].width} vs ${span})`, Math.abs(card.photos[0].width - span) <= 2)
  }
  const span = doubles[0].content.right - doubles[0].content.left
  check(`${tag}: 2-up tiles split the card`, doubles[0].photos.every((p) => p.width < span) && doubles[0].photos.every((p) => p.width > span * 0.35))

  // Media viewer still opens from the full-bleed photo.
  await page.locator('.photo-btn').first().click()
  await page.locator('dialog.viewer[open]').waitFor()
  await page.locator('.viewer-close').click()
  await page.locator('dialog.viewer[open]').waitFor({ state: 'detached' })
  await shellCheck(page, width, rootFont, theme, label)
}

async function championCheck(page, width, theme, label, expectedPoints, rootFont = 16) {
  await page.getByRole('button', { name: 'Scoreboard', exact: true }).click()
  const region = page.getByRole('region', { name: 'First place' })
  await region.waitFor()
  await page.locator('.champ-avatar svg image').first().waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.row-avatar svg image').length === 2)
  const medal = region.locator('img')
  check('champion has the theme-matched medal', (await medal.getAttribute('src')).includes(`medal-1-${theme}-`))
  check('champion medal is decorative', (await medal.getAttribute('alt')) === '')
  const ranks = await page.locator('.team-row .rank img').evaluateAll((imgs) => imgs.map((img) => img.alt))
  check('row medals expose the ranks', ranks.join(', ') === '1st place, 2nd place')
  const cardBorders = await page.locator('.champ-profile, .team-card').evaluateAll((cards) =>
    cards.map((card) => [getComputedStyle(card).borderColor, getComputedStyle(card).boxShadow].join(';')),
  )
  check('leader cards use the standard perimeter', cardBorders.length === 3 && new Set(cardBorders).size === 1)
  await region.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
  await page.waitForTimeout(100)
  const tag = `${label} champion ${width}px ${theme}`
  const s = await region.evaluate((el) => {
    const meta = el.querySelector('.champ-meta')
    const name = el.querySelector('.champ-name')
    const score = el.querySelector('.champ-score')
    const nameStyle = getComputedStyle(name)
    const metaBox = meta.getBoundingClientRect()
    const cardBox = el.getBoundingClientRect()
    const scoreBox = score.getBoundingClientRect()
    return {
      text: el.textContent,
      // Exact displayed total: parse the digits out of the total element
      // (a substring match makes "0 pts" pass inside "20 pts").
      total: Number((el.querySelector('.champ-total')?.textContent ?? '').replace(/\D/g, '')),
      totalCapped: /\+/.test(el.querySelector('.champ-total')?.textContent ?? ''),
      mascot: Boolean(el.querySelector('svg image')),
      colorRing: /border-color:\s*rgb/.test(el.querySelector('.champ-avatar').getAttribute('style')),
      visible: cardBox.width > 0 && cardBox.height > 0,
      meta: { w: metaBox.width, h: metaBox.height },
      nameLines: name.getBoundingClientRect().height / parseFloat(nameStyle.lineHeight || nameStyle.fontSize),
      scoreRight: scoreBox.right,
      cardRight: cardBox.right - parseFloat(getComputedStyle(el).borderRightWidth),
      scoreVisible: scoreBox.width > 0 && scoreBox.height > 0,
    }
  })
  check(`${tag}: profile visible`, s.visible)
  check(`${tag}: team name shown`, s.text.includes('Fixture Team'))
  // Totals beyond the app's display bound render capped ("999999+"); within
  // it the displayed score must equal the requested one exactly.
  const expectCapped = expectedPoints > 999_999
  check(`${tag}: score shown exactly (${s.total} vs ${expectedPoints})`, expectCapped ? s.total === 999_999 && s.totalCapped : s.total === expectedPoints)
  check(`${tag}: pts unit shown`, s.text.replace(/\s+/g, ' ').includes('pts'))
  check(`${tag}: mascot avatar`, s.mascot)
  check(`${tag}: team-color ring`, s.colorRing)
  check(`${tag}: member names shown`, s.text.includes('Fixture Player') && s.text.includes('Second Player'))
  check(`${tag}: ranked list still present`, (await page.locator('.team-card').count()) === 2)
  // Reflow: the metadata column must never collapse (a 0px column stacks the
  // names letter-by-letter) and the score must stay inside the card.
  check(`${tag}: metadata column non-zero (${s.meta.w}×${s.meta.h})`, s.meta.w >= 100 && s.meta.h > 0)
  check(`${tag}: name does not letter-stack (${s.nameLines.toFixed(1)} lines)`, s.nameLines <= 2.2)
  check(`${tag}: score inside the card`, s.scoreRight <= s.cardRight + 1 && s.scoreVisible)
  await shellCheck(page, width, rootFont, theme, label)
  return s
}

async function hostActionCheck(page, label, width, rootFont, theme, cdp = null) {
  // Keyboard operability: focus the host action (native button — one Tab for
  // a real user) and activate it with Enter. Firefox's sequential focus
  // navigation won't advance from a body-focus reset in a scripted context,
  // so sequential reachability is not asserted per-keypress.
  await page.locator('.host-action').focus()
  check(`${label}: host action focusable`, await page.evaluate(() => document.activeElement?.classList.contains('host-action')))
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: 'Host panel' }).waitFor()
  const tag = `${label} host ${width}px ${rootFont}px ${theme}`

  // The setup bar carries the same safe-area treatment as the shell bars
  // (max(12px, inset-top) / max(16px, inset-sides)). env() itself cannot be
  // emulated, so the app reads insets through overridable :root tokens
  // (app.css): the floor is asserted first, then a faked 44px notch must
  // flow through to the computed padding — 44px, not the 12px floor.
  const pad = await page.evaluate(() => {
    const cs = getComputedStyle(document.querySelector('.setup-bar'))
    return { top: cs.paddingTop, left: cs.paddingLeft, bottom: cs.paddingBottom, scrollPadTop: getComputedStyle(document.documentElement).scrollPaddingTop, scrollPadBottom: getComputedStyle(document.documentElement).scrollPaddingBottom }
  })
  check(`${tag}: setup bar has side padding (${pad.left})`, parseFloat(pad.left) >= 16)
  check(`${tag}: setup bar has top padding (${pad.top})`, parseFloat(pad.top) >= 12)
  const notch = await page.evaluate(() => {
    const style = document.createElement('style')
    style.textContent = ':root { --inset-top: 44px !important; --inset-left: 44px !important; --inset-right: 44px !important; }'
    document.head.appendChild(style)
    const cs = getComputedStyle(document.querySelector('.setup-bar'))
    const r = { top: cs.paddingTop, left: cs.paddingLeft, right: cs.paddingRight }
    style.remove()
    return r
  })
  check(`${tag}: faked 44px notch reaches the setup bar top (${notch.top})`, Math.abs(parseFloat(notch.top) - 44) < 0.5)
  check(`${tag}: faked 44px notch reaches the setup bar side (${notch.left})`, Math.abs(parseFloat(notch.left) - 44) < 0.5)
  check(`${tag}: faked 44px notch reaches the setup bar right (${notch.right})`, Math.abs(parseFloat(notch.right) - 44) < 0.5)
  // Chromium only: the real env() path — CDP overrides env(safe-area-inset-*)
  // and the :root tokens must pass it straight through to the padding.
  if (cdp) {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 44, left: 44, right: 44, bottom: 0 } })
    const env = await page.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('.setup-bar'))
      return { top: cs.paddingTop, left: cs.paddingLeft, right: cs.paddingRight }
    })
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
    check(`${tag}: CDP env() notch reaches the setup bar top (${env.top})`, Math.abs(parseFloat(env.top) - 44) < 0.5)
    check(`${tag}: CDP env() notch reaches the setup bar left (${env.left})`, Math.abs(parseFloat(env.left) - 44) < 0.5)
    check(`${tag}: CDP env() notch reaches the setup bar right (${env.right})`, Math.abs(parseFloat(env.right) - 44) < 0.5)
  }
  // Shell bars are unmounted — their scroll-padding reservation must be gone.
  check(`${tag}: scroll-padding cleared (${pad.scrollPadTop})`, Math.abs(parseFloat(pad.scrollPadTop) - 5) < 1)
  check(`${tag}: scroll-padding-bottom cleared (${pad.scrollPadBottom})`, Math.abs(parseFloat(pad.scrollPadBottom) - 5) < 1)
  check(`${tag}: shell chrome hidden`, (await page.locator('.top-bar').count()) === 0 && (await page.locator('.bottom-nav').count()) === 0)
  check(`${tag}: one main`, (await page.getByRole('main').count()) === 1)
  await page.getByRole('button', { name: '← Back to game' }).press('Enter')
  await page.locator('.top-bar').waitFor()
  const back = await page.waitForFunction(() => {
    const el = document.querySelector('.host-action')
    return el && document.activeElement === el ? document.activeElement.getAttribute('aria-label') : null
  })
  check(`${label}: focus returns to the host action`, (await back.jsonValue()) === 'Host setup')
  // Returning re-mounts the bars: scroll-padding must track each bar when it
  // pins and stay at the floor when it legitimately doesn't (200% text —
  // pinned bars would eat 45% of the viewport, so they stay unpinned).
  await page.waitForFunction(() => {
    const root = document.documentElement
    const style = root.style
    const pad = getComputedStyle(root)
    for (const [bar, padding] of [['--top-bar-height', 'scrollPaddingTop'], ['--bottom-nav-height', 'scrollPaddingBottom']]) {
      const reserved = style.getPropertyValue(bar) !== ''
      const v = parseFloat(pad[padding])
      if (reserved ? !(v > 10) : Math.abs(v - 5) >= 1) return false
    }
    return true
  })
  check(`${label}: bottom nav intact`, (await page.locator('.bottom-nav').count()) === 1)
}

async function mascotChunkCount(assetRequests) {
  return assetRequests.filter((p) => /Icon-[A-Za-z0-9_-]+\.js$/.test(p) && /Santa|Reindeer|Snowman|Elf|Penguin|PolarBear|Gingerbread|Nutcracker/.test(p)).length
}

const chromiumMatrix = []
for (const w of [320, 360, 393, 1280]) {
  for (const font of [16, 32]) {
    for (const theme of ['light', 'dark']) chromiumMatrix.push({ w, font, theme, forced: false })
  }
}
for (const w of [320, 1280]) {
  for (const theme of ['light', 'dark']) chromiumMatrix.push({ w, font: 16, theme, forced: true })
}
const firefoxMatrix = [320, 393, 1280].map((w) => ({ w, font: 16, theme: 'light', forced: false }))
// P-1513 review: champion reflow at 320px with 200% text under both a normal
// and an extreme score, on every engine. --champ-points N replaces the pair
// with a single N-point scenario.
const bigPoints = champPointsFlag === null ? [100, 1000] : [champPointsFlag]
const bigScoreMatrix = bigPoints.map((points) => ({ points, w: 320, font: 32, theme: 'light' }))

let failures = 0
const launchers = [
  ['chromium', chromium, '/usr/bin/chromium'],
  ['firefox', firefox, null],
].filter(([type]) => !browserFilter || browserFilter === type)

try {
  for (const [type, impl, executablePath] of launchers) {
    let browser
    try {
      browser = await impl.launch(executablePath ? { executablePath } : {})
    } catch (e) {
      failures++
      console.error(`FAIL ${type} launch: ${e.message.split('\n')[0]}`)
      continue
    }
    const isChromium = type === 'chromium'
    const matrix = isChromium ? chromiumMatrix : firefoxMatrix
    try {
      for (const { w, font, theme, forced } of matrix) {
        const label = `${type}${forced ? ' forced-colors' : ''}`
        const points = 20
        const { context, page, assetRequests, cdp } = await openRestyle(type, browser, w, font, theme, forced, points)
        try {
          await shellCheck(page, w, font, theme, label)
          // Laziness proof point: no mascot chunk may arrive before the
          // scoreboard is opened (an eager import rides the entry bundle).
          const mascotsBefore = await mascotChunkCount(assetRequests)
          await feedCheck(page, w, theme, label, font)
          await championCheck(page, w, theme, label, points, font)
          await hostActionCheck(page, label, w, font, theme, cdp)
          // The profile and rows share the same imports (one chunk per visible mascot).
          const mascots = await mascotChunkCount(assetRequests)
          check(`${label}: two mascot chunks fetched after opening the scoreboard, got ${mascots} (before: ${mascotsBefore})`, mascots === 2 && mascotsBefore === 0)
          console.log(`ok ${label} ${w}px ${font}px ${theme}`)
        } catch (error) {
          failures++
          console.error(`FAIL ${label} ${w}px ${font}px ${theme}: ${error.message}`)
        } finally {
          await context.close()
        }
      }
      for (const { points, w, font, theme } of bigScoreMatrix) {
        const label = `${type} champ-${points}`
        const { context, page, assetRequests } = await openRestyle(type, browser, w, font, theme, false, points)
        try {
          await championCheck(page, w, theme, label, points, font)
          const mascots = await mascotChunkCount(assetRequests)
          check(`${label}: two mascot chunks fetched, got ${mascots}`, mascots === 2)
          console.log(`ok ${label} ${w}px ${font}px ${theme}`)
        } catch (error) {
          failures++
          console.error(`FAIL ${label} ${w}px ${font}px ${theme}: ${error.message}`)
        } finally {
          await context.close()
        }
      }
      // Failed-import recovery: a blocked mascot chunk must clear the stale
      // icon (never keep it through a failed theme change), retry when
      // connectivity "recovers", and self-heal via the bounded timer once
      // the chunk is reachable again. One pass per engine (393px light).
      {
        const label = `${type} mascot-recovery`
        const block = { mascots: false }
        const { context, page } = await openRestyle(type, browser, 393, 16, 'light', false, 20, block)
        try {
          await page.getByRole('button', { name: 'Scoreboard', exact: true }).click()
          await page.locator('.champ-avatar svg image').first().waitFor()
          const avatarHasIcon = () => page.evaluate(() => document.querySelectorAll('.champ-avatar svg image').length)
          // 1. Block the chunks and flip the theme: the fresh import for the
          //    other pair fails — the stale light icon must be dropped.
          block.mascots = true
          await page.emulateMedia({ colorScheme: 'dark' })
          await page.waitForFunction(() => document.querySelectorAll('.champ-avatar svg image').length === 0, null, { timeout: 8_000 })
          check(`${label}: failed theme re-import clears the stale icon`, true)
          check(`${label}: no broken alt-box in the avatar`, (await page.evaluate(() => document.querySelectorAll('.champ-avatar img').length)) === 0)
          // 2. Connectivity "recovers" while the chunk is still blocked:
          //    the online-event retry runs, fails again, and leaves no icon.
          await page.evaluate(() => window.dispatchEvent(new Event('online')))
          await page.waitForTimeout(300)
          check(`${label}: online retry against a blocked chunk leaves no icon`, (await avatarHasIcon()) === 0)
          // 3. Unblock: the bounded timer retries within ~5s and the avatar
          //    self-heals with the dark pair.
          block.mascots = false
          await page.locator('.champ-avatar svg image').waitFor({ timeout: 12_000 })
          check(`${label}: bounded timer retry restores the avatar`, true)
          console.log(`ok ${label}`)
        } catch (error) {
          failures++
          console.error(`FAIL ${label}: ${error.message}`)
        } finally {
          await context.close()
        }
      }
    } finally {
      await browser.close()
    }
  }
} finally {
  server.closeAllConnections()
  server.close()
}
if (failures > 0) {
  console.error(`${failures} failing combination(s)`)
  process.exit(1)
}
console.log('restyle browser matrix passed')
