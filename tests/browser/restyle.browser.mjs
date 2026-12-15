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
// P-1529: the page headers, the floating countdown pill and the feed's
// rejected-media tag ride the same matrix. P-1546: the Tasks and Feed title
// headers scroll away and their info pills (tasks pill / standings pill) pin
// in their place — after scrolling, each screen's pinned element's top equals
// the top bar's published height (0 when the bars legitimately stay unpinned
// at 200% text). P-1553: every page header is a full-width bar matching the
// app header chrome and scrolls away (Scores included, now unpinned). The countdown pill is
// centred on the shell and sits 12px above the nav, the last card clears the
// pill, the standings leader row lives inside the sticky pill, and a rejected
// submission keeps its photo with a "Rejected" tag. The frame also proves the
// pill never flashes a placeholder across a task-detail remount, that a faked
// --inset-top notch reaches the header padding, and that the expanded
// standings stay reachable inside the sticky pill at 200% text on a 350px
// viewport. Screenshots are written only when HEADERS_PILL_SCREENSHOT_DIR is
// set (same convention as TEAM_STANDINGS_SCREENSHOT_DIR).
//
// Run (after the fixture build from tests/browser/README.md):
//   node tests/browser/restyle.browser.mjs
//   node tests/browser/restyle.browser.mjs --browser chromium|firefox
//   node tests/browser/restyle.browser.mjs --champ-points 100000
import { createServer } from 'node:http'
import { mkdir, readFile, realpath } from 'node:fs/promises'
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
    ? (await import('node:fs')).globSync(
        join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs')
      )
    : []
  for (const p of candidates) {
    try {
      return await import(pathToFileURL(p).href)
    } catch {}
  }
  throw new Error(
    'playwright module not found — set PLAYWRIGHT_PATH to a playwright/index.mjs ' +
      '(e.g. from `npm i -g playwright`) or install it resolvable from the repo'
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
  {
    id: '33333333-3333-4333-8333-333333333301',
    name: 'Fixture Player',
    name_key: 'fixture player',
    team_id: team.id,
    small_team: false,
  },
  {
    id: '33333333-3333-4333-8333-333333333302',
    name: 'Second Player',
    name_key: 'second player',
    team_id: team.id,
    small_team: false,
  },
  {
    id: '33333333-3333-4333-8333-333333333303',
    name: 'Rival Player',
    name_key: 'rival player',
    team_id: otherTeam.id,
    small_team: false,
  },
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
  // P-1583: the Map screen builds a check-in per approved/flagged submission
  // with coordinates; a null lat/lng dropped every row, which made the map
  // coverage (and its sheet assertions) vacuous. Distinct points also spread
  // the pills so their boxes are separately measurable.
  lat: 51.5 + n * 0.001,
  lng: -0.12 - n * 0.001,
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
// Rejected proof stays in the thread (tagged, not hidden): the rival
// thread's only media belongs to a rejected submission.
const sub4 = { ...sub(4, otherTeam.id, task(1).id, 'rejected'), lat: 51.5, lng: -0.12 }

// Fixture for a champion worth exactly `points`: 20 base from approved tasks
// 1+3 (10 from task 1 alone, 0 with neither), topped up by a manual bonus
// award. Big totals (100, 1000, 100000000) force the champion profile to
// survive wide scores at 320px with 200% text; small ones (0) keep the score
// assertion honest. Only the full-submission variant keeps the four-thread
// inventory the feed checks count on.
// extraTeams pads the roster so the expanded panel can fill its scroll
// cap (the panel lists the top three minus the leader, so four teams
// are the minimum).
function buildTables(points, extraTeams = 0) {
  const base = points >= 20 ? 20 : points >= 10 ? 10 : 0
  const submissions = base === 20 ? [sub1, sub2, sub3, sub4] : base === 10 ? [sub1, sub2] : [sub2]
  const mediaRows =
    base === 20
      ? [media(1, sub1.id), media(2, sub1.id), media(3, sub3.id), media(4, sub4.id)]
      : base === 10
        ? [media(1, sub1.id), media(2, sub1.id)]
        : []
  const bonusPoints = points - base
  const extras = Array.from({ length: extraTeams }, (_, i) => ({
    id: `5555555${i}-1111-4111-8111-11111111111${i}`,
    name: `Extra Team ${i + 1}`,
    color: '#92600a',
    join_code: `EXT${i}`,
    mascot_key: 'Elf',
  }))
  return {
    teams: [team, otherTeam, ...extras],
    people,
    // 24 tasks: three carry the fixture's submissions and the rest are open
    // work. The long list gives the Tasks screen enough scroll range for its
    // info pill to reach the sticky threshold (a 3-task page barely scrolls).
    tasks: Array.from({ length: 24 }, (_, i) => task(i + 1)),
    // Threads are one per (team, task): two photos, no photos, one photo, one photo.
    submissions,
    media: mediaRows,
    categories: [{ name: 'sightings', display_order: 1 }],
    game_state: [
      { game_start: null, ended_at: null, soft_limit_minutes: 60, hard_limit_minutes: 90 },
    ],
    bonuses:
      bonusPoints > 0
        ? [
            {
              id: '44444444-9999-4999-8999-999999999999',
              name: 'Host bonus',
              description: '',
              points: bonusPoints,
              rule_type: 'manual',
              active: true,
              config: {},
              vote_round: 0,
            },
          ]
        : [],
    bonus_awards:
      bonusPoints > 0
        ? [
            {
              id: '44444444-8888-4888-8888-888888888888',
              bonus_id: '44444444-9999-4999-8999-999999999999',
              team_id: team.id,
              is_vote: false,
              submission_id: null,
              superseded_at: null,
              awarded_at: minutesAgo(10),
            },
          ]
        : [],
  }
}
// Valid 1×1 opaque pixel (Firefox rejects PNGs with bad CRCs — Chromium
// silently tolerates them, which turns every image into a broken alt box).
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNgYGAAAAAEAAHI6uv5AAAAAElFTkSuQmCC',
  'base64'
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
    const mime = {
      '.html': 'text/html',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.webp': 'image/webp',
    }[extname(file)]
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

const SHOT_DIR = process.env.HEADERS_PILL_SCREENSHOT_DIR ?? null
if (SHOT_DIR) await mkdir(SHOT_DIR, { recursive: true })

async function openRestyle(
  browserType,
  browser,
  width,
  rootFont,
  colorScheme,
  forcedColors = false,
  points = 20,
  block = { mascots: false },
  height = 760,
  extraTeams = 0
) {
  const tables = buildTables(points, extraTeams)
  const context = await browser.newContext({
    viewport: { width, height },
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
      if (
        block.mascots &&
        /Icon-[A-Za-z0-9_-]+\.js$/.test(u.pathname) &&
        /Santa|Reindeer|Snowman|Elf|Penguin|PolarBear|Gingerbread|Nutcracker/.test(u.pathname)
      ) {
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
      if (process.env.RESTYLE_DEBUG)
        console.error('SUPA', u.pathname.split('/').pop(), u.search.slice(0, 140))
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
        ws.send(
          JSON.stringify([
            j,
            r,
            t,
            'phx_reply',
            { status: 'ok', response: { postgres_changes: [] } },
          ])
        )
      } else if (m.event) {
        ws.send(
          JSON.stringify({
            topic: m.topic,
            ref: m.ref,
            join_ref: m.join_ref,
            event: 'phx_reply',
            payload: { status: 'ok', response: { postgres_changes: [] } },
          })
        )
      }
    })
  })

  const page = await context.newPage()
  const cdp = browserType === 'chromium' ? await context.newCDPSession(page) : null
  await page.addInitScript(
    ({ team: t, rootFont: font, forcedColors: forced }) => {
      // P-1517: identity is personId — a session without it is discarded.
      localStorage.setItem(
        'csh-session',
        JSON.stringify({
          personId: '33333333-3333-4333-8333-333333333301',
          teamId: t.id,
          teamCode: t.join_code,
          personName: 'Fixture Player',
        })
      )
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${font}px`
      })
    },
    { team, rootFont, forcedColors }
  )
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
      return {
        left: card.getBoundingClientRect().left + parseFloat(cs.borderLeftWidth),
        right: card.getBoundingClientRect().right - parseFloat(cs.borderRightWidth),
      }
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
        slides: card.querySelectorAll('.slide').length,
        track: Boolean(card.querySelector('.carousel-track')),
        content: box,
        time: Boolean(card.querySelector('.thread-time')),
        flag: Boolean(card.querySelector('.flag-btn')),
        badges: [...card.querySelectorAll('.badge')].map((b) => b.textContent.trim()),
        tags: [...card.querySelectorAll('.media-tag')].map((t) => t.textContent.trim()),
      })
    }
    return out
  })
  check(`${tag}: four threads (one per team+task)`, s.length === 4)
  for (const card of s) {
    check(`${tag}: header shows a relative time`, card.time)
    // Only approved rows carry a flag action; flagged/rejected ones don't.
    check(
      `${tag}: approved rows keep the flag action`,
      card.badges.some((b) => b.startsWith('approved')) === card.flag
    )
    // P-1580: every card with media renders one pooled strip, and every slide
    // spans the full card width (a slide can sit off-screen in the track, so
    // only the width is measured against the card).
    const span = card.content.right - card.content.left
    check(`${tag}: media implies one pooled strip`, card.slides > 0 === card.track)
    check(`${tag}: a slide per photo`, card.slides === card.photos.length)
    for (const p of card.photos) {
      check(
        `${tag}: each slide spans the card width (${p.width} vs ${span})`,
        Math.abs(p.width - span) <= 2
      )
    }
  }
  const twoSlide = s.filter((c) => c.slides === 2)
  const oneSlide = s.filter((c) => c.slides === 1)
  const noSlide = s.filter((c) => c.slides === 0)
  check(`${tag}: one two-slide thread`, twoSlide.length === 1)
  check(`${tag}: two single-slide threads`, oneSlide.length === 2)
  check(`${tag}: one media-less thread`, noSlide.length === 1)
  const firstPhoto = s.find((c) => c.photos.length > 0)?.photos[0]
  const firstCard = s.find((c) => c.photos.length > 0)
  check(
    `${tag}: the strip starts at the card's left edge (${firstPhoto?.left} vs ${firstCard?.content.left})`,
    firstPhoto && firstCard && firstPhoto.left >= firstCard.content.left - 1
  )

  // Rejected proof stays in the thread: its photo renders, tagged "Rejected"
  // (visible text is the accessible text) and never alarming (muted, not red).
  const rejected = s.find((card) => card.badges.includes('rejected'))
  check(`${tag}: the rejected submission keeps its row`, Boolean(rejected))
  check(
    `${tag}: rejected media is not filtered out (${rejected?.photos.length} photo)`,
    rejected?.photos.length === 1
  )
  check(
    `${tag}: rejected media carries exactly one tag (${rejected?.tags.join('|')})`,
    rejected?.tags.length === 1 && rejected.tags[0] === 'Rejected'
  )
  check(
    `${tag}: the other threads stay untagged`,
    s.filter((card) => card.tags.length > 0).length === 1
  )
  const tagStyle = await page
    .locator('.media-tag')
    .first()
    .evaluate((el) => {
      const muted = document.createElement('p')
      muted.className = 'muted'
      muted.textContent = 'x'
      document.body.appendChild(muted)
      const color = getComputedStyle(el).color
      const mutedColor = getComputedStyle(muted).color
      muted.remove()
      return { color, mutedColor, weight: getComputedStyle(el).fontWeight }
    })
  check(
    `${tag}: rejected tag is muted, not an alarm colour (${tagStyle.color} vs ${tagStyle.mutedColor})`,
    tagStyle.color === tagStyle.mutedColor
  )

  // Media viewer still opens from the full-bleed photo.
  await page.locator('.photo-btn').first().click()
  await page.locator('dialog.viewer[open]').waitFor()
  await page.locator('.viewer-close').click()
  await page.locator('dialog.viewer[open]').waitFor({ state: 'detached' })
  await shellCheck(page, width, rootFont, theme, label)
}

