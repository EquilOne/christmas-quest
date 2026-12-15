// Browser regression for P-1515 feed engagement, following the shell harness
// patterns (tests/browser/welcome-pool.browser.mjs, read-only): fixture build
// + mocked Supabase REST/functions/realtime. Checks what the static suite
// cannot:
//   - the sticky standings pill: it pins under the app top bar while the
//     title header and the threads scroll, expands in place without moving
//     the pinned edge, and exposes the top three + a centred "View all";
//   - the redesigned card: Like/Comments/React/Flag on one line in that order, the
//     review-state badge inline with the poster name and pushed to the card
//     edge, and 44px targets throughout;
//   - vote cards: gold border only when the task has an open non-judged vote
//     bonus AND the P-1529 gate is open (every team entered, two approved
//     entries; own team, pending, judged, inactive and bonus-less rows stay
//     normal cards);
//   - the vote gate: with one approved entry the card is an ordinary thread
//     (no gold, no ballot, nothing disabled or locked), approving a second
//     entry opens the stack live, closing the bonus hides it, and a team
//     added/deleted without an entry closes/reopens it — all without a reload;
//   - the vote carousel: scroll-snap track, dots/arrows only for multiple
//     candidates, keyboard scrolling, the overlay Vote button balloting for
//     the DISPLAYED slide, the voted slide/target following the selection
//     across slides, a single candidate with no chrome, and a media-less vote
//     card falling back to a card-level ballot;
//   - like toggle + live count, optimistic busy state, server reconcile, and
//     the 429 revert + retry hint;
//   - comment add/list/delete, oldest-first, author-only delete, 429/error
//     messages in the aria-live region, empty state, IME-safe native submit;
//   - comment likes (P-1545): count + toggle per comment, server-backed
//     persistence across a reload, and a remote like arriving live;
//   - realtime postgres_changes updates the like count and comment list, and
//     closing/reopening a vote flips the card without a reload;
//   - aria-expanded/pressed, accessible names containing the visible labels,
//     focus on expand/delete/vote, and 320/360 @32px light/dark with no
//     horizontal overflow.
//
// FEED_SCREENSHOT_DIR=<dir> writes the 390px dark design shots (normal card,
// vote card with the overlay ballot, carousel on slide 2) and skips the
// 320/360 matrix.
//
// Fixture build (env intercepted by the harness; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/feed-engagement.browser.mjs
//   node tests/browser/feed-engagement.browser.mjs --actions-only --browser chromium|firefox|chrome|msedge
//   node tests/browser/feed-engagement.browser.mjs --pooling   (P-1580 strip only)
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, mkdirSync } from 'node:fs'
import { extname, join, resolve, dirname } from 'node:path'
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
const actionsOnly = args.includes('--actions-only')
const poolingOnly = args.includes('--pooling')
const browserFilter = args.includes('--browser') ? args[args.indexOf('--browser') + 1] : null
if (
  browserFilter !== null &&
  !['chromium', 'firefox', 'chrome', 'msedge'].includes(browserFilter)
) {
  console.error('--browser requires chromium, firefox, chrome or msedge')
  process.exit(1)
}

const screenshotDir = process.env.FEED_SCREENSHOT_DIR
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true })

const distDir = join(repoRoot, 'dist')
if (!existsSync(join(distDir, 'index.html'))) {
  console.error('dist/index.html missing — fixture-env pnpm build first (see file header)')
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
  throw new Error('playwright module not found — see the loader in restyle.browser.mjs')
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
process.on('SIGTERM', () => server.close())
const origin = `http://127.0.0.1:${server.address().port}`
const appUrl = `${origin}${APP_PATH}`
const SUPABASE_ORIGIN = 'http://127.0.0.1:46150' // baked into the fixture build

function check(name, value) {
  if (!value) throw new Error(name)
}

// ---------------------------------------------------------------------------
// Fixture data. Viewer (Ada, red) can open the Feed. One row per eligibility
// branch, and the media shapes the redesign has to render:
//   sub-voteable   approved, rival, open vote bonus, 2 photos → carousel
//   sub-vote2      approved, rival, same task, 1 photo → second candidate
//   sub-pending    pending, rival, open bonus → Like (not approved)
//   sub-judged     approved, rival, judged vote bonus → normal card
//   sub-inactive   approved, rival, inactive vote bonus → normal card
//   sub-own        approved, OWN team → normal card (own-team rejection)
//   sub-other      approved, rival, no bonus, 1 photo → normal card
//   sub-single     approved, rival, open bonus, 1 photo → single-candidate card
//   sub-bare       approved, rival, open bonus, no media → card-level ballot
//   sub-red-*      the viewer's own team on each vote task: the P-1529 gate
//                  needs EVERY team entered before a stack may render, so the
//                  reds hold one approved entry per open vote task.
//   sub-gate       the only approved entry on the gated vote task — the stack
//                  stays hidden until a second team enters (voteGateChecks).
// ---------------------------------------------------------------------------
const RED = '11111111-4321-4321-4321-432143214321'
const SNOW = '22222222-4321-4321-4321-432143214321'
const ME = '33333333-4321-4321-4321-432143214321'
const MATT = '44444444-4321-4321-4321-432143214321'
const TASK_VOTE = '55555555-4321-4321-4321-432143214321'
const TASK_JUDGED = '66666666-4321-4321-4321-432143214321'
const TASK_INACTIVE = '77777777-4321-4321-4321-432143214321'
const TASK_PLAIN = '88888888-4321-4321-4321-432143214321'
const TASK_SINGLE = '99999999-4321-4321-4321-432143214321'
const TASK_BARE = '99888888-4321-4321-4321-432143214321'
const TASK_GATE = '99777777-4321-4321-4321-432143214321'
const TASK_DUP = '99666666-4321-4321-4321-432143214321'
const TASK_REJECT = '99555555-4321-4321-4321-432143214321'
const TASK_MANY = '99444444-4321-4321-4321-432143214321'
const NEW_TEAM = 'cccccccc-4321-4321-4321-432143214321'
const PAT = '77777777-1111-4111-8111-111111111111'
const SUB_VOTEABLE = 'a0000000-0000-4000-8000-000000000001'
const SUB_JUDGED = 'a0000000-0000-4000-8000-000000000002'
const ACTION_COUNT = 123
const SUB_INACTIVE = 'a0000000-0000-4000-8000-000000000003'
const SUB_OWN = 'a0000000-0000-4000-8000-000000000004'
const SUB_PENDING = 'a0000000-0000-4000-8000-000000000005'
const SUB_OTHER = 'a0000000-0000-4000-8000-000000000006'
const SUB_VOTE2 = 'a0000000-0000-4000-8000-000000000007'
const SUB_SINGLE = 'a0000000-0000-4000-8000-000000000008'
const SUB_BARE = 'a0000000-0000-4000-8000-000000000009'
const SUB_RED_VOTE = 'a0000000-0000-4000-8000-00000000000a'
const SUB_RED_SINGLE = 'a0000000-0000-4000-8000-00000000000b'
const SUB_RED_BARE = 'a0000000-0000-4000-8000-00000000000c'
const SUB_GATE = 'a0000000-0000-4000-8000-00000000000d'
const SUB_GATE_RIVAL = 'a0000000-0000-4000-8000-00000000000e'
const SUB_DUP1 = 'a0000000-0000-4000-8000-000000000010'
const SUB_DUP2 = 'a0000000-0000-4000-8000-000000000011'
const SUB_REJ = 'a0000000-0000-4000-8000-000000000012'
const SUB_REJ_NEW = 'a0000000-0000-4000-8000-000000000013'
const SUB_DUP3 = 'a0000000-0000-4000-8000-000000000014'
const SUB_DUP4 = 'a0000000-0000-4000-8000-000000000015'
const SUB_MANY = 'a0000000-0000-4000-8000-000000000016'
const SUB_DUP5 = 'a0000000-0000-4000-8000-000000000017'
const VOTE_THREAD = `${SNOW}:${TASK_VOTE}`
const SINGLE_THREAD = `${SNOW}:${TASK_SINGLE}`
const BARE_THREAD = `${SNOW}:${TASK_BARE}`
const PLAIN_THREAD = `${SNOW}:${TASK_PLAIN}`
const GATE_THREAD = `${SNOW}:${TASK_GATE}`
const DUP_THREAD = `${SNOW}:${TASK_DUP}`
const REJECT_THREAD = `${SNOW}:${TASK_REJECT}`
const REJECT_NEW_THREAD = `${SNOW}:${TASK_REJECT}:1`
const MANY_THREAD = `${SNOW}:${TASK_MANY}`

function fixture() {
  return {
    teams: [
      {
        id: RED,
        join_code: 'RED1',
        color: '#a61b1b',
        name: 'Red Team',
        captain_person_id: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: SNOW,
        join_code: 'SNW1',
        color: '#1d3a63',
        name: 'Snow Owls',
        captain_person_id: null,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    tasks: [
      {
        id: TASK_VOTE,
        votable: true,
        title: 'Vote Task',
        category: 'sightings',
        description: '',
        difficulty: 'easy',
        points: 10,
        lat: null,
        lng: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: TASK_JUDGED,
        votable: true,
        title: 'Judged Task',
        category: 'sightings',
        description: '',
        difficulty: 'easy',
        points: 10,
        lat: null,
        lng: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: TASK_INACTIVE,
        votable: true,
        title: 'Inactive Task',
        category: 'sightings',
        description: '',
        difficulty: 'easy',
        points: 10,
        lat: null,
        lng: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: TASK_PLAIN,
        votable: false,
        title: 'Plain Task',
        category: 'sightings',
        description: '',
        difficulty: 'easy',
        points: 10,
        lat: null,
        lng: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: TASK_SINGLE,
        votable: true,
        title: 'Single Vote Task',
        category: 'sightings',
        description: '',
        difficulty: 'easy',
        points: 10,
        lat: null,
        lng: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: TASK_BARE,
        votable: true,
        title: 'Medialess Vote Task',
        category: 'sightings',
        description: '',
        difficulty: 'easy',
        points: 10,
        lat: null,
        lng: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: TASK_GATE,
        votable: false,
        title: 'Gated Vote Task',
        category: 'sightings',
        description: '',
        difficulty: 'easy',
        points: 10,
        lat: null,
        lng: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: TASK_DUP,
        votable: false,
        title: 'Duplicate Task',
        category: 'sightings',
        description: '',
        difficulty: 'easy',
        points: 10,
        lat: null,
        lng: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: TASK_REJECT,
        votable: false,
        title: 'Rejected Task',
        category: 'sightings',
        description: '',
        difficulty: 'easy',
        points: 10,
        lat: null,
        lng: null,
        created_at: '2026-12-01T00:00:00Z',
      },
      {
        id: TASK_MANY,
        votable: false,
        title: 'Many Slides Task',
        category: 'sightings',
        description: '',
        difficulty: 'easy',
        points: 10,
        lat: null,
        lng: null,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    submissions: [
      {
        id: SUB_VOTEABLE,
        team_id: SNOW,
        task_id: TASK_VOTE,
        person_id: MATT,
        person_name: 'Matt',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T12:00:00Z',
        revision: 1,
      },
      {
        id: SUB_JUDGED,
        team_id: SNOW,
        task_id: TASK_JUDGED,
        person_id: MATT,
        person_name: 'Matt',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T12:01:00Z',
        revision: 1,
      },
      {
        id: SUB_INACTIVE,
        team_id: SNOW,
        task_id: TASK_INACTIVE,
        person_id: MATT,
        person_name: 'Matt',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T12:02:00Z',
        revision: 1,
      },
      {
        id: SUB_OWN,
        team_id: RED,
        task_id: TASK_PLAIN,
        person_id: ME,
        person_name: 'Ada',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T12:03:00Z',
        revision: 1,
      },
      {
        id: SUB_PENDING,
        team_id: SNOW,
        task_id: TASK_VOTE,
        person_id: MATT,
        person_name: 'Matt',
        status: 'pending',
        lat: null,
        lng: null,
        created_at: '2026-12-23T12:04:00Z',
        revision: 1,
      },
      {
        id: SUB_OTHER,
        team_id: SNOW,
        task_id: TASK_PLAIN,
        person_id: MATT,
        person_name: 'Matt',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T12:05:00Z',
        revision: 1,
      },
      {
        id: SUB_VOTE2,
        team_id: SNOW,
        task_id: TASK_VOTE,
        person_id: PAT,
        person_name: 'Pat',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T12:06:00Z',
        revision: 1,
      },
      {
        id: SUB_SINGLE,
        team_id: SNOW,
        task_id: TASK_SINGLE,
        person_id: PAT,
        person_name: 'Pat',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T12:07:00Z',
        revision: 1,
      },
      {
        id: SUB_BARE,
        team_id: SNOW,
        task_id: TASK_BARE,
        person_id: MATT,
        person_name: 'Matt',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T12:08:00Z',
        revision: 1,
      },
      // The viewer's own team, one approved entry per open vote task: without
      // them the P-1529 gate keeps every vote stack hidden.
      {
        id: SUB_RED_VOTE,
        team_id: RED,
        task_id: TASK_VOTE,
        person_id: ME,
        person_name: 'Ada',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T11:01:00Z',
        revision: 1,
      },
      {
        id: SUB_RED_SINGLE,
        team_id: RED,
        task_id: TASK_SINGLE,
        person_id: ME,
        person_name: 'Ada',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T11:02:00Z',
        revision: 1,
      },
      {
        id: SUB_RED_BARE,
        team_id: RED,
        task_id: TASK_BARE,
        person_id: ME,
        person_name: 'Ada',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T11:03:00Z',
        revision: 1,
      },
      // The gated task: one approved entry only, so no ballot may render.
      {
        id: SUB_GATE,
        team_id: SNOW,
        task_id: TASK_GATE,
        person_id: MATT,
        person_name: 'Matt',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T11:04:00Z',
        revision: 1,
      },
      // P-1580: two approved duplicates pool into one card (photo, photo,
      // video), and a rejection closes its epoch so the replacement is a
      // standalone card.
      {
        id: SUB_DUP1,
        team_id: SNOW,
        task_id: TASK_DUP,
        person_id: MATT,
        person_name: 'Matt',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T11:20:00Z',
        revision: 1,
      },
      {
        id: SUB_DUP2,
        team_id: SNOW,
        task_id: TASK_DUP,
        person_id: PAT,
        person_name: 'Pat',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T11:21:00Z',
        revision: 1,
      },
      {
        id: SUB_REJ,
        team_id: SNOW,
        task_id: TASK_REJECT,
        person_id: MATT,
        person_name: 'Matt',
        status: 'rejected',
        lat: null,
        lng: null,
        created_at: '2026-12-23T11:22:00Z',
        revision: 2,
      },
      {
        id: SUB_REJ_NEW,
        team_id: SNOW,
        task_id: TASK_REJECT,
        person_id: MATT,
        person_name: 'Matt',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T11:23:00Z',
        revision: 1,
      },
      {
        id: SUB_MANY,
        team_id: SNOW,
        task_id: TASK_MANY,
        person_id: PAT,
        person_name: 'Pat',
        status: 'approved',
        lat: null,
        lng: null,
        created_at: '2026-12-23T10:00:00Z',
        revision: 1,
      },
    ],
    media: [
      {
        id: 'm-a1',
        submission_id: SUB_VOTEABLE,
        type: 'photo',
        storage_path: 'vote-a1.webp',
        created_at: '2026-12-23T12:00:10Z',
      },
      {
        id: 'm-a2',
        submission_id: SUB_VOTEABLE,
        type: 'photo',
        storage_path: 'vote-a2.webp',
        created_at: '2026-12-23T12:00:11Z',
      },
      {
        id: 'm-b1',
        submission_id: SUB_VOTE2,
        type: 'photo',
        storage_path: 'vote-b1.webp',
        created_at: '2026-12-23T12:06:10Z',
      },
      {
        id: 'm-p1',
        submission_id: SUB_OTHER,
        type: 'photo',
        storage_path: 'plain-1.webp',
        created_at: '2026-12-23T12:05:10Z',
      },
      {
        id: 'm-s1',
        submission_id: SUB_SINGLE,
        type: 'photo',
        storage_path: 'single-1.webp',
        created_at: '2026-12-23T12:07:10Z',
      },
      {
        id: 'm-g1',
        submission_id: SUB_GATE,
        type: 'photo',
        storage_path: 'gate-1.webp',
        created_at: '2026-12-23T11:04:10Z',
      },
      {
        id: 'm-dup-1',
        submission_id: SUB_DUP1,
        type: 'image',
        storage_path: 'dup-1.webp',
        created_at: '2026-12-23T11:20:10Z',
      },
      {
        id: 'm-dup-2',
        submission_id: SUB_DUP2,
        type: 'image',
        storage_path: 'dup-2.webp',
        created_at: '2026-12-23T11:21:10Z',
      },
      {
        id: 'm-dup-3',
        submission_id: SUB_DUP2,
        type: 'video',
        storage_path: 'dup-3.mp4',
        created_at: '2026-12-23T11:21:20Z',
      },
      {
        id: 'm-rej-1',
        submission_id: SUB_REJ,
        type: 'image',
        storage_path: 'rej-1.webp',
        created_at: '2026-12-23T11:22:10Z',
      },
      {
        id: 'm-rej-2',
        submission_id: SUB_REJ_NEW,
        type: 'image',
        storage_path: 'rej-2.webp',
        created_at: '2026-12-23T11:23:10Z',
      },
      {
        id: 'm-many-1',
        submission_id: SUB_MANY,
        type: 'image',
        storage_path: 'many-1.webp',
        created_at: '2026-12-23T10:00:01Z',
      },
      {
        id: 'm-many-2',
        submission_id: SUB_MANY,
        type: 'image',
        storage_path: 'many-2.webp',
        created_at: '2026-12-23T10:00:02Z',
      },
      {
        id: 'm-many-3',
        submission_id: SUB_MANY,
        type: 'image',
        storage_path: 'many-3.webp',
        created_at: '2026-12-23T10:00:03Z',
      },
      {
        id: 'm-many-4',
        submission_id: SUB_MANY,
        type: 'image',
        storage_path: 'many-4.webp',
        created_at: '2026-12-23T10:00:04Z',
      },
      {
        id: 'm-many-5',
        submission_id: SUB_MANY,
        type: 'image',
        storage_path: 'many-5.webp',
        created_at: '2026-12-23T10:00:05Z',
      },
      {
        id: 'm-many-6',
        submission_id: SUB_MANY,
        type: 'image',
        storage_path: 'many-6.webp',
        created_at: '2026-12-23T10:00:06Z',
      },
      {
        id: 'm-many-7',
        submission_id: SUB_MANY,
        type: 'image',
        storage_path: 'many-7.webp',
        created_at: '2026-12-23T10:00:07Z',
      },
    ],
    bonuses: [
      {
        id: 'b-open',
        name: 'Best evidence',
        description: '',
        points: 20,
        rule_type: 'vote',
        active: true,
        config: { task_id: TASK_VOTE },
        vote_round: 1,
      },
      {
        id: 'b-judged',
        name: 'Judged prize',
        description: '',
        points: 20,
        rule_type: 'vote',
        active: true,
        config: { task_id: TASK_JUDGED, judged: true },
        vote_round: 1,
      },
      {
        id: 'b-inactive',
        name: 'Old vote',
        description: '',
        points: 20,
        rule_type: 'vote',
        active: false,
        config: { task_id: TASK_INACTIVE },
        vote_round: 1,
      },
      {
        id: 'b-single',
        name: 'Single candidate',
        description: '',
        points: 20,
        rule_type: 'vote',
        active: true,
        config: { task_id: TASK_SINGLE },
        vote_round: 1,
      },
      {
        id: 'b-bare',
        name: 'No media vote',
        description: '',
        points: 20,
        rule_type: 'vote',
        active: true,
        config: { task_id: TASK_BARE },
        vote_round: 1,
      },
      {
        id: 'b-gate',
        name: 'Gated vote',
        description: '',
        points: 20,
        rule_type: 'vote',
        active: true,
        config: { task_id: TASK_GATE },
        vote_round: 1,
      },
      {
        id: 'b-spirit',
        name: 'Spirit award',
        description: '',
        points: 15,
        rule_type: 'manual',
        active: true,
        config: {},
        vote_round: 0,
      },
    ],
    bonus_awards: [
      {
        id: 'a-own-team',
        bonus_id: 'b-spirit',
        team_id: RED,
        is_vote: false,
        submission_id: null,
        superseded_at: null,
        awarded_at: '2026-12-23T10:00:00Z',
      },
      {
        id: 'a-rival-team',
        bonus_id: 'b-spirit',
        team_id: SNOW,
        is_vote: false,
        submission_id: null,
        superseded_at: null,
        awarded_at: '2026-12-23T10:01:00Z',
      },
    ],
    bonus_votes: [],
    narrator_posts: [],
    reactions: [
      {
        id: 'r-other-1',
        submission_id: SUB_OTHER,
        person_id: MATT,
        created_at: '2026-12-23T12:10:00Z',
      },
      {
        id: 'r-dup-1',
        submission_id: SUB_DUP2,
        person_id: PAT,
        created_at: '2026-12-23T12:11:00Z',
      },
    ],
    comments: [
      {
        id: 'c-other-1',
        submission_id: SUB_OTHER,
        person_id: MATT,
        body: 'First!',
        created_at: '2026-12-23T12:11:00Z',
      },
      {
        id: 'c-other-2',
        submission_id: SUB_OTHER,
        person_id: MATT,
        body: 'Second!',
        created_at: '2026-12-23T12:12:00Z',
      },
      {
        id: 'c-dup-1',
        submission_id: SUB_DUP1,
        person_id: MATT,
        body: 'Extra angle',
        created_at: '2026-12-23T12:13:00Z',
      },
    ],
    // P-1545: comment likes. Pat already liked Matt's "First!" so a seeded
    // count is on screen when the thread opens.
    commentReactions: [
      {
        id: 'cr-seed-1',
        comment_id: 'c-other-1',
        person_id: PAT,
        created_at: '2026-12-23T12:13:00Z',
      },
    ],
    people: [
      { id: ME, name: 'Ada', name_key: 'ada', team_id: RED, created_at: '2026-12-01T00:00:00Z' },
      {
        id: MATT,
        name: 'Matt',
        name_key: 'matt',
        team_id: SNOW,
        created_at: '2026-12-01T00:00:00Z',
      },
      { id: PAT, name: 'Pat', name_key: 'pat', team_id: SNOW, created_at: '2026-12-01T00:00:00Z' },
    ],
    game_state: {
      id: 1,
      game_start: '2026-12-23T11:00:00Z',
      ended_at: null,
      soft_limit_minutes: 60,
      hard_limit_minutes: 90,
      results_exported_at: null,
    },
  }
}

let db
let like429 = false
let comment429 = false
let vote429 = false
let voteDelays = 0
let commentDelayMs = 0
let deliverActivity = null
let feedReadHold = null

function holdFeedReads() {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  const hold = {
    started: new Set(),
    promise,
    async wait(table) {
      const deadline = Date.now() + 5000
      while (!hold.started.has(table)) {
        if (Date.now() > deadline) throw new Error(`feed read did not start: ${table}`)
        await new Promise((r) => setTimeout(r, 10))
      }
    },
    release() {
      if (feedReadHold === hold) feedReadHold = null
      resolve()
    },
  }
  feedReadHold = hold
  return hold
}

function reset() {
  if (feedReadHold) feedReadHold.release()
  feedReadHold = null
  db = fixture()
  const created_at = db.submissions.find((sub) => sub.id === SUB_JUDGED).created_at
  for (let i = 0; i < ACTION_COUNT; i++) {
    db.reactions.push({
      id: `r-action-${String(i).padStart(3, '0')}`,
      submission_id: SUB_JUDGED,
      person_id: i === 0 ? ME : `action-player-${i}`,
      created_at,
    })
    db.comments.push({
      id: `c-action-${String(i).padStart(3, '0')}`,
      submission_id: SUB_JUDGED,
      person_id: MATT,
      body: `Action row comment ${i + 1}`,
      created_at,
    })
  }
  like429 = false
  comment429 = false
  vote429 = false
  voteDelays = 0
  commentDelayMs = 0
  deliverActivity = null
}
reset()

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
}

// The fixture names its engagement arrays `reactions`/`comments`/`commentReactions`
// (they are plain JS, not table rows); the REST path asks for the table names.
const TABLE_ALIAS = {
  submission_reactions: 'reactions',
  submission_comments: 'comments',
  submission_comment_reactions: 'commentReactions',
}

function rowsFor(table) {
  return db[TABLE_ALIAS[table] ?? table] ?? []
}

// Apply PostgREST operators used by the app: col=eq|neq|gt|lt.v, col=in.(a,b),
// col=or=(...), or=(...). Nulls never match (single-PostgREST semantics).
function applyFilters(rows, u) {
  let out = rows
  for (const [key, value] of u.searchParams.entries()) {
    if (key === 'select' || key === 'order' || key === 'limit' || key === 'offset') continue
    if (key === 'or') {
      out = out.filter((row) => evalOr(row, value))
      continue
    }
    // PostgREST spells filters as col=op.value (id=eq.<uuid>, id=in.(a,b)).
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    const dot = value.indexOf('.')
    const op = dot > 0 ? value.slice(0, dot) : 'eq'
    const rest = dot > 0 ? value.slice(dot + 1) : value
    if (op === 'in') {
      const vals = rest
        .replace(/^\(|\)$/g, '')
        .split(',')
        .map((v) => v.trim().replace(/^"|"$/g, ''))
      out = out.filter((row) => vals.includes(String(row[key])))
    } else if (op === 'eq') {
      out = out.filter((row) => String(row[key]) === rest)
    } else if (op === 'neq') {
      out = out.filter((row) => String(row[key]) !== rest)
    } else if (op === 'gt') {
      out = out.filter((row) => String(row[key]) > rest)
    } else if (op === 'lt') {
      out = out.filter((row) => String(row[key]) < rest)
    } else if (op === 'gte') {
      out = out.filter((row) => String(row[key]) >= rest)
    } else if (op === 'lte') {
      out = out.filter((row) => String(row[key]) <= rest)
    } else if (op === 'is') {
      out = out.filter((row) => (rest === 'null' ? row[key] == null : false))
    }
  }
  return out
}

function evalOr(row, expr) {
  // or=(a.gt.x,b.gt.y) — split on commas not inside and(...).
  const parts = []
  let depth = 0
  let cur = ''
  for (const ch of expr) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      parts.push(cur)
      cur = ''
    } else cur += ch
  }
  if (cur) parts.push(cur)
  return parts.some((p) => evalAnd(row, p.trim()))
}

function evalAnd(row, expr) {
  if (expr.startsWith('and(') && expr.endsWith(')')) {
    const inner = expr.slice(4, -1)
    const parts = []
    let depth = 0
    let cur = ''
    for (const ch of inner) {
      if (ch === '(') depth++
      if (ch === ')') depth--
      if (ch === ',' && depth === 0) {
        parts.push(cur)
        cur = ''
      } else cur += ch
    }
    if (cur) parts.push(cur)
    return parts.every((p) => evalAtom(row, p.trim()))
  }
  return evalAtom(row, expr)
}

function evalAtom(row, atom) {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)\.(eq|neq|gt|lt|gte|lte)\.(.*)$/.exec(atom)
  if (!m) return false
  const [, col, op, raw] = m
  const v = raw.replace(/^"|"$/g, '')
  const cell = String(row[col])
  if (op === 'eq') return cell === v
  if (op === 'neq') return cell !== v
  if (op === 'gt') return cell > v
  if (op === 'lt') return cell < v
  if (op === 'gte') return cell >= v
  return cell <= v
}

function applyOrder(rows, u) {
  const order = u.searchParams.get('order')
  if (!order) return rows
  const cols = order.split(',').map((p) => {
    const [col, dir] = p.split('.')
    return { col, dir }
  })
  return [...rows].sort((a, b) => {
    for (const { col, dir } of cols) {
      const av = String(a[col] ?? '')
      const bv = String(b[col] ?? '')
      if (av < bv) return dir === 'desc' ? 1 : -1
      if (av > bv) return dir === 'desc' ? -1 : 1
    }
    return 0
  })
}

function applySelect(rows, u) {
  const select = u.searchParams.get('select')
  if (!select || select === '*') return rows
  // Project the requested columns, like PostgREST. Embeds (col(...)) are not
  // exercised by the feed, so they are dropped rather than faked.
  const cols = select
    .split(',')
    .map((c) => c.trim())
    .filter((c) => c && !c.includes('('))
  return rows.map((row) => {
    const o = {}
    for (const c of cols) o[c] = row[c]
    return o
  })
}

async function mockRest(route) {
  const req = route.request()
  const u = new URL(req.url())
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
  if (u.pathname === '/rest/v1/rpc/vote_is_open') {
    return route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: 'true',
    })
  }
  if (u.pathname === '/functions/v1/host-op') {
    const body = req.postDataJSON() ?? {}
    if (body.action === 'flag') {
      const submission = db.submissions.find((sub) => sub.id === body.submissionId)
      submission.status = 'flagged'
      return route.fulfill({
        status: 200,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          action: 'flag',
          submissionId: submission.id,
          status: 'flagged',
        }),
      })
    }
    if (body.action === 'toggle-like') {
      if (like429) {
        return route.fulfill({
          status: 429,
          headers: CORS,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'Too many likes — try again in a minute.' }),
        })
      }
      const i = db.reactions.findIndex(
        (r) => r.submission_id === body.submissionId && r.person_id === body.personId
      )
      let liked
      if (i >= 0) {
        db.reactions.splice(i, 1)
        liked = false
      } else {
        db.reactions.push({
          id: `r-${Math.random().toString(36).slice(2)}`,
          submission_id: body.submissionId,
          person_id: body.personId,
          created_at: new Date().toISOString(),
        })
        liked = true
      }
      const count = db.reactions.filter((r) => r.submission_id === body.submissionId).length
      return route.fulfill({
        status: 200,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          action: 'toggle-like',
          submissionId: body.submissionId,
          liked,
          count,
        }),
      })
    }
    if (body.action === 'toggle-comment-like') {
      const i = db.commentReactions.findIndex(
        (r) => r.comment_id === body.commentId && r.person_id === body.personId
      )
      let liked
      if (i >= 0) {
        db.commentReactions.splice(i, 1)
        liked = false
      } else {
        db.commentReactions.push({
          id: `cr-${Math.random().toString(36).slice(2)}`,
          comment_id: body.commentId,
          person_id: body.personId,
          created_at: new Date().toISOString(),
        })
        liked = true
      }
      const count = db.commentReactions.filter((r) => r.comment_id === body.commentId).length
      return route.fulfill({
        status: 200,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          action: 'toggle-comment-like',
          commentId: body.commentId,
          liked,
          count,
        }),
      })
    }
    if (body.action === 'add-comment') {
      if (comment429) {
        return route.fulfill({
          status: 429,
          headers: CORS,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'Too many comments — try again in a minute.' }),
        })
      }
      const text = String(body.body ?? '').trim()
      if (!text || [...text].length > 500) {
        return route.fulfill({
          status: 400,
          headers: CORS,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'Comment must be 1–500 characters' }),
        })
      }
      const comment = {
        id: `c-${Math.random().toString(36).slice(2)}`,
        submission_id: body.submissionId,
        person_id: body.personId,
        body: text,
        created_at: new Date().toISOString(),
      }
      db.comments.push(comment)
      return route.fulfill({
        status: 200,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, action: 'add-comment', comment }),
      })
    }
    if (body.action === 'delete-comment') {
      const i = db.comments.findIndex((c) => c.id === body.commentId)
      if (i < 0) {
        return route.fulfill({
          status: 404,
          headers: CORS,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'Comment not found' }),
        })
      }
      if (db.comments[i].person_id !== body.personId) {
        return route.fulfill({
          status: 403,
          headers: CORS,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'You can only delete your own comments' }),
        })
      }
      db.comments.splice(i, 1)
      return route.fulfill({
        status: 200,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, action: 'delete-comment', commentId: body.commentId }),
      })
    }
    if (body.action === 'cast-vote') {
      if (vote429) {
        return route.fulfill({
          status: 429,
          headers: CORS,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'Too many votes — try again in a minute.' }),
        })
      }
      const bonus = db.bonuses.find((b) => b.id === body.bonusId)
      const submission = db.submissions.find((s) => s.id === body.submissionId)
      if (!bonus || bonus.rule_type !== 'vote' || !bonus.active || bonus.config?.judged === true) {
        return route.fulfill({
          status: 409,
          headers: CORS,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'This bonus is not open for player votes' }),
        })
      }
      if (
        !submission ||
        submission.status !== 'approved' ||
        submission.task_id !== bonus.config?.task_id
      ) {
        return route.fulfill({
          status: 409,
          headers: CORS,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            error: 'Choose an approved submission on the voting task',
          }),
        })
      }
      const person = db.people.find((p) => p.id === body.personId)
      if (!person || !person.team_id || person.team_id === submission.team_id) {
        return route.fulfill({
          status: 409,
          headers: CORS,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            error: 'Voters must be on a different team from the submission',
          }),
        })
      }
      const existing = db.bonus_votes.find(
        (v) => v.bonus_id === body.bonusId && v.person_id === body.personId
      )
      if (existing) {
        existing.submission_id = body.submissionId
      } else
        db.bonus_votes.push({
          id: `v-${Math.random().toString(36).slice(2)}`,
          bonus_id: body.bonusId,
          submission_id: body.submissionId,
          person_id: body.personId,
          created_at: new Date().toISOString(),
        })
      return route.fulfill({
        status: 200,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          action: 'cast-vote',
          bonusId: body.bonusId,
          submissionId: body.submissionId,
          personId: body.personId,
        }),
      })
    }
    return route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: JSON.stringify({ ok: false, error: `Unknown action: ${body.action}` }),
    })
  }
  if (u.pathname.startsWith('/storage/v1/object/public/')) {
    // Candidate/evidence imagery: a plain SVG so the carousel and the viewer
    // have real pixels to lay out and shoot.
    const slug = u.pathname.split('/').pop() ?? 'photo'
    const hue = [...slug].reduce((n, ch) => n + ch.charCodeAt(0), 0) % 360
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><rect width="800" height="1000" fill="hsl(${hue} 45% 45%)"/><circle cx="400" cy="420" r="150" fill="hsl(${hue} 60% 72%)"/></svg>`
    return route.fulfill({ status: 200, headers: CORS, contentType: 'image/svg+xml', body: svg })
  }
  const m = /^\/rest\/v1\/([a-z_]+)$/.exec(u.pathname)
  if (!m)
    return route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: '[]',
    })
  const table = m[1]
  if (req.method() === 'POST')
    return route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: '[]',
    })
  if (table === 'game_state') {
    // PostgREST projects `select` and answers maybeSingle() with one object.
    const select = u.searchParams.get('select')
    const row =
      select && select !== '*'
        ? Object.fromEntries(
            select
              .split(',')
              .map((c) => c.trim())
              .filter(Boolean)
              .map((c) => [c, db.game_state[c]])
          )
        : db.game_state
    const accept = req.headers()['accept'] ?? ''
    return route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: JSON.stringify(accept.includes('vnd.pgrst.object+json') ? row : [row]),
    })
  }
  // Membership is captured BEFORE any simulated latency: a request that was
  // already in flight must not see rows inserted after it started.
  const matched = applyFilters(rowsFor(table), u)
  if (feedReadHold && (table === 'submissions' || table === 'media')) {
    feedReadHold.started.add(table)
    await feedReadHold.promise
  }
  // Only full-row thread reads are slowed, so a realtime comment event can
  // start a second thread load while the first is still in flight.
  const threadRead =
    table === 'submission_comments' && (u.searchParams.get('select') ?? '*') === '*'
  if (commentDelayMs > 0 && threadRead) {
    await new Promise((r) => setTimeout(r, commentDelayMs))
  }
  const filtered = applyOrder(applySelect(matched, u), u)
  // maybeSingle() requests carry Accept: application/vnd.pgrst.object+json
  // and expect one object, not an array (welcome-pool object-ifies lookups).
  const accept = req.headers()['accept'] ?? ''
  if (accept.includes('vnd.pgrst.object+json')) {
    if (filtered.length === 1) {
      return route.fulfill({
        status: 200,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify(filtered[0]),
      })
    }
    return route.fulfill({
      status: 406,
      headers: CORS,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'PGRST116', message: 'Results contain 0 rows, but expected 1' }),
    })
  }
  return route.fulfill({
    status: 200,
    headers: CORS,
    contentType: 'application/json',
    body: JSON.stringify(filtered),
  })
}

async function openFeed(browserType, browser, width, rootFont, colorScheme) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    isMobile: browserType !== 'firefox',
    hasTouch: true,
    colorScheme,
  })
  context.setDefaultTimeout(10_000)
  await context.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === origin) return route.continue()
    if (url.origin !== SUPABASE_ORIGIN) return route.abort()
    return mockRest(route)
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    const joined = new Map()
    const feedBindingIds = new Map()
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
        if (tpc === 'realtime:feed') {
          for (const b of bindings) if (b.table) feedBindingIds.set(b.table, b.id)
        }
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
      if (event === 'phx_leave') return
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
    deliverActivity = (table, type, record) => {
      const topic = 'realtime:feed'
      const joinRef = joined.get(topic)
      if (!joinRef) throw new Error('feed realtime channel not joined')
      const bindingId = feedBindingIds.get(table)
      if (!bindingId) throw new Error(`feed channel has no ${table} binding`)
      const columns = Object.keys(record).map((name) => ({ name, type: 'text' }))
      const data =
        type === 'DELETE'
          ? {
              type,
              schema: 'public',
              table,
              commit_timestamp: new Date().toISOString(),
              columns,
              old_record: record,
              errors: null,
            }
          : {
              type,
              schema: 'public',
              table,
              commit_timestamp: new Date().toISOString(),
              columns,
              record,
              errors: null,
            }
      ws.send(
        JSON.stringify([
          joinRef,
          String(nextRef++),
          topic,
          'postgres_changes',
          { ids: [bindingId], data, errors: null },
        ])
      )
    }
  })
  await context.addInitScript(
    ({ teamId, personId }) => {
      localStorage.setItem(
        'csh-session',
        JSON.stringify({
          teamCode: null,
          teamId,
          personId,
          personName: 'Ada',
        })
      )
    },
    { teamId: RED, personId: ME }
  )
  const page = await context.newPage()
  await page.addInitScript(
    ({ font }) => {
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = `${font}px`
      })
    },
    { font: rootFont ?? 16 }
  )
  await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  await page.getByRole('button', { name: 'Skip tutorial', exact: true }).click()
  // App boots on the task list; the Feed is one nav tap away.
  try {
    await page.locator('button.nav-item', { hasText: 'Feed' }).click({ timeout: 15000 })
  } catch (e) {
    const diag = await page.evaluate(() => ({
      session: localStorage.getItem('csh-session'),
      navCount: document.querySelectorAll('button.nav-item').length,
      body: (document.body.textContent ?? '').replace(/\s+/g, ' ').slice(0, 800),
    }))
    console.error('FEED_CLICK_DIAG', JSON.stringify(diag, null, 2))
    throw e
  }
  await page.locator('[data-thread-key]').first().waitFor()
  return { context, page }
}

const targetOk = (page, sel) =>
  page.$eval(sel, (el) => {
    const r = el.getBoundingClientRect()
    return r.height >= 44 && r.width >= 44
  })

// CSS hex token (--gold) → the rgb() string getComputedStyle reports.
function rgbOf(hex) {
  const h = hex.replace('#', '')
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
  return `rgb(${r}, ${g}, ${b})`
}

const goldToken = (page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--gold').trim())

async function layoutChecks(page, tag, rootFont) {
  const m = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }))
  check(`${tag}: no horizontal overflow (${m.scroll} > ${m.inner})`, m.scroll <= m.inner)
  check(
    `${tag}: root font is ${rootFont}px`,
    Math.abs(
      (await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))) -
        rootFont
    ) < 0.5
  )
  for (const [sel, name] of [
    ['.like-btn', 'like button'],
    ['.vote-btn', 'vote button'],
    ['.flag-btn', 'flag button'],
    ['.act-btn[aria-controls^="thread-"]', 'comments toggle'],
    ['.car-dot', 'carousel dot'],
    ['.car-arrow', 'carousel arrow'],
  ]) {
    if (await page.locator(sel).count()) {
      check(`${tag}: 44px target — ${name}`, await targetOk(page, sel))
    }
  }
}

async function actionRowChecks(page, tag, oneLine) {
  const submission = page.locator(`li.row[data-submission-id="${SUB_JUDGED}"]`)
  const row = submission.locator('.action-row')
  await row.getByText(`♥ Liked · ${ACTION_COUNT}`, { exact: true }).waitFor()
  await row.getByText(`Comments · ${ACTION_COUNT}`, { exact: true }).waitFor()
  await row.scrollIntoViewIfNeeded()
  const selectors = ['.like-btn', '[aria-controls^="thread-"]', '.reaction-btn', '.flag-btn']
  const buttons = await row.evaluate((el, selectors) => {
    const card = el.closest('.thread').getBoundingClientRect()
    return Array.from(el.querySelectorAll('button'), (button, index) => {
      const { left, right, top, bottom, width, height } = button.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(button)
      return {
        label: button.textContent.trim().replace(/\s+/g, ' '),
        matches: index < selectors.length && button.matches(selectors[index]),
        center: Math.round(top + height / 2),
        width,
        height,
        insideCard: left >= card.left && right <= card.right,
        contentFits: Array.from(range.getClientRects()).every(
          (r) =>
            r.left >= left - 0.5 && r.right <= right + 0.5 && r.top >= top && r.bottom <= bottom
        ),
      }
    })
  }, selectors)
  const labels = buttons.map((button) => button.label)
  check(
    `${tag}: all four actions in order (${labels.join(', ')})`,
    buttons.every((b) => b.matches) &&
      labels.join('|') === `♥ Liked · ${ACTION_COUNT}|Comments · ${ACTION_COUNT}|React|Flag`
  )
  for (const button of buttons) {
    check(`${tag}: 44px target — ${button.label}`, button.width >= 44 && button.height >= 44)
    check(`${tag}: ${button.label} stays inside the card`, button.insideCard)
    check(`${tag}: ${button.label} fits inside its button`, button.contentFits)
  }
  const lines = new Set(buttons.map((button) => button.center)).size
  check(
    `${tag}: action buttons ${oneLine ? 'share one line' : 'wrap'}`,
    oneLine ? lines === 1 : lines > 1
  )
  const widths = buttons.map((button) => button.width)
  if (oneLine)
    check(`${tag}: four equal action widths`, Math.max(...widths) - Math.min(...widths) < 0.5)
}

async function actionBehaviorChecks(page, tag) {
  const row = page.locator(`li.row[data-submission-id="${SUB_JUDGED}"]`)
  const liked = row.getByRole('button', { name: /^Liked ·/ })
  await liked.tap()
  await row
    .getByRole('button', { name: /^Like /, pressed: false })
    .filter({
      hasText: `♥ Like · ${ACTION_COUNT - 1}`,
    })
    .waitFor()
  const comments = row.getByRole('button', { name: `Comments · ${ACTION_COUNT}` })
  await comments.tap()
  await row.getByText('Action row comment 1', { exact: true }).waitFor()
  check(`${tag}: Comments expands`, (await comments.getAttribute('aria-expanded')) === 'true')
  await comments.tap()
  await row.locator('.thread-panel').waitFor({ state: 'hidden' })
  const react = row.getByRole('button', { name: /^React to / })
  await react.press('Enter')
  const picker = row.getByRole('group', { name: 'Pick a reaction' })
  const choice = picker.getByRole('button', { name: 'thumbs up' })
  await choice.waitFor()
  check(`${tag}: React opens the picker`, (await react.getAttribute('aria-expanded')) === 'true')
  await choice.press('Escape')
  await picker.waitFor({ state: 'hidden' })
  check(
    `${tag}: Escape returns focus to React`,
    await react.evaluate((el) => el === document.activeElement)
  )
  await row.getByRole('button', { name: 'Flag this submission for review' }).tap()
  await row.locator('.badge').getByText('flagged', { exact: true }).waitFor()
  check(`${tag}: flagged row no longer has Flag`, (await row.locator('.flag-btn').count()) === 0)
}

// The review-state badge rides the poster line, pushed to the card edge.
// At 200% text on a 320px phone the head wraps instead of overflowing.
async function badgeChecks(page, tag, inline) {
  const b = await page.evaluate(() => {
    const row = document.querySelector(
      `li.row[data-submission-id="a0000000-0000-4000-8000-000000000001"]`
    )
    const head = row.querySelector('.row-head')
    const person = head.querySelector('.person').getBoundingClientRect()
    const badge = head.querySelector('.badge').getBoundingClientRect()
    const headBox = head.getBoundingClientRect()
    return {
      label: head.querySelector('.badge').textContent.trim(),
      personLeft: person.left,
      badgeLeft: badge.left,
      badgeRight: badge.right,
      headRight: headBox.right,
      dTop: Math.abs(person.top - badge.top),
      dBottom: Math.abs(person.bottom - badge.bottom),
    }
  })
  check(`${tag}: badge still names the review state (${b.label})`, b.label.includes('approved'))
  if (inline) check(`${tag}: badge is on the poster line`, b.dTop <= 8 && b.dBottom <= 8)
  check(`${tag}: poster sits left of the badge`, b.personLeft < b.badgeLeft)
  check(
    `${tag}: badge is pushed to the card edge (${b.badgeRight} vs ${b.headRight})`,
    b.badgeRight >= b.headRight - 2
  )
}

// Gold border + overlay ballot only where a ballot is possible: the P-1529
// gate is open (open non-judged vote bonus, every team entered, two approved
// entries) AND this card holds an approved rival-team submission.
async function voteCardChecks(page, tag) {
  const gold = rgbOf(await goldToken(page))
  const borders = await page.evaluate(() =>
    [...document.querySelectorAll('.thread[data-thread-key]')].map((card) => ({
      key: card.dataset.threadKey,
      vote: card.classList.contains('vote-card'),
      color: getComputedStyle(card).borderTopColor,
    }))
  )
  const byKey = Object.fromEntries(borders.map((b) => [b.key, b]))
  check(
    `${tag}: the open-vote card is gold`,
    byKey[VOTE_THREAD].vote && byKey[VOTE_THREAD].color === gold
  )
  for (const key of [
    PLAIN_THREAD,
    `${SNOW}:${TASK_JUDGED}`,
    `${SNOW}:${TASK_INACTIVE}`,
    `${RED}:${TASK_PLAIN}`,
    // Own-team entries on an open vote task: gate open, viewer not eligible.
    `${RED}:${TASK_VOTE}`,
    // One approved entry and a live vote bonus: the P-1529 gate keeps it shut.
    GATE_THREAD,
  ]) {
    check(
      `${tag}: ${key} is a normal card (no gold, no vote)`,
      !byKey[key].vote && byKey[key].color !== gold
    )
  }
  // 18 submissions (13 original + 4 duplicate/rejection rows + the 7-slide
  // card): every row keeps its Like, including the ballotable ones.
  check(`${tag}: every row keeps a Like button`, (await page.locator('.like-btn').count()) === 18)
  // Ballots: the carousel overlay, the single-candidate overlay, the media-less card.
  check(
    `${tag}: three vote buttons (carousel, single, media-less)`,
    (await page.locator('.vote-btn').count()) === 3
  )
  const overlay = page.locator(`.thread[data-thread-key="${VOTE_THREAD}"] .vote-overlay .vote-btn`)
  check(`${tag}: the ballot sits over the candidate image`, (await overlay.count()) === 1)
  const overlayBox = await page.evaluate((key) => {
    const card = document.querySelector(`.thread[data-thread-key="${key}"]`)
    const img = card.querySelector('.carousel-track .photo').getBoundingClientRect()
    const btn = card.querySelector('.vote-overlay .vote-btn').getBoundingClientRect()
    return {
      imgBottom: img.bottom,
      imgRight: img.right,
      btnBottom: btn.bottom,
      btnRight: btn.right,
      btnTop: btn.top,
      imgTop: img.top,
    }
  }, VOTE_THREAD)
  check(
    `${tag}: overlay button is bottom-right of the image`,
    overlayBox.btnBottom <= overlayBox.imgBottom &&
      overlayBox.btnRight <= overlayBox.imgRight + 1 &&
      overlayBox.btnBottom > overlayBox.imgBottom - 90 &&
      overlayBox.btnTop >= overlayBox.imgTop
  )
  check(
    `${tag}: vote aria-pressed starts false`,
    (await overlay.getAttribute('aria-pressed')) === 'false'
  )
  check(
    `${tag}: accessible name contains the visible "Vote"`,
    ((await overlay.getAttribute('aria-label')) ?? '').includes('Vote')
  )
  // The scrim only intercepts the button: the photo underneath still opens
  // the viewer.
  await page
    .locator(`.thread[data-thread-key="${VOTE_THREAD}"] .carousel-track .photo-btn`)
    .first()
    .click()
  await page.locator('dialog.viewer[open]').waitFor({ timeout: 5000 })
  await page.locator('.viewer-close').click()
  await page.locator('dialog.viewer[open]').waitFor({ state: 'detached', timeout: 5000 })
  check(`${tag}: tapping the candidate image still opens the viewer`, true)
}

// The title header scrolls away with the page; the standings ride a floating
// pill that pins under the app top bar with a gap (one standings surface,
// P-1529, P-1557). Collapsed it names the leader; expanded it lists the top
// three inside a capped box plus a centred "View all". Threads scroll under
// the pill.
async function stickyChecks(page, tag) {
  const info = await page.evaluate(() => {
    const header = document.querySelector('header.header')
    const pill = document.querySelector('.standings-pill')
    const bar = document.querySelector('.top-bar')
    const cs = getComputedStyle(pill)
    return {
      headerPosition: getComputedStyle(header).position,
      sticky: cs.position,
      top: parseFloat(cs.top),
      z: Number(cs.zIndex),
      bg: cs.backgroundColor,
      radius: parseFloat(cs.borderTopLeftRadius),
      barHeight: bar?.offsetHeight ?? 0,
      barZ: Number(bar ? getComputedStyle(bar).zIndex : 0),
      barPinnedVar: document.documentElement.style.getPropertyValue('--top-bar-height'),
      publishedVar: document.documentElement.style.getPropertyValue('--screen-header-height'),
      pillHeight: pill.offsetHeight,
      hasTitle: Boolean(header.querySelector('h1')),
      hasStandings: Boolean(pill.querySelector('.accordion .leader')),
      standingsInHeader: Boolean(header.querySelector('.accordion .leader')),
      threadsInside: Boolean(pill.querySelector('.thread')),
      threadsOutside: Boolean(document.querySelector('.feed .thread')),
      fitsViewport:
        pill.getBoundingClientRect().height <=
        window.innerHeight - (bar?.getBoundingClientRect().bottom ?? 0),
      scrollHeight: document.documentElement.scrollHeight - window.innerHeight,
    }
  })
  const pinnedTop = info.barPinnedVar ? parseFloat(info.barPinnedVar) : 0
  // P-1557: stuck, the pill floats a gap below the bars instead of sitting
  // attached to the app header.
  const PILL_GAP = 10
  check(
    `${tag}: the title header is plain flow and keeps the h1`,
    info.headerPosition === 'static' && info.hasTitle && !info.standingsInHeader
  )
  check(
    `${tag}: the standings pill is the sticky block`,
    info.sticky === 'sticky' && info.hasStandings
  )
  check(`${tag}: threads live outside the pinned pill`, info.threadsOutside && !info.threadsInside)
  check(
    `${tag}: the stuck top is the bars plus the floating gap (${info.top} vs ${pinnedTop})`,
    Math.abs(info.top - pinnedTop - PILL_GAP) <= 1
  )
  check(`${tag}: the pill is opaque`, !['transparent', 'rgba(0, 0, 0, 0)'].includes(info.bg))
  check(`${tag}: the collapsed pill is a 999px capsule (r${info.radius})`, info.radius === 999)
  check(
    `${tag}: pins below the top bar, above the content (z ${info.z} < ${info.barZ})`,
    info.z > 0 && info.z < info.barZ
  )
  check(
    `${tag}: publishes --screen-header-height incl. the gap (${info.publishedVar} vs ${info.pillHeight}+${PILL_GAP})`,
    info.publishedVar !== '' &&
      Math.abs(parseFloat(info.publishedVar) - info.pillHeight - PILL_GAP) <= 1
  )
  check(
    `${tag}: the pill never grows past the space under the bar (${info.pillHeight}px pill, ${info.barHeight}px bar)`,
    info.fitsViewport
  )
  check(`${tag}: the feed scrolls with the document`, info.scrollHeight > 300)

  // Collapsed by default: first place only.
  const trigger = page.locator('.standings-pill .accordion .leader')
  const panelId = await trigger.getAttribute('aria-controls')
  check(
    `${tag}: standings start collapsed`,
    (await trigger.getAttribute('aria-expanded')) === 'false'
  )
  check(
    `${tag}: collapsed standings name the leader`,
    /\d+ pts/.test((await trigger.textContent()) ?? '')
  )
  check(
    `${tag}: collapsed standings keep a 44px target`,
    await targetOk(page, '.standings-pill .accordion .leader')
  )

  // Scroll: the pill holds its place while the title header and a thread
  // scroll away.
  await page.evaluate(() => window.scrollTo(0, 320))
  await page.waitForTimeout(150)
  const probe = await page.evaluate(() => {
    const bar = document.querySelector('.top-bar').getBoundingClientRect()
    const pill = document.querySelector('.standings-pill').getBoundingClientRect()
    const header = document.querySelector('header.header').getBoundingClientRect()
    const card = document.querySelector('.feed .thread').getBoundingClientRect()
    return {
      y: window.scrollY,
      barBottom: bar.bottom,
      pillTop: pill.top,
      pillBottom: pill.bottom,
      headerTop: header.top,
      cardTop: card.top,
    }
  })
  check(`${tag}: the title header scrolls away (${probe.headerTop})`, probe.headerTop < 0)
  check(
    `${tag}: scrolled ${Math.round(probe.y)}px — the pill floats a gap under the bar (${probe.pillTop} vs ${probe.barBottom})`,
    probe.pillTop - probe.barBottom > 1 && probe.pillTop - probe.barBottom <= PILL_GAP + 1
  )
  check(`${tag}: a thread scrolls under the pinned pill`, probe.cardTop < probe.pillBottom)

  // Expand in place: the pill grows, the pinned edge does not move.
  await trigger.click()
  await page.waitForFunction(
    (id) => {
      const panel = document.getElementById(id)
      return Boolean(panel && !panel.hidden && panel.querySelector('.ranked'))
    },
    panelId,
    { timeout: 5000 }
  )
  const expanded = await page.evaluate(() => {
    const pillEl = document.querySelector('.standings-pill')
    const pill = pillEl.getBoundingClientRect()
    const bar = document.querySelector('.top-bar').getBoundingClientRect()
    const radius = parseFloat(getComputedStyle(pillEl).borderTopLeftRadius)
    const cardRadius = parseFloat(
      getComputedStyle(document.querySelector('.feed .thread')).borderTopLeftRadius
    )
    return {
      pillTop: pill.top,
      pillBottom: pill.bottom,
      barBottom: bar.bottom,
      radius,
      cardRadius,
    }
  })
  check(
    `${tag}: expanding keeps the pinned edge (${expanded.pillTop} vs ${probe.pillTop})`,
    Math.abs(expanded.pillTop - probe.pillTop) <= 1
  )
  check(
    `${tag}: the expanded pill takes the card radius (r${expanded.radius} vs card r${expanded.cardRadius})`,
    expanded.radius === expanded.cardRadius && expanded.radius < 50
  )
  check(
    `${tag}: expanding pushes the content down instead of clipping`,
    expanded.pillBottom > probe.pillBottom
  )
  // The published height follows the resized pill (resize observer → effect).
  await page
    .waitForFunction(
      (gap) => {
        const pill = document.querySelector('.standings-pill')
        const published = parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue('--screen-header-height')
        )
        return Math.abs(published - pill.getBoundingClientRect().height - gap) <= 1
      },
      PILL_GAP,
      { timeout: 5000 }
    )
    .catch(() => {})
  check(
    `${tag}: the expanded pill republishes its height`,
    await page.evaluate((gap) => {
      const pill = document.querySelector('.standings-pill')
      return (
        Math.abs(
          parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue('--screen-header-height')
          ) -
            pill.getBoundingClientRect().height -
            gap
        ) <= 1
      )
    }, PILL_GAP)
  )
  check(`${tag}: aria-expanded true`, (await trigger.getAttribute('aria-expanded')) === 'true')
  // The fixture fields two teams; the panel lists the places behind the
  // leader (1st lives in the trigger row only).
  check(
    `${tag}: panel lists the ranked teams`,
    (await page.locator(`#${panelId} .ranked li`).count()) === 1
  )
  check(
    `${tag}: ranked rows name their place`,
    ((await page.locator(`#${panelId} .ranked li`).first().textContent()) ?? '').includes('pts')
  )
  const viewAll = page.locator(`#${panelId} .text-link-button`)
  const centered = await page.evaluate((id) => {
    const panel = document.getElementById(id)
    const btn = panel.querySelector('.text-link-button').getBoundingClientRect()
    const box = panel.getBoundingClientRect()
    return Math.abs((btn.left + btn.right) / 2 - (box.left + box.right) / 2)
  }, panelId)
  check(`${tag}: "View all" is centred (${centered.toFixed(1)}px off)`, centered <= 2)
  check(
    `${tag}: "View all" keeps a 44px target`,
    await viewAll.evaluate((el) => el.getBoundingClientRect().height >= 44)
  )

  // The flat accordion reads as part of the pill, not a card inside a card.
  const chrome = await page.evaluate(() => {
    const accordion = document.querySelector('.standings-pill .accordion')
    const cs = getComputedStyle(accordion)
    return {
      bg: cs.backgroundColor,
      radius: parseFloat(cs.borderTopLeftRadius),
      shadow: cs.boxShadow,
      sideBorder: parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth),
    }
  })
  check(
    `${tag}: the standings accordion is flat inside the pill (${chrome.bg}, r${chrome.radius})`,
    ['transparent', 'rgba(0, 0, 0, 0)'].includes(chrome.bg) &&
      chrome.radius === 0 &&
      chrome.shadow === 'none' &&
      chrome.sideBorder === 0
  )

  // Keyboard: Space on the trigger collapses it again.
  await trigger.focus()
  await page.keyboard.press(' ')
  await page.waitForFunction((id) => document.getElementById(id)?.hidden === true, panelId, {
    timeout: 5000,
  })
  check(
    `${tag}: keyboard collapses the standings`,
    (await trigger.getAttribute('aria-expanded')) === 'false'
  )
  check(
    `${tag}: collapsing restores the capsule`,
    await page.evaluate(
      () =>
        parseFloat(
          getComputedStyle(document.querySelector('.standings-pill')).borderTopLeftRadius
        ) === 999
    )
  )
  check(
    `${tag}: focus stays on the standings trigger`,
    await page.evaluate(() => document.activeElement?.classList.contains('leader') ?? false)
  )
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(100)
}