async function championCheck(page, width, theme, label, expectedPoints, rootFont = 16) {
  await page.getByRole('button', { name: 'Scores', exact: true }).click()
  const region = page.getByRole('region', { name: 'First place' })
  await region.waitFor()
  await page.locator('.champ-avatar svg image').first().waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.row-avatar svg image').length === 1)
  const medal = region.locator('img')
  check(
    'champion has the theme-matched medal',
    (await medal.getAttribute('src')).includes(`medal-1-${theme}-`)
  )
  check('champion medal is decorative', (await medal.getAttribute('alt')) === '')
  const ranks = await page
    .locator('.team-row .rank img')
    .evaluateAll((imgs) => imgs.map((img) => img.alt))
  check('row medals expose the ranks', ranks.join(', ') === '2nd place')
  const cardBorders = await page
    .locator('.champ-profile, .team-card')
    .evaluateAll((cards) =>
      cards.map((card) =>
        [getComputedStyle(card).borderColor, getComputedStyle(card).boxShadow].join(';')
      )
    )
  check(
    'leader cards use the standard perimeter',
    cardBorders.length === 2 && new Set(cardBorders).size === 1
  )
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
      colorRing: /border-color:\s*rgb/.test(
        el.querySelector('.champ-avatar').getAttribute('style')
      ),
      visible: cardBox.width > 0 && cardBox.height > 0,
      meta: { w: metaBox.width, h: metaBox.height },
      nameLines:
        name.getBoundingClientRect().height /
        parseFloat(nameStyle.lineHeight || nameStyle.fontSize),
      scoreRight: scoreBox.right,
      cardRight: cardBox.right - parseFloat(getComputedStyle(el).borderRightWidth),
      scoreVisible: scoreBox.width > 0 && scoreBox.height > 0,
    }
  })
  check(`${tag}: profile visible`, s.visible)
  check(`${tag}: team name shown`, s.text.includes('Fixture Team'))
  check(
    `${tag}: champion is marked as your team`,
    (await region.locator('.own-team-tag').textContent())?.trim() === 'Your team'
  )
  // Totals beyond the app's display bound render capped ("999999+"); within
  // it the displayed score must equal the requested one exactly.
  const expectCapped = expectedPoints > 999_999
  check(
    `${tag}: score shown exactly (${s.total} vs ${expectedPoints})`,
    expectCapped ? s.total === 999_999 && s.totalCapped : s.total === expectedPoints
  )
  check(`${tag}: pts unit shown`, s.text.replace(/\s+/g, ' ').includes('pts'))
  check(`${tag}: mascot avatar`, s.mascot)
  check(`${tag}: team-color ring`, s.colorRing)
  check(
    `${tag}: member names shown`,
    s.text.includes('Fixture Player') && s.text.includes('Second Player')
  )
  check(`${tag}: ranked list still present`, (await page.locator('.team-card').count()) === 1)
  // Reflow: the metadata column must never collapse (a 0px column stacks the
  // names letter-by-letter) and the score must stay inside the card.
  check(
    `${tag}: metadata column non-zero (${s.meta.w}×${s.meta.h})`,
    s.meta.w >= 100 && s.meta.h > 0
  )
  check(`${tag}: name does not letter-stack (${s.nameLines.toFixed(1)} lines)`, s.nameLines <= 2.2)
  check(`${tag}: score inside the card`, s.scoreRight <= s.cardRight + 1 && s.scoreVisible)
  await shellCheck(page, width, rootFont, theme, label)
  return s
}