async function carouselChecks(page, tag) {
  const card = page.locator(`.thread[data-thread-key="${VOTE_THREAD}"]`)
  const track = card.locator('.carousel-track')
  await track.scrollIntoViewIfNeeded()
  const snap = await track.evaluate((el) => getComputedStyle(el).scrollSnapType)
  check(
    `${tag}: track snaps horizontally (${snap})`,
    snap.startsWith('x') && snap.includes('mandatory')
  )
  check(`${tag}: one slide per candidate photo`, (await card.locator('.slide').count()) === 3)
  check(`${tag}: a dot per slide`, (await card.locator('.car-dot').count()) === 3)
  check(
    `${tag}: prev/next arrows for multiple candidates`,
    (await card.locator('.car-arrow').count()) === 2
  )
  check(
    `${tag}: slide 1 is announced as 1 of 3`,
    ((await card.locator('.slide').first().getAttribute('aria-label')) ?? '').includes('1 of 3')
  )
  check(`${tag}: track is keyboard reachable`, (await track.getAttribute('tabindex')) === '0')
  check(
    `${tag}: carousel role + roledescription`,
    (await track.getAttribute('aria-roledescription')) === 'carousel' &&
      (await track.getAttribute('role')) === 'group'
  )

  const overlay = card.locator('.vote-overlay .vote-btn')
  check(
    `${tag}: ballot starts on the first candidate`,
    ((await overlay.getAttribute('aria-label')) ?? '').includes("Matt's")
  )

  // Keyboard scrolling moves the displayed slide and the ballot with it.
  await track.focus()
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(
    (key) =>
      document.querySelector(`.thread[data-thread-key="${key}"] .car-dot[aria-current="true"]`) ===
      document.querySelectorAll(`.thread[data-thread-key="${key}"] .car-dot`)[1],
    VOTE_THREAD,
    { timeout: 5000 }
  )
  check(`${tag}: ArrowRight advances to slide 2`, true)
  check(
    `${tag}: dot 2 is current`,
    (await card.locator('.car-dot').nth(1).getAttribute('aria-current')) === 'true'
  )
  check(
    `${tag}: slide 2 still ballots Matt (same submission, second photo)`,
    ((await overlay.getAttribute('aria-label')) ?? '').includes("Matt's")
  )

  // A swipe (here: a horizontal scroll that lands on slide 3) re-targets the
  // ballot to that slide's submission.
  await track.evaluate((el) => el.scrollTo({ left: el.clientWidth * 2, behavior: 'auto' }))
  await page.waitForFunction(
    (key) => {
      const card = document.querySelector(`.thread[data-thread-key="${key}"]`)
      const dots = card.querySelectorAll('.car-dot')
      return dots[2]?.getAttribute('aria-current') === 'true'
    },
    VOTE_THREAD,
    { timeout: 5000 }
  )
  const slide3Label = (await overlay.getAttribute('aria-label')) ?? ''
  check(
    `${tag}: swipe to slide 3 re-targets the ballot (${slide3Label})`,
    slide3Label.includes("Pat's") && slide3Label.includes('Vote')
  )

  // Vote for the DISPLAYED slide.
  await overlay.click()
  await page.waitForFunction(
    (key) =>
      document
        .querySelector(`.thread[data-thread-key="${key}"] .vote-overlay .vote-btn`)
        ?.getAttribute('aria-pressed') === 'true',
    VOTE_THREAD,
    { timeout: 5000 }
  )
  check(
    `${tag}: ballot records the displayed submission`,
    db.bonus_votes.some(
      (v) => v.bonus_id === 'b-open' && v.submission_id === SUB_VOTE2 && v.person_id === ME
    )
  )
  const votedLabel = (await overlay.getAttribute('aria-label')) ?? ''
  check(`${tag}: voted accessible name contains visible "Voted"`, votedLabel.includes('Voted'))
  check(
    `${tag}: focus returns to the ballot`,
    await page.evaluate(() => document.activeElement?.classList.contains('vote-btn') ?? false)
  )
  check(
    `${tag}: the chosen slide carries the voted edge`,
    await card
      .locator('.slide')
      .nth(2)
      .evaluate((el) => el.classList.contains('voted'))
  )
  check(
    `${tag}: unchosen slides are unmarked`,
    !(await card
      .locator('.slide')
      .nth(0)
      .evaluate((el) => el.classList.contains('voted')))
  )

  // Changing the vote re-targets both the ballot row and the edge marker.
  await track.focus()
  await page.keyboard.press('Home')
  await page.waitForFunction(
    (key) =>
      document.querySelector(`.thread[data-thread-key="${key}"] .car-dot[aria-current="true"]`) ===
      document.querySelectorAll(`.thread[data-thread-key="${key}"] .car-dot`)[0],
    VOTE_THREAD,
    { timeout: 5000 }
  )
  check(`${tag}: Home returns to slide 1`, true)
  check(
    `${tag}: an unvoted slide shows Vote, not Voted`,
    !((await overlay.getAttribute('aria-label')) ?? '').includes('Voted')
  )
  await overlay.click()
  await page.waitForFunction(
    (key) => {
      const card = document.querySelector(`.thread[data-thread-key="${key}"]`)
      return card.querySelector('.slide')?.classList.contains('voted')
    },
    VOTE_THREAD,
    { timeout: 5000 }
  )
  check(
    `${tag}: re-voting moves the ballot to the new slide`,
    db.bonus_votes.filter((v) => v.bonus_id === 'b-open' && v.person_id === ME).length === 1 &&
      db.bonus_votes.some((v) => v.bonus_id === 'b-open' && v.submission_id === SUB_VOTEABLE)
  )
  const notice = await page
    .locator(`li.row[data-submission-id="${SUB_VOTEABLE}"] .row-msg`)
    .first()
    .textContent()
  check(
    `${tag}: vote notice explains changeability`,
    notice?.trim() === 'Vote saved; change it before voting closes.'
  )

  // Single candidate: gold card + overlay ballot, no carousel chrome.
  const single = page.locator(`.thread[data-thread-key="${SINGLE_THREAD}"]`)
  await single.scrollIntoViewIfNeeded()
  check(
    `${tag}: single candidate keeps the ballot`,
    (await single.locator('.vote-overlay .vote-btn').count()) === 1
  )
  check(
    `${tag}: single candidate hides dots and arrows`,
    (await single.locator('.car-dot').count()) === 0 &&
      (await single.locator('.car-arrow').count()) === 0
  )
  check(
    `${tag}: single candidate renders one slide`,
    (await single.locator('.slide').count()) === 1
  )

  // No candidate media: the ballot falls back under the rows.
  const bare = page.locator(`.thread[data-thread-key="${BARE_THREAD}"]`)
  await bare.scrollIntoViewIfNeeded()
  check(
    `${tag}: media-less vote card keeps a ballot`,
    (await bare.locator('.card-vote .vote-btn').count()) === 1
  )
  check(
    `${tag}: media-less vote card renders no carousel`,
    (await bare.locator('.carousel-track').count()) === 0
  )
}

// P-1529: the vote stack waits for the server gate (public.vote_is_open), and
// follows the data live — a second approved entry opens it, closing the bonus
// or seating a team without an entry shuts it again, all without a reload.
// While shut the card is an ordinary thread: nothing locked, nothing disabled.
async function voteGateChecks(page, tag) {
  const gold = rgbOf(await goldToken(page))
  const gated = page.locator(`.thread[data-thread-key="${GATE_THREAD}"]`)
  await gated.scrollIntoViewIfNeeded()

  check(
    `${tag}: one approved entry shows no ballot`,
    (await gated.locator('.vote-btn').count()) === 0
  )
  check(
    `${tag}: one approved entry keeps the proof strip but no ballot chrome`,
    (await gated.locator('.carousel-track').count()) === 1 &&
      (await gated.locator('.car-dot').count()) === 0 &&
      (await gated.locator('.vote-overlay').count()) === 0
  )
  check(
    `${tag}: the gated card is not gold`,
    (await gated.evaluate((el) => getComputedStyle(el).borderTopColor)) !== gold
  )
  // Exactly like any other task: its proof renders in the pooled strip and
  // its row keeps the same controls.
  check(
    `${tag}: the gated card renders its normal thread media`,
    (await gated.locator('.carousel-track .photo').count()) === 1
  )
  check(
    `${tag}: the gated card keeps its row controls`,
    (await gated.locator('li.row .like-btn').count()) === 1 &&
      (await gated.locator('li.row button[aria-controls^="thread-"]').count()) === 1
  )
  const gatedState = await gated.evaluate((el) => ({
    text: (el.textContent ?? '').toLowerCase(),
    disabled: el.querySelectorAll('[disabled], [aria-disabled="true"]').length,
  }))
  check(
    `${tag}: the gated card shows no "voting opens later" placeholder`,
    !gatedState.text.includes('voting opens') && !gatedState.text.includes('vote opens')
  )
  check(`${tag}: the gate disables nothing`, gatedState.disabled === 0)

  // The rival's first entry on the task is approved: every team is in, the
  // contest has two entries, so the stack appears on the live INSERT.
  const second = {
    id: SUB_GATE_RIVAL,
    team_id: RED,
    task_id: TASK_GATE,
    person_id: ME,
    person_name: 'Ada',
    status: 'approved',
    lat: null,
    lng: null,
    created_at: '2026-12-23T11:05:00Z',
    revision: 1,
  }
  db.submissions.push(second)
  deliverActivity('submissions', 'INSERT', second)
  await page.locator(`.thread[data-thread-key="${RED}:${TASK_GATE}"]`).waitFor()
  check(
    `${tag}: both teams entered but Votable is off`,
    (await gated.locator('.vote-btn').count()) === 0
  )

  const task = db.tasks.find((t) => t.id === TASK_GATE)
  task.votable = true
  deliverActivity('tasks', 'UPDATE', task)
  await page.waitForFunction(
    (key) => {
      const el = document.querySelector(`.thread[data-thread-key="${key}"]`)
      return Boolean(el && el.classList.contains('vote-card') && el.querySelector('.vote-btn'))
    },
    GATE_THREAD,
    { timeout: 5000 }
  )
  check(`${tag}: a votable task with every team entered opens the stack without a reload`, true)

  // Closing the bonus shuts it again (a close writes no award row, so only the
  // bonuses subscription can report it).
  const gate = db.bonuses.find((b) => b.id === 'b-gate')
  gate.active = false
  deliverActivity('bonuses', 'UPDATE', gate)
  await page.waitForFunction(
    (key) => {
      const el = document.querySelector(`.thread[data-thread-key="${key}"]`)
      return Boolean(el && !el.classList.contains('vote-card') && !el.querySelector('.vote-btn'))
    },
    GATE_THREAD,
    { timeout: 5000 }
  )
  check(`${tag}: closing the vote hides the stack again`, true)

  // The team set is part of the gate: a team seated with no entry on the task
  // closes every open stack, and deleting it reopens them — both live, so the
  // feed must be watching teams.
  const late = {
    id: NEW_TEAM,
    join_code: 'NEW1',
    color: '#14532d',
    name: 'Late Team',
    captain_person_id: null,
    created_at: '2026-12-23T11:30:00Z',
  }
  db.teams.push(late)
  deliverActivity('teams', 'INSERT', late)
  await page.waitForFunction(
    (key) => {
      const el = document.querySelector(`.thread[data-thread-key="${key}"]`)
      return Boolean(el && !el.classList.contains('vote-card') && !el.querySelector('.vote-btn'))
    },
    VOTE_THREAD,
    { timeout: 8000 }
  )
  check(`${tag}: a new team with no entry closes the open stack live`, true)

  db.teams = db.teams.filter((t) => t.id !== NEW_TEAM)
  deliverActivity('teams', 'DELETE', { id: NEW_TEAM })
  await page.waitForFunction(
    (key) => {
      const el = document.querySelector(`.thread[data-thread-key="${key}"]`)
      return Boolean(el && el.classList.contains('vote-card') && el.querySelector('.vote-btn'))
    },
    VOTE_THREAD,
    { timeout: 8000 }
  )
  check(`${tag}: deleting that team reopens it live`, true)
}