async function hostActionCheck(page, label, width, rootFont, theme, cdp = null) {
  const menu = page.getByRole('button', { name: 'Game menu' })
  await menu.press('Enter')
  await page.getByRole('button', { name: 'Host setup' }).press('Enter')
  await page.getByRole('heading', { name: 'Host panel' }).waitFor()
  const tag = `${label} host ${width}px ${rootFont}px ${theme}`

  // The setup bar carries the same safe-area treatment as the shell bars
  // (max(12px, inset-top) / max(16px, inset-sides)). env() itself cannot be
  // emulated, so the app reads insets through overridable :root tokens
  // (app.css): the floor is asserted first, then a faked 44px notch must
  // flow through to the computed padding — 44px, not the 12px floor.
  const pad = await page.evaluate(() => {
    const cs = getComputedStyle(document.querySelector('.setup-bar'))
    return {
      top: cs.paddingTop,
      left: cs.paddingLeft,
      bottom: cs.paddingBottom,
      scrollPadTop: getComputedStyle(document.documentElement).scrollPaddingTop,
      scrollPadBottom: getComputedStyle(document.documentElement).scrollPaddingBottom,
    }
  })
  check(`${tag}: setup bar has side padding (${pad.left})`, parseFloat(pad.left) >= 16)
  check(`${tag}: setup bar has top padding (${pad.top})`, parseFloat(pad.top) >= 12)
  // Setup mode keeps the scoreboard header in flow: a full-width app-bar
  // chrome flush with the admin controls card below it.
  const setupEdges = await page.evaluate(() => {
    const header = document.querySelector('main.screen-body .header')
    const controls = document.querySelector('.controls')
    const shell = document.querySelector('#app')
    if (!header || !controls || !shell) return null
    const h = header.getBoundingClientRect()
    const c = controls.getBoundingClientRect()
    const s = shell.getBoundingClientRect()
    return {
      header: { left: h.left, right: h.right, top: h.top, width: h.width },
      controls: { left: c.left, right: c.right, top: c.top },
      shell: { left: s.left, right: s.right, width: s.width },
    }
  })
  check(`${tag}: setup header and controls card present`, setupEdges !== null)
  check(
    `${tag}: setup header spans the shell width (${setupEdges?.header.left} vs ${setupEdges?.shell.left})`,
    Math.abs(setupEdges.header.left - setupEdges.shell.left) <= 1 &&
      Math.abs(setupEdges.header.right - setupEdges.shell.right) <= 1 &&
      Math.abs(setupEdges.header.width - setupEdges.shell.width) <= 1
  )
  check(
    `${tag}: setup header flush with the controls card (${setupEdges?.controls.left} vs ${setupEdges?.header.left})`,
    Math.abs(setupEdges.controls.left - setupEdges.header.left) <= 1 &&
      Math.abs(setupEdges.controls.right - setupEdges.header.right) <= 1
  )
  check(
    `${tag}: setup header stays in flow above the controls (${setupEdges?.header.top} vs ${setupEdges?.controls.top})`,
    setupEdges.header.top <= setupEdges.controls.top
  )
  const notch = await page.evaluate(() => {
    const style = document.createElement('style')
    style.textContent =
      ':root { --inset-top: 44px !important; --inset-left: 44px !important; --inset-right: 44px !important; }'
    document.head.appendChild(style)
    const cs = getComputedStyle(document.querySelector('.setup-bar'))
    const r = { top: cs.paddingTop, left: cs.paddingLeft, right: cs.paddingRight }
    style.remove()
    return r
  })
  check(
    `${tag}: faked 44px notch reaches the setup bar top (${notch.top})`,
    Math.abs(parseFloat(notch.top) - 44) < 0.5
  )
  check(
    `${tag}: faked 44px notch reaches the setup bar side (${notch.left})`,
    Math.abs(parseFloat(notch.left) - 44) < 0.5
  )
  check(
    `${tag}: faked 44px notch reaches the setup bar right (${notch.right})`,
    Math.abs(parseFloat(notch.right) - 44) < 0.5
  )
  // Chromium only: the real env() path — CDP overrides env(safe-area-inset-*)
  // and the :root tokens must pass it straight through to the padding.
  if (cdp) {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { top: 44, left: 44, right: 44, bottom: 0 },
    })
    const env = await page.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('.setup-bar'))
      return { top: cs.paddingTop, left: cs.paddingLeft, right: cs.paddingRight }
    })
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
    check(
      `${tag}: CDP env() notch reaches the setup bar top (${env.top})`,
      Math.abs(parseFloat(env.top) - 44) < 0.5
    )
    check(
      `${tag}: CDP env() notch reaches the setup bar left (${env.left})`,
      Math.abs(parseFloat(env.left) - 44) < 0.5
    )
    check(
      `${tag}: CDP env() notch reaches the setup bar right (${env.right})`,
      Math.abs(parseFloat(env.right) - 44) < 0.5
    )
  }
  // Host setup still scrolls: the setup bar pins to the viewport top, the
  // scoreboard header scrolls away with the page, and "Back to game" stays
  // clickable at any offset. The admin gate is short at 200% text, so scroll
  // to the document end and assert the header follows the scroll exactly
  // (in flow, not sticky) instead of a fixed 600px offset it cannot reach.
  await page.evaluate(() => window.scrollTo(0, 0))
  const headerTop0 = await page.evaluate(
    () => document.querySelector('main.screen-body .header').getBoundingClientRect().top
  )
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await page.waitForTimeout(160)
  const scrolled = await page.evaluate(() => {
    const box = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, height: r.height, left: r.left, right: r.right }
    }
    const back = [...document.querySelectorAll('.setup-bar button')].find((b) =>
      /Back to/.test(b.textContent ?? '')
    )
    const backBox = box(back)
    const atPoint = backBox
      ? document.elementFromPoint(
          backBox.left + (backBox.right - backBox.left) / 2,
          backBox.top + (backBox.bottom - backBox.top) / 2
        )
      : null
    return {
      bar: box(document.querySelector('header.setup-bar')),
      header: box(document.querySelector('main.screen-body .header')),
      back: backBox,
      backHit: Boolean(back && atPoint && (atPoint === back || back.contains(atPoint))),
      barVar: document.documentElement.style.getPropertyValue('--setup-bar-height'),
      scrollY: window.scrollY,
      scrollMax: document.documentElement.scrollHeight - innerHeight,
      scrollPadTop: getComputedStyle(document.documentElement).scrollPaddingTop,
      scrollPadBottom: getComputedStyle(document.documentElement).scrollPaddingBottom,
    }
  })
  check(
    `${tag}: setup page reached its scroll end (${scrolled.scrollY}/${scrolled.scrollMax})`,
    scrolled.scrollY >= scrolled.scrollMax - 1
  )
  check(
    `${tag}: setup bar pins to the viewport top (${scrolled.bar?.top})`,
    scrolled.bar !== null && Math.abs(scrolled.bar.top) <= 1
  )
  check(
    `${tag}: setup bar height published (${scrolled.barVar} vs ${scrolled.bar?.height})`,
    scrolled.barVar !== '' && Math.abs(parseFloat(scrolled.barVar) - scrolled.bar.height) <= 1
  )
  // The admin gate at 100% text can fit the viewport exactly (scrollMax 0);
  // only when the page overflows does the header have to scroll away.
  if (scrolled.scrollMax > 0) {
    check(`${tag}: host setup page scrolls away (${scrolled.scrollY})`, scrolled.scrollY > 0)
    // In flow: the header must rise by exactly the scroll distance. A sticky
    // or fixed header (the regression this guards) would stay under the bar.
    check(
      `${tag}: header scrolls away past the setup bar (${scrolled.header?.top} vs ${headerTop0}-${scrolled.scrollY}, bar ${scrolled.bar?.bottom})`,
      Math.abs(scrolled.header.top - (headerTop0 - scrolled.scrollY)) <= 1 &&
        scrolled.header.top < scrolled.bar.bottom - 1
    )
  } else {
    check(
      `${tag}: setup page fits the viewport with the header under the bar (${scrolled.scrollY}, header ${scrolled.header?.top})`,
      scrolled.scrollY === 0 && Math.abs(scrolled.header.top - headerTop0) <= 1
    )
  }
  check(
    `${tag}: back button is on screen (${scrolled.back?.top}…${scrolled.back?.bottom})`,
    scrolled.back !== null &&
      scrolled.back.top >= -1 &&
      scrolled.back.bottom <= scrolled.bar.bottom + 1
  )
  check(`${tag}: back button is not covered`, scrolled.backHit)
  if (SHOT_DIR && (width === 1280 || width === 320)) {
    await page.screenshot({
      path: `${SHOT_DIR}/host-setup-scrolled-${label.replace(/\s+/g, '-')}-${width}-${rootFont}-${theme}.png`,
    })
  }
  // Shell bars are unmounted, but the setup bar still reserves
  // focus-scroll clearance (the page header scrolls away, so nothing else pins).
  check(
    `${tag}: scroll-padding clears setup bar only (${scrolled.scrollPadTop})`,
    Math.abs(parseFloat(scrolled.scrollPadTop) - (scrolled.bar.height + 5)) <= 1
  )
  check(
    `${tag}: scroll-padding-bottom cleared (${scrolled.scrollPadBottom})`,
    Math.abs(parseFloat(scrolled.scrollPadBottom) - 5) < 1
  )
  await page.evaluate(() => window.scrollTo(0, 0))
  check(
    `${tag}: shell chrome hidden`,
    (await page.locator('.top-bar').count()) === 0 &&
      (await page.locator('.bottom-nav').count()) === 0
  )
  check(`${tag}: one main`, (await page.getByRole('main').count()) === 1)
  await page.getByRole('button', { name: '← Back to game' }).press('Enter')
  await page.locator('.top-bar').waitFor()
  await page.waitForFunction(
    () => document.documentElement.style.getPropertyValue('--setup-bar-height') === ''
  )
  const barVarAfter = await page.evaluate(() =>
    document.documentElement.style.getPropertyValue('--setup-bar-height')
  )
  check(`${tag}: setup bar height cleared on exit (${barVarAfter})`, barVarAfter === '')
  await page.waitForFunction(() =>
    document.activeElement?.matches('.menu-toggle[aria-expanded="false"]')
  )
  // Returning re-mounts the bars: scroll-padding must track each bar when it
  // pins and stay at the floor when it legitimately doesn't (200% text —
  // pinned bars would eat 45% of the viewport, so they stay unpinned).
  await page.waitForFunction(() => {
    const root = document.documentElement
    const style = root.style
    const pad = getComputedStyle(root)
    for (const [bar, padding] of [
      ['--top-bar-height', 'scrollPaddingTop'],
      ['--bottom-nav-height', 'scrollPaddingBottom'],
    ]) {
      const reserved = style.getPropertyValue(bar) !== ''
      const v = parseFloat(pad[padding])
      if (reserved ? !(v > 10) : Math.abs(v - 5) >= 1) return false
    }
    return true
  })
  check(`${label}: bottom nav intact`, (await page.locator('.bottom-nav').count()) === 1)
}