async function likeChecks(page, tag) {
  const target = page.locator(`li.row[data-submission-id="${SUB_OTHER}"] .like-btn`)
  const before = (await target.textContent()).trim()
  const countBefore = Number(/·\s*(\d+)/.exec(before)?.[1] ?? -1)
  check(`${tag}: like count renders (${before})`, countBefore >= 0)
  check(
    `${tag}: like aria-pressed starts false`,
    (await target.getAttribute('aria-pressed')) === 'false'
  )
  await target.click()
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`li.row[data-submission-id="${id}"] .like-btn`)
        ?.getAttribute('aria-pressed') === 'true',
    SUB_OTHER,
    { timeout: 5000 }
  )
  const after = (await target.textContent()).trim()
  check(
    `${tag}: like toggles on and bumps count`,
    after.includes('Liked') && Number(/·\s*(\d+)/.exec(after)?.[1]) === countBefore + 1
  )
  // M1: focus survives the disabled-while-busy state.
  check(
    `${tag}: focus returns to the like button`,
    await page.evaluate(
      (id) =>
        document.activeElement ===
        document.querySelector(`li.row[data-submission-id="${id}"] .like-btn`),
      SUB_OTHER
    )
  )
  // M2: "Liked · N" is contained in the accessible name.
  const likedLabel = await target.getAttribute('aria-label')
  check(
    `${tag}: liked accessible name contains visible label and count`,
    (likedLabel ?? '').includes(`Liked · ${countBefore + 1}`) &&
      (likedLabel ?? '').includes('unlike')
  )
  await target.click()
  await page.waitForFunction(
    (id) => {
      const el = document.querySelector(`li.row[data-submission-id="${id}"] .like-btn`)
      return el?.getAttribute('aria-pressed') === 'false' && /·\s*\d/.test(el.textContent ?? '')
    },
    SUB_OTHER,
    { timeout: 5000 }
  )
  const after2 = (await target.textContent()).trim()
  check(
    `${tag}: second toggle unlikes and restores count`,
    after2.includes('Like') &&
      !after2.includes('Liked') &&
      Number(/·\s*(\d+)/.exec(after2)?.[1]) === countBefore
  )
}

async function like429Checks(page, tag) {
  const target = page.locator(`li.row[data-submission-id="${SUB_OTHER}"] .like-btn`)
  like429 = true
  await target.click()
  await page.waitForFunction(
    (id) => {
      const row = document.querySelector(`li.row[data-submission-id="${id}"]`)
      return row?.querySelector('[role="status"]')?.textContent?.includes('try again') ?? false
    },
    SUB_OTHER,
    { timeout: 5000 }
  )
  like429 = false
  check(`${tag}: 429 like reverts optimistic state + retry hint`, true)
  check(
    `${tag}: 429 like keeps aria-pressed false after revert`,
    (await target.getAttribute('aria-pressed')) === 'false'
  )
}

async function commentChecks(page, tag) {
  // The rival plain-task row carries both seeded comments (and is the most
  // recently active thread, so it renders first).
  const targetRow = page.locator(`li.row[data-submission-id="${SUB_OTHER}"]`)
  await targetRow.getByText('Comments · 2').waitFor({ timeout: 5000 })
  const toggle = targetRow.locator('button[aria-controls^="thread-"]')
  await toggle.scrollIntoViewIfNeeded()
  await toggle.click()
  await page.waitForFunction(
    () => document.activeElement?.classList.contains('thread-panel'),
    null,
    { timeout: 5000 }
  )
  check(`${tag}: expand moves focus into the thread`, true)
  check(`${tag}: aria-expanded true`, (await toggle.getAttribute('aria-expanded')) === 'true')
  // M3: the thread's live region exists before any error, not only on failure.
  check(
    `${tag}: thread live region is persistent`,
    (await targetRow.locator('.thread-panel .thread-status[role="status"]').count()) === 1
  )
  await targetRow.locator('.comment-body').first().waitFor({ timeout: 5000 })
  const bodies = await targetRow.locator('.comment-body').allTextContents()
  check(
    `${tag}: comments oldest-first (First! then Second!)`,
    bodies.map((b) => b.trim()).join('|') === 'First!|Second!'
  )
  const author = await targetRow.locator('.comment-author').first().textContent()
  check(`${tag}: author name from people`, (author ?? '').includes('Matt'))
  check(
    `${tag}: comment author shows their live team`,
    (await targetRow.locator('.comment-team').first().textContent())?.trim() === 'Snow Owls'
  )
  // Matt (another player) has no delete button; Ada's own comment does.
  check(
    `${tag}: author-only delete (no Delete on Matt's comments)`,
    (await targetRow.locator('.comment-del').count()) === 0
  )

  // Add a comment: native submit, IME-safe guard, count bump, aria-live clear.
  const composer = targetRow.locator('.composer-input')
  const post = targetRow.locator('.composer-post')
  await composer.fill('Great find!')
  check(`${tag}: label is visible`, await targetRow.locator('.composer-label').isVisible())
  check(
    `${tag}: count hint shows`,
    ((await targetRow.locator('.composer-meta').textContent()) ?? '').includes('/500')
  )
  // L5: the counter ignores surrounding whitespace (trimmed code points).
  await composer.fill('  Hi  ')
  check(
    `${tag}: counter counts trimmed text`,
    ((await targetRow.locator('.composer-meta > span').textContent()) ?? '').startsWith('2/500')
  )
  await composer.fill('Great find!')
  await post.click()
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.comment-body')].some((el) =>
        el.textContent?.includes('Great find!')
      ),
    null,
    { timeout: 5000 }
  )
  const afterAdd = await targetRow.locator('.comment-body').allTextContents()
  check(
    `${tag}: new comment appends last (oldest-first preserved)`,
    afterAdd.map((b) => b.trim()).join('|') === 'First!|Second!|Great find!'
  )
  check(
    `${tag}: optimistic comment shows the viewer's team`,
    (await targetRow.locator('.comment-team').last().textContent())?.trim() === 'Red Team'
  )
  check(`${tag}: comment count bumps`, ((await toggle.textContent()) ?? '').includes('3'))
  check(
    `${tag}: Ada can delete her own comment`,
    (await targetRow.locator('.comment-del').count()) === 1
  )
  // L8: the delete control names the comment, not just "Delete my comment".
  check(
    `${tag}: delete label includes the comment context`,
    ((await targetRow.locator('.comment-del').getAttribute('aria-label')) ?? '').includes(
      'Delete your comment from'
    )
  )
  page.on('dialog', (d) => {
    void d.accept()
  })
  await targetRow.locator('.comment-del').click()
  await page.waitForFunction(
    () =>
      ![...document.querySelectorAll('.comment-body')].some((el) =>
        el.textContent?.includes('Great find!')
      ),
    null,
    { timeout: 5000 }
  )
  check(`${tag}: confirm-accepted delete removes the comment`, true)
  check(`${tag}: count back after delete`, ((await toggle.textContent()) ?? '').includes('2'))

  // Empty-thread empty state on a fresh row (the first candidate's row).
  const voteRow = page.locator(`li.row[data-submission-id="${SUB_VOTEABLE}"]`)
  const voteToggle = voteRow.locator('button[aria-controls^="thread-"]')
  await voteToggle.scrollIntoViewIfNeeded()
  await voteToggle.click()
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.thread-panel p')].some((el) =>
        el.textContent?.includes('No comments yet')
      ),
    null,
    { timeout: 5000 }
  )
  check(`${tag}: empty state speaks`, true)

  // Composer validation: whitespace-only → 1–500 error in the live region.
  await voteRow.locator('.composer-input').fill('   ')
  await voteRow.locator('.composer-post').click()
  await voteRow
    .locator('.thread-panel [role="status"]', { hasText: '1–500' })
    .waitFor({ timeout: 5000 })
  check(`${tag}: whitespace comment rejected with live error`, true)
}

async function comment429Checks(page, tag) {
  const voteRow = page.locator(`li.row[data-submission-id="${SUB_VOTEABLE}"]`)
  comment429 = true
  await voteRow.locator('.composer-input').fill('Too many!')
  await voteRow.locator('.composer-post').click()
  await voteRow
    .locator('.thread-panel .row-msg', { hasText: 'try again' })
    .waitFor({ timeout: 5000 })
  comment429 = false
  check(`${tag}: 429 comment posts stay in the composer + retry hint`, true)
}

async function commentLikeChecks(page, tag) {
  // The thread commentChecks opened (the rival plain-task row) is still
  // expanded and carries Matt's two comments; "First!" starts with Pat's
  // seeded like.
  const panel = page.locator(`li.row[data-submission-id="${SUB_OTHER}"] .thread-panel`)
  const firstLike = panel.locator('.comment').first().locator('.comment-like-btn')
  const before = (await firstLike.textContent()).trim()
  check(`${tag}: comment like count renders (${before})`, /·\s*1/.test(before))
  check(
    `${tag}: comment like aria-pressed starts false`,
    (await firstLike.getAttribute('aria-pressed')) === 'false'
  )
  await firstLike.click()
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(
          `li.row[data-submission-id="${id}"] .thread-panel .comment .comment-like-btn`
        )
        ?.getAttribute('aria-pressed') === 'true',
    SUB_OTHER,
    { timeout: 5000 }
  )
  const after = (await firstLike.textContent()).trim()
  check(
    `${tag}: comment like toggles on and bumps count`,
    after.includes('Liked') && Number(/·\s*(\d+)/.exec(after)?.[1]) === 2
  )
  // M1: focus survives the disabled-while-busy state.
  check(
    `${tag}: focus returns to the comment like button`,
    await page.evaluate(
      () => document.activeElement?.classList.contains('comment-like-btn') === true
    )
  )

  // Persistence: a reload rebuilds the like state from the server rows.
  await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  await page.locator('button.nav-item', { hasText: 'Feed' }).click()
  await page.locator('[data-thread-key]').first().waitFor()
  const reopenRow = page.locator(`li.row[data-submission-id="${SUB_OTHER}"]`)
  await reopenRow.locator('button[aria-controls^="thread-"]').click()
  const reloadedLike = reopenRow.locator('.comment').first().locator('.comment-like-btn')
  await reloadedLike.waitFor({ timeout: 5000 })
  const persisted = (await reloadedLike.textContent()).trim()
  check(
    `${tag}: like persists across reload`,
    (await reloadedLike.getAttribute('aria-pressed')) === 'true' &&
      persisted.includes('Liked') &&
      Number(/·\s*(\d+)/.exec(persisted)?.[1]) === 2
  )

  // Unlike restores the seeded count (the server answer, not the optimistic 0).
  await reloadedLike.click()
  await page.waitForFunction(
    (id) => {
      const el = document.querySelector(
        `li.row[data-submission-id="${id}"] .thread-panel .comment .comment-like-btn`
      )
      return el?.getAttribute('aria-pressed') === 'false' && /·\s*1/.test(el.textContent ?? '')
    },
    SUB_OTHER,
    { timeout: 5000 }
  )
  check(`${tag}: unlike restores the seeded count`, true)

  // Realtime: a remote like bumps another comment's count live.
  deliverActivity('submission_comment_reactions', 'INSERT', {
    id: 'cr-rt-1',
    comment_id: 'c-other-2',
    person_id: PAT,
    created_at: new Date().toISOString(),
  })
  await page.waitForFunction(
    (id) =>
      [
        ...document.querySelectorAll(
          `li.row[data-submission-id="${id}"] .thread-panel .comment .comment-like-btn`
        ),
      ].some((el) => /·\s*1/.test(el.textContent ?? '')),
    SUB_OTHER,
    { timeout: 5000 }
  )
  check(`${tag}: a remote like updates the count live`, true)
}

// C1: bonus closes and reopens arrive on the feed channel and must flip the
// card without a page reload — and only that card.
async function bonusChecks(page, tag) {
  const card = page.locator(`.thread[data-thread-key="${VOTE_THREAD}"]`)
  const single = page.locator(`.thread[data-thread-key="${SINGLE_THREAD}"]`)
  const gold = rgbOf(await goldToken(page))
  check(`${tag}: open vote bonus offers a ballot`, (await card.locator('.vote-btn').count()) === 1)
  check(
    `${tag}: single-candidate card is gold too`,
    (await single.evaluate((el) => getComputedStyle(el).borderTopColor)) === gold
  )

  // Host closes the vote with no winner: active=false and NO award row, so
  // only a bonuses subscription can report it.
  const open = db.bonuses.find((b) => b.id === 'b-open')
  open.active = false
  deliverActivity('bonuses', 'UPDATE', open)
  await page.waitForFunction(
    (key) => {
      const el = document.querySelector(`.thread[data-thread-key="${key}"]`)
      return Boolean(el && !el.classList.contains('vote-card') && !el.querySelector('.vote-btn'))
    },
    VOTE_THREAD,
    { timeout: 5000 }
  )
  check(`${tag}: a closed vote drops the gold border and the ballot`, true)
  check(
    `${tag}: the closed card keeps its rows and media`,
    (await card.locator('li.row').count()) === 3 &&
      (await card.locator('.carousel-track .photo').count()) === 3
  )
  check(
    `${tag}: other vote cards are untouched`,
    (await single.locator('.vote-overlay .vote-btn').count()) === 1
  )

  // Reopen: the same card becomes votable again, still showing the ballot.
  open.active = true
  deliverActivity('bonuses', 'UPDATE', open)
  await page.waitForFunction(
    (key) => {
      const el = document.querySelector(`.thread[data-thread-key="${key}"]`)
      return Boolean(el && el.classList.contains('vote-card') && el.querySelector('.vote-btn'))
    },
    VOTE_THREAD,
    { timeout: 5000 }
  )
  check(`${tag}: reopened vote restores the gold card and ballot`, true)
  check(
    `${tag}: the reopened card still shows the recorded vote`,
    (await card.locator('.vote-btn').getAttribute('aria-pressed')) === 'true'
  )
}