async function mascotChunkCount(assetRequests) {
  return assetRequests.filter(
    (p) =>
      /Icon-[A-Za-z0-9_-]+\.js$/.test(p) &&
      /Santa|Reindeer|Snowman|Elf|Penguin|PolarBear|Gingerbread|Nutcracker/.test(p)
  ).length
}

// P-1529: page headers + floating countdown pill. P-1546: the Tasks and Feed
// title headers scroll away — their info pills (tasks pill / standings pill)
// pin instead. P-1553: every page header is a full-width bar matching the app
// header chrome and scrolls away (Scores included, now unpinned). Measures
// the real geometry of each screen's pinned element after scrolling to the
// end of its document.
async function headerCheck(page, width, rootFont, theme, label, shotBase) {
  const tag = `${label} headers ${width}px ${rootFont}px ${theme}`
  // The pinned element: the info pill on the scrolling screens. Scores has
  // no pinned element (its header scrolls away).
  const pinnedSel = {
    tasks: '.tasks-pill',
    feed: '.standings-pill',
  }
  // P-1557 / P-1562: stuck, both pills float this gap below the bars so
  // neither sits attached to the app header.
  const pinGap = {
    tasks: 10,
    feed: 10,
  }

  const geometry = (name) =>
    page.evaluate((sel) => {
      const root = document.documentElement
      const rect = (el) => (el ? el.getBoundingClientRect() : null)
      const nav = document.querySelector('.bottom-nav')
      const pill = document.querySelector('.pill')
      const pinned = document.querySelector(sel)
      return {
        topBarVar: root.style.getPropertyValue('--top-bar-height'),
        headerHeightVar: root.style.getPropertyValue('--screen-header-height'),
        navVar: root.style.getPropertyValue('--bottom-nav-height'),
        pillHeightVar: root.style.getPropertyValue('--countdown-pill-height'),
        scrollPadTop: getComputedStyle(root).scrollPaddingTop,
        header: rect(pinned),
        pill: rect(pill),
        pillRole: pill?.getAttribute('role'),
        pillText: pill?.textContent?.trim() ?? '',
        nav: rect(nav),
        topBar: rect(document.querySelector('.top-bar')),
        shell: rect(document.querySelector('#app')),
        viewport: window.innerHeight,
        viewportWidth: window.innerWidth,
      }
    }, pinnedSel[name])

  async function settle() {
    // Two passes: lazy images/mascot chunks land after the first scroll and
    // grow the page, which would otherwise leave the measurement mid-page.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await page.waitForTimeout(150)
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await page.waitForTimeout(120)
  }

  async function screenCheck(name, selector) {
    const screenTag = `${tag} ${name}`
    // The pill renders only after its first game_state read resolves.
    await page.locator('.pill').waitFor()
    await settle()
    const m = await geometry(name)
    check(`${screenTag}: pinned element present`, m.header !== null && m.header.height > 0)
    // The pinned element parks under the shell bar at its own gap: its top is
    // the bar's published height (0 when the bars legitimately stay unpinned
    // at 200%) plus the floating gap.
    const topBar = m.topBarVar ? parseFloat(m.topBarVar) : 0
    const gap = pinGap[name]
    check(
      `${screenTag}: pinned top is the top-bar height plus its gap (${m.header.top} vs ${topBar}+${gap})`,
      Math.abs(m.header.top - topBar - gap) <= 1
    )
    // The bar's own box agrees with its published height while pinned.
    if (m.topBarVar) {
      check(
        `${screenTag}: top bar is pinned at the viewport top (${m.topBar.top})`,
        Math.abs(m.topBar.top) <= 1
      )
      check(
        `${screenTag}: pinned starts where the top bar ends plus its gap (${m.header.top} vs ${m.topBar.bottom}+${gap})`,
        Math.abs(m.header.top - m.topBar.bottom - gap) <= 1
      )
    }
    // Pinned height is published for focus scrolling, including the gap.
    check(
      `${screenTag}: pinned height published (${m.headerHeightVar} vs ${m.header.height}+${gap})`,
      m.headerHeightVar !== '' &&
        Math.abs(parseFloat(m.headerHeightVar) - m.header.height - gap) <= 1
    )
    // The pinned element shares the body content's inline gutter, so it never
    // sticks out past the cards on a window wider than the shell.
    const edges = await page.evaluate(
      (sels) => {
        const pinned = document.querySelector(sels.pinned)
        const card = document.querySelector(sels.card)
        const shell = document.querySelector('#app')
        if (!pinned || !card || !shell) return null
        const h = pinned.getBoundingClientRect()
        const c = card.getBoundingClientRect()
        const s = shell.getBoundingClientRect()
        return {
          header: { left: h.left, right: h.right, width: h.width },
          content: { left: c.left, right: c.right, width: c.width },
          shell: { left: s.left, right: s.right, width: s.width },
        }
      },
      { pinned: pinnedSel[name], card: selector }
    )
    check(`${screenTag}: pinned element and body content both present`, edges !== null)
    check(
      `${screenTag}: pinned left edge is the body content's left edge (${edges?.header.left} vs ${edges?.content.left})`,
      Math.abs(edges.header.left - edges.content.left) <= 1
    )
    check(
      `${screenTag}: pinned right edge is the body content's right edge (${edges?.header.right} vs ${edges?.content.right})`,
      Math.abs(edges.header.right - edges.content.right) <= 1
    )
    check(
      `${screenTag}: pinned is narrower than the shell by its gutters (${edges?.shell.width} vs ${edges?.header.width})`,
      Math.abs(edges.shell.width - edges.header.width - 32) <= 1
    )
    check(
      `${screenTag}: scroll-padding clears bar + pinned (${m.scrollPadTop})`,
      Math.abs(parseFloat(m.scrollPadTop) - (topBar + m.header.height + gap + 5)) <= 1
    )
    // Floating pill geometry.
    check(`${screenTag}: pill exists and is a timer`, m.pill !== null && m.pillRole === 'timer')
    check(`${screenTag}: pill is not empty (${m.pillText})`, m.pillText.length > 0)
    check(
      `${screenTag}: pill height published (${m.pillHeightVar})`,
      Math.abs(parseFloat(m.pillHeightVar || '0') - m.pill.height) <= 1
    )
    const shellCentre = m.shell.left + m.shell.width / 2
    const pillCentre = m.pill.left + m.pill.width / 2
    check(
      `${screenTag}: pill centred over the shell (${pillCentre} vs ${shellCentre})`,
      Math.abs(pillCentre - shellCentre) <= 1
    )
    const navTop = m.navVar ? m.nav.top : m.viewport
    check(
      `${screenTag}: pill floats 12px above the nav (${navTop - m.pill.bottom})`,
      Math.abs(navTop - m.pill.bottom - 12) <= 1
    )
    check(
      `${screenTag}: pill stays inside the viewport (${m.pill.left}…${m.pill.right})`,
      m.pill.left >= -0.5 && m.pill.right <= m.viewportWidth + 0.5
    )
    // Nothing is left permanently under the pill.
    const last = await page.evaluate((sel) => {
      const cards = [...document.querySelectorAll(sel)]
      const card = cards[cards.length - 1]
      const pill = document.querySelector('.pill')
      if (!card || !pill) return null
      return {
        bottom: card.getBoundingClientRect().bottom,
        pillTop: pill.getBoundingClientRect().top,
      }
    }, selector)
    check(
      `${screenTag}: last card clear of the pill (${last?.bottom} vs ${last?.pillTop})`,
      Boolean(last) && last.bottom <= last.pillTop
    )

    if (shotBase && SHOT_DIR) {
      await page.screenshot({ path: `${SHOT_DIR}/${shotBase}-${name}.png` })
    }
  }

  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  await page.locator('.task-open').last().waitFor()
  await screenCheck('tasks', '.list .card')

  // P-1558: collapsed, the pill shows only the count. The breakdown sets
  // display: flex, which outranks the UA [hidden] rule unless the component
  // scopes it back; computed style (not the attribute) is what proves the
  // details are really off screen.
  const pillState = () =>
    page.evaluate(() => {
      const body = document.querySelector('#tasks-pill-body')
      const toggle = document.querySelector('.tasks-pill .pill-toggle')
      if (!body || !toggle) return null
      return {
        display: getComputedStyle(body).display,
        hidden: body.hidden,
        expanded: toggle.getAttribute('aria-expanded'),
        label: document.querySelector('.tasks-pill').innerText.replace(/\s+/g, ' ').trim(),
      }
    })
  const collapsedPill = await pillState()
  check(
    `${tag} tasks: collapsed pill hides the breakdown (${collapsedPill?.display})`,
    collapsedPill !== null &&
      collapsedPill.hidden &&
      collapsedPill.expanded === 'false' &&
      collapsedPill.display === 'none'
  )
  check(
    `${tag} tasks: collapsed pill shows only the count (${collapsedPill?.label})`,
    collapsedPill?.label === 'Fixture Team: 2 of 24 tasks done'
  )
  await page.locator('.tasks-pill .pill-toggle').click()
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('#tasks-pill-body')).display !== 'none'
  )
  const openPill = await pillState()
  check(
    `${tag} tasks: expanded pill renders the breakdown (${openPill?.display})`,
    openPill !== null &&
      !openPill.hidden &&
      openPill.expanded === 'true' &&
      openPill.display === 'flex'
  )
  check(
    `${tag} tasks: expanded pill adds the category counts (${openPill?.label})`,
    /Sightings 2\/24$/.test(openPill?.label ?? '')
  )
  await page.locator('.tasks-pill .pill-toggle').click()
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('#tasks-pill-body')).display === 'none'
  )
  const recollapsed = await pillState()
  check(
    `${tag} tasks: pill collapses back to the count (${recollapsed?.label})`,
    recollapsed?.label === 'Fixture Team: 2 of 24 tasks done'
  )

  // The notch inset flows through the --inset-top token seam the restyle
  // envelope already overrides: a faked 44px notch must reach the header's
  // top padding (minus the pinned bar height, never below the 12px floor).
  const inset = await page.evaluate(() => {
    const style = document.createElement('style')
    style.textContent = ':root { --inset-top: 44px !important; }'
    document.head.appendChild(style)
    const padding = parseFloat(getComputedStyle(document.querySelector('.header')).paddingTop)
    const bar = parseFloat(
      document.documentElement.style.getPropertyValue('--top-bar-height') || '0'
    )
    style.remove()
    return { padding, bar }
  })
  check(
    `${tag} tasks: faked 44px notch reaches the header top (${inset.padding} vs max(12, 44-${inset.bar}))`,
    Math.abs(inset.padding - Math.max(12, 44 - inset.bar)) <= 0.5
  )

  // Opening a task unmounts the shell (and the pill); coming back must show
  // the last known label, never a placeholder such as "Clock unavailable".
  await page.locator('.task-open').first().click()
  await page.locator('.pill').waitFor({ state: 'detached' })
  await page.goBack()
  await page.locator('.task-open').first().waitFor()
  const samples = []
  for (let i = 0; i < 12; i++) {
    samples.push(
      await page.evaluate(() => document.querySelector('.pill')?.textContent?.trim() ?? null)
    )
    await page.waitForTimeout(50)
  }
  check(
    `${tag} tasks: no placeholder clock label after a task remount (${samples.join('|')})`,
    samples.every((s) => s === null || s === "Game hasn't started")
  )

  await page.getByRole('button', { name: 'Feed', exact: true }).click()
  await page.locator('.thread').first().waitFor()
  // The standings moved into the sticky pill below the title header: the
  // leader row is there.
  await page.waitForFunction(() => {
    const leader = document.querySelector('.standings-pill .leader .points')
    return leader && /\d/.test(leader.textContent ?? '')
  })
  const standings = await page.evaluate(() => {
    const pill = document.querySelector('.standings-pill')
    const header = document.querySelector('header.header')
    const leader = pill?.querySelector('.leader')
    const preview = pill?.querySelector('.ranked')
    return {
      inHeader: Boolean(leader),
      headerClear: Boolean(header) && !header.querySelector('.leader'),
      leaderText: leader?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      expanded: leader?.getAttribute('aria-expanded') ?? null,
      // Flat chrome: no nested card edge inside the pill.
      accordion: pill ? getComputedStyle(pill.querySelector('.accordion')).borderTopWidth : null,
      radius: pill ? getComputedStyle(pill.querySelector('.accordion')).borderTopLeftRadius : null,
      shadow: pill ? getComputedStyle(pill.querySelector('.accordion')).boxShadow : null,
      leaderHeight: leader?.getBoundingClientRect().height ?? 0,
      previewCollapsed: preview === null,
      // The panel itself (StandingsMini's unclassed accordion body) must not
      // be re-shown by component CSS while it carries the hidden attribute.
      panelDisplay: pill?.querySelector('.accordion > div')
        ? getComputedStyle(pill.querySelector('.accordion > div')).display
        : null,
    }
  })
  check(
    `${tag} feed: standings leader row lives inside the sticky pill (${standings.leaderText})`,
    standings.inHeader && standings.headerClear && standings.leaderText.includes('pts')
  )
  check(
    `${tag} feed: leader row keeps a 44px target (${standings.leaderHeight})`,
    standings.leaderHeight >= 44
  )
  check(
    `${tag} feed: accordion starts collapsed`,
    standings.expanded === 'false' && standings.previewCollapsed
  )
  check(
    `${tag} feed: collapsed standings panel computes display: none (${standings.panelDisplay})`,
    standings.panelDisplay === 'none'
  )
  check(
    `${tag} feed: flat chrome adds no separator inside the pill (${standings.accordion})`,
    parseFloat(standings.accordion) === 0
  )
  check(
    `${tag} feed: no nested card edge or shadow (${standings.radius}, ${standings.shadow})`,
    parseFloat(standings.radius) === 0 && standings.shadow === 'none'
  )
  await screenCheck('feed', '.feed .card')

  // Expanding grows the pinned pill and republishes its height.
  await page.locator('.standings-pill .leader').click()
  await page.waitForFunction(
    () => document.querySelectorAll('.standings-pill .ranked li').length > 0
  )
  await settle()
  const expanded = await geometry('feed')
  check(
    `${tag} feed: expanded standings publish the taller pill (${expanded.headerHeightVar})`,
    Math.abs(parseFloat(expanded.headerHeightVar) - expanded.header.height - 10) <= 1
  )
  const expandedPanel = await page.evaluate(() => {
    const panel = document.querySelector('.standings-pill .accordion > div')
    return panel
      ? {
          display: getComputedStyle(panel).display,
          height: panel.getBoundingClientRect().height,
        }
      : null
  })
  check(
    `${tag} feed: expanded standings panel renders (${expandedPanel?.display}, ${expandedPanel?.height})`,
    expandedPanel !== null && expandedPanel.display !== 'none' && expandedPanel.height > 0
  )
  await page.locator('.standings-pill .leader').click()

  await page.getByRole('button', { name: 'Scores', exact: true }).click()
  await page.locator('.champ-profile').waitFor()
  // Scores has no pinned element: its full-width header is plain flow (it
  // scrolls away) and nothing pinned remains to publish for scroll-padding-top.
  await page.locator('.pill').waitFor()
  await settle()
  const scoresGeometry = await page.evaluate(() => {
    const root = document.documentElement
    const rect = (el) => (el ? el.getBoundingClientRect() : null)
    const bar = document.querySelector('.top-bar')
    const header = document.querySelector('main.screen-body .header')
    return {
      topBarVar: root.style.getPropertyValue('--top-bar-height'),
      headerHeightVar: root.style.getPropertyValue('--screen-header-height'),
      scrollPadTop: getComputedStyle(root).scrollPaddingTop,
      header: rect(header),
      headerPosition: header ? getComputedStyle(header).position : null,
      headerBg: header ? getComputedStyle(header).backgroundColor : null,
      barBg: bar ? getComputedStyle(bar).backgroundColor : null,
      shell: rect(document.querySelector('#app')),
    }
  })
  const scoresTag = `${tag} scores`
  const scoresTopBar = scoresGeometry.topBarVar ? parseFloat(scoresGeometry.topBarVar) : 0
  check(
    `${scoresTag}: header present`,
    scoresGeometry.header !== null && scoresGeometry.header.height > 0
  )
  check(
    `${scoresTag}: header spans the shell width (${scoresGeometry.header.left} vs ${scoresGeometry.shell.left})`,
    Math.abs(scoresGeometry.header.left - scoresGeometry.shell.left) <= 1 &&
      Math.abs(scoresGeometry.header.right - scoresGeometry.shell.right) <= 1
  )
  check(
    `${scoresTag}: header background matches the top bar (${scoresGeometry.headerBg} vs ${scoresGeometry.barBg})`,
    scoresGeometry.headerBg !== null && scoresGeometry.headerBg === scoresGeometry.barBg
  )
  check(
    `${scoresTag}: header is plain flow, not pinned (${scoresGeometry.headerPosition})`,
    scoresGeometry.headerPosition === 'static'
  )
  check(
    `${scoresTag}: no header height published (${scoresGeometry.headerHeightVar})`,
    scoresGeometry.headerHeightVar === ''
  )
  check(
    `${scoresTag}: scroll-padding clears bar only (${scoresGeometry.scrollPadTop})`,
    Math.abs(parseFloat(scoresGeometry.scrollPadTop) - (scoresTopBar + 5)) <= 1
  )

  // The pill also rides the Map screen. P-1583 turned the check-in list into an
  // overlay bottom sheet: collapsed it is a peek that must clear the countdown
  // pill, and its list is `display:none` there — so item rects are zero unless
  // the sheet is expanded first, and a "last item clears the pill" assertion
  // taken collapsed is vacuous.
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await page.locator('.map-screen').waitFor()
  const sheetToggle = page.locator('#check-ins-heading')
  await sheetToggle.waitFor()
  // The map band is published from a ResizeObserver, so the sheet's rect can
  // move once after mount: measure a stable box.
  const settleSheet = async () => {
    let prev = null
    for (let i = 0; i < 40; i++) {
      const cur = await page.evaluate(() => {
        const r = document.querySelector('.check-ins')?.getBoundingClientRect()
        return r ? `${r.top.toFixed(1)}|${r.bottom.toFixed(1)}` : null
      })
      if (cur !== null && cur === prev) return
      prev = cur
      await page.waitForTimeout(50)
    }
  }
  await settleSheet()
  const peek = await page.evaluate(() => {
    const pill = document.querySelector('.pill')?.getBoundingClientRect()
    const sheetRect = document.querySelector('.check-ins')?.getBoundingClientRect()
    const shell = document.querySelector('#app').getBoundingClientRect()
    if (!pill || !sheetRect) return null
    return {
      pillTop: pill.top,
      peekBottom: sheetRect.bottom,
      pillCentre: pill.left + pill.width / 2,
      shellCentre: shell.left + shell.width / 2,
      peekHeight: sheetRect.height,
    }
  })
  check(
    `${tag} map: pill rides the map screen (${peek?.pillCentre} vs ${peek?.shellCentre})`,
    peek !== null && Math.abs(peek.pillCentre - peek.shellCentre) <= 1
  )
  check(
    `${tag} map: collapsed peek clears the pill (${peek?.peekBottom} vs ${peek?.pillTop})`,
    peek !== null && peek.peekHeight > 0 && peek.peekBottom <= peek.pillTop + 1
  )
  // Expanded, the list is real geometry: scrolling it to the end must never put
  // the last check-in under the floating pill.
  await sheetToggle.click()
  await page.waitForFunction(() => {
    const list = document.querySelector('#map-check-in-list')
    return (
      document.querySelector('#check-ins-heading')?.getAttribute('aria-expanded') === 'true' &&
      list !== null &&
      !list.hidden &&
      getComputedStyle(list).display !== 'none'
    )
  })
  await page.waitForTimeout(250)
  await settleSheet()
  const map = await page.evaluate(() => {
    const pill = document.querySelector('.pill').getBoundingClientRect()
    const list = document.querySelector('#map-check-in-list')
    const sheetRect = document.querySelector('.check-ins').getBoundingClientRect()
    list.scrollTop = list.scrollHeight
    const items = [...document.querySelectorAll('.check-in-item')]
    const last = items[items.length - 1]
    return {
      pillTop: pill.top,
      sheetBottom: sheetRect.bottom,
      itemCount: items.length,
      itemBottom: last ? last.getBoundingClientRect().bottom : null,
      itemHeight: last ? last.getBoundingClientRect().height : null,
      listScrollable: list.scrollHeight > list.clientHeight,
      listScrolled: list.scrollTop > 0,
    }
  })
  check(
    `${tag} map: expanded sheet lists the check-ins with real geometry (${map.itemCount} items, last ${map.itemHeight}px tall)`,
    map.itemCount > 0 && map.itemHeight !== null && map.itemHeight > 0
  )
  check(
    `${tag} map: an overflowing list really scrolls inside the sheet (scrollable ${map.listScrollable}, scrolled ${map.listScrolled})`,
    !map.listScrollable || map.listScrolled
  )
  check(
    `${tag} map: last check-in clears the pill (${map.itemBottom} vs ${map.pillTop})`,
    map.itemBottom !== null && map.itemBottom <= map.pillTop
  )
  check(
    `${tag} map: expanding grows the sheet upward, never under the pill (peek ${peek.peekBottom.toFixed(1)} -> expanded ${map.sheetBottom.toFixed(1)} vs pill ${map.pillTop.toFixed(1)})`,
    Math.abs(map.sheetBottom - peek.peekBottom) <= 1 && map.sheetBottom <= map.pillTop + 1
  )
  if (shotBase && SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${shotBase}-map.png` })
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
// Firefox runs the two phone widths the header/pill lane is about, at
// 100% and 200% text in both themes (where Chromium's full matrix does), plus
// one desktop pass.
const firefoxMatrix = []
for (const w of [320, 393]) {
  for (const font of [16, 32]) {
    for (const theme of ['light', 'dark']) firefoxMatrix.push({ w, font, theme, forced: false })
  }
}
firefoxMatrix.push({ w: 1280, font: 16, theme: 'light', forced: false })
// P-1513 review: champion reflow at 320px with 200% text under both a normal
// and an extreme score, on every engine. --champ-points N replaces the pair
// with a single N-point scenario.
const bigPoints = champPointsFlag === null ? [100, 1000] : [champPointsFlag]
const bigScoreMatrix = bigPoints.map((points) => ({ points, w: 320, font: 32, theme: 'light' }))

let failures = 0
const launchers = [
  ['chromium', chromium, process.env.CHROME_BIN],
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
        const { context, page, assetRequests, cdp } = await openRestyle(
          type,
          browser,
          w,
          font,
          theme,
          forced,
          points
        )
        try {
          await shellCheck(page, w, font, theme, label)
          // Laziness proof point: no mascot chunk may arrive before the
          // scoreboard is opened (an eager import rides the entry bundle).
          // Measured before the header check, which visits Scores too.
          const mascotsBefore = await mascotChunkCount(assetRequests)
          const shotBase =
            w === 320 || w === 393 || w === 1280
              ? `${type}${forced ? '-forced' : ''}-${w}-${font}-${theme}`
              : null
          await headerCheck(page, w, font, theme, label, shotBase)
          await feedCheck(page, w, theme, label, font)
          await championCheck(page, w, theme, label, points, font)
          await hostActionCheck(page, label, w, font, theme, cdp)
          // The profile and rows share the same imports (one chunk per visible
          // mascot), fetched on the first Scores visit — which is the header
          // check's, not championCheck's.
          const mascots = await mascotChunkCount(assetRequests)
          check(
            `${label}: the entry bundle fetched no mascot chunk (before: ${mascotsBefore})`,
            mascotsBefore === 0
          )
          check(
            `${label}: one mascot chunk per visible mascot after the first Scores visit (got ${mascots})`,
            mascots === 2
          )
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
        const { context, page, assetRequests } = await openRestyle(
          type,
          browser,
          w,
          font,
          theme,
          false,
          points
        )
        try {
          await championCheck(page, w, theme, label, points, font)
          const mascots = await mascotChunkCount(assetRequests)
          check(`${label}: one mascot chunk per visible mascot, got ${mascots}`, mascots === 2)
          console.log(`ok ${label} ${w}px ${font}px ${theme}`)
        } catch (error) {
          failures++
          console.error(`FAIL ${label} ${w}px ${font}px ${theme}: ${error.message}`)
        } finally {
          await context.close()
        }
      }
      // P-1529: the expanded standings live in a sticky element. At 200% text
      // on a 350px-tall phone the uncapped list was taller than the viewport,
      // which pins its own top and hides the rows below it. P-1546: that
      // element is now the standings pill below the title header.
      for (const theme of ['light', 'dark']) {
        const label = `${type} feed-expanded`
        const { context, page } = await openRestyle(
          type,
          browser,
          320,
          32,
          theme,
          false,
          20,
          { mascots: false },
          350,
          2
        )
        try {
          await page.getByRole('button', { name: 'Feed', exact: true }).click()
          await page.locator('.standings-pill .leader').waitFor()
          await page.locator('.pill').waitFor()
          await page.waitForFunction(() =>
            /pts/.test(document.querySelector('.standings-pill .leader .points')?.textContent ?? '')
          )
          await page.locator('.standings-pill .leader').click()
          await page.waitForFunction(
            () => document.querySelectorAll('.standings-pill .ranked li').length === 3
          )
          // Scroll past the pill's sticky threshold so it is actually pinned
          // (a fixed 200px offset can be short of it at 200% text), then
          // scroll both scrollers to their ends.
          const pinTarget = await page.evaluate(() => {
            const pill = document.querySelector('.standings-pill')
            return pill.getBoundingClientRect().top + window.scrollY + 40
          })
          await page.evaluate((y) => window.scrollTo(0, y), pinTarget)
          await page.waitForTimeout(150)
          const m = await page.evaluate(() => {
            const pill = document.querySelector('.standings-pill')
            const preview = document.querySelector('.standings-pill .accordion-preview')
            const rows = [...document.querySelectorAll('.standings-pill .ranked li')]
            pill.scrollTop = pill.scrollHeight
            preview.scrollTop = preview.scrollHeight
            const last = rows[rows.length - 1]
            const pillBox = pill.getBoundingClientRect()
            const previewBox = preview.getBoundingClientRect()
            return {
              viewport: window.innerHeight,
              scrolled: window.scrollY,
              pillTop: pillBox.top,
              pillHeight: pillBox.height,
              topBar: parseFloat(
                document.documentElement.style.getPropertyValue('--top-bar-height') || '0'
              ),
              pillOverflow: getComputedStyle(pill).overflowY,
              overflowY: getComputedStyle(preview).overflowY,
              previewClient: preview.clientHeight,
              previewScroll: preview.scrollHeight,
              previewBottom: previewBox.bottom,
              rows: rows.length,
              lastBottom: last.getBoundingClientRect().bottom,
            }
          })
          const probeTag = `${label} ${theme} 320px 32px`
          check(
            `${probeTag}: the sticky threshold was reached (scrolled ${m.scrolled} of ${Math.round(pinTarget)})`,
            m.scrolled >= pinTarget - 1
          )
          check(
            `${probeTag}: pill is pinned under the bar with its gap (${m.pillTop} vs ${m.topBar}, scrolled ${m.scrolled})`,
            m.pillTop - m.topBar > 1 && m.pillTop - m.topBar <= 11
          )
          check(
            `${probeTag}: pill never outgrows the viewport (${m.pillTop}+${m.pillHeight} of ${m.viewport})`,
            m.pillTop + m.pillHeight <= m.viewport + 1
          )
          check(
            `${probeTag}: cap is 40dvh at most (${m.previewClient} of ${m.viewport})`,
            m.previewClient <= Math.min(0.4 * m.viewport, 18 * 32) + 1
          )
          check(
            `${probeTag}: expanded preview scrolls (${m.previewClient}/${m.previewScroll} ${m.overflowY})`,
            m.overflowY === 'auto' && m.previewScroll > m.previewClient
          )
          check(
            `${probeTag}: last standings row reachable (${m.lastBottom} vs preview ${m.previewBottom}, viewport ${m.viewport})`,
            m.rows === 3 && m.lastBottom <= Math.min(m.previewBottom, m.viewport) + 1
          ) // top three minus the leader
          if (SHOT_DIR)
            await page.screenshot({ path: `${SHOT_DIR}/${type}-320-32-${theme}-feed-expanded.png` })
          console.log(`ok ${probeTag}`)
        } catch (error) {
          failures++
          console.error(`FAIL ${label} ${theme}: ${error.message}`)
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
        const { context, page } = await openRestyle(
          type,
          browser,
          393,
          16,
          'light',
          false,
          20,
          block
        )
        try {
          await page.getByRole('button', { name: 'Scores', exact: true }).click()
          await page.locator('.champ-avatar svg image').first().waitFor()
          const avatarHasIcon = () =>
            page.evaluate(() => document.querySelectorAll('.champ-avatar svg image').length)
          // 1. Block the chunks and flip the theme: the fresh import for the
          //    other pair fails — the stale light icon must be dropped.
          block.mascots = true
          await page.emulateMedia({ colorScheme: 'dark' })
          await page.waitForFunction(
            () => document.querySelectorAll('.champ-avatar svg image').length === 0,
            null,
            { timeout: 8_000 }
          )
          check(`${label}: failed theme re-import clears the stale icon`, true)
          check(
            `${label}: no broken alt-box in the avatar`,
            (await page.evaluate(() => document.querySelectorAll('.champ-avatar img').length)) === 0
          )
          // 2. Connectivity "recovers" while the chunk is still blocked:
          //    the online-event retry runs, fails again, and leaves no icon.
          await page.evaluate(() => window.dispatchEvent(new Event('online')))
          await page.waitForTimeout(300)
          check(
            `${label}: online retry against a blocked chunk leaves no icon`,
            (await avatarHasIcon()) === 0
          )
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