// C2: re-opening a thread always re-reads, and an older response can never
// overwrite a newer one.
async function threadRaceChecks(page, tag) {
  const row = page.locator(`li.row[data-submission-id="${SUB_OTHER}"]`)
  const toggle = row.locator('button[aria-controls^="thread-"]')
  await toggle.scrollIntoViewIfNeeded()
  if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click()
  check(
    `${tag}: thread closed before the race`,
    (await toggle.getAttribute('aria-expanded')) === 'false'
  )

  // A comment posted while the thread is closed must show on reopen.
  const closedComment = {
    id: 'c-closed',
    submission_id: SUB_OTHER,
    person_id: MATT,
    body: 'While closed',
    created_at: new Date().toISOString(),
  }
  db.comments.push(closedComment)
  deliverActivity('submission_comments', 'INSERT', closedComment)
  await toggle.click()
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.comment-body')].some((el) =>
        el.textContent?.includes('While closed')
      ),
    null,
    { timeout: 5000 }
  )
  check(`${tag}: comment added while closed appears on reopen`, true)

  // Slow responses: open (load A) then inject a comment + realtime (load B).
  // A captured membership before the insert, so it must lose to B.
  commentDelayMs = 350
  await toggle.click()
  const raced = {
    id: 'c-race',
    submission_id: SUB_OTHER,
    person_id: MATT,
    body: 'Raced in',
    created_at: new Date().toISOString(),
  }
  await toggle.click()
  await page.waitForTimeout(60)
  db.comments.push(raced)
  deliverActivity('submission_comments', 'INSERT', raced)
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.comment-body')].some((el) =>
        el.textContent?.includes('Raced in')
      ),
    null,
    { timeout: 8000 }
  )
  commentDelayMs = 0
  check(`${tag}: in-flight refresh keeps a comment that arrived mid-load`, true)
}

async function realtimeChecks(page, tag) {
  const row = page.locator(`li.row[data-submission-id="${SUB_OTHER}"]`)
  const target = row.locator('.like-btn')
  check(`${tag}: deliver hook ready`, typeof deliverActivity === 'function')
  const before = Number(/·\s*(\d+)/.exec((await target.textContent()) ?? '')?.[1] ?? 0)
  // A teammate's like arrives over realtime; the count must update live.
  db.reactions.push({
    id: 'r-live',
    submission_id: SUB_OTHER,
    person_id: MATT,
    created_at: new Date().toISOString(),
  })
  deliverActivity('submission_reactions', 'INSERT', {
    id: 'r-live',
    submission_id: SUB_OTHER,
    person_id: MATT,
    created_at: new Date().toISOString(),
  })
  await page.waitForFunction(
    ({ id, n }) => {
      const el = document.querySelector(`li.row[data-submission-id="${id}"] .like-btn`)
      return Number(/·\s*(\d+)/.exec(el?.textContent ?? '')?.[1] ?? -1) === n
    },
    { id: SUB_OTHER, n: before + 1 },
    { timeout: 5000 }
  )
  check(`${tag}: realtime reaction updates the live count`, true)
  // And a realtime comment appears in the open thread without a reload.
  const commentRow = {
    id: 'c-live',
    submission_id: SUB_OTHER,
    person_id: MATT,
    body: 'Live hi!',
    created_at: new Date().toISOString(),
  }
  db.comments.push(commentRow)
  deliverActivity('submission_comments', 'INSERT', commentRow)
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.comment-body')].some((el) =>
        el.textContent?.includes('Live hi!')
      ),
    null,
    { timeout: 5000 }
  )
  check(`${tag}: realtime comment arrives in the open thread`, true)
  // DELETE carries no new row; the refetch still drops the comment.
  db.comments = db.comments.filter((c) => c.id !== 'c-live')
  deliverActivity('submission_comments', 'DELETE', { id: 'c-live' })
  await page.waitForFunction(
    () =>
      ![...document.querySelectorAll('.comment-body')].some((el) =>
        el.textContent?.includes('Live hi!')
      ),
    null,
    { timeout: 5000 }
  )
  check(`${tag}: realtime delete removes the comment`, true)
}

// P-1580: duplicate proof pools into ONE horizontal scroll-snap strip per
// (team, task) card, oldest→newest, with each slide mapping back to its
// submission (poster, row controls, engagement, fullscreen viewer). A
// rejection closes its epoch, so its replacement is a standalone card.
async function poolingChecks(page, tag) {
  const dup = page.locator(`.thread[data-thread-key="${DUP_THREAD}"]`)
  await dup.scrollIntoViewIfNeeded()
  const track = dup.locator('.carousel-track')
  const snap = await track.evaluate((el) => getComputedStyle(el).scrollSnapType)
  check(
    `${tag}: duplicate proof uses one horizontal snap track (${snap})`,
    snap.startsWith('x') && snap.includes('mandatory')
  )
  const slides = await dup.locator('.slide').evaluateAll((els) =>
    els.map((el) => ({
      sub: el.getAttribute('data-proof-submission'),
      video: Boolean(el.querySelector('video[controls]')),
      photo: Boolean(el.querySelector('.photo-btn img')),
      label: el.getAttribute('aria-label') ?? '',
    }))
  )
  check(
    `${tag}: duplicate submissions pool into one card`,
    (await page.locator(`.thread[data-thread-key="${DUP_THREAD}"]`).count()) === 1
  )
  check(
    `${tag}: pooled strip is oldest→newest (${slides.map((s) => s.sub).join(',')})`,
    slides.map((s) => s.sub).join(',') === `${SUB_DUP1},${SUB_DUP2},${SUB_DUP2}`
  )
  check(
    `${tag}: photos and an inline video share the strip`,
    slides.filter((s) => s.video).length === 1 && slides.filter((s) => s.photo).length === 2
  )
  check(
    `${tag}: every slide keeps its poster attribution`,
    slides[0].label.includes('Matt') &&
      slides[1].label.includes('Pat') &&
      slides[2].label.includes('Pat')
  )
  check(`${tag}: a dot per pooled slide`, (await dup.locator('.car-dot').count()) === slides.length)
  check(
    `${tag}: each duplicate keeps its own row`,
    (await dup.locator('li.row[data-submission-id]').count()) === 2
  )
  const olderComments = await dup
    .locator(`li.row[data-submission-id="${SUB_DUP1}"] button[aria-controls^="thread-"]`)
    .textContent()
  check(
    `${tag}: the older duplicate keeps its comment count`,
    olderComments?.includes('Comments · 1')
  )
  const newerLike = await dup
    .locator(`li.row[data-submission-id="${SUB_DUP2}"] .like-btn`)
    .textContent()
  check(`${tag}: the newer duplicate keeps its like count`, newerLike?.includes('♥ Like · 1'))

  // The fullscreen viewer opens from any pooled tile with its author.
  await dup.locator('.slide .photo-btn').first().click()
  await page.locator('dialog.viewer[open]').waitFor()
  check(
    `${tag}: the viewer names the pooled tile's author`,
    ((await page.locator('.viewer-img').getAttribute('alt')) ?? '').includes('Matt')
  )
  await page.locator('.viewer-close').click()
  await page.locator('dialog.viewer[open]').waitFor({ state: 'detached' })

  // A rejection closes its epoch: the replacement is its own card, the
  // rejected card keeps its tagged proof, and neither pools the other.
  const rejected = page.locator(`.thread[data-thread-key="${REJECT_THREAD}"]`)
  const replacement = page.locator(`.thread[data-thread-key="${REJECT_NEW_THREAD}"]`)
  await rejected.scrollIntoViewIfNeeded()
  check(
    `${tag}: rejection and replacement are separate cards`,
    (await rejected.count()) === 1 && (await replacement.count()) === 1
  )
  check(
    `${tag}: the rejected card tags its proof`,
    (await rejected.locator('.media-tag').first().textContent())?.trim() === 'Rejected' &&
      (await replacement.locator('.media-tag').count()) === 0
  )
  check(
    `${tag}: the rejected card holds only the rejected submission`,
    (await rejected.locator('li.row[data-submission-id]').getAttribute('data-submission-id')) ===
      SUB_REJ &&
      (await replacement
        .locator('li.row[data-submission-id]')
        .getAttribute('data-submission-id')) === SUB_REJ_NEW
  )
  check(
    `${tag}: the rejected strip does not contain the replacement`,
    (await rejected.locator('.slide').getAttribute('data-proof-submission')) === SUB_REJ &&
      (await replacement.locator('.slide').getAttribute('data-proof-submission')) === SUB_REJ_NEW
  )

  // 7+ slides at 320px/200% text: dots wrap inside the card instead of
  // clipping or widening it.
  const many = page.locator(`.thread[data-thread-key="${MANY_THREAD}"]`)
  await many.scrollIntoViewIfNeeded()
  check(
    `${tag}: a seven-slide card renders seven dots`,
    (await many.locator('.car-dot').count()) === 7
  )
  const dotBox = await many.evaluate((el) => {
    const card = el.getBoundingClientRect()
    const dots = el.querySelector('.car-dots')
    const boxes = [...el.querySelectorAll('.car-dot')].map((d) => d.getBoundingClientRect())
    return {
      cardLeft: card.left,
      cardRight: card.right,
      dotsOverflow: dots.scrollWidth - dots.clientWidth,
      left: Math.min(...boxes.map((b) => b.left)),
      right: Math.max(...boxes.map((b) => b.right)),
      rows: new Set(boxes.map((b) => Math.round(b.top))).size,
      narrow: window.innerWidth <= 320,
    }
  })
  check(`${tag}: the dots never clip (${dotBox.dotsOverflow}px)`, dotBox.dotsOverflow <= 1)
  check(
    `${tag}: every dot stays inside the card (${dotBox.left}..${dotBox.right} in ${dotBox.cardLeft}..${dotBox.cardRight})`,
    dotBox.left >= dotBox.cardLeft - 1 && dotBox.right <= dotBox.cardRight + 1
  )
  check(`${tag}: 7 dots wrap at 320px (${dotBox.rows} rows)`, !dotBox.narrow || dotBox.rows > 1)

  // 320px at 200% text: the strip scrolls inside the card, never the page.
  const box = await dup.evaluate((el) => ({
    cardOverflow: el.scrollWidth - el.clientWidth,
    trackOverflow:
      (el.querySelector('.carousel-track')?.scrollWidth ?? 0) -
      (el.querySelector('.carousel-track')?.clientWidth ?? 0),
  }))
  const pageBox = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }))
  check(
    `${tag}: the card never overflows horizontally (${box.cardOverflow}px)`,
    box.cardOverflow <= 1
  )
  check(`${tag}: the strip itself scrolls (${box.trackOverflow}px)`, box.trackOverflow > 0)
  check(
    `${tag}: the page never overflows horizontally (${pageBox.scroll} > ${pageBox.inner})`,
    pageBox.scroll <= pageBox.inner
  )
}

// P-1580: a realtime duplicate INSERT adds proof to the open epoch, lifts the
// card to the top and re-arms NEW after acknowledgement; UPDATE and reload do
// neither (NEW is a live INSERT cue, persisted proof only reorders).
async function poolingRealtimeChecks(page, tag) {
  const dup = page.locator(`.thread[data-thread-key="${DUP_THREAD}"]`)
  const origin = await page.evaluate(() => performance.timeOrigin)
  const insertDup = (id, mediaId, createdAt) => {
    const row = {
      id,
      team_id: SNOW,
      task_id: TASK_DUP,
      person_id: PAT,
      person_name: 'Pat',
      status: 'approved',
      revision: 1,
      lat: null,
      lng: null,
      created_at: createdAt,
    }
    const media = {
      id: mediaId,
      submission_id: id,
      type: 'image',
      storage_path: `${mediaId}.webp`,
      created_at: createdAt,
    }
    db.submissions.push(row)
    db.media.push(media)
    deliverActivity('submissions', 'INSERT', row)
    deliverActivity('media', 'INSERT', media)
  }
  const topKey = () =>
    page.evaluate(() => document.querySelector('.thread')?.getAttribute('data-thread-key') ?? null)
  const waitNew = (key, present) =>
    page.waitForFunction(
      ({ key, want }) => {
        const marker = document.querySelector(`.thread[data-thread-key="${key}"] .new-marker`)
        return Boolean(marker) === want
      },
      { key, want: present },
      { timeout: 5000 }
    )
  const offScreen = (key) =>
    page.evaluate((k) => {
      const r = document.querySelector(`.thread[data-thread-key="${k}"]`)?.getBoundingClientRect()
      return Boolean(r && (r.bottom <= 0 || r.top >= window.innerHeight))
    }, key)
  const scrollAway = async () => {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await page.waitForTimeout(250)
  }

  // Deliberately older than every fixture row: the bump, not the timestamp,
  // must lift the card to the top.
  insertDup(SUB_DUP3, 'm-dup-4', '2026-12-23T11:10:00Z')
  await page.waitForFunction(
    (key) => document.querySelector('.thread')?.getAttribute('data-thread-key') === key,
    DUP_THREAD,
    { timeout: 5000 }
  )
  await waitNew(DUP_THREAD, true)
  check(`${tag}: a realtime duplicate bumps its card to the top with NEW`, true)
  check(
    `${tag}: the duplicate added a slide to the open epoch`,
    (await dup.locator('.slide').count()) === 4
  )

  // Seeing the card clears NEW. Keep this separate from the re-arm case.
  await dup.scrollIntoViewIfNeeded()
  await waitNew(DUP_THREAD, false)
  check(`${tag}: NEW clears once the card is on screen`, true)

  // Off screen, a second INSERT must arm NEW and lift the card: the marker
  // cannot self-clear there, so a missing re-arm fails the check.
  await scrollAway()
  check(`${tag}: the bumped card is off screen before the next insert`, await offScreen(DUP_THREAD))
  insertDup(SUB_DUP4, 'm-dup-5', '2026-12-23T11:09:00Z')
  await page.waitForFunction(
    (key) => document.querySelector('.thread')?.getAttribute('data-thread-key') === key,
    DUP_THREAD,
    { timeout: 5000 }
  )
  await waitNew(DUP_THREAD, true)
  check(
    `${tag}: an off-screen INSERT re-arms NEW and puts the card on top`,
    (await topKey()) === DUP_THREAD && (await dup.locator('.slide').count()) === 5
  )

  // UPDATE never bumps or re-arms. Acknowledge, scroll the target off screen,
  // then update a different card: a regression would move it to the top and
  // leave NEW armed (visible off screen), so both checks are falsifiable.
  await dup.scrollIntoViewIfNeeded()
  await waitNew(DUP_THREAD, false)
  await scrollAway()
  check(`${tag}: the UPDATE target card is off screen`, await offScreen(PLAIN_THREAD))
  check(`${tag}: the bumped card is still first before the UPDATE`, (await topKey()) === DUP_THREAD)
  const updated = {
    ...db.submissions.find((row) => row.id === SUB_OTHER),
    status: 'flagged',
    revision: 2,
  }
  Object.assign(
    db.submissions.find((row) => row.id === SUB_OTHER),
    updated
  )
  deliverActivity('submissions', 'UPDATE', updated)
  await page.waitForTimeout(500)
  check(`${tag}: an UPDATE does not bump another card to the top`, (await topKey()) === DUP_THREAD)
  check(
    `${tag}: an off-screen UPDATE does not arm NEW`,
    (await page.locator(`.thread[data-thread-key="${PLAIN_THREAD}"] .new-marker`).count()) === 0
  )
  check(
    `${tag}: a realtime bump needs no reload`,
    (await page.evaluate(() => performance.timeOrigin)) === origin
  )

  // Reload: persisted proof reconstructs the strip and the activity order;
  // the bump and NEW are live-only.
  const beforeOrder = await page.$$eval('.thread', (els) =>
    els.map((el) => el.getAttribute('data-thread-key'))
  )
  check(`${tag}: the bump put the duplicate first before reload`, beforeOrder[0] === DUP_THREAD)
  await page.reload({ waitUntil: 'domcontentloaded' })
  const skip = page.getByRole('button', { name: 'Skip tutorial', exact: true })
  if (await skip.count()) await skip.click()
  await page.locator('button.nav-item', { hasText: 'Feed' }).click()
  await page.locator('[data-thread-key]').first().waitFor()
  const afterOrder = await page.$$eval('.thread', (els) =>
    els.map((el) => el.getAttribute('data-thread-key'))
  )
  check(
    `${tag}: reload keeps every card (${afterOrder.length} of ${beforeOrder.length})`,
    afterOrder.length === beforeOrder.length &&
      [...afterOrder].sort().join('|') === [...beforeOrder].sort().join('|')
  )
  check(
    `${tag}: reload keeps the pooled proof`,
    (await page.locator(`.thread[data-thread-key="${DUP_THREAD}"] .slide`).count()) === 5
  )
  check(`${tag}: reload re-arms no NEW marker`, (await page.locator('.new-marker').count()) === 0)
  check(
    `${tag}: reload orders by persisted activity, not the bump (${afterOrder[0]})`,
    afterOrder[0] === BARE_THREAD
  )

  // A realtime duplicate INSERT landing while a resync snapshot is in flight:
  // the snapshot already contains the row/media, so replay must still bump and
  // arm NEW without rendering the proof twice.
  await page.locator('.conn-on').waitFor({ timeout: 5000 })
  await scrollAway()
  const resyncSub = {
    id: SUB_DUP5,
    team_id: SNOW,
    task_id: TASK_DUP,
    person_id: PAT,
    person_name: 'Pat',
    status: 'approved',
    revision: 1,
    lat: null,
    lng: null,
    created_at: '2026-12-23T11:08:00Z',
  }
  const resyncMedia = {
    id: 'm-dup-6',
    submission_id: SUB_DUP5,
    type: 'image',
    storage_path: 'dup-6.webp',
    created_at: '2026-12-23T11:08:10Z',
  }
  db.submissions.push(resyncSub)
  db.media.push(resyncMedia)
  const hold = holdFeedReads()
  try {
    deliverActivity(
      'teams',
      'UPDATE',
      db.teams.find((t) => t.id === SNOW)
    )
    await hold.wait('submissions')
    await hold.wait('media')
    deliverActivity('submissions', 'INSERT', resyncSub)
    deliverActivity('media', 'INSERT', resyncMedia)
  } finally {
    hold.release()
  }
  await page.waitForFunction(
    (key) => document.querySelector('.thread')?.getAttribute('data-thread-key') === key,
    DUP_THREAD,
    { timeout: 5000 }
  )
  await waitNew(DUP_THREAD, true)
  check(`${tag}: a duplicate INSERT during resync still bumps with NEW`, true)
  check(
    `${tag}: the replayed duplicate renders once`,
    (await dup.locator('.slide').count()) === 6 &&
      (await dup.locator(`.slide[data-proof-submission="${SUB_DUP5}"]`).count()) === 1
  )

  // A rejection timestamp survives a snapshot resync, so the closed card's
  // displayed time stays frozen at rejection instead of falling back to
  // created_at.
  const plain = page.locator(`.thread[data-thread-key="${PLAIN_THREAD}"]`)
  const rejectedRow = {
    ...db.submissions.find((row) => row.id === SUB_OTHER),
    status: 'rejected',
    revision: 3,
    created_at: '2026-12-14T12:00:00Z',
  }
  Object.assign(
    db.submissions.find((row) => row.id === SUB_OTHER),
    rejectedRow
  )
  deliverActivity('submissions', 'UPDATE', rejectedRow)
  await page.waitForFunction(
    (key) =>
      document
        .querySelector(`.thread[data-thread-key="${key}"] .thread-time`)
        ?.textContent?.trim() === 'just now',
    PLAIN_THREAD,
    { timeout: 5000 }
  )
  const frozenTime = (await plain.locator('.thread-time').textContent())?.trim()
  const snow = db.teams.find((t) => t.id === SNOW)
  snow.name = 'Snow Owls Resynced'
  deliverActivity('teams', 'UPDATE', snow)
  await page.waitForFunction(
    (key) =>
      document
        .querySelector(`.thread[data-thread-key="${key}"] .team-name`)
        ?.textContent?.trim() === 'Snow Owls Resynced',
    PLAIN_THREAD,
    { timeout: 5000 }
  )
  check(
    `${tag}: resync keeps the rejection time frozen (${frozenTime})`,
    (await plain.locator('.thread-time').textContent())?.trim() === frozenTime
  )
}

// 390px dark design shots: a normal card, the vote card with its overlay
// ballot, and the same carousel after moving to slide 2. Run before any vote
// is cast so the ballot reads "Vote"; card element shots, so the media must be
// decoded and the card in view.
async function screenshotShots(page, dir) {
  const shoot = async (card, name) => {
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    // Lazy images only start loading once in view; settle rather than hang.
    await page
      .waitForFunction(
        () => [...document.querySelectorAll('.carousel-track img')].every((img) => img.complete),
        null,
        { timeout: 4000 }
      )
      .catch(() => {})
    await page.waitForTimeout(250)
    await card.screenshot({ path: join(dir, `${name}-390-dark.png`) })
  }
  // Title header (scrolls) + sticky standings pill: the pill at the top, and
  // scrolled with a thread under it.
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(150)
  await page.screenshot({ path: join(dir, 'feed-sticky-top-390-dark.png') })
  const pill = page.locator('.standings-pill')
  await pill.screenshot({ path: join(dir, 'feed-strip-collapsed-390-dark.png') })
  await page.locator('.standings-pill .accordion .leader').click()
  await page
    .locator('.standings-pill .accordion .accordion-preview .ranked')
    .waitFor({ timeout: 5000 })
  await page.waitForTimeout(150)
  await pill.screenshot({ path: join(dir, 'feed-strip-expanded-390-dark.png') })
  await page.locator('.standings-pill .accordion .leader').click()
  await page.evaluate(() => window.scrollTo(0, 340))
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(dir, 'feed-sticky-scrolled-390-dark.png') })
  await page.evaluate(() => window.scrollTo(0, 0))
  await shoot(page.locator(`.thread[data-thread-key="${PLAIN_THREAD}"]`), 'feed-normal-card')
  const vote = page.locator(`.thread[data-thread-key="${VOTE_THREAD}"]`)
  await shoot(vote, 'feed-vote-card')
  const track = vote.locator('.carousel-track')
  await track.focus()
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(
    (key) =>
      document.querySelector(`.thread[data-thread-key="${key}"] .car-dot[aria-current="true"]`) ===
      document.querySelectorAll(`.thread[data-thread-key="${key}"] .car-dot`)[1],
    VOTE_THREAD,
    { timeout: 5000 }
  )
  await page.waitForTimeout(150)
  await vote.screenshot({ path: join(dir, 'feed-carousel-slide-2-390-dark.png') })
  // Back to the first slide so the checks below start from slide 1.
  await track.evaluate((el) => el.scrollTo({ left: 0, behavior: 'auto' }))
  await page.waitForFunction(
    (key) =>
      document.querySelector(`.thread[data-thread-key="${key}"] .car-dot[aria-current="true"]`) ===
      document.querySelectorAll(`.thread[data-thread-key="${key}"] .car-dot`)[0],
    VOTE_THREAD,
    { timeout: 5000 }
  )
}

async function bonusEventChecks(page, tag) {
  const own = page.locator('.bonus-card[data-bonus-id="a-own-team"]')
  await own.waitFor()
  check(
    `${tag}: own bonus event is marked`,
    (await own.locator('.own-team-tag').textContent())?.trim() === 'Your team'
  )
  const rival = page.locator('.bonus-card[data-bonus-id="a-rival-team"]')
  check(
    `${tag}: rival bonus event carries no own marker`,
    (await rival.locator('.own-team-tag').count()) === 0
  )
}

// Cross-team vote candidates on TaskDetail name their team; the viewer's own
// candidate keeps the button's "Your team" and adds no team label.
async function taskDetailVoteChecks(page, tag) {
  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  const card = page.getByRole('button', { name: /^Vote Task\b/ })
  await card.waitFor()
  await card.click()
  await page.getByRole('heading', { name: 'Vote Task', level: 1 }).waitFor()
  const voteCard = page
    .locator('.card')
    .filter({ has: page.locator('.vote-title') })
    .first()
  await voteCard.locator('.vote-row').first().waitFor()
  const rival = voteCard.locator('.vote-row').filter({ hasText: 'Matt' }).first()
  check(
    `${tag}: rival vote row names its team`,
    (await rival.locator('.vote-team').textContent())?.trim() === 'Snow Owls'
  )
  const own = voteCard.locator('.vote-row').filter({ hasText: 'Ada' }).first()
  check(
    `${tag}: own vote row omits the team label`,
    (await own.locator('.vote-team').count()) === 0
  )
  await page.getByRole('button', { name: '← Back to tasks' }).click()
  await page.getByRole('button', { name: 'Feed', exact: true }).click()
  await page.locator('[data-thread-key]').first().waitFor()
}

async function runAll(browserType, browser) {
  const widths = screenshotDir
    ? [{ width: 390, rootFont: 16 }]
    : poolingOnly
      ? [
          { width: 320, rootFont: 32 },
          { width: 393, rootFont: 16 },
        ]
      : actionsOnly
        ? [
            { width: 320, rootFont: 32 },
            { width: 390, rootFont: 32 },
            { width: 320, rootFont: 16 },
            { width: 390, rootFont: 16 },
          ]
        : [
            { width: 320, rootFont: 32 },
            { width: 360, rootFont: 32 },
            { width: 393, rootFont: 16 },
          ]
  for (const { width, rootFont } of widths) {
    for (const colorScheme of screenshotDir
      ? ['dark']
      : poolingOnly
        ? ['light']
        : ['light', 'dark']) {
      const tag = `${browserType} ${width}px@${rootFont}px ${colorScheme}`
      console.log(`· ${tag}`)
      reset()
      const { context, page } = await openFeed(browserType, browser, width, rootFont, colorScheme)
      try {
        await layoutChecks(page, `${tag} layout`, rootFont)
        if (poolingOnly) {
          await poolingChecks(page, `${tag} pooling`)
          await poolingRealtimeChecks(page, `${tag} pooling`)
          console.log(`  ✓ ${tag}`)
          continue
        }
        if (!actionsOnly) await stickyChecks(page, `${tag} sticky`)
        await actionRowChecks(page, `${tag} actions`, rootFont === 16)
        if (actionsOnly) {
          await actionBehaviorChecks(page, `${tag} actions`)
          console.log(`  ✓ ${tag}`)
          continue
        }
        await badgeChecks(page, `${tag} badge`, rootFont <= 16 && width >= 390)
        await bonusEventChecks(page, `${tag} bonus-event`)
        await voteCardChecks(page, `${tag} vote-card`)
        if (screenshotDir) await screenshotShots(page, screenshotDir)
        await carouselChecks(page, `${tag} carousel`)
        await likeChecks(page, `${tag} like`)
        await like429Checks(page, `${tag} like-429`)
        await commentChecks(page, `${tag} comments`)
        await comment429Checks(page, `${tag} comment-429`)
        await commentLikeChecks(page, `${tag} comment-like`)
        await bonusChecks(page, `${tag} bonus`)
        await threadRaceChecks(page, `${tag} thread-race`)
        await realtimeChecks(page, `${tag} realtime`)
        await voteGateChecks(page, `${tag} vote-gate`)
        await actionBehaviorChecks(page, `${tag} actions`)
        await taskDetailVoteChecks(page, `${tag} task-vote`)
        await poolingChecks(page, `${tag} pooling`)
        await poolingRealtimeChecks(page, `${tag} pooling`)
        console.log(`  ✓ ${tag}`)
      } finally {
        await context.close()
      }
    }
  }
}

const engines = browserFilter
  ? [{ name: browserFilter, browser: browserFilter === 'firefox' ? firefox : chromium }]
  : [
      { name: 'chromium', browser: chromium },
      { name: 'firefox', browser: firefox },
    ]
for (const { name, browser } of engines) {
  console.log(`— ${name} —`)
  let channel = null
  try {
    if (browserFilter && process.env.FEED_BROWSER_EXECUTABLE) {
      channel = await browser.launch({ executablePath: process.env.FEED_BROWSER_EXECUTABLE })
    } else if (name === 'chromium') {
      channel = await browser
        .launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
        .catch(() => browser.launch())
    } else if (name === 'firefox') {
      channel = await browser.launch()
    } else {
      channel = await browser.launch({ channel: name })
    }
    console.log(`  browser version: ${channel.version()}`)
    await runAll(name, channel)
  } catch (e) {
    console.error(`✗ ${name}: ${e instanceof Error ? e.message : String(e)}`)
    process.exitCode = 1
  } finally {
    await channel?.close().catch(() => {})
  }
}
if (process.exitCode) console.error('feed-engagement browser suite: FAILED')
else console.log('feed-engagement browser suite: passed')
server.close()
