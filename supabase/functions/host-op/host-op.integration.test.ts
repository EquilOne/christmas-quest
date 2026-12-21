// Integration tests for supabase/functions/host-op/index.ts routing:
// uniform pre-auth 32KiB size limit for player actions (valid vs invalid host
// code must not change it), host-only list/triage gating, and the boundary
// between the size gate and submit validation.
//
// Run: deno test -A supabase/functions/host-op/host-op.integration.test.ts
//
// Boots a mock Supabase REST/RPC server in-process and spawns the real edge
// function (`deno run supabase/functions/host-op/index.ts`, default port 8000)
// against it.
import { isTeamMascot, TEAM_MASCOT_LABELS, TEAM_MASCOTS } from '../_shared/team-identity.ts'
import { unzipSync } from 'npm:fflate@0.8.2'

// Tiny assertion helpers (avoid node:assert so no @types/node is needed).
function ok(cond: unknown, msg?: string): asserts cond {
  if (!cond) throw new Error(msg ?? 'assertion failed')
}
function eq<T>(actual: T, expected: T, msg?: string): void {
  if (actual !== expected) {
    throw new Error(`${msg ?? 'eq failed'}: actual=${String(actual)} expected=${String(expected)}`)
  }
}
function deq(actual: unknown, expected: unknown, msg?: string): void {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`${msg ?? 'deepEqual failed'}: actual=${a} expected=${e}`)
}

const MOCK_PORT = 8917
const EDGE_PORT = 8000
const HOST_CODE = 'test-host-code-123'
const UUID = '11111111-1111-1111-1111-111111111111'
const REPORT_EXACT = 32 * 1024 // REPORT_BODY_LIMIT — boundary is inclusive
const REPORT_OVER = 32 * 1024 + 1

// RPC calls the edge made during identity tests (join_person, etc.).
const captured: { kind: string; body: unknown }[] = []
let resizeTeams:
  | {
      id: string
      name: string | null
      join_code: string
      color: string
      mascot_key?: string | null
    }[]
  | null = null

// When set, the mock's host_clock_reset RPC fails with this Postgres error
// body (used to pin the P17IX → 409 mapping).
let clockResetError: { message: string; code: string } | null = null

// Same pattern for the full-reset RPC (reset-game): P17IX → 409, P0002 → 404.
let storedResetError: { message: string; code: string } | null = null

// Same pattern for the P-1519 trivia/offer RPCs (P17TC → 409 mapping).
let triviaError: { message: string; code: string } | null = null

// Same pattern for the P-1521 draft RPCs.
let draftError: { message: string; code: string; details?: string } | null = null

// Same pattern for the P-1523 identity and free-agent RPCs.
let teamError: { message: string; code: string } | null = null

// When set, teams PATCH answers with these rows (update-team's existence check).
let teamPatchRows: unknown[] | null = null

// The onboarding phase the mock's get_onboarding_state reports (drives the
// team-mutation guard tests).
let onboardingPhase = 'idle'

// P-1573: the roster-capacity message the mock's team_count_error returns
// (NULL when the target seats the roster).
let teamCountCapacityError: string | null = null
// delete-team's last-team guard: the one existing team and the total count.
let teamDeleteTarget: { id: string; name: string | null; color: string } | null = null
let teamTotalCount: number | null = null

// Whether the mock reports a live game clock (locks team mutations).
let onboardingClockRunning = false
// P-1527 restart: the RPC error to surface (P17IX guard matrix) and ids.
let restartError: { message: string; code: string } | null = null
const RETURN_TASK_ID = '44444444-4444-4444-4444-444444444444'
const RETURN_SUB_ID = '55555555-5555-5555-5555-555555555555'
const OTHER_SUB_ID = '66666666-6666-6666-6666-666666666666'
let selectingBonus = false
let bonusWriteError: { code: string; message: string } | null = null
let shrinkArtifact: 'submissions' | 'bonus_awards' | null = null
let taskFlagRow: {
  id: string
  title: string
  description: string
  lat: number | null
  lng: number | null
  is_return: boolean
  first_team: boolean
} | null = null
let taskHasSubmissions = false

// P-1514 feed engagement state: one like per (submission, person), plus a
// switchable failure for comment deletion and a switchable rate-limit denial.
const reactions = new Set<string>()
// P-1545 comment likes: one like per (comment, person).
const commentLikes = new Set<string>()
// P-1551 emoji reactions: one emoji per (submission, person).
const emojiReactions = new Map<string, string>()
let commentDeleteError: { message: string; code: string } | null = null
// Switchable ballot failure (P-1529 P17VO/P17VB -> code passthrough).
let ballotError: { message: string; code: string } | null = null
let ballotGameEnded = false
let deniedLimitKey: string | null = null
let personArtifact: 'reactions' | 'comments' | null = null
// P-1550: frostbyte-test fixture state — the clock (null = not started) and
// the ticks already posted for this game.
let frostbyteClock: string | null = null
// P-1566: the same clock row's end marker; the media sweep refuses to run
// while game_start is set and ended_at is not.
let frostbyteEndedAt: string | null = null
let resultsFinalisedAt: string | null = null
let narratorTicks: number[] = []
// P-1586: when set, the game_state PATCH mock behaves like the locked table —
// `.is('game_start', null)` matches nothing, so the edge must answer 409.
let gameStateStarted = false
const COMMENT_ID = '44444444-4444-4444-4444-444444444444'
// Sentinel the mock answers with P0002 so edge → 404 mapping is exercised.
const UNKNOWN = '00000000-0000-0000-0000-000000000000'

// P-1566/P-1567: per-bucket storage objects for the media sweep. Paths are
// bucket-relative and the sweep drives the real storage-js client, so these
// routes see its exact list/move requests. Kept OUT of `captured` so the
// existing action assertions stay exact.
const storageObjects = new Map<
  string,
  Map<string, { size: number; mimetype: string; body?: string }>
>()
const storageMoves: { bucketId: string; sourceKey: string; destinationKey: string }[] = []
let storageFailMoves = new Set<string>()
// P-1611: objects that list fine but refuse to be read, so the zip's
// per-object failure path runs against a real storage response.
let storageFailReads = new Set<string>()
const ZIP_PHOTO_ID = '11111111-1111-4111-8111-111111111111'
const ZIP_COLLIDING_ID = '11111111-2222-4111-8111-111111111111'
const ZIP_VIDEO_ID = '22222222-2222-4222-8222-222222222222'
const zipLabelQueries: (string | null)[] = []
let zipLabelsUnavailable = false

function storageBucket(
  bucket: string
): Map<string, { size: number; mimetype: string; body?: string }> {
  let objects = storageObjects.get(bucket)
  if (!objects) {
    objects = new Map()
    storageObjects.set(bucket, objects)
  }
  return objects
}

function resetStorage(): void {
  storageObjects.clear()
  storageMoves.length = 0
  storageFailMoves = new Set()
  storageFailReads = new Set()
}

// Storage list semantics: names relative to the prefix, a folder entry for a
// shared parent (no id), an object entry with size/mimetype metadata.
function storageList(bucket: string, prefix: string) {
  const entries = new Map<string, { name: string; id: string | null; metadata: unknown }>()
  for (const [path, meta] of storageBucket(bucket)) {
    if (prefix && !path.startsWith(`${prefix}/`)) continue
    const rest = prefix ? path.slice(prefix.length + 1) : path
    const slash = rest.indexOf('/')
    if (slash === -1) entries.set(rest, { name: rest, id: `id-${rest}`, metadata: meta })
    else {
      const folder = rest.slice(0, slash)
      entries.set(folder, { name: folder, id: null, metadata: null })
    }
  }
  return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function json(v: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(v), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

const mock = Deno.serve({ port: MOCK_PORT, signal: AbortSignal.timeout(120_000) }, async (req) => {
  const url = new URL(req.url)
  const prefer = req.headers.get('prefer') ?? ''
  const record = (kind: string, body: unknown) => captured.push({ kind, body })
  if (url.pathname === '/rest/v1/push_subscriptions') {
    // A DELETE carries no body; everything else does.
    let pushBody: unknown = null
    if (req.method !== 'GET') {
      const text = await req.text()
      if (text) pushBody = JSON.parse(text)
    }
    record(`push_${req.method}`, pushBody ?? Object.fromEntries(url.searchParams))
    return new Response(null, { status: 204 })
  }
  if (url.pathname.startsWith('/storage/v1/object/list/')) {
    const bucket = url.pathname.slice('/storage/v1/object/list/'.length)
    const payload = req.body ? await req.json() : {}
    const prefix = typeof payload.prefix === 'string' ? payload.prefix : ''
    const limit = typeof payload.limit === 'number' ? payload.limit : 100
    const offset = typeof payload.offset === 'number' ? payload.offset : 0
    return json(storageList(bucket, prefix).slice(offset, offset + limit))
  }
  if (url.pathname === '/storage/v1/object/move') {
    const payload = req.body ? await req.json() : {}
    const objects = storageBucket(payload.bucketId)
    const object = objects.get(payload.sourceKey)
    if (storageFailMoves.has(payload.sourceKey) || !object) {
      return json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, 404)
    }
    objects.delete(payload.sourceKey)
    objects.set(payload.destinationKey, object)
    storageMoves.push(payload)
    return json({ message: 'Successfully moved' })
  }
  // P-1611: the zip's object reads. The edge asks storage for the bytes with
  // the service-role key, exactly like the client library's download.
  if (req.method === 'GET' && url.pathname.startsWith('/storage/v1/object/')) {
    const rest = url.pathname.slice('/storage/v1/object/'.length)
    const slash = rest.indexOf('/')
    const bucket = decodeURIComponent(rest.slice(0, slash))
    const path = rest
      .slice(slash + 1)
      .split('/')
      .map(decodeURIComponent)
      .join('/')
    const object = storageBucket(bucket).get(path)
    if (!object || storageFailReads.has(`${bucket}:${path}`)) {
      return json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, 404)
    }
    return new Response(object.body ?? `bytes:${path}`, {
      headers: { 'content-type': object.mimetype },
    })
  }
  if (url.pathname === '/rest/v1/rpc/consume_rate_limit') {
    const key = req.body ? (await req.json())?.p_key : null
    return json(key !== deniedLimitKey)
  }
  if (url.pathname === '/rest/v1/rpc/toggle_submission_like') {
    const payload = req.body ? await req.json() : {}
    record('toggle_submission_like', payload)
    if (payload.p_person === UNKNOWN)
      return json({ message: 'Person not found', code: 'P0002' }, 400)
    if (payload.p_submission === UNKNOWN)
      return json({ message: 'Submission not found', code: 'P0002' }, 400)
    const key = `${payload.p_submission}:${payload.p_person}`
    const liked = !reactions.has(key)
    if (liked) reactions.add(key)
    else reactions.delete(key)
    const count = [...reactions].filter((k) => k.startsWith(`${payload.p_submission}:`)).length
    return json({ liked, count })
  }
  if (url.pathname === '/rest/v1/rpc/toggle_comment_like') {
    const payload = req.body ? await req.json() : {}
    record('toggle_comment_like', payload)
    if (payload.p_person === UNKNOWN)
      return json({ message: 'Person not found', code: 'P0002' }, 400)
    if (payload.p_comment === UNKNOWN)
      return json({ message: 'Comment not found', code: 'P0002' }, 400)
    const key = `${payload.p_comment}:${payload.p_person}`
    const liked = !commentLikes.has(key)
    if (liked) commentLikes.add(key)
    else commentLikes.delete(key)
    const count = [...commentLikes].filter((k) => k.startsWith(`${payload.p_comment}:`)).length
    return json({ liked, count })
  }
  // P-1551: the emoji toggle mirrors toggle_submission_emoji_reaction — one
  // emoji per (submission, person), same emoji toggles off, counts ordered
  // count desc then first-created.
  if (url.pathname === '/rest/v1/rpc/toggle_submission_emoji_reaction') {
    const payload = req.body ? await req.json() : {}
    record('toggle_submission_emoji_reaction', payload)
    if (payload.p_person === UNKNOWN)
      return json({ message: 'Person not found', code: 'P0002' }, 400)
    if (payload.p_submission === UNKNOWN)
      return json({ message: 'Submission not found', code: 'P0002' }, 400)
    const key = `${payload.p_submission}:${payload.p_person}`
    let resulting: string | null = payload.p_emoji
    if (emojiReactions.get(key) === payload.p_emoji) {
      emojiReactions.delete(key)
      resulting = null
    } else emojiReactions.set(key, payload.p_emoji)
    const totals = new Map<string, number>()
    for (const [k, emoji] of emojiReactions) {
      if (!k.startsWith(`${payload.p_submission}:`)) continue
      totals.set(emoji, (totals.get(emoji) ?? 0) + 1)
    }
    const counts = [...totals]
      .sort((a, b) => b[1] - a[1])
      .map(([emoji, count]) => ({ emoji, count }))
    return json({ emoji: resulting, counts })
  }
  if (url.pathname === '/rest/v1/rpc/add_submission_comment') {
    const payload = req.body ? await req.json() : {}
    record('add_submission_comment', payload)
    if (payload.p_person === UNKNOWN)
      return json({ message: 'Person not found', code: 'P0002' }, 400)
    if (payload.p_submission === UNKNOWN)
      return json({ message: 'Submission not found', code: 'P0002' }, 400)
    return json({
      id: COMMENT_ID,
      submission_id: payload.p_submission,
      person_id: payload.p_person,
      body: payload.p_body,
      created_at: '2026-12-23T20:00:00.000000+00:00',
    })
  }
  if (url.pathname === '/rest/v1/rpc/delete_submission_comment') {
    record('delete_submission_comment', req.body ? await req.json() : null)
    if (commentDeleteError) return json(commentDeleteError, 400)
    return json({ commentId: COMMENT_ID })
  }
  if (url.pathname === '/rest/v1/rpc/record_host_failure') return json(false)
  if (url.pathname === '/rest/v1/rpc/clear_host_failures') return json(null)
  if (url.pathname === '/rest/v1/rpc/join_person') {
    record('join_person', req.body ? await req.json() : null)
    return json([
      {
        person_id: '99999999-1111-1111-1111-111111111111',
        name: 'Chase K.',
        team_id: null,
        created: true,
      },
    ])
  }
  if (url.pathname === '/rest/v1/rpc/submit_ballot') {
    record('submit_ballot', req.body ? await req.json() : null)
    if (ballotError) return json(ballotError, 400)
    return json({ picks: 2, tasks: 2 })
  }
  if (url.pathname === '/rest/v1/rpc/host_clock_stop') {
    record('host_clock_stop', req.body ? await req.json() : null)
    if (ballotGameEnded) return json(null)
    ballotGameEnded = true
    return json('2026-12-23T20:50:00.000000+00:00')
  }
  if (url.pathname === '/rest/v1/rpc/close_votes') {
    record('close_votes', req.body ? await req.json() : null)
    if (ballotError) return json(ballotError, 400)
    return json({
      closed: 2,
      ballots: 3,
      results: [
        {
          awarded: true,
          submissionId: UUID,
          teamId: UUID,
          votes: 2,
          bonusId: UUID,
          taskId: UUID,
          taskTitle: 'Best decoration',
        },
      ],
    })
  }
  if (url.pathname === '/rest/v1/rpc/rename_person') {
    record('rename_person', req.body ? await req.json() : null)
    return new Response(null, { status: 204 })
  }
  if (url.pathname === '/rest/v1/rpc/replace_tasks') {
    record('replace_tasks', req.body ? await req.json() : null)
    return json({ inserted: 1, updated: 0, removed: 0 })
  }
  if (url.pathname === '/rest/v1/game_state' && req.method === 'PATCH') {
    const patch = await req.json()
    record('game_state.update', patch)
    if (gameStateStarted) return json([])
    return json([{ id: 1, ...patch }])
  }
  // P-1550: frostbyte-test reads the clock and takes the lowest free tick.
  if (url.pathname === '/rest/v1/game_state' && req.method === 'GET') {
    const object = (req.headers.get('accept') ?? '').includes('vnd.pgrst.object')
    const row =
      frostbyteClock == null
        ? null
        : {
            game_start: frostbyteClock,
            ended_at: frostbyteEndedAt,
            results_finalised_at: resultsFinalisedAt,
          }
    return object ? json(row) : json(row ? [row] : [])
  }
  if (url.pathname === '/rest/v1/narrator_posts' && req.method === 'GET') {
    const object = (req.headers.get('accept') ?? '').includes('vnd.pgrst.object')
    const rows = [...narratorTicks].sort((a, b) => a - b).map((tick) => ({ tick, body: 'posted' }))
    const limit = Number(url.searchParams.get('limit') ?? '0')
    const page = limit > 0 ? rows.slice(0, limit) : rows
    return object ? json(page[0] ?? null) : json(page)
  }
  if (url.pathname === '/rest/v1/narrator_posts' && req.method === 'POST') {
    const row = await req.json()
    record('narrator_posts.insert', row)
    // Persist the claim like the real table so repeated inserts see it.
    if (typeof row.tick === 'number') narratorTicks.push(row.tick)
    return json(row, 201)
  }
  if (url.pathname === '/rest/v1/rpc/host_game_restart') {
    const payload = await req.json()
    record('host_game_restart', payload)
    if (restartError) return json(restartError, 400)
    return json({
      game_start: '2026-12-24T12:05:00Z',
      soft_limit_minutes: 45,
      hard_limit_minutes: 75,
      max_penalty: 25,
      test_mode: payload.p_test_mode,
      start_lat: 32.78,
      start_lng: -96.8,
      start_accuracy: payload.p_start_accuracy,
    })
  }
  if (url.pathname === '/rest/v1/rpc/host_clock_reset') {
    record('host_clock_reset', req.body ? await req.json() : null)
    if (clockResetError) return json(clockResetError, 400)
    return new Response(null, { status: 204 })
  }
  if (url.pathname === '/rest/v1/rpc/reset_stored_game') {
    const payload = req.body ? await req.json() : null
    record('reset_stored_game', payload)
    if (storedResetError) return json(storedResetError, 400)
    return json({ teams: 4, categories: 4, tasks: 10, bonuses: 1, trivia: 8, phase: 'idle' })
  }
  if (url.pathname === '/rest/v1/rpc/export_game_results') {
    record('export_game_results', req.body ? await req.json() : null)
    if (exportError) return json(exportError, 400)
    return json(exportDocument)
  }
  if (url.pathname === '/rest/v1/rpc/acknowledge_game_results_export') {
    record('acknowledge_game_results_export', req.body ? await req.json() : null)
    if (ackError) return json(ackError, 400)
    return json({
      exported_at: '2026-12-23T20:01:00.000000+00:00',
      fingerprint: EXPORT_FINGERPRINT,
    })
  }
  if (url.pathname === '/rest/v1/rpc/get_trivia_questions') {
    record('get_trivia_questions', req.body ? await req.json() : null)
    if (triviaError) return json(triviaError, 400)
    return json({
      cycle: 1,
      questions: [{ id: UUID, ordinal: 1, prompt: 'P', options: ['A', 'B'] }],
    })
  }
  if (url.pathname === '/rest/v1/rpc/submit_trivia') {
    record('submit_trivia', req.body ? await req.json() : null)
    if (triviaError) return json(triviaError, 400)
    return json({ status: 'submitted', submittedAt: '2026-12-24T12:00:00Z', score: 6, total: 8 })
  }
  if (url.pathname === '/rest/v1/rpc/get_onboarding_state') {
    record('get_onboarding_state', null)
    return json({
      cycle: 1,
      phase: onboardingPhase,
      version: 1,
      teamCount: 4,
      currentPickIndex: 0,
      serverTime: '2026-12-24T12:00:00Z',
      clockRunning: onboardingClockRunning,
      attempt: null,
      offer: null,
      candidatesExhausted: false,
    })
  }
  if (url.pathname === '/rest/v1/rpc/clear_onboarding_for_team_change') {
    record('clear_onboarding_for_team_change', req.body ? await req.json() : null)
    return json({ cleared: true })
  }
  if (url.pathname === '/rest/v1/rpc/team_count_error') {
    record('team_count_error', req.body ? await req.json() : null)
    return json(teamCountCapacityError)
  }
  if (url.pathname === '/rest/v1/rpc/restart_captains') {
    record('restart_captains', null)
    if (triviaError) return json(triviaError, 400)
    return json({ status: 'restarted', cycle: 1, phase: 'idle', teamCount: 4 })
  }
  if (url.pathname === '/rest/v1/rpc/start_trivia') {
    record('start_trivia', null)
    if (triviaError) return json(triviaError, 400)
    return json({ status: 'created', cycle: 1, phase: 'idle', teamCount: 4 })
  }
  if (url.pathname === '/rest/v1/rpc/respond_captain_offer') {
    record('respond_captain_offer', req.body ? await req.json() : null)
    if (triviaError) return json(triviaError, 400)
    return json({ status: 'accepted', teamId: UUID, phase: 'draft', version: 3 })
  }
  if (url.pathname === '/rest/v1/rpc/close_trivia') {
    record('close_trivia', null)
    if (triviaError) return json(triviaError, 400)
    return json({ cycle: 1, ranked: 12, phase: 'offers' })
  }
  if (url.pathname === '/rest/v1/rpc/finalize_captains') {
    record('finalize_captains', null)
    if (triviaError) return json(triviaError, 400)
    return json({
      phase: 'draft',
      passed: 2,
      autoAssigned: 2,
      captainless: 1,
      captainlessTeams: [UUID],
    })
  }
  if (url.pathname === '/rest/v1/rpc/update_team_identity') {
    record('update_team_identity', req.body ? await req.json() : null)
    if (teamError) return json(teamError, 400)
    return json({ teamId: UUID, name: 'Rudolph', mascotKey: 'Reindeer', color: '#1e4e36' })
  }
  if (url.pathname === '/rest/v1/rpc/pickup_free_agent') {
    record('pickup_free_agent', req.body ? await req.json() : null)
    if (teamError) return json(teamError, 400)
    return json({ teamId: UUID, personId: UUID })
  }
  if (url.pathname === '/rest/v1/rpc/draft_pick') {
    record('draft_pick', req.body ? await req.json() : null)
    if (draftError) return json(draftError, 400)
    return json({
      status: 'picked',
      seq: 4,
      teamId: UUID,
      personId: UUID,
      phase: 'draft',
      currentPickIndex: 2,
      currentTeamId: UUID,
      poolRemaining: 5,
    })
  }
  if (url.pathname === '/rest/v1/rpc/start_draft') {
    record('start_draft', null)
    if (draftError) return json(draftError, 400)
    return json({
      status: 'started',
      cycle: 1,
      pool: 12,
      phase: 'draft',
      currentPickIndex: 0,
      currentTeamId: UUID,
    })
  }
  if (url.pathname === '/rest/v1/rpc/draft_skip') {
    record('draft_skip', await req.json())
    if (draftError) return json(draftError, 400)
    return json({
      status: 'skipped',
      seq: 5,
      teamId: UUID,
      phase: 'draft',
      currentPickIndex: 3,
      currentTeamId: UUID,
      poolRemaining: 5,
    })
  }
  if (url.pathname === '/rest/v1/rpc/draft_auto_pick') {
    record('draft_auto_pick', await req.json())
    if (draftError) return json(draftError, 400)
    return json({
      status: 'auto_picked',
      seq: 6,
      teamId: UUID,
      personId: UUID,
      phase: 'draft',
      currentPickIndex: 3,
      currentTeamId: UUID,
      poolRemaining: 4,
    })
  }
  if (url.pathname === '/rest/v1/rpc/get_trivia_scores') {
    record('get_trivia_scores', null)
    return json([{ personId: UUID, name: 'Chase', rank: 1, score: 6, total: 8 }])
  }
  if (url.pathname === '/rest/v1/rpc/get_trivia_review') {
    record('get_trivia_review', req.body ? await req.json() : null)
    if (triviaError) return json(triviaError, 400)
    return json({
      cycle: 1,
      score: 6,
      total: 8,
      questions: [
        { id: UUID, ordinal: 1, prompt: 'P', picked: 'A', correct: 'A', isCorrect: true },
      ],
    })
  }
  if (url.pathname === '/rest/v1/rpc/get_trivia_progress') {
    record('get_trivia_progress', null)
    return json([
      {
        personId: UUID,
        name: 'Chase',
        teamId: null,
        smallTeam: false,
        submitted: true,
        score: 6,
        total: 8,
        rank: null,
        place: 1,
      },
    ])
  }
  if (url.pathname === '/rest/v1/rpc/skip_current_offer') {
    record('skip_current_offer', await req.json())
    if (triviaError) return json(triviaError, 400)
    return json({ offered: 1 })
  }
  if (url.pathname === '/rest/v1/bug_reports') {
    // countNew() issues a HEAD with Prefer: count=exact; count comes from content-range.
    if (prefer.includes('count=exact'))
      return new Response(null, { headers: { 'content-range': '*/0' } })
    return json([])
  }
  if (url.pathname === '/rest/v1/teams') {
    if (req.method === 'HEAD' && teamTotalCount != null)
      return new Response(null, { headers: { 'content-range': `*/${teamTotalCount}` } })
    if (
      req.method === 'GET' &&
      teamDeleteTarget &&
      url.searchParams.get('select') === 'id,name,color' &&
      url.searchParams.get('id') === `eq.${teamDeleteTarget.id}`
    ) {
      return (req.headers.get('accept') ?? '').includes('vnd.pgrst.object')
        ? json(teamDeleteTarget)
        : json([teamDeleteTarget])
    }
    if (req.method === 'PATCH' && teamPatchRows) {
      record('teams.update', req.body ? await req.json() : null)
      return json(teamPatchRows)
    }
    if (req.method === 'PATCH' && draftError) return json(draftError, 400)
    const accept = req.headers.get('accept') ?? ''
    if (req.method === 'POST') {
      record('teams.insert', req.body ? await req.json() : null)
      const row = { id: UUID, join_code: 'NEWA' }
      return accept.includes('vnd.pgrst.object') ? json(row) : json([row])
    }
    if (resizeTeams && url.searchParams.get('select') === 'id,name,join_code,color,mascot_key')
      return json(resizeTeams)
    return json(
      shrinkArtifact
        ? [
            { id: UUID, name: 'Newest team', join_code: 'NEWA', color: '#123123' },
            {
              id: '22222222-2222-2222-2222-222222222222',
              name: 'Older team',
              join_code: 'OLDA',
              color: '#321321',
            },
            {
              id: '33333333-3333-3333-3333-333333333333',
              name: 'Oldest team',
              join_code: 'OLDB',
              color: '#1e4e36',
            },
          ]
        : []
    )
  }
  if (shrinkArtifact && ['/rest/v1/submissions', '/rest/v1/bonus_awards'].includes(url.pathname)) {
    return json(url.pathname.endsWith(shrinkArtifact) ? [{ id: UUID }] : [])
  }
  if (url.pathname === '/rest/v1/people' && req.method === 'GET') return json([])
  if (url.pathname === '/rest/v1/people' && req.method === 'PATCH') {
    const patch = req.body ? await req.json() : {}
    record('people.update', patch)
    // P17TC from the small-team guard surfaces as a 400 from PostgREST; the
    // edge maps it to 409 (same path as delete-person).
    if (draftError) return json(draftError, 400)
    // A "missing" person id exercises the empty-update → 404 path.
    if (url.searchParams.get('id') === 'eq.00000000-0000-0000-0000-000000000000') return json([])
    return json([{ id: UUID, small_team: patch.small_team === true }])
  }
  if (url.pathname === '/rest/v1/people' && ['PATCH', 'DELETE'].includes(req.method)) {
    if (draftError) return json(draftError, 400)
    return json([{ id: UUID, small_team: true }])
  }
  if (url.pathname === '/rest/v1/categories' && req.method === 'GET') {
    if (url.searchParams.get('name') === 'eq.lookup-error') {
      return json({ message: 'private database lookup detail', code: 'XX000' }, 500)
    }
    return json(url.searchParams.get('name') === 'eq.sightings' ? [{ name: 'sightings' }] : [])
  }
  if (url.pathname === '/rest/v1/bonuses') {
    if (req.method === 'GET' && url.searchParams.get('id') === `eq.${UUID}`) {
      return json([{ rule_type: 'sweep_category', ballot_selected: false }])
    }
    if (req.method === 'GET' && url.searchParams.get('id') === `eq.${OTHER_SUB_ID}`) {
      return json([{ rule_type: 'vote', ballot_selected: false }])
    }
    if (req.method === 'GET' && url.searchParams.get('id') === `eq.${RETURN_SUB_ID}`) {
      return json([{ rule_type: 'vote', ballot_selected: true }])
    }
    if (req.method === 'POST' || req.method === 'PATCH') {
      record(`bonuses.${req.method}`, await req.json())
      if (req.method === 'PATCH' && bonusWriteError) return json(bonusWriteError, 400)
      if (
        req.method === 'PATCH' &&
        selectingBonus &&
        url.searchParams.get('id') === `eq.${OTHER_SUB_ID}` &&
        url.searchParams.get('ballot_selected') === 'eq.false'
      ) {
        return json([])
      }
      return req.method === 'POST' ? json({ id: UUID }, 201) : json([{ id: UUID }])
    }
  }
  if (url.pathname === '/rest/v1/tasks' && req.method === 'GET' && !url.searchParams.has('id')) {
    return json([{ id: RETURN_TASK_ID, title: 'Back to base', is_return: true, first_team: false }])
  }
  if (
    url.pathname === '/rest/v1/tasks' &&
    req.method === 'DELETE' &&
    url.searchParams.get('id') === `eq.${RETURN_TASK_ID}`
  ) {
    return json({ code: 'P17RT', message: 'The seeded return task cannot be deleted' }, 400)
  }
  if (url.pathname === '/rest/v1/tasks' && req.method === 'GET' && url.searchParams.has('id')) {
    const id = url.searchParams.get('id')?.replace(/^eq\./, '') ?? UUID
    if (id === UNKNOWN) return json([])
    const row =
      taskFlagRow?.id === id
        ? taskFlagRow
        : {
            id,
            is_return: id === RETURN_TASK_ID,
            first_team: false,
            votable: id !== RETURN_TASK_ID,
          }
    return (req.headers.get('accept') ?? '').includes('vnd.pgrst.object') ? json(row) : json([row])
  }
  if (
    taskFlagRow &&
    url.pathname === '/rest/v1/tasks' &&
    req.method === 'PATCH' &&
    url.searchParams.get('id') === `eq.${taskFlagRow.id}`
  ) {
    const next = { ...taskFlagRow, ...(await req.json()) }
    if (next.first_team && next.is_return) {
      return json(
        { code: '23514', message: 'violates check constraint tasks_return_not_first_mover' },
        400
      )
    }
    taskFlagRow = next
    return json([next])
  }
  if (
    taskHasSubmissions &&
    url.pathname === '/rest/v1/submissions' &&
    req.method === 'GET' &&
    url.searchParams.get('task_id') === `eq.${taskFlagRow?.id}`
  ) {
    return json([{ id: OTHER_SUB_ID }])
  }
  if (
    url.pathname === '/rest/v1/submissions' &&
    req.method === 'GET' &&
    url.searchParams.get('select') === 'id,person_name,teams(name,color),tasks(title)'
  ) {
    const filter = url.searchParams.get('id')
    zipLabelQueries.push(filter)
    if (zipLabelsUnavailable) return json({ message: 'Labels unavailable' }, 500)
    return json(
      [ZIP_PHOTO_ID, ZIP_COLLIDING_ID]
        .filter((id) => filter?.includes(id))
        .map((id) => ({
          id,
          person_name: 'Éva',
          teams: { name: 'Snow / Bells', color: '#ffffff' },
          tasks: { title: 'Team Selfie' },
        }))
    )
  }
  if (
    url.pathname === '/rest/v1/submissions' &&
    req.method === 'GET' &&
    url.searchParams.has('id')
  ) {
    const id = url.searchParams.get('id')?.replace(/^eq\./, '') ?? OTHER_SUB_ID
    const row = {
      id,
      task_id: id === RETURN_SUB_ID ? RETURN_TASK_ID : UUID,
      status: 'approved',
    }
    return (req.headers.get('accept') ?? '').includes('vnd.pgrst.object') ? json(row) : json([row])
  }
  if (url.pathname === '/rest/v1/submissions' && req.method === 'PATCH') {
    const id = url.searchParams.get('id')?.replace(/^eq\./, '')
    return json(id === RETURN_SUB_ID ? [] : [{ id }])
  }
  if (url.pathname === '/rest/v1/submission_reactions') {
    return json(personArtifact === 'reactions' ? [{ id: UUID }] : [])
  }
  if (url.pathname === '/rest/v1/submission_comments') {
    return json(personArtifact === 'comments' ? [{ id: UUID }] : [])
  }
  if (
    ['/rest/v1/submissions', '/rest/v1/bonus_awards', '/rest/v1/bonus_votes'].includes(url.pathname)
  )
    return json([])
  return json({ message: `unexpected mock path ${req.method} ${url.pathname}?${url.search}` }, 500)
})

async function waitForEdge(): Promise<void> {
  const deadline = Date.now() + 20_000
  for (;;) {
    try {
      const res = await fetch(`http://localhost:${EDGE_PORT}/`, { method: 'OPTIONS' })
      if (res.status === 200) return
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error('edge function did not start on port ' + EDGE_PORT)
    await new Promise((r) => setTimeout(r, 250))
  }
}

const proc = new Deno.Command('deno', {
  args: ['run', '-A', '--quiet', new URL(import.meta.url).pathname.replace(/[^/]+$/, 'index.ts')],
  env: {
    SUPABASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
    HOST_CODE,
    BUG_REPORTS_OPEN: 'true',
  },
  stdout: 'piped',
  stderr: 'piped',
}).spawn()

async function post(
  body: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await fetch(`http://localhost:${EDGE_PORT}/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  })
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers }
}

// JSON body padded with a description so the serialized size is exact.
function sizedBody(
  action: string,
  totalBytes: number,
  extra: Record<string, unknown> = {}
): string {
  const base = JSON.stringify({ action, ...extra, description: '' })
  const pad = totalBytes - base.length
  ok(pad >= 0, `totalBytes ${totalBytes} too small for ${action}`)
  return JSON.stringify({ action, ...extra, description: 'a'.repeat(pad) })
}

Deno.test(
  'host-op edge routing: pre-auth size limit and host-only bug report actions',
  async (t) => {
    await waitForEdge()

    await t.step('push subscriptions validate endpoint and gate host opt-in', async () => {
      const endpoint = 'https://fcm.googleapis.com/fcm/send/fixture'
      const push = {
        action: 'save-push-subscription',
        personId: UUID,
        subscription: { endpoint, keys: { p256dh: `B${'A'.repeat(86)}`, auth: 'A'.repeat(22) } },
        level: 'important',
      }
      captured.length = 0
      eq((await post(JSON.stringify({ ...push, host: true }))).status, 401)
      eq(
        (
          await post(
            JSON.stringify({
              ...push,
              subscription: { ...push.subscription, endpoint: 'https://example.org/bad' },
            })
          )
        ).status,
        400
      )
      eq(captured.length, 0)
      eq((await post(JSON.stringify(push))).status, 200)
      eq((captured[0].body as { is_host: boolean }).is_host, false)
      eq(
        (captured[0].body as { host_until: string | null }).host_until,
        null,
        'a save without the code also clears the deadline'
      )
      eq(
        (
          await post(JSON.stringify({ ...push, host: true, ttlMs: 3_600_000 }), {
            'x-host-code': HOST_CODE,
          })
        ).status,
        200
      )
      eq((captured[1].body as { is_host: boolean }).is_host, true)
      const until = new Date((captured[1].body as { host_until: string }).host_until)
      ok(
        until.getTime() > Date.now() + 59 * 60_000 && until.getTime() <= Date.now() + 60 * 60_000,
        'a host save caps at the one-hour ceiling minus the transit allowance'
      )
      // #40 (hole 1): the deadline is capped at the client's REMAINING login
      // time — enabling push 50 minutes into the login (~10 min left) can
      // never buy a fresh hour, and the stamp must not exceed the client
      // expiry even though it lands at server arrival time.
      eq(
        (
          await post(JSON.stringify({ ...push, host: true, ttlMs: 10 * 60_000 }), {
            'x-host-code': HOST_CODE,
          })
        ).status,
        200
      )
      const late = new Date((captured[2].body as { host_until: string }).host_until)
      ok(
        late.getTime() > Date.now() + 9.5 * 60_000 && late.getTime() <= Date.now() + 10 * 60_000,
        'a save 50 minutes into the login gets ~10 minutes minus the allowance'
      )
      // A missing or invalid report is immediately expired (fail-closed).
      eq(
        (await post(JSON.stringify({ ...push, host: true }), { 'x-host-code': HOST_CODE })).status,
        200
      )
      ok(
        new Date((captured[3].body as { host_until: string }).host_until).getTime() <=
          Date.now() + 2_000,
        'a save without a TTL report is immediately expired'
      )
      eq(
        (
          await post(
            JSON.stringify({
              action: 'touch-host-push',
              personId: UUID,
              endpoint,
            })
          )
        ).status,
        401,
        'the deadline slide needs the host code'
      )
      eq(
        (
          await post(
            JSON.stringify({
              action: 'touch-host-push',
              personId: UUID,
              endpoint,
              ttlMs: 10 * 60_000,
            }),
            { 'x-host-code': HOST_CODE }
          )
        ).status,
        200
      )
      eq(
        (
          await post(
            JSON.stringify({
              action: 'touch-host-push',
              personId: UUID,
              endpoint,
              ttlMs: 10 * 3_600_000,
            }),
            { 'x-host-code': HOST_CODE }
          )
        ).status,
        200
      )
      eq(
        (
          await post(JSON.stringify({ action: 'touch-host-push', personId: UUID, endpoint }), {
            'x-host-code': HOST_CODE,
          })
        ).status,
        200
      )
      eq(captured.length, 7, 'the 401 touch and bad-endpoint touch never reach the REST mock')
      eq(captured[4].kind, 'push_PATCH', 'the deadline slide updates the device row')
      const touchedLate = new Date((captured[4].body as { host_until: string }).host_until)
      ok(
        touchedLate.getTime() > Date.now() + 9.5 * 60_000 &&
          touchedLate.getTime() <= Date.now() + 10 * 60_000,
        'a delayed touch is capped at the remaining login time minus the allowance'
      )
      const touchedHuge = new Date((captured[5].body as { host_until: string }).host_until)
      ok(
        touchedHuge.getTime() > Date.now() + 59 * 60_000 &&
          touchedHuge.getTime() <= Date.now() + 60 * 60_000,
        'an inflated touch report is capped at the one-hour ceiling'
      )
      ok(
        new Date((captured[6].body as { host_until: string }).host_until).getTime() <=
          Date.now() + 2_000,
        'a touch without a TTL report is immediately expired'
      )
      eq(
        (
          await post(
            JSON.stringify({
              action: 'touch-host-push',
              personId: UUID,
              endpoint: 'https://example.org/bad-endpoint',
            }),
            { 'x-host-code': HOST_CODE }
          )
        ).status,
        400
      )
      eq(
        (
          await post(
            JSON.stringify({
              action: 'remove-push-subscription',
              personId: UUID,
              endpoint,
            })
          )
        ).status,
        200
      )
      deq(captured[7], {
        kind: 'push_DELETE',
        body: { endpoint: `eq.${endpoint}`, person_id: `eq.${UUID}` },
      })
    })

    await t.step('OPTIONS preflight → 200', async () => {
      const res = await fetch(`http://localhost:${EDGE_PORT}/`, { method: 'OPTIONS' })
      eq(res.status, 200)
    })

    await t.step('PUT → 405', async () => {
      const res = await fetch(`http://localhost:${EDGE_PORT}/`, { method: 'PUT' })
      eq(res.status, 405)
    })

    await t.step('GET without the archive action → 404, never a body read', async () => {
      const res = await fetch(`http://localhost:${EDGE_PORT}/`)
      eq(res.status, 404)
      eq((await res.json()).error, 'Unknown archive folder')
    })

    await t.step('body without action → 400 Missing action', async () => {
      const { status, body } = await post(JSON.stringify({ hello: 1 }))
      eq(status, 400)
      eq(body.error, 'Missing action')
    })

    await t.step('submit-bug-report just over 32 KiB → 413, no host code involved', async () => {
      const { status, body } = await post(sizedBody('submit-bug-report', REPORT_OVER))
      eq(status, 413)
      ok(String(body.error).includes('32 KiB'))
    })

    await t.step(
      'submit-bug-report exactly 32 KiB → passes size gate, reaches submit validation',
      async () => {
        const { status, body } = await post(
          sizedBody('submit-bug-report', REPORT_EXACT, { id: UUID, screen: 'tasks' })
        )
        // 32 KiB body ⇒ description ≫ 2000 chars ⇒ post-gate validation rejects it.
        eq(status, 400)
        ok(String(body.error).includes('1–2000 characters'))
      }
    )

    await t.step(
      'other player action (flag) just over 32 KiB → 413 generic (uniform limit)',
      async () => {
        const { status, body } = await post(sizedBody('flag', REPORT_OVER, { submissionId: UUID }))
        eq(status, 413)
        eq(body.error, 'Request is too large')
      }
    )

    await t.step('host action with WRONG code, over 32 KiB → 401, not a size leak', async () => {
      const { status, body } = await post(
        sizedBody('list-bug-reports', REPORT_OVER, { status: 'new' }),
        {
          'x-host-code': 'wrong-wrong-wrong',
          'x-host-instance': 'inst-a',
        }
      )
      eq(status, 401)
      eq(body.error, 'Invalid host code')
    })

    await t.step('host action without code → 401 (host-only list)', async () => {
      const { status, body } = await post(
        JSON.stringify({ action: 'list-bug-reports', status: 'new' })
      )
      eq(status, 401)
      eq(body.error, 'Invalid host code')
    })

    await t.step('list-bug-reports with VALID host code → 200 empty page', async () => {
      const { status, body } = await post(
        JSON.stringify({ action: 'list-bug-reports', status: 'new', pageSize: 20 }),
        {
          'x-host-code': HOST_CODE,
          'x-host-instance': 'inst-b',
        }
      )
      eq(status, 200)
      deq(body, { ok: true, rows: [], newCount: 0, nextCursor: null })
    })

    await t.step(
      'resolve-bug-report with valid code, bad id → 400 (host-only triage)',
      async () => {
        const { status, body } = await post(
          JSON.stringify({ action: 'resolve-bug-report', id: 'nope' }),
          {
            'x-host-code': HOST_CODE,
            'x-host-instance': 'inst-b',
          }
        )
        eq(status, 400)
        eq(body.error, 'Invalid report reference.')
      }
    )

    await t.step('dismiss-bug-report without code → 401 (host-only triage)', async () => {
      const { status, body } = await post(
        JSON.stringify({ action: 'dismiss-bug-report', id: UUID })
      )
      eq(status, 401)
      eq(body.error, 'Invalid host code')
    })

    await t.step('small valid submit flows through limiter + redactor + insert path', async () => {
      const { status, body } = await post(
        JSON.stringify({
          action: 'submit-bug-report',
          id: UUID,
          description: 'b'.repeat(50),
          screen: 'tasks',
        })
      )
      // Mock returns no rows: upsert inserts nothing, replay lookup misses → 503.
      eq(status, 503)
      ok(String(body.error).includes('Could not save your report'))
    })
  }
)

Deno.test(
  'host-op identity actions bind to person ids and shared normalization (P-1517)',
  async (t) => {
    await waitForEdge()

    await t.step('join-person: normalizes via the shared module, sends name + key', async () => {
      captured.length = 0
      const { status, body } = await post(
        JSON.stringify({ action: 'join-person', name: '  Chase  K. ' })
      )
      eq(status, 200)
      eq(body.ok, true)
      eq(body.personId, '99999999-1111-1111-1111-111111111111')
      eq(body.teamId, null)
      eq(body.created, true)
      eq(captured.length, 1)
      eq(captured[0].kind, 'join_person')
      deq(captured[0].body, { p_name: 'Chase K.', p_name_key: 'chase k.' })
    })

    await t.step('join-person: rejected shapes never reach the RPC', async () => {
      captured.length = 0
      for (const bad of [
        '👍',
        'Bob\u200b',
        'Ada\tL',
        'Ada\nL',
        'Ada\rL',
        'Ada\u0001L',
        'x'.repeat(41),
        '   ',
      ]) {
        const { status, body } = await post(JSON.stringify({ action: 'join-person', name: bad }))
        eq(status, 400)
        ok(String(body.error).includes('1–40'))
      }
      eq(captured.length, 0)
    })

    await t.step('submit-ballot: player action, picks forwarded verbatim', async () => {
      captured.length = 0
      const { status, body } = await post(
        JSON.stringify({
          action: 'submit-ballot',
          personId: UUID,
          picks: [{ bonusId: UUID, submissionId: UUID }],
        })
      )
      eq(status, 200)
      eq(body.ok, true)
      eq(body.picks, 2)
      eq(captured.length, 1)
      eq(captured[0].kind, 'submit_ballot')
      deq(captured[0].body, {
        p_person: UUID,
        p_picks: [{ bonusId: UUID, submissionId: UUID }],
      })
    })

    await t.step('submit-ballot: malformed picks never reach the RPC', async () => {
      captured.length = 0
      for (const picks of [null, [{ bonusId: UUID }], [{ bonusId: 'nope', submissionId: UUID }]]) {
        const { status } = await post(
          JSON.stringify({ action: 'submit-ballot', personId: UUID, picks })
        )
        eq(status, 400)
      }
      eq(captured.length, 0)
    })

    await t.step('submit-ballot: SQL decides whether an empty ballot is valid', async () => {
      captured.length = 0
      const { status } = await post(
        JSON.stringify({ action: 'submit-ballot', personId: UUID, picks: [] })
      )
      eq(status, 200)
      deq(captured[0].body, { p_person: UUID, p_picks: [] })
    })

    await t.step('submit-ballot: the P17VO/P17VB ballot errors ride along as code', async () => {
      ballotError = { message: 'Voting is not open', code: 'P17VO' }
      try {
        const { status, body } = await post(
          JSON.stringify({
            action: 'submit-ballot',
            personId: UUID,
            picks: [{ bonusId: UUID, submissionId: UUID }],
          })
        )
        eq(status, 409)
        eq(body.ok, false)
        eq(body.code, 'P17VO')
        ok(String(body.error).includes('not open'))
      } finally {
        ballotError = null
      }
      ballotError = { message: 'Your ballot is already in', code: 'P17VB' }
      try {
        const { body } = await post(
          JSON.stringify({
            action: 'submit-ballot',
            personId: UUID,
            picks: [{ bonusId: UUID, submissionId: UUID }],
          })
        )
        eq(body.code, 'P17VB')
      } finally {
        ballotError = null
      }
    })

    await t.step('clock-stop / close-votes: host-gated endgame controls', async () => {
      const denied = await post(JSON.stringify({ action: 'close-votes' }))
      eq(denied.status, 401)

      captured.length = 0
      const headers = {
        'x-host-code': HOST_CODE,
        'x-host-instance': 'inst-ballot',
      }
      try {
        const stopped = await post(JSON.stringify({ action: 'clock-stop' }), headers)
        eq(stopped.status, 200)
        eq(stopped.body.ended_at, '2026-12-23T20:50:00.000000+00:00')
        eq(captured[0].kind, 'host_clock_stop')
        const stoppedAgain = await post(JSON.stringify({ action: 'clock-stop' }), headers)
        eq(stoppedAgain.status, 409)

        const closed = await post(JSON.stringify({ action: 'close-votes' }), headers)
        eq(closed.status, 200)
        eq(closed.body.closed, 2)
        eq(closed.body.ballots, 3)
        eq(closed.body.results[0].awarded, true)
        eq(captured[2].kind, 'close_votes')
      } finally {
        ballotGameEnded = false
      }
    })

    await t.step('rename-person: host-gated, pre-game only, name+key in one call', async () => {
      captured.length = 0
      const denied = await post(
        JSON.stringify({ action: 'rename-person', personId: UUID, name: 'New Name' })
      )
      eq(denied.status, 401)

      const bad = await post(
        JSON.stringify({ action: 'rename-person', personId: UUID, name: 'Ada\tL' }),
        { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-c' }
      )
      eq(bad.status, 400)
      eq(captured.length, 0)

      const { status, body } = await post(
        JSON.stringify({ action: 'rename-person', personId: UUID, name: '  Émilie Q. ' }),
        { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-c' }
      )
      eq(status, 200)
      eq(body.name, 'Émilie Q.')
      eq(captured.length, 1)
      eq(captured[0].kind, 'rename_person')
      deq(captured[0].body, { p_id: UUID, p_name: 'Émilie Q.', p_name_key: 'emilie q.' })
    })

    await t.step(
      'removed surfaces: create-person and set-free-names are unknown actions',
      async () => {
        for (const action of ['create-person', 'set-free-names', 'update-person']) {
          const { status, body } = await post(JSON.stringify({ action, name: 'Chase K.' }), {
            'x-host-code': HOST_CODE,
            'x-host-instance': 'inst-c',
          })
          eq(status, 400, action)
          ok(String(body.error).includes('Unknown action'), action)
        }
      }
    )

    await t.step('P-1518 cutover: claim-player and the pair actions are unknown', async () => {
      // claim-player used to be a player action — without a host code it now
      // falls off the player surface entirely (401, not the switch's 400).
      const unauthenticated = await post(
        JSON.stringify({ action: 'claim-player', personId: UUID, teamId: UUID })
      )
      eq(unauthenticated.status, 401)
      eq(unauthenticated.body.error, 'Invalid host code')
      for (const [action, payload] of [
        ['claim-player', { personId: UUID, teamId: UUID }],
        ['create-pair', { personA: UUID, personB: UUID }],
        ['delete-pair', { pairId: UUID }],
      ] as const) {
        const { status, body } = await post(JSON.stringify({ action, ...payload }), {
          'x-host-code': HOST_CODE,
          'x-host-instance': 'inst-c',
        })
        eq(status, 400, action)
        ok(String(body.error).includes('Unknown action'), action)
      }
    })

    await t.step(
      'clock-reset: wipe + force go to host_clock_reset; P17IX maps to 409',
      async () => {
        captured.length = 0
        clockResetError = null
        const denied = await post(JSON.stringify({ action: 'clock-reset', wipe: true }))
        eq(denied.status, 401)

        const { status, body } = await post(
          JSON.stringify({ action: 'clock-reset', wipe: true, force: true }),
          { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-c' }
        )
        eq(status, 200)
        eq(body.ok, true)
        eq(body.wiped, true)
        eq(body.forced, true)
        eq(captured.length, 1)
        eq(captured[0].kind, 'host_clock_reset')
        deq(captured[0].body, { p_wipe: true, p_force: true })

        // Export guard: the se-definer refuses an ended, unexported game with
        // P17IX — the edge surfaces it as a 409, not a 400.
        clockResetError = {
          message:
            'Results were not exported after the game ended — export first, or reset with force',
          code: 'P17IX',
        }
        try {
          const guarded = await post(JSON.stringify({ action: 'clock-reset' }), {
            'x-host-code': HOST_CODE,
            'x-host-instance': 'inst-c',
          })
          eq(guarded.status, 409)
          ok(String(guarded.body.error).includes('export first'))
          eq(guarded.body.code, 'results_not_exported')
        } finally {
          clockResetError = null
        }
      }
    )

    await t.step(
      'reset-game: full reset from the stored setup; P17IX → 409, P0002 → 404',
      async () => {
        captured.length = 0
        storedResetError = null
        const denied = await post(JSON.stringify({ action: 'reset-game' }))
        eq(denied.status, 401)
        eq(captured.length, 0)

        const { status, body } = await post(JSON.stringify({ action: 'reset-game', force: true }), {
          'x-host-code': HOST_CODE,
          'x-host-instance': 'inst-r',
        })
        eq(status, 200)
        eq(body.ok, true)
        eq(body.forced, true)
        eq(body.phase, 'idle')
        eq(captured.length, 1)
        eq(captured[0].kind, 'reset_stored_game')
        deq(captured[0].body, { p_force: true })

        // The guard rides the SQL reset_game call: the edge maps the code, not
        // the raw message, so the client can offer Export + "Reset anyway".
        storedResetError = {
          message:
            'Results were not exported after the game ended — export first, or call reset with force',
          code: 'P17IX',
        }
        try {
          const guarded = await post(JSON.stringify({ action: 'reset-game' }), {
            'x-host-code': HOST_CODE,
            'x-host-instance': 'inst-r',
          })
          eq(guarded.status, 409)
          ok(String(guarded.body.error).includes('export first'))
          eq(guarded.body.code, 'results_not_exported')
        } finally {
          storedResetError = null
        }

        // No snapshot stored (fresh database): 404 with the actionable message.
        storedResetError = {
          message: 'No stored setup — run scripts/seed-game.mjs and scripts/seed-trivia.mjs',
          code: 'P0002',
        }
        try {
          const missing = await post(JSON.stringify({ action: 'reset-game' }), {
            'x-host-code': HOST_CODE,
            'x-host-instance': 'inst-r',
          })
          eq(missing.status, 404)
          ok(String(missing.body.error).includes('No stored setup'))
        } finally {
          storedResetError = null
        }
      }
    )
  }
)

Deno.test(
  'host-op trivia + captain offers: player RPCs ungated, host actions gated, P17TC → 409 (P-1519)',
  async (t) => {
    await waitForEdge()

    await t.step('trivia-questions: player action, no host code, payload passthrough', async () => {
      captured.length = 0
      const { status, body } = await post(
        JSON.stringify({ action: 'trivia-questions', personId: UUID })
      )
      eq(status, 200)
      eq(body.ok, true)
      eq(captured.length, 1)
      eq(captured[0].kind, 'get_trivia_questions')
      deq(captured[0].body, { p_person: UUID })
      ok(Array.isArray(body.questions))
    })

    await t.step('trivia-questions: bad personId → 400 before the RPC', async () => {
      captured.length = 0
      const { status } = await post(
        JSON.stringify({ action: 'trivia-questions', personId: 'nope' })
      )
      eq(status, 400)
      eq(captured.length, 0)
    })

    await t.step('submit-trivia: answers must be an object; returns aggregate score', async () => {
      captured.length = 0
      const bad = await post(
        JSON.stringify({ action: 'submit-trivia', personId: UUID, answers: [1] })
      )
      eq(bad.status, 400)
      eq(captured.length, 0)
      const { status, body } = await post(
        JSON.stringify({ action: 'submit-trivia', personId: UUID, answers: { q1: 'Alpha' } })
      )
      eq(status, 200)
      deq(body, {
        ok: true,
        action: 'submit-trivia',
        personId: UUID,
        status: 'submitted',
        submittedAt: '2026-12-24T12:00:00Z',
        score: 6,
        total: 8,
      })
      eq(captured.length, 1)
      eq(captured[0].kind, 'submit_trivia')
      deq(captured[0].body, { p_person: UUID, p_answers: { q1: 'Alpha' } })
    })

    await t.step('respond-captain-offer: accept must be a boolean', async () => {
      captured.length = 0
      const bad = await post(
        JSON.stringify({ action: 'respond-captain-offer', personId: UUID, accept: 'yes' })
      )
      eq(bad.status, 400)
      eq(captured.length, 0)
      const { status, body } = await post(
        JSON.stringify({ action: 'respond-captain-offer', personId: UUID, accept: true })
      )
      eq(status, 200)
      eq(body.status, 'accepted')
      eq(captured[0].kind, 'respond_captain_offer')
      deq(captured[0].body, { p_person: UUID, p_accept: true })
    })

    await t.step('host actions still refuse without a host code', async () => {
      const denied = await post(JSON.stringify({ action: 'start-trivia' }))
      eq(denied.status, 401)
      const deniedClose = await post(JSON.stringify({ action: 'close-trivia' }))
      eq(deniedClose.status, 401)
    })

    await t.step('start-trivia / close-trivia: host-gated RPCs', async () => {
      captured.length = 0
      const { status, body } = await post(JSON.stringify({ action: 'start-trivia' }), {
        'x-host-code': HOST_CODE,
        'x-host-instance': 'inst-t',
      })
      eq(status, 200)
      eq(body.teamCount, 4)
      ok(captured.some((c) => c.kind === 'start_trivia'))
      const closed = await post(JSON.stringify({ action: 'close-trivia' }), {
        'x-host-code': HOST_CODE,
        'x-host-instance': 'inst-t',
      })
      eq(closed.status, 200)
      eq(closed.body.ranked, 12)
    })

    await t.step('finalize-captains: host-gated RPC, counts and phase conflict', async () => {
      captured.length = 0
      const request = JSON.stringify({ action: 'finalize-captains' })
      const headers = { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-t' }
      eq((await post(request)).status, 401)
      eq(captured.length, 0)
      const { status, body } = await post(request, headers)
      eq(status, 200)
      deq(body, {
        ok: true,
        action: 'finalize-captains',
        phase: 'draft',
        passed: 2,
        autoAssigned: 2,
        captainless: 1,
        captainlessTeams: [UUID],
      })
      deq(captured, [{ kind: 'finalize_captains', body: null }])

      triviaError = { code: 'P17TC', message: 'Captain offers are not open' }
      try {
        const conflict = await post(request, headers)
        eq(conflict.status, 409)
        eq(conflict.body.error, 'Captain offers are not open')
      } finally {
        triviaError = null
      }
    })

    await t.step(
      'get-trivia-scores requires the host code and returns ranked aggregates',
      async () => {
        captured.length = 0
        const request = JSON.stringify({ action: 'get-trivia-scores' })
        eq((await post(request)).status, 401)
        eq(captured.length, 0)
        const { status, body } = await post(request, {
          'x-host-code': HOST_CODE,
          'x-host-instance': 'inst-t',
        })
        eq(status, 200)
        deq(body.scores, [{ personId: UUID, name: 'Chase', rank: 1, score: 6, total: 8 }])
        deq(captured, [{ kind: 'get_trivia_scores', body: null }])
      }
    )

    // P-1569/P-1574: host-only per-player completion read.
    await t.step('trivia-progress requires the host code and returns per-player rows', async () => {
      captured.length = 0
      const request = JSON.stringify({ action: 'trivia-progress' })
      eq((await post(request)).status, 401)
      eq(captured.length, 0)
      const { status, body } = await post(request, {
        'x-host-code': HOST_CODE,
        'x-host-instance': 'inst-t',
      })
      eq(status, 200)
      deq(body.progress, [
        {
          personId: UUID,
          name: 'Chase',
          teamId: null,
          smallTeam: false,
          submitted: true,
          score: 6,
          total: 8,
          rank: null,
          place: 1,
        },
      ])
      deq(captured, [{ kind: 'get_trivia_progress', body: null }])
    })

    // P-1571: the player review stays ungated and passes the person through.
    await t.step('trivia-review: player action, personId forwarded, P17TC → 409', async () => {
      captured.length = 0
      const bad = await post(JSON.stringify({ action: 'trivia-review', personId: 'nope' }))
      eq(bad.status, 400)
      eq(captured.length, 0)
      const { status, body } = await post(
        JSON.stringify({ action: 'trivia-review', personId: UUID })
      )
      eq(status, 200)
      eq(body.score, 6)
      eq(body.questions.length, 1)
      deq(captured, [{ kind: 'get_trivia_review', body: { p_person: UUID } }])
      triviaError = { message: 'Submit your answers before the review', code: 'P17TC' }
      try {
        const refused = await post(JSON.stringify({ action: 'trivia-review', personId: UUID }))
        eq(refused.status, 409)
        ok(String(refused.body.error).includes('Submit your answers'))
      } finally {
        triviaError = null
      }
    })

    await t.step('P17TC state conflicts map to 409, validation stays 400', async () => {
      triviaError = { message: 'Trivia is closed (phase: offers)', code: 'P17TC' }
      try {
        const { status, body } = await post(
          JSON.stringify({ action: 'submit-trivia', personId: UUID, answers: {} })
        )
        eq(status, 409)
        ok(String(body.error).includes('closed'))
        const startConflict = await post(JSON.stringify({ action: 'start-trivia' }), {
          'x-host-code': HOST_CODE,
          'x-host-instance': 'inst-t',
        })
        eq(startConflict.status, 409)
      } finally {
        triviaError = null
      }
      triviaError = { message: 'Answers include an unknown question id', code: 'P0001' }
      try {
        const plainError = await post(
          JSON.stringify({ action: 'submit-trivia', personId: UUID, answers: {} })
        )
        eq(plainError.status, 400)
      } finally {
        triviaError = null
      }
    })

    await t.step('restart-captains: host-gated recovery action', async () => {
      const denied = await post(JSON.stringify({ action: 'restart-captains' }))
      eq(denied.status, 401)
      captured.length = 0
      const { status, body } = await post(JSON.stringify({ action: 'restart-captains' }), {
        'x-host-code': HOST_CODE,
        'x-host-instance': 'inst-t',
      })
      eq(status, 200)
      eq(body.status, 'restarted')
      eq(captured.length, 1)
      eq(captured[0].kind, 'restart_captains')
    })

    await t.step('set-small-team: host-gated people.small_team flip', async () => {
      // No host code → 401 like every other host action.
      const denied = await post(
        JSON.stringify({ action: 'set-small-team', personId: UUID, small: true })
      )
      eq(denied.status, 401)

      // Validation before any write.
      const badId = await post(
        JSON.stringify({ action: 'set-small-team', personId: 'nope', small: true }),
        { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-t' }
      )
      eq(badId.status, 400)
      const badFlag = await post(
        JSON.stringify({ action: 'set-small-team', personId: UUID, small: 'yes' }),
        { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-t' }
      )
      eq(badFlag.status, 400)

      captured.length = 0
      const happy = await post(
        JSON.stringify({ action: 'set-small-team', personId: UUID, small: true }),
        { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-t' }
      )
      eq(happy.status, 200)
      eq(happy.body.action, 'set-small-team')
      eq(happy.body.personId, UUID)
      eq(happy.body.smallTeam, true)
      eq(captured.length, 1)
      eq(captured[0].kind, 'people.update')
      deq(captured[0].body, { small_team: true })

      for (const message of [
        'flagged_spread: this team already has a Small-team player',
        'full: a Small-team roster can have at most four players',
      ]) {
        draftError = { code: 'P17TC', message }
        try {
          const rejected = await post(
            JSON.stringify({ action: 'set-small-team', personId: UUID, small: true }),
            { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-t' }
          )
          eq(rejected.status, 409)
          eq(rejected.body.code, message.split(':')[0])
          eq(rejected.body.error, message)
        } finally {
          draftError = null
        }
      }

      // Unknown person: the update matches nothing → 404, never a silent 200.
      const missing = await post(
        JSON.stringify({
          action: 'set-small-team',
          personId: '00000000-0000-0000-0000-000000000000',
          small: false,
        }),
        { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-t' }
      )
      eq(missing.status, 404)
      eq(missing.body.error, 'Person not found')
    })

    await t.step(
      'skip-current-offer: host-only, targets one person and maps missing pending offer to 409',
      async () => {
        const body = JSON.stringify({ action: 'skip-current-offer', personId: UUID })
        const headers = { 'x-host-code': HOST_CODE }
        captured.length = 0
        eq((await post(body)).status, 401)
        eq(
          (await post(JSON.stringify({ action: 'skip-current-offer', personId: 'no' }), headers))
            .status,
          400
        )
        eq(captured.length, 0)
        eq((await post(body, headers)).status, 200)
        deq(captured, [{ kind: 'skip_current_offer', body: { p_person: UUID } }])
        triviaError = { code: 'P17TC', message: 'No pending offer for this player' }
        try {
          eq((await post(body, headers)).status, 409)
        } finally {
          triviaError = null
        }
      }
    )

    await t.step('set-team-count refuses one team even when forced', async () => {
      for (const force of [false, true]) {
        captured.length = 0
        const reply = await post(JSON.stringify({ action: 'set-team-count', count: 1, force }), {
          'x-host-code': HOST_CODE,
        })
        eq(reply.status, 400)
        eq(reply.body.error, 'count must be an integer between 2 and 8')
        eq(captured.length, 0)
      }
    })

    await t.step('forced shrink checks artifacts before clearing the clock or seats', async () => {
      onboardingClockRunning = true
      try {
        for (const artifact of ['submissions', 'bonus_awards'] as const) {
          shrinkArtifact = artifact
          for (const force of [false, true]) {
            captured.length = 0
            const reply = await post(
              JSON.stringify({ action: 'set-team-count', count: 2, force }),
              {
                'x-host-code': HOST_CODE,
              }
            )
            eq(reply.status, 409)
            ok(reply.body.error.includes(artifact.replace('_', ' ')))
            eq(reply.body.code, undefined)
            ok(!captured.some((c) => c.kind === 'clear_onboarding_for_team_change'))
          }
        }
      } finally {
        shrinkArtifact = null
        onboardingClockRunning = false
      }
    })

    await t.step('infeasible team count is refused before onboarding is cleared', async () => {
      onboardingPhase = 'offers'
      teamCountCapacityError =
        '10 players (4 small-team) need at least 3 teams — 2 would seat at most 9'
      try {
        for (const force of [false, true]) {
          captured.length = 0
          const reply = await post(JSON.stringify({ action: 'set-team-count', count: 2, force }), {
            'x-host-code': HOST_CODE,
          })
          eq(reply.status, 409)
          eq(reply.body.error, teamCountCapacityError)
          eq(reply.body.code, undefined)
          deq(captured.find((c) => c.kind === 'team_count_error')?.body, { p_teams: 2 })
          ok(!captured.some((c) => c.kind === 'clear_onboarding_for_team_change'))
        }
      } finally {
        teamCountCapacityError = null
        onboardingPhase = 'idle'
      }
    })

    await t.step('delete-team refuses to leave one team even when forced', async () => {
      teamDeleteTarget = { id: UUID, name: 'Red team', color: '#a61b1b' }
      teamTotalCount = 2
      try {
        for (const force of [false, true]) {
          captured.length = 0
          const reply = await post(JSON.stringify({ action: 'delete-team', teamId: UUID, force }), {
            'x-host-code': HOST_CODE,
            'x-host-instance': 'inst-t',
          })
          eq(reply.status, 409)
          eq(reply.body.error, 'A game needs at least 2 teams')
          ok(!captured.some((c) => c.kind === 'team_count_error'))
          ok(!captured.some((c) => c.kind === 'clear_onboarding_for_team_change'))
        }
      } finally {
        teamDeleteTarget = null
        teamTotalCount = null
      }
    })

    await t.step(
      'team mutations lock during offers/draft; force clears the chain first',
      async () => {
        // Idle: create-team runs its pre-flight (get_onboarding_state) and inserts.
        captured.length = 0
        const happy = await post(JSON.stringify({ action: 'create-team', color: '#a61b1b' }), {
          'x-host-code': HOST_CODE,
          'x-host-instance': 'inst-t',
        })
        eq(happy.status, 200)
        eq(happy.body.joinCode, 'NEWA')
        ok(captured.some((c) => c.kind === 'get_onboarding_state'))

        // Offers phase, no force: clean 409 BEFORE any teams write.
        onboardingPhase = 'offers'
        captured.length = 0
        const locked = await post(JSON.stringify({ action: 'create-team', color: '#a61b1b' }), {
          'x-host-code': HOST_CODE,
          'x-host-instance': 'inst-t',
        })
        eq(locked.status, 409)
        ok(String(locked.body.error).includes('Teams are locked'))
        ok(!captured.some((c) => c.kind === 'clear_onboarding_for_team_change'))
        const lockedCount = await post(JSON.stringify({ action: 'set-team-count', count: 3 }), {
          'x-host-code': HOST_CODE,
          'x-host-instance': 'inst-t',
        })
        eq(lockedCount.status, 409)
        eq(lockedCount.body.code, 'team_count_locked')

        // force=true: the clear RPC runs with p_stop_clock (stops the clock and
        // clears reservations before the chain), then the mutation proceeds.
        const forced = await post(
          JSON.stringify({ action: 'create-team', color: '#a61b1b', force: true }),
          { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-t' }
        )
        eq(forced.status, 200)
        const clearCall = captured.find((c) => c.kind === 'clear_onboarding_for_team_change')
        ok(clearCall)
        deq(clearCall.body, { p_stop_clock: true })

        // A live game clock locks team mutations exactly like the offers phase.
        onboardingPhase = 'idle'
        onboardingClockRunning = true
        const liveLocked = await post(JSON.stringify({ action: 'create-team', color: '#a61b1b' }), {
          'x-host-code': HOST_CODE,
          'x-host-instance': 'inst-t',
        })
        eq(liveLocked.status, 409)
        ok(String(liveLocked.body.error).includes('live game'))

        // C2: a missing team must 404 BEFORE any destructive clear — even forced.
        captured.length = 0
        const missingForced = await post(
          JSON.stringify({
            action: 'delete-team',
            teamId: '99999999-9999-9999-9999-999999999999',
            force: true,
          }),
          { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-t' }
        )
        eq(missingForced.status, 404)
        eq(missingForced.body.error, 'Team not found')
        ok(!captured.some((c) => c.kind === 'clear_onboarding_for_team_change'))

        onboardingClockRunning = false
      }
    )
  }
)

Deno.test('host-op edge routing: P-1521 snake draft actions', async (t) => {
  await waitForEdge()
  const host = { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-t' }
  const pick = { action: 'draft-pick', personId: UUID, pickPersonId: UUID, turnSeq: 12 }

  await t.step('draft-pick is a player action: routes to draft_pick', async () => {
    captured.length = 0
    const { status, body } = await post(JSON.stringify(pick))
    eq(status, 200)
    eq(body.ok, true)
    eq(body.status, 'picked')
    eq(captured.length, 1)
    eq(captured[0].kind, 'draft_pick')
    deq(captured[0].body, { p_turn_seq: 12, p_captain: UUID, p_pick: UUID })
  })

  await t.step('draft-pick: bad pickPersonId → 400 before the RPC', async () => {
    captured.length = 0
    const { status } = await post(JSON.stringify({ ...pick, pickPersonId: 'nope' }))
    eq(status, 400)
    eq(captured.length, 0)
  })

  await t.step('draft-pick: rule violation (P17TC) → 409 with the actionable code', async () => {
    draftError = { message: "not_turn: it is not your team's turn to pick", code: 'P17TC' }
    try {
      const { status, body } = await post(JSON.stringify(pick))
      eq(status, 409)
      eq(body.code, 'not_turn')
    } finally {
      draftError = null
    }
  })

  await t.step('draft host actions refuse without a host code', async () => {
    const deniedStart = await post(JSON.stringify({ action: 'start-draft' }))
    eq(deniedStart.status, 401)
    const deniedSkip = await post(JSON.stringify({ action: 'draft-skip' }))
    eq(deniedSkip.status, 401)
    const deniedAuto = await post(JSON.stringify({ action: 'draft-auto-pick' }))
    eq(deniedAuto.status, 401)
  })

  await t.step(
    'all turn actions require the observed sequence and report stale state',
    async () => {
      const currentTurn = { phase: 'draft', currentTeamId: UUID, currentPickIndex: 2, turnSeq: 13 }
      draftError = {
        message: 'stale_turn: the turn changed',
        code: 'P17TC',
        details: JSON.stringify(currentTurn),
      }
      try {
        for (const action of ['draft-pick', 'draft-skip', 'draft-auto-pick']) {
          captured.length = 0
          const headers = action === 'draft-pick' ? {} : host
          for (const turnSeq of [undefined, 0, '12', 1.5, Number.MAX_SAFE_INTEGER + 1]) {
            const bad = await post(JSON.stringify({ ...pick, action, turnSeq }), headers)
            eq(bad.status, 400)
          }
          eq(captured.length, 0)
          const stale = await post(JSON.stringify({ ...pick, action }), headers)
          eq(stale.status, 409)
          eq(stale.body.code, 'stale_turn')
          deq(stale.body.currentTurn, currentTurn)
        }
      } finally {
        draftError = null
      }
    }
  )

  await t.step('draft host actions route with a valid host code', async () => {
    captured.length = 0
    const started = await post(JSON.stringify({ action: 'start-draft' }), {
      'x-host-code': HOST_CODE,
      'x-host-instance': 'inst-t',
    })
    eq(started.status, 200)
    eq(started.body.status, 'started')
    const skipped = await post(JSON.stringify({ action: 'draft-skip', turnSeq: 12 }), {
      'x-host-code': HOST_CODE,
      'x-host-instance': 'inst-t',
    })
    eq(skipped.status, 200)
    eq(skipped.body.status, 'skipped')
    const auto = await post(JSON.stringify({ action: 'draft-auto-pick', turnSeq: 13 }), {
      'x-host-code': HOST_CODE,
      'x-host-instance': 'inst-t',
    })
    eq(auto.status, 200)
    eq(auto.body.status, 'auto_picked')
    eq(captured.length, 3)
    eq(captured[0].kind, 'start_draft')
    eq(captured[1].kind, 'draft_skip')
    deq(captured[1].body, { p_turn_seq: 12 })
    eq(captured[2].kind, 'draft_auto_pick')
    deq(captured[2].body, { p_turn_seq: 13 })
  })

  await t.step('draft host action violation (P17TC) → 409', async () => {
    draftError = { message: 'wrong_phase: the draft is not running (phase: idle)', code: 'P17TC' }
    try {
      const { status, body } = await post(JSON.stringify({ action: 'start-draft' }), {
        'x-host-code': HOST_CODE,
        'x-host-instance': 'inst-t',
      })
      eq(status, 409)
      ok(String(body.error).startsWith('wrong_phase'))
    } finally {
      draftError = null
    }
  })

  await t.step('participant and flag guards map to 409', async () => {
    const setSmall = { action: 'set-small-team', personId: UUID, small: true }
    eq((await post(JSON.stringify(setSmall))).status, 401)
    const updated = await post(JSON.stringify(setSmall), host)
    eq(updated.status, 200)
    eq(updated.body.smallTeam, true)
    draftError = { message: 'Locked — use restart-captains first', code: 'P17TC' }
    try {
      for (const payload of [setSmall, { action: 'delete-person', personId: UUID }]) {
        const blocked = await post(JSON.stringify(payload), host)
        eq(blocked.status, 409)
        ok(blocked.body.error.includes('restart-captains'))
      }
    } finally {
      draftError = null
    }
  })

  await t.step('set-captain is not a host action', async () => {
    for (const payload of [
      { action: 'set-captain', teamId: UUID, personId: null },
      { action: 'set-captain', teamId: UUID, personId: UUID },
    ]) {
      const denied = await post(JSON.stringify(payload))
      eq(denied.status, 401)
      const { status, body } = await post(JSON.stringify(payload), host)
      eq(status, 400)
      ok(String(body.error).includes('Unknown action'))
    }
  })
})

Deno.test(
  'host-op team identity + free agents: captain or host paths, validation, error mapping (P-1523)',
  async (t) => {
    await waitForEdge()
    const CAPTAIN = '22222222-2222-2222-2222-222222222222'
    const FREE_AGENT = '33333333-3333-3333-3333-333333333333'
    const host = { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-t' }
    const identity = {
      action: 'update-team-identity',
      teamId: UUID,
      personId: CAPTAIN,
      name: '  Rudolph  ',
      mascotKey: 'Reindeer',
      color: '#1E4E36',
    }

    await t.step(
      'captain path: no host code, personId is the captain, identity is normalized',
      async () => {
        captured.length = 0
        const { status, body } = await post(JSON.stringify(identity))
        eq(status, 200)
        eq(body.action, 'update-team-identity')
        eq(captured.length, 1)
        eq(captured[0].kind, 'update_team_identity')
        deq(captured[0].body, {
          p_team: UUID,
          p_captain: CAPTAIN,
          p_name: 'Rudolph',
          p_mascot: 'Reindeer',
          p_color: '#1e4e36',
        })
      }
    )

    await t.step(
      'captain path: an empty x-host-code header still takes the player path',
      async () => {
        captured.length = 0
        const { status } = await post(JSON.stringify(identity), { 'x-host-code': '' })
        eq(status, 200)
        deq(captured[0].body, {
          p_team: UUID,
          p_captain: CAPTAIN,
          p_name: 'Rudolph',
          p_mascot: 'Reindeer',
          p_color: '#1e4e36',
        })
      }
    )

    await t.step(
      'captain path without a personId or with a wrong host code is refused before the RPC',
      async () => {
        captured.length = 0
        const { personId: _omit, ...noPerson } = identity
        eq((await post(JSON.stringify(noPerson))).status, 400)
        eq(
          (await post(JSON.stringify(identity), { 'x-host-code': 'wrong-code-value-xyz' })).status,
          401
        )
        eq(captured.length, 0)
      }
    )

    await t.step(
      'identity validation: mascot, color, and name bounds are refused before the RPC',
      async () => {
        captured.length = 0
        const bad = [
          { ...identity, mascotKey: 'Dragon' },
          { ...identity, color: '#000000' },
          { ...identity, color: 'red' },
          { ...identity, name: '   ' },
          { ...identity, name: 'x'.repeat(41) },
          { ...identity, name: undefined },
        ]
        for (const payload of bad) {
          eq((await post(JSON.stringify(payload))).status, 400)
        }
        eq(captured.length, 0)
      }
    )

    await t.step(
      'host path: a valid host code writes without a captain (p_captain null)',
      async () => {
        captured.length = 0
        const { status } = await post(JSON.stringify({ ...identity, personId: undefined }), host)
        eq(status, 200)
        deq(captured[0].body, {
          p_team: UUID,
          p_captain: null,
          p_name: 'Rudolph',
          p_mascot: 'Reindeer',
          p_color: '#1e4e36',
        })
      }
    )

    await t.step('identity RPC errors: not-captain is 403, missing team is 404', async () => {
      teamError = { message: "Only this team's captain can change its identity", code: 'P17AU' }
      try {
        const denied = await post(JSON.stringify(identity))
        eq(denied.status, 403)
        ok(denied.body.error.includes('captain'))
      } finally {
        teamError = null
      }
      teamError = { message: 'Team not found', code: 'P0002' }
      try {
        eq((await post(JSON.stringify(identity))).status, 404)
      } finally {
        teamError = null
      }
    })

    await t.step(
      'captain free-agent pickup routes with the captain id and no team override',
      async () => {
        captured.length = 0
        const pickup = {
          action: 'pickup-free-agent',
          captainPersonId: CAPTAIN,
          personId: FREE_AGENT,
        }
        const { status, body } = await post(JSON.stringify(pickup))
        eq(status, 200)
        eq(body.action, 'pickup-free-agent')
        eq(captured[0].kind, 'pickup_free_agent')
        deq(captured[0].body, { p_captain: CAPTAIN, p_person: FREE_AGENT, p_team: null })
      }
    )

    await t.step(
      'free-agent pickup: missing captain or bad person is refused before the RPC',
      async () => {
        captured.length = 0
        eq(
          (await post(JSON.stringify({ action: 'pickup-free-agent', personId: FREE_AGENT })))
            .status,
          400
        )
        eq(
          (
            await post(
              JSON.stringify({
                action: 'pickup-free-agent',
                captainPersonId: CAPTAIN,
                personId: 'nope',
              })
            )
          ).status,
          400
        )
        eq(
          (
            await post(
              JSON.stringify({
                action: 'pickup-free-agent',
                captainPersonId: CAPTAIN,
                personId: FREE_AGENT,
              }),
              { 'x-host-code': 'wrong-code-value-xyz' }
            )
          ).status,
          401
        )
        eq(captured.length, 0)
      }
    )

    await t.step(
      'host free-agent assign: explicit team or lowest-count team (p_team null)',
      async () => {
        captured.length = 0
        const explicit = await post(
          JSON.stringify({ action: 'pickup-free-agent', personId: FREE_AGENT, teamId: UUID }),
          host
        )
        eq(explicit.status, 200)
        deq(captured[0].body, { p_captain: null, p_person: FREE_AGENT, p_team: UUID })
        const auto = await post(
          JSON.stringify({ action: 'pickup-free-agent', personId: FREE_AGENT }),
          host
        )
        eq(auto.status, 200)
        deq(captured[1].body, { p_captain: null, p_person: FREE_AGENT, p_team: null })
        eq(
          (
            await post(
              JSON.stringify({ action: 'pickup-free-agent', personId: FREE_AGENT, teamId: 'nope' }),
              host
            )
          ).status,
          400
        )
      }
    )

    await t.step(
      'explicit host pickup requires the host code and refuses a full team',
      async () => {
        const pickup = JSON.stringify({
          action: 'pickup-free-agent',
          personId: FREE_AGENT,
          teamId: UUID,
        })
        captured.length = 0
        const missingCode = await post(pickup)
        eq(missingCode.status, 400)
        ok(missingCode.body.error.includes('captainPersonId'))
        const wrongCode = await post(pickup, {
          'x-host-code': 'wrong-code-value-xyz',
          'x-host-instance': 'inst-roster-assign',
        })
        eq(wrongCode.status, 401)
        eq(captured.length, 0)

        teamError = { message: 'full: this team has no seat for this person', code: 'P17TC' }
        try {
          const full = await post(pickup, host)
          eq(full.status, 409)
          eq(full.body.code, 'full')
          eq(captured.length, 1)
          eq(captured[0].kind, 'pickup_free_agent')
          deq(captured[0].body, { p_captain: null, p_person: FREE_AGENT, p_team: UUID })
        } finally {
          teamError = null
        }
      }
    )

    await t.step(
      'pickup RPC errors: wrong phase, full, and already seated map to 409 with a code',
      async () => {
        for (const message of [
          'wrong_phase: free agents can be added once the draft is complete',
          'full: this team has no seat for this person',
          'already_seated: this person already has a team',
        ]) {
          teamError = { message, code: 'P17TC' }
          try {
            const { status, body } = await post(
              JSON.stringify({
                action: 'pickup-free-agent',
                captainPersonId: CAPTAIN,
                personId: FREE_AGENT,
              })
            )
            eq(status, 409)
            eq(body.code, message.split(':')[0])
            eq(body.error, message)
          } finally {
            teamError = null
          }
        }
        teamError = { message: 'Team name must be 1–40 characters', code: '22023' }
        try {
          eq((await post(JSON.stringify(identity))).status, 400)
        } finally {
          teamError = null
        }
      }
    )

    await t.step(
      'update-team: palette colors normalize; non-palette colors and name null/blank/41 are 400',
      async () => {
        teamPatchRows = [{ id: UUID }]
        captured.length = 0
        try {
          const accepted = await post(
            JSON.stringify({
              action: 'update-team',
              teamId: UUID,
              patch: { color: '#E9D8A6', name: '  Team Rudolph  ' },
            }),
            host
          )
          eq(accepted.status, 200)
          deq(captured[0].body, { color: '#e9d8a6', name: 'Team Rudolph' })
          for (const patch of [
            { color: '#123123' },
            { color: '#000000' },
            { name: null },
            { name: '   ' },
            { name: 'x'.repeat(41) },
          ]) {
            const refused = await post(
              JSON.stringify({ action: 'update-team', teamId: UUID, patch }),
              host
            )
            eq(refused.status, 400)
            ok(refused.body.error.includes('must be'))
          }
          eq(captured.length, 1)
        } finally {
          teamPatchRows = null
        }
      }
    )

    await t.step(
      'rename-team: bounds count code points (40 emoji pass, 41 refused before the write)',
      async () => {
        teamPatchRows = [{ id: UUID }]
        captured.length = 0
        try {
          const forty = '😀'.repeat(40)
          const accepted = await post(
            JSON.stringify({ action: 'rename-team', teamId: UUID, name: forty }),
            host
          )
          eq(accepted.status, 200)
          deq(captured[0].body, { name: forty })
          eq(
            (
              await post(
                JSON.stringify({ action: 'rename-team', teamId: UUID, name: '😀'.repeat(41) }),
                host
              )
            ).status,
            400
          )
          eq(
            (
              await post(
                JSON.stringify({ action: 'rename-team', teamId: UUID, name: 'x'.repeat(41) }),
                host
              )
            ).status,
            400
          )
          eq(captured.length, 1)
        } finally {
          teamPatchRows = null
        }
      }
    )

    await t.step(
      'create-team: validates identity inputs and defaults to a random mascot',
      async () => {
        captured.length = 0
        eq(
          (await post(JSON.stringify({ action: 'create-team', color: '#123123' }), host)).status,
          400
        )
        eq(
          (
            await post(
              JSON.stringify({ action: 'create-team', color: '#a61b1b', name: 'x'.repeat(41) }),
              host
            )
          ).status,
          400
        )
        eq(
          (
            await post(
              JSON.stringify({ action: 'create-team', color: '#a61b1b', mascotKey: 'Dragon' }),
              host
            )
          ).status,
          400
        )
        eq(
          (
            await post(
              JSON.stringify({ action: 'create-team', color: '#A61B1B', name: ' Ok ' }),
              host
            )
          ).status,
          200
        )
        eq(
          (
            await post(
              JSON.stringify({ action: 'create-team', color: '#a61b1b', mascotKey: 'Elf' }),
              host
            )
          ).status,
          200
        )
        eq(
          (
            await post(
              JSON.stringify({ action: 'create-team', color: '#a61b1b', mascotKey: 'Snowman' }),
              host
            )
          ).status,
          200
        )
        const inserts = captured
          .filter((call) => call.kind === 'teams.insert')
          .map((call) => call.body as { name?: string | null; mascot_key?: string })
        eq(inserts.length, 3)
        ok(isTeamMascot(inserts[0].mascot_key))
        eq(inserts[0].name, 'Ok')
        eq(inserts[1].mascot_key, 'Elf')
        eq(inserts[1].name, 'Elf')
        // A blank name defaults to the mascot label, same rule as the seed.
        eq(inserts[2].mascot_key, 'Snowman')
        eq(inserts[2].name, TEAM_MASCOT_LABELS.Snowman)
      }
    )

    await t.step(
      'set-team-count: added teams use distinct palette colors and distinct mascots',
      async () => {
        resizeTeams = [{ id: UUID, name: null, join_code: 'XMAS', color: '#A61B1B' }]
        captured.length = 0
        try {
          const resized = await post(JSON.stringify({ action: 'set-team-count', count: 8 }), host)
          eq(resized.status, 200)
          eq(resized.body.added, 7)
          const inserts = captured
            .filter((call) => call.kind === 'teams.insert')
            .map((call) => call.body as { color: string; mascot_key?: string })
          const colors = inserts.map((team) => team.color)
          deq(colors, ['#7e1f2e', '#1e4e36', '#2f6b4f', '#5e7f2e', '#a67c00', '#e9d8a6', '#9cc5dc'])
          const mascots = inserts.map((team) => team.mascot_key)
          ok(mascots.every((mascot) => isTeamMascot(mascot)))
          eq(new Set(mascots).size, inserts.length)
          // The added teams walk the catalog in order: the existing team holds no
          // mascot here, so the first added team is Santa.
          deq(mascots, [...TEAM_MASCOTS].slice(0, 7))
        } finally {
          resizeTeams = null
        }
      }
    )

    await t.step('set-team-count: accepts two and skips the existing mascot', async () => {
      resizeTeams = [
        { id: UUID, name: 'Snow Patrol', join_code: 'SNOW', color: '#1E4E36', mascot_key: 'Santa' },
      ]
      captured.length = 0
      try {
        const resized = await post(JSON.stringify({ action: 'set-team-count', count: 2 }), host)
        eq(resized.status, 200)
        eq(resized.body.added, 1)
        const inserts = captured
          .filter((call) => call.kind === 'teams.insert')
          .map((call) => call.body as { mascot_key?: string })
        deq(
          inserts.map((team) => team.mascot_key),
          ['Reindeer']
        )
      } finally {
        resizeTeams = null
      }
    })
  }
)

const EXPORT_TEAM = '11111111-2222-3333-4444-555555555555'
const EXPORT_PERSON = '22222222-3333-4444-5555-666666666666'
const EXPORT_TASK = '33333333-4444-5555-6666-777777777777'
const EXPORT_SUBMISSION = '44444444-5555-6666-7777-888888888888'
const EXPORT_FINGERPRINT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'

let exportError: { message: string; code: string } | null = null
let ackError: { message: string; code: string } | null = null
let exportDocument: Record<string, unknown> = {
  schema_version: '1',
  fingerprint: EXPORT_FINGERPRINT,
  exported_at: '2026-12-23T20:00:00.000000+00:00',
  game: {
    game_start: '2026-12-23T18:00:00.000000+00:00',
    ended_at: '2026-12-23T19:40:00.000000+00:00',
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
  },
  teams: [
    {
      id: EXPORT_TEAM,
      name: 'Reds',
      color: '#c0392b',
      join_code: 'RED1',
      captain_person_id: null,
      created_at: '2026-12-09T10:00:00.000000+00:00',
      members: [{ id: EXPORT_PERSON, name: 'Ada' }],
    },
  ],
  people: [
    {
      id: EXPORT_PERSON,
      name: 'Ada',
      name_key: 'ada',
      team_id: EXPORT_TEAM,
      small_team: false,
      created_at: '2026-12-09T10:00:00.000000+00:00',
    },
  ],
  categories: [{ id: '55555555-6666-7777-8888-999999999999', name: 'fetch', display_order: 1 }],
  tasks: [
    {
      id: EXPORT_TASK,
      title: 'Snowball',
      description: '',
      category: 'fetch',
      difficulty: 'easy',
      points: 10,
      lat: null,
      lng: null,
      created_at: '2026-12-09T10:00:00.000000+00:00',
    },
  ],
  bonuses: [],
  submissions: [
    {
      id: EXPORT_SUBMISSION,
      task_id: EXPORT_TASK,
      team_id: EXPORT_TEAM,
      person_id: EXPORT_PERSON,
      person_name: 'Ada',
      status: 'approved',
      created_at: '2026-12-23T18:20:00.000000+00:00',
      lat: null,
      lng: null,
      revision: 1,
      task_title: 'Snowball',
      team_name: 'Reds',
      media: [],
    },
  ],
  bonus_awards: [],
  bonus_votes: [],
  vote_decisions: [],
}

Deno.test(
  'host-op export-results: host-code gated, standings recomputed from the archive (P-1526)',
  async (t) => {
    await waitForEdge()
    const host = { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-x' }
    const exportBody = JSON.stringify({ action: 'export-results' })
    const exportCalls = () => captured.filter((c) => c.kind === 'export_game_results').length

    await t.step('host code is required; players and wrong codes cannot export', async () => {
      captured.length = 0
      eq((await post(exportBody)).status, 401)
      eq(
        (
          await post(exportBody, {
            'x-host-code': 'wrong-host-code-000',
            'x-host-instance': 'inst-x',
          })
        ).status,
        401
      )
      eq(exportCalls(), 0)
    })

    await t.step('the host gets the archive with standings recomputed from it', async () => {
      captured.length = 0
      const { status, body } = await post(exportBody, host)
      eq(status, 200)
      eq(body.ok, true)
      eq(body.action, 'export-results')
      eq(body.results.schema_version, '1')
      eq(body.results.submissions.length, 1)
      eq(body.results.scoreboard.teams.length, 1)
      eq(body.results.scoreboard.teams[0].teamId, EXPORT_TEAM)
      eq(body.results.scoreboard.teams[0].total, 10)
      eq(body.results.scoreboard_error, undefined)
      eq(body.results.fingerprint, EXPORT_FINGERPRINT)
      eq(exportCalls(), 1)
    })

    await t.step(
      'a test-mode archive scores a late entry at full points with no penalty',
      async () => {
        const good = exportDocument
        exportDocument = {
          ...good,
          game: { ...(good.game as object), test_mode: true },
          submissions: [
            { ...(good.submissions as object[])[0], created_at: '2026-12-23T19:35:00Z' },
          ],
          tasks: [
            ...(good.tasks as object[]),
            { id: UUID, title: 'Return', category: 'challenges', points: 10, is_return: true },
          ],
        }
        try {
          const { status, body } = await post(exportBody, host)
          eq(status, 200)
          eq(body.results.game.test_mode, true)
          eq(body.results.scoreboard.teams[0].taskLines[0].points, 10)
          eq(body.results.scoreboard.teams[0].latePenalty, 0)
        } finally {
          exportDocument = good
        }
      }
    )

    await t.step('unfinished results are a 409 with no document', async () => {
      exportError = { message: 'Results are not finalised yet', code: 'P17XF' }
      try {
        const { status, body } = await post(exportBody, host)
        eq(status, 409)
        eq(body.code, 'results_not_finalised')
        eq(body.results, undefined)
      } finally {
        exportError = null
      }
    })

    await t.step('an RPC failure is a 400 with no document', async () => {
      exportError = { message: 'permission denied for function export_game_results', code: '42501' }
      try {
        const { status, body } = await post(exportBody, host)
        eq(status, 400)
        ok(String(body.error).includes('permission denied'))
        ok(body.results === undefined)
      } finally {
        exportError = null
      }
    })

    await t.step('a scoring failure still ships the raw archive', async () => {
      const good = exportDocument
      exportDocument = { ...good, game: null }
      try {
        const { status, body } = await post(exportBody, host)
        eq(status, 200)
        eq(body.results.scoreboard, null)
        ok(String(body.results.scoreboard_error).length > 0)
        eq(body.results.submissions.length, 1)
      } finally {
        exportDocument = good
      }
    })
  }
)

Deno.test(
  'host-op acknowledge-results-export: host-code gated, fingerprint-checked stamp (P-1526)',
  async (t) => {
    await waitForEdge()
    const host = { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-ack' }
    const ackBody = (fingerprint: unknown) =>
      JSON.stringify({ action: 'acknowledge-results-export', fingerprint })
    const ackCalls = () => captured.filter((c) => c.kind === 'acknowledge_game_results_export')

    await t.step('host code is required; malformed fingerprints never reach the RPC', async () => {
      captured.length = 0
      eq((await post(ackBody(EXPORT_FINGERPRINT))).status, 401)
      eq(
        (
          await post(ackBody(EXPORT_FINGERPRINT), {
            'x-host-code': 'wrong-host-code-000',
            'x-host-instance': 'inst-ack',
          })
        ).status,
        401
      )
      for (const bad of [
        undefined,
        '',
        'not-a-hash',
        EXPORT_FINGERPRINT.toUpperCase(),
        EXPORT_FINGERPRINT + '0',
      ]) {
        const res = await post(ackBody(bad), host)
        eq(res.status, 400)
        ok(String(res.body.error).includes('md5'))
      }
      eq(ackCalls().length, 0)
    })

    await t.step(
      'an acknowledged export returns the stamp and the fingerprint it stored',
      async () => {
        captured.length = 0
        const { status, body } = await post(ackBody(EXPORT_FINGERPRINT), host)
        eq(status, 200)
        eq(body.ok, true)
        eq(body.action, 'acknowledge-results-export')
        eq(body.fingerprint, EXPORT_FINGERPRINT)
        eq(body.exported_at, '2026-12-23T20:01:00.000000+00:00')
        eq(ackCalls().length, 1)
        deq(ackCalls()[0].body, { p_fingerprint: EXPORT_FINGERPRINT })
      }
    )

    await t.step('unfinished results cannot be acknowledged', async () => {
      ackError = { message: 'Results are not finalised yet', code: 'P17XF' }
      try {
        const { status, body } = await post(ackBody(EXPORT_FINGERPRINT), host)
        eq(status, 409)
        eq(body.code, 'results_not_finalised')
      } finally {
        ackError = null
      }
    })

    await t.step('a changed archive is a 409 with a machine code and stamps nothing', async () => {
      ackError = { message: 'Results changed since the export — export again', code: 'P17XC' }
      try {
        const { status, body } = await post(ackBody(EXPORT_FINGERPRINT), host)
        eq(status, 409)
        eq(body.code, 'results_changed')
        ok(String(body.error).includes('export again'))
      } finally {
        ackError = null
      }
    })

    await t.step('other RPC failures are plain 400s', async () => {
      ackError = {
        message: 'permission denied for function acknowledge_game_results_export',
        code: '42501',
      }
      try {
        const { status, body } = await post(ackBody(EXPORT_FINGERPRINT), host)
        eq(status, 400)
        eq(body.code, undefined)
        ok(String(body.error).includes('permission denied'))
      } finally {
        ackError = null
      }
    })
  }
)

Deno.test('host-op edge routing: P-1527 scoring mechanic actions', async (t) => {
  await waitForEdge()
  const host = { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-scoring' }

  await t.step('scoring-start without a host code → 401', async () => {
    const { status, body } = await post(
      JSON.stringify({
        action: 'scoring-start',
        startLat: 32.78,
        startLng: -96.8,
      })
    )
    eq(status, 401)
    eq(body.error, 'Invalid host code')
  })

  await t.step('scoring-start requires the start marker coordinates', async () => {
    const { status, body } = await post(JSON.stringify({ action: 'scoring-start' }), host)
    eq(status, 400)
    ok(String(body.error).includes('startLat'))
  })

  await t.step('scoring-start rejects out-of-range coordinates before any write', async () => {
    const { status, body } = await post(
      JSON.stringify({
        action: 'scoring-start',
        startLat: 91,
        startLng: -96.8,
      }),
      host
    )
    eq(status, 400)
    ok(String(body.error).includes('startLat'))
  })

  await t.step('scoring-start keeps precise accuracy and drops values above 50000', async () => {
    for (const [startAccuracy, stored] of [
      [50, 50],
      [120000, null],
    ]) {
      captured.length = 0
      const { status, body } = await post(
        JSON.stringify({
          action: 'scoring-start',
          startLat: 32.78,
          startLng: -96.8,
          startAccuracy,
        }),
        host
      )
      eq(status, 200)
      eq(body.start_accuracy, stored)
      const call = captured.find((c) => c.kind === 'game_state.update')
      ok(call != null)
      eq((call.body as { start_accuracy: number | null }).start_accuracy, stored)
    }
  })

  await t.step('scoring-start rejects a soft limit at/above hard', async () => {
    const { status, body } = await post(
      JSON.stringify({
        action: 'scoring-start',
        startLat: 32.78,
        startLng: -96.8,
        softLimitMinutes: 90,
        hardLimitMinutes: 90,
      }),
      host
    )
    eq(status, 400)
    ok(String(body.error).includes('strictly less'))
  })

  await t.step('set-scoring-settings caps maxPenalty at 1000', async () => {
    const { status, body } = await post(
      JSON.stringify({
        action: 'set-scoring-settings',
        softLimitMinutes: 60,
        hardLimitMinutes: 90,
        maxPenalty: 1001,
      }),
      host
    )
    eq(status, 400)
    ok(String(body.error).includes('maxPenalty'))
  })

  await t.step('set-scoring-settings requires all three values', async () => {
    const { status, body } = await post(
      JSON.stringify({
        action: 'set-scoring-settings',
        softLimitMinutes: 60,
        hardLimitMinutes: 90,
      }),
      host
    )
    eq(status, 400)
    ok(String(body.error).includes('maxPenalty'))
  })

  await t.step('start and settings actions validate and write the test mode boolean', async () => {
    for (const [action, fields] of [
      ['scoring-start', { startLat: 32.78, startLng: -96.8 }],
      ['set-scoring-settings', { softLimitMinutes: 60, hardLimitMinutes: 90, maxPenalty: 50 }],
      ['clock-start', {}],
      ['set-limits', { softLimitMinutes: 60, hardLimitMinutes: 90 }],
    ] as const) {
      captured.length = 0
      const bad = await post(JSON.stringify({ action, ...fields, testMode: 'true' }), host)
      eq(bad.status, 400)
      eq(bad.body.error, 'testMode must be a boolean')
      ok(!captured.some((c) => c.kind === 'game_state.update'))

      for (const testMode of [true, false]) {
        captured.length = 0
        const { status, body } = await post(JSON.stringify({ action, ...fields, testMode }), host)
        eq(status, 200)
        eq(body.test_mode, testMode)
        const call = captured.find((c) => c.kind === 'game_state.update')
        eq((call?.body as { test_mode: boolean }).test_mode, testMode)
      }
    }
  })

  await t.step('set-limits and set-scoring-settings carry the Frostbyte cadence', async () => {
    for (const [action, fields] of [
      ['set-scoring-settings', { softLimitMinutes: 60, hardLimitMinutes: 90, maxPenalty: 50 }],
      ['set-limits', { softLimitMinutes: 60, hardLimitMinutes: 90 }],
    ] as const) {
      for (const bad of [0, 61, 7.5, '10', null]) {
        captured.length = 0
        const res = await post(
          JSON.stringify({ action, ...fields, frostbyteIntervalMinutes: bad }),
          host
        )
        eq(res.status, 400)
        ok(String(res.body.error).includes('frostbyteIntervalMinutes'))
        ok(!captured.some((c) => c.kind === 'game_state.update'))
      }
      captured.length = 0
      const { status, body } = await post(
        JSON.stringify({ action, ...fields, frostbyteIntervalMinutes: 5 }),
        host
      )
      eq(status, 200)
      eq(body.frostbyte_interval_minutes, 5)
      const call = captured.find((c) => c.kind === 'game_state.update')
      eq((call?.body as { frostbyte_interval_minutes: number }).frostbyte_interval_minutes, 5)
      // Omitting it leaves the column alone (older callers stay valid).
      captured.length = 0
      const omitted = await post(JSON.stringify({ action, ...fields }), host)
      eq(omitted.status, 200)
      const call2 = captured.find((c) => c.kind === 'game_state.update')
      eq((call2?.body as Record<string, unknown>).frostbyte_interval_minutes, undefined)
    }
  })

  await t.step('the cadence save is locked once the clock starts', async () => {
    gameStateStarted = true
    try {
      for (const [action, fields] of [
        ['set-scoring-settings', { softLimitMinutes: 60, hardLimitMinutes: 90, maxPenalty: 50 }],
        ['set-limits', { softLimitMinutes: 60, hardLimitMinutes: 90 }],
      ] as const) {
        const { status, body } = await post(
          JSON.stringify({ action, ...fields, frostbyteIntervalMinutes: 15 }),
          host
        )
        eq(status, 409)
        ok(String(body.error).includes('locked once the game starts'))
      }
    } finally {
      gameStateStarted = false
    }
  })

  await t.step('set-task-flags requires firstTeam', async () => {
    const { status, body } = await post(
      JSON.stringify({ action: 'set-task-flags', taskId: UUID }),
      host
    )
    eq(status, 400)
    ok(String(body.error).includes('firstTeam is required'))
  })

  await t.step('set-task-flags validates the task id and flag types', async () => {
    const bad = await post(
      JSON.stringify({ action: 'set-task-flags', taskId: 'nope', isReturn: true }),
      host
    )
    eq(bad.status, 400)
    ok(String(bad.body.error).includes('taskId'))
    const badType = await post(
      JSON.stringify({ action: 'set-task-flags', taskId: UUID, firstTeam: 'yes' }),
      host
    )
    eq(badType.status, 400)
    ok(String(badType.body.error).includes('firstTeam'))
  })

  await t.step('set-task-flags refuses firstTeam on the seeded return task', async () => {
    const { status, body } = await post(
      JSON.stringify({
        action: 'set-task-flags',
        taskId: RETURN_TASK_ID,
        firstTeam: true,
      }),
      host
    )
    eq(status, 409)
    ok(String(body.error).includes('cannot be both'))
  })

  for (const action of ['set-task-flags', 'update-task']) {
    await t.step(
      `${action} requires the host code, saves first-team, and refuses frozen tasks`,
      async () => {
        taskFlagRow = {
          id: UUID,
          title: 'Lights',
          description: 'Find the lights.',
          lat: 32.78,
          lng: -96.8,
          is_return: false,
          first_team: false,
        }
        const details = { description: 'Find the lights.\nTake a photo.', lat: 0, lng: -97.1 }
        const cleared = { description: '', lat: null, lng: null }
        const first =
          action === 'set-task-flags'
            ? { firstTeam: true }
            : { patch: { first_team: true, title: 'Christmas lights', ...details } }
        const unset =
          action === 'set-task-flags'
            ? { firstTeam: false }
            : { patch: { first_team: false, ...cleared } }
        const submit = (fields: object, headers?: Record<string, string>) =>
          post(JSON.stringify({ action, taskId: UUID, ...fields }), headers)
        const read = async () => {
          const res = await fetch(`http://127.0.0.1:${MOCK_PORT}/rest/v1/tasks?id=eq.${UUID}`)
          return (await res.json())[0]
        }
        try {
          eq((await submit(first)).status, 401)
          eq((await read()).first_team, false)
          const saved = await submit(first, host)
          eq(saved.status, 200)
          eq(saved.body.ok, true)
          eq((await read()).first_team, true)
          if (action === 'update-task') {
            const { title, description, lat, lng } = await read()
            eq(title, 'Christmas lights')
            deq({ description, lat, lng }, details)
            eq((await submit({ patch: { first_team: 'true' } }, host)).status, 400)
          }

          taskHasSubmissions = true
          const refused = await submit(unset, host)
          eq(refused.status, 409)
          ok(String(refused.body.error).includes('Task has submissions'))
          eq((await read()).first_team, true)
          eq((await read()).is_return, false)
          if (action === 'update-task') {
            const { description, lat, lng } = await read()
            deq({ description, lat, lng }, details)
          }

          taskHasSubmissions = false
          eq((await submit(unset, host)).status, 200)
          const reloaded = await read()
          eq(reloaded.first_team, false)
          eq(reloaded.is_return, false)
          if (action === 'update-task') {
            const { description, lat, lng } = reloaded
            deq({ description, lat, lng }, cleared)
          }
        } finally {
          taskFlagRow = null
          taskHasSubmissions = false
        }
      }
    )
  }

  await t.step('flag: an ordinary submission is player-flaggable', async () => {
    const { status, body } = await post(
      JSON.stringify({ action: 'flag', submissionId: OTHER_SUB_ID })
    )
    eq(status, 200)
    eq(body.status, 'flagged')
  })

  await t.step('flag: the return task cannot be player-flagged (penalty clock)', async () => {
    const { status, body } = await post(
      JSON.stringify({ action: 'flag', submissionId: RETURN_SUB_ID })
    )
    eq(status, 409)
    ok(String(body.error).includes('cannot be player-flagged'))
  })

  await t.step('clock-start force restart is refused (restart = wipe)', async () => {
    const { status, body } = await post(
      JSON.stringify({ action: 'clock-start', force: true }),
      host
    )
    eq(status, 409)
    ok(String(body.error).includes('scoring-start'))
  })

  await t.step('clock-start sets the clock and clears all marker fields in one write', async () => {
    captured.length = 0
    const { status, body } = await post(
      JSON.stringify({ action: 'clock-start', testMode: true }),
      host
    )
    eq(status, 200)
    const gameStart = body.game_start
    ok(typeof gameStart === 'string' && Number.isFinite(Date.parse(gameStart)))
    const writes = captured.filter((c) => c.kind === 'game_state.update')
    eq(writes.length, 1)
    deq(writes[0].body, {
      game_start: gameStart,
      ended_at: null,
      start_lat: null,
      start_lng: null,
      start_accuracy: null,
      test_mode: true,
    })
  })

  await t.step('host actions cannot create, remove, or change the seeded role', async () => {
    const returnTask = {
      title: 'Back to base',
      category: 'challenges',
      difficulty: 'easy',
      points: 10,
    }
    const otherTask = { ...returnTask, title: 'Other task' }
    for (const [body, message] of [
      [{ action: 'create-task', ...otherTask, is_return: true }, 'set by the game seed'],
      [
        { action: 'update-task', taskId: RETURN_TASK_ID, patch: { is_return: false } },
        'set by the game seed',
      ],
      [{ action: 'update-task', taskId: UUID, patch: { is_return: true } }, 'set by the game seed'],
      [
        { action: 'set-task-flags', taskId: RETURN_TASK_ID, isReturn: false },
        'set by the game seed',
      ],
      [{ action: 'delete-task', taskId: RETURN_TASK_ID }, 'cannot be deleted'],
      [{ action: 'replace-tasks', tasks: [otherTask] }, 'Include the seeded return task'],
      [
        { action: 'replace-tasks', tasks: [{ ...returnTask, is_return: false }] },
        'set by the game seed',
      ],
      [
        { action: 'replace-tasks', tasks: [returnTask, { ...otherTask, is_return: true }] },
        'set by the game seed',
      ],
    ] as const) {
      const response = await post(JSON.stringify(body), host)
      eq(response.status, 409)
      ok(String(response.body.error).includes(message))
    }
  })

  await t.step('replace-tasks accepts the seeded role when echoed unchanged', async () => {
    captured.length = 0
    const { status } = await post(
      JSON.stringify({
        action: 'replace-tasks',
        tasks: [
          {
            title: 'Back to base',
            category: 'challenges',
            difficulty: 'easy',
            points: 10,
            is_return: true,
          },
        ],
      }),
      host
    )
    eq(status, 200)
    const call = captured.find((c) => c.kind === 'replace_tasks')
    ok(call != null)
    const row = (call.body as { p_tasks: Record<string, unknown>[] }).p_tasks[0]
    eq(row.is_return, true)
    eq(row.first_team, null)
  })

  await t.step('replace-tasks refuses a payload that is both roles', async () => {
    const { status, body } = await post(
      JSON.stringify({
        action: 'replace-tasks',
        tasks: [
          {
            title: 'Back to base',
            category: 'challenges',
            difficulty: 'easy',
            points: 10,
            is_return: true,
            first_team: true,
          },
        ],
      }),
      host
    )
    eq(status, 400)
    ok(String(body.error).includes('cannot be both'))
  })

  await t.step('scoring-start restart maps the export guard to 409', async () => {
    captured.length = 0
    restartError = {
      message:
        'Results were not exported after the game ended — export first, or restart with force',
      code: 'P17IX',
    }
    try {
      const { status, body } = await post(
        JSON.stringify({
          action: 'scoring-start',
          force: true,
          startLat: 32.78,
          startLng: -96.8,
        }),
        host
      )
      eq(status, 409)
      eq(body.code, 'results_not_exported')
      ok(String(body.error).includes('export first'))
      const call = captured.find((c) => c.kind === 'host_game_restart')
      ok(call != null)
      eq((call.body as { p_force: boolean }).p_force, false)
      eq((call.body as { p_test_mode: boolean }).p_test_mode, false)
    } finally {
      restartError = null
    }
  })

  await t.step('insert-bonus rejects first_team rows (P-1528: retired)', async () => {
    const { status, body } = await post(
      JSON.stringify({
        action: 'insert-bonus',
        name: 'First',
        points: 5,
        ruleType: 'first_team',
        config: {},
      }),
      host
    )
    eq(status, 400)
    ok(String(body.error).includes('per-task toggle'))
  })

  await t.step('update-bonus rejects moving a bonus to first_team (P-1528)', async () => {
    const { status, body } = await post(
      JSON.stringify({
        action: 'update-bonus',
        bonusId: UUID,
        patch: { rule_type: 'first_team' },
      }),
      host
    )
    eq(status, 400)
    ok(String(body.error).includes('per-task toggle'))
  })

  await t.step('insert-bonus still rejects unknown rule types', async () => {
    const { status, body } = await post(
      JSON.stringify({
        action: 'insert-bonus',
        name: 'Weird',
        points: 5,
        ruleType: 'nope',
        config: {},
      }),
      host
    )
    eq(status, 400)
    ok(String(body.error).includes('ruleType'))
  })

  await t.step('insert-bonus rejects malformed vote configs', async () => {
    for (const [config, expectedStatus, message] of [
      [{ task_id: 'Back to base', judged: false }, 400, 'task_id must be a task uuid'],
      [{ task_id: UNKNOWN, judged: false }, 409, 'task_id must reference an existing task'],
      [{ task_id: RETURN_TASK_ID, judged: 'false' }, 400, 'judged must be a boolean'],
      [
        { task_id: RETURN_TASK_ID, judged: false, tiebreak: 'random' },
        400,
        'tiebreak must be one of: earliest, latest',
      ],
    ] as const) {
      const { status, body } = await post(
        JSON.stringify({
          action: 'insert-bonus',
          name: 'Best photo',
          points: 10,
          ruleType: 'vote',
          config,
        }),
        host
      )
      eq(status, expectedStatus)
      ok(String(body.error).includes(message), String(body.error))
    }
  })

  for (const action of ['insert-bonus', 'update-bonus']) {
    await t.step(`${action} requires votable tasks only for player votes`, async () => {
      const submit = (config: Record<string, unknown>) =>
        post(
          JSON.stringify(
            action === 'insert-bonus'
              ? { action, name: 'Best photo', points: 10, ruleType: 'vote', config }
              : { action, bonusId: OTHER_SUB_ID, patch: { config } }
          ),
          host
        )
      const writeKind = action === 'insert-bonus' ? 'bonuses.POST' : 'bonuses.PATCH'
      captured.length = 0
      const rejected = await submit({ task_id: RETURN_TASK_ID, judged: false, tiebreak: 'latest' })
      eq(rejected.status, 409)
      eq(rejected.body.error, 'Pick a votable task or turn on host judging.')
      eq(captured.filter((call) => call.kind === writeKind).length, 0)

      for (const config of [
        { task_id: RETURN_TASK_ID, judged: true },
        { task_id: UUID, judged: false, tiebreak: 'latest' },
      ]) {
        eq((await submit(config)).status, 200)
        const write = captured.filter((call) => call.kind === writeKind).at(-1)
        deq((write?.body as { config: unknown }).config, config)
      }
    })

    await t.step(`${action} requires a sweep config to name an existing category`, async () => {
      const submit = (config: Record<string, unknown>) =>
        post(
          JSON.stringify(
            action === 'insert-bonus'
              ? { action, name: 'Sightings Sweep', points: 0, ruleType: 'sweep_category', config }
              : { action, bonusId: UUID, patch: { config } }
          ),
          host
        )
      captured.length = 0
      for (const [config, expectedStatus] of [
        [{}, 400],
        [{ category: 42 }, 400],
        [{ category: '  ' }, 400],
        [{ category: 'missing' }, 409],
      ] as const) {
        const { status, body } = await submit(config)
        eq(status, expectedStatus)
        eq(body.error, 'sweep bonus config.category must name an existing category')
      }
      const unavailable = await submit({ category: 'lookup-error' })
      eq(unavailable.status, 503)
      eq(unavailable.body.error, 'Could not check the sweep category. Try again.')
      const writeKind = action === 'insert-bonus' ? 'bonuses.POST' : 'bonuses.PATCH'
      eq(captured.filter((call) => call.kind === writeKind).length, 0)

      const config = { category: 'sightings' }
      const { status, body } = await submit(config)
      eq(status, 200)
      eq(body.bonusId, UUID)
      const writes = captured.filter((call) => call.kind === writeKind)
      eq(writes.length, 1)
      deq((writes[0].body as { config: unknown }).config, config)
    })
  }

  await t.step('update-bonus cannot change a selected ballot config mid-round', async () => {
    captured.length = 0
    const { status, body } = await post(
      JSON.stringify({
        action: 'update-bonus',
        bonusId: RETURN_SUB_ID,
        patch: { config: { task_id: UUID, judged: false, tiebreak: 'latest' } },
      }),
      host
    )
    eq(status, 409)
    eq(body.error, 'That vote has already opened. Change the bonus before the ballot opens.')
    eq(captured.filter((call) => call.kind === 'bonuses.PATCH').length, 0)
  })

  await t.step(
    'update-bonus toggles only active on sweep and unselected vote bonuses',
    async () => {
      for (const bonusId of [UUID, OTHER_SUB_ID]) {
        for (const active of [false, true]) {
          captured.length = 0
          const patch = { active }
          const { status, body } = await post(
            JSON.stringify({ action: 'update-bonus', bonusId, patch }),
            host
          )
          eq(status, 200)
          deq(body.update, patch)
          deq(
            captured.filter((call) => call.kind === 'bonuses.PATCH').map((call) => call.body),
            [patch]
          )
        }
      }
    }
  )

  await t.step('update-bonus refuses deactivation of a selected ballot bonus', async () => {
    captured.length = 0
    const { status, body } = await post(
      JSON.stringify({ action: 'update-bonus', bonusId: RETURN_SUB_ID, patch: { active: false } }),
      host
    )
    eq(status, 409)
    eq(body.error, 'That vote has already opened. Change the bonus before the ballot opens.')
    eq(captured.filter((call) => call.kind === 'bonuses.PATCH').length, 0)
  })

  await t.step('update-bonus maps a database ballot freeze on deactivation to 409', async () => {
    captured.length = 0
    const message = 'That vote has already opened. Change the bonus before the ballot opens.'
    bonusWriteError = { code: 'P17VF', message }
    try {
      const { status, body } = await post(
        JSON.stringify({ action: 'update-bonus', bonusId: OTHER_SUB_ID, patch: { active: false } }),
        host
      )
      eq(status, 409)
      eq(body.error, message)
      eq(captured.filter((call) => call.kind === 'bonuses.PATCH').length, 1)
    } finally {
      bonusWriteError = null
    }
  })

  await t.step(
    'update-bonus reports a conflict when selection happens before the write',
    async () => {
      captured.length = 0
      selectingBonus = true
      try {
        const { status, body } = await post(
          JSON.stringify({
            action: 'update-bonus',
            bonusId: OTHER_SUB_ID,
            patch: { config: { task_id: UUID, judged: false, tiebreak: 'latest' } },
          }),
          host
        )
        eq(status, 409)
        eq(body.error, 'That vote has already opened. Change the bonus before the ballot opens.')
        eq(captured.filter((call) => call.kind === 'bonuses.PATCH').length, 1)
      } finally {
        selectingBonus = false
      }
    }
  )

  await t.step('insert-bonus accepts a manual bonus with omitted or unrelated config', async () => {
    captured.length = 0
    for (const config of [undefined, { category: 'missing', task_id: 'unrelated' }]) {
      const { status } = await post(
        JSON.stringify({
          action: 'insert-bonus',
          name: 'Spirit',
          points: 10,
          ruleType: 'manual',
          config,
        }),
        host
      )
      eq(status, 200)
      const write = captured.filter((call) => call.kind === 'bonuses.POST').at(-1)
      deq((write?.body as { config: unknown }).config, config ?? {})
    }
  })

  await t.step('scoring-start restart with the explicit bypass wipes through the RPC', async () => {
    captured.length = 0
    const { status, body } = await post(
      JSON.stringify({
        action: 'scoring-start',
        force: true,
        bypassExportGuard: true,
        startLat: 32.7801,
        startLng: -96.8001,
        startAccuracy: 120000,
        softLimitMinutes: 45,
        hardLimitMinutes: 75,
        maxPenalty: 25,
        testMode: true,
      }),
      host
    )
    eq(status, 200)
    eq(body.wiped, true)
    eq(body.start_accuracy, null)
    eq(body.test_mode, true)
    const call = captured.find((c) => c.kind === 'host_game_restart')
    ok(call != null)
    deq(call.body, {
      p_force: true,
      p_start_lat: 32.7801,
      p_start_lng: -96.8001,
      p_start_accuracy: null,
      p_soft: 45,
      p_hard: 75,
      p_max_penalty: 25,
      p_test_mode: true,
    })
  })
})

Deno.test(
  'host-op feed engagement: player write paths, validation, toggle semantics (P-1514)',
  async (t) => {
    await waitForEdge()
    const host = { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-e' }
    const target = { personId: UUID, submissionId: UUID }

    await t.step(
      'toggle-like: no host code, toggles off on the second call, count follows',
      async () => {
        captured.length = 0
        reactions.clear()
        const first = await post(JSON.stringify({ action: 'toggle-like', ...target }))
        eq(first.status, 200)
        eq(first.body.ok, true)
        eq(first.body.liked, true)
        eq(first.body.count, 1)
        eq(captured.filter((c) => c.kind === 'toggle_submission_like').length, 1)

        const second = await post(JSON.stringify({ action: 'toggle-like', ...target }))
        eq(second.status, 200)
        eq(second.body.liked, false)
        eq(second.body.count, 0)
      }
    )

    await t.step(
      'toggle-comment-like: no host code, toggles off on the second call, count follows',
      async () => {
        captured.length = 0
        commentLikes.clear()
        const first = await post(
          JSON.stringify({ action: 'toggle-comment-like', personId: UUID, commentId: COMMENT_ID })
        )
        eq(first.status, 200)
        eq(first.body.ok, true)
        eq(first.body.liked, true)
        eq(first.body.count, 1)
        eq(first.body.commentId, COMMENT_ID)
        deq(captured.find((c) => c.kind === 'toggle_comment_like')?.body, {
          p_person: UUID,
          p_comment: COMMENT_ID,
        })

        const second = await post(
          JSON.stringify({ action: 'toggle-comment-like', personId: UUID, commentId: COMMENT_ID })
        )
        eq(second.status, 200)
        eq(second.body.liked, false)
        eq(second.body.count, 0)
      }
    )

    await t.step('toggle-comment-like: malformed ids never reach the RPC', async () => {
      captured.length = 0
      for (const [personId, commentId] of [
        ['nope', COMMENT_ID],
        [UUID, 'nope'],
      ]) {
        const { status, body } = await post(
          JSON.stringify({ action: 'toggle-comment-like', personId, commentId })
        )
        eq(status, 400)
        ok(String(body.error).includes('uuid'))
      }
      eq(captured.length, 0)
    })

    await t.step(
      'toggle-emoji-reaction: no host code, toggles off on the same emoji, counts follow',
      async () => {
        captured.length = 0
        emojiReactions.clear()
        const first = await post(
          JSON.stringify({
            action: 'toggle-emoji-reaction',
            personId: UUID,
            submissionId: UUID,
            emoji: '🔥',
          })
        )
        eq(first.status, 200)
        eq(first.body.ok, true)
        eq(first.body.action, 'toggle-emoji-reaction')
        eq(first.body.submissionId, UUID)
        eq(first.body.emoji, '🔥')
        deq(first.body.counts, [{ emoji: '🔥', count: 1 }])
        deq(captured.find((c) => c.kind === 'toggle_submission_emoji_reaction')?.body, {
          p_person: UUID,
          p_submission: UUID,
          p_emoji: '🔥',
        })

        // A different allowed emoji switches in place: still one reaction.
        const switched = await post(
          JSON.stringify({
            action: 'toggle-emoji-reaction',
            personId: UUID,
            submissionId: UUID,
            emoji: '🎉',
          })
        )
        eq(switched.status, 200)
        eq(switched.body.emoji, '🎉')
        deq(switched.body.counts, [{ emoji: '🎉', count: 1 }])

        // The same emoji again toggles off and reports the empty tally.
        const off = await post(
          JSON.stringify({
            action: 'toggle-emoji-reaction',
            personId: UUID,
            submissionId: UUID,
            emoji: '🎉',
          })
        )
        eq(off.status, 200)
        eq(off.body.emoji, null)
        deq(off.body.counts, [])
      }
    )

    await t.step('toggle-emoji-reaction: unknown emoji is a 400 before the RPC', async () => {
      captured.length = 0
      for (const emoji of ['🚀', 'heart', '', '❤']) {
        const { status, body } = await post(
          JSON.stringify({
            action: 'toggle-emoji-reaction',
            personId: UUID,
            submissionId: UUID,
            emoji,
          })
        )
        eq(status, 400, emoji)
        ok(String(body.error).includes('reaction emoji'), emoji)
      }
      eq(captured.length, 0)
    })

    await t.step('toggle-emoji-reaction: malformed ids never reach the RPC', async () => {
      captured.length = 0
      const { status, body } = await post(
        JSON.stringify({
          action: 'toggle-emoji-reaction',
          personId: 'nope',
          submissionId: UUID,
          emoji: '🔥',
        })
      )
      eq(status, 400)
      ok(String(body.error).includes('uuid'))
      eq(captured.length, 0)
    })

    await t.step('toggle-emoji-reaction: unknown person/submission is a 404', async () => {
      const badPerson = await post(
        JSON.stringify({
          action: 'toggle-emoji-reaction',
          personId: UNKNOWN,
          submissionId: UUID,
          emoji: '🔥',
        })
      )
      eq(badPerson.status, 404)
      ok(String(badPerson.body.error).includes('Person not found'))
      const badSubmission = await post(
        JSON.stringify({
          action: 'toggle-emoji-reaction',
          personId: UUID,
          submissionId: UNKNOWN,
          emoji: '🔥',
        })
      )
      eq(badSubmission.status, 404)
      ok(String(badSubmission.body.error).includes('Submission not found'))
    })

    await t.step('toggle-like/add-comment: malformed ids never reach the RPC', async () => {
      captured.length = 0
      for (const action of ['toggle-like', 'add-comment']) {
        const { status, body } = await post(
          JSON.stringify({
            action,
            personId: 'nope',
            submissionId: UUID,
            body: 'hello',
          })
        )
        eq(status, 400, action)
        ok(String(body.error).includes('uuid'), action)
      }
      eq(captured.length, 0)
    })

    await t.step(
      'add-comment: trims the body, returns the row, rejects 0/501 before the RPC',
      async () => {
        captured.length = 0
        const okBody = await post(
          JSON.stringify({
            action: 'add-comment',
            ...target,
            body: '  Nice one!  ',
          })
        )
        eq(okBody.status, 200)
        eq(okBody.body.ok, true)
        eq(okBody.body.comment.id, COMMENT_ID)
        eq(okBody.body.comment.body, 'Nice one!')
        const sent = captured.find((c) => c.kind === 'add_submission_comment')
        deq(sent?.body, { p_person: UUID, p_submission: UUID, p_body: 'Nice one!' })

        for (const body of ['', '   ', 'x'.repeat(501)]) {
          const { status, body: res } = await post(
            JSON.stringify({ action: 'add-comment', ...target, body })
          )
          eq(status, 400)
          ok(String(res.error).includes('1–500'))
        }
        eq(captured.filter((c) => c.kind === 'add_submission_comment').length, 1)
      }
    )

    await t.step(
      'delete-comment: own comment succeeds; another author is 403; missing is 404',
      async () => {
        captured.length = 0
        commentDeleteError = null
        const own = await post(
          JSON.stringify({ action: 'delete-comment', personId: UUID, commentId: COMMENT_ID })
        )
        eq(own.status, 200)
        eq(own.body.commentId, COMMENT_ID)
        deq(captured.find((c) => c.kind === 'delete_submission_comment')?.body, {
          p_person: UUID,
          p_comment: COMMENT_ID,
        })

        commentDeleteError = { message: 'You can only delete your own comments', code: 'P17AU' }
        const foreign = await post(
          JSON.stringify({ action: 'delete-comment', personId: UUID, commentId: COMMENT_ID })
        )
        eq(foreign.status, 403)
        ok(String(foreign.body.error).includes('own comments'))

        commentDeleteError = { message: 'Comment not found', code: 'P0002' }
        const missing = await post(
          JSON.stringify({ action: 'delete-comment', personId: UUID, commentId: COMMENT_ID })
        )
        eq(missing.status, 404)
        commentDeleteError = null
      }
    )

    await t.step(
      'rate limits: the denied bucket is a 429 and no write reaches the RPC',
      async () => {
        captured.length = 0
        deniedLimitKey = `add-comment:${UUID}`
        try {
          const { status, body } = await post(
            JSON.stringify({
              action: 'add-comment',
              ...target,
              body: 'Spam',
            })
          )
          eq(status, 429)
          ok(String(body.error).includes('Too many comments'))
          eq(captured.length, 0)
        } finally {
          deniedLimitKey = null
        }
      }
    )

    await t.step('unknown person/submission is a 404 (P0002), not a raw 400', async () => {
      for (const [action, extra] of [
        ['toggle-like', {}],
        ['add-comment', { body: 'hello' }],
      ] as const) {
        const badPerson = await post(
          JSON.stringify({
            action,
            personId: UNKNOWN,
            submissionId: UUID,
            ...extra,
          })
        )
        eq(badPerson.status, 404, `${action} unknown person`)
        ok(String(badPerson.body.error).includes('Person not found'), action)
        const badSubmission = await post(
          JSON.stringify({
            action,
            personId: UUID,
            submissionId: UNKNOWN,
            ...extra,
          })
        )
        eq(badSubmission.status, 404, `${action} unknown submission`)
        ok(String(badSubmission.body.error).includes('Submission not found'), action)
      }

      const badPerson = await post(
        JSON.stringify({ action: 'toggle-comment-like', personId: UNKNOWN, commentId: COMMENT_ID })
      )
      eq(badPerson.status, 404, 'toggle-comment-like unknown person')
      ok(String(badPerson.body.error).includes('Person not found'))
      const badComment = await post(
        JSON.stringify({ action: 'toggle-comment-like', personId: UUID, commentId: UNKNOWN })
      )
      eq(badComment.status, 404, 'toggle-comment-like unknown comment')
      ok(String(badComment.body.error).includes('Comment not found'))
    })

    await t.step(
      'add-comment counts code points, not UTF-16 units (300 emoji pass, 501 fail)',
      async () => {
        captured.length = 0
        const accepted = await post(
          JSON.stringify({
            action: 'add-comment',
            ...target,
            body: '😀'.repeat(300),
          })
        )
        eq(accepted.status, 200)
        const sent = captured.find((c) => c.kind === 'add_submission_comment')
        eq([...(sent!.body as { p_body: string }).p_body].length, 300)
        const rejected = await post(
          JSON.stringify({
            action: 'add-comment',
            ...target,
            body: '😀'.repeat(501),
          })
        )
        eq(rejected.status, 400)
        ok(String(rejected.body.error).includes('1–500'))
      }
    )

    await t.step(
      'delete-person: a like or comment is an artifact and blocks the delete (409)',
      async () => {
        for (const artifact of ['reactions', 'comments'] as const) {
          personArtifact = artifact
          try {
            const { status, body } = await post(
              JSON.stringify({ action: 'delete-person', personId: UUID }),
              host
            )
            eq(status, 409, artifact)
            ok(String(body.error).includes('likes, or comments'), artifact)
          } finally {
            personArtifact = null
          }
        }
        const clear = await post(JSON.stringify({ action: 'delete-person', personId: UUID }), host)
        eq(clear.status, 200)
      }
    )
  }
)

Deno.test('host-op edge routing: P-1550 frostbyte-test', async (t) => {
  await waitForEdge()
  const host = { 'x-host-code': HOST_CODE }

  await t.step('requires the host code', async () => {
    frostbyteClock = null
    eq((await post(JSON.stringify({ action: 'frostbyte-test' }))).status, 401)
  })

  await t.step('refuses before the clock starts', async () => {
    frostbyteClock = null
    narratorTicks = []
    const { status, body } = await post(JSON.stringify({ action: 'frostbyte-test' }), host)
    eq(status, 409)
    eq(body.error, 'Start the game clock first. Frostbyte only posts while the game runs.')
  })

  await t.step('posts a narrator row strictly below zero', async () => {
    frostbyteClock = '2026-12-24T12:00:00Z'
    narratorTicks = [15, 30]
    captured.length = 0
    const { status, body } = await post(JSON.stringify({ action: 'frostbyte-test' }), host)
    eq(status, 200)
    eq(body.ok, true)
    eq(body.tick, -1, 'below wrap-up tick 0, not below the lowest game tick')
    eq(captured.length, 1)
    eq(captured[0].kind, 'narrator_posts.insert')
    const row = captured[0].body as { tick: number; body: string; game_start: string }
    eq(row.tick, -1)
    ok(row.body.startsWith('Frostbyte test'), 'the body names itself a test')
    eq(row.game_start, frostbyteClock)
  })

  await t.step('an empty narrator table takes the first test tick', async () => {
    narratorTicks = []
    const { status, body } = await post(JSON.stringify({ action: 'frostbyte-test' }), host)
    eq(status, 200)
    eq(body.tick, -1)
  })

  await t.step('repeated test posts stay negative and never reach tick 0', async () => {
    frostbyteClock = '2026-12-24T12:00:00Z'
    narratorTicks = [10, 20]
    const ticks: number[] = []
    for (let i = 0; i < 12; i++) {
      const { status, body } = await post(JSON.stringify({ action: 'frostbyte-test' }), host)
      eq(status, 200)
      ticks.push(body.tick)
    }
    deq(
      ticks,
      [-1, -2, -3, -4, -5, -6, -7, -8, -9, -10, -11, -12],
      'each test takes the next tick below zero'
    )
    ok(
      ticks.every((tick) => tick < 0),
      'no test post claims wrap-up tick 0 or a positive game-clock tick'
    )
    ok(!narratorTicks.includes(0), 'wrap-up tick 0 is still free')
    eq(narratorTicks.filter((tick) => tick === 10).length, 1, 'game ticks are untouched')
  })
})

Deno.test('host-op edge routing: P-1566/P-1567 media archive sweep', async (t) => {
  await waitForEdge()
  const host = { 'x-host-code': HOST_CODE, 'x-host-instance': 'inst-media' }

  await t.step('a running game refuses the sweep', async () => {
    resetStorage()
    frostbyteClock = '2026-12-23T18:00:00Z'
    frostbyteEndedAt = null
    storageBucket('images').set('evidence/live/photo.jpg', { size: 10, mimetype: 'image/jpeg' })
    try {
      const { status, body } = await post(JSON.stringify({ action: 'archive-media' }), host)
      eq(status, 409)
      eq(body.code, 'game_running')
      eq(body.ok, false)
      ok(String(body.error).includes('after results are finalised'), String(body.error))
      eq(storageMoves.length, 0, 'no blob may move while the game runs')
      ok(
        storageBucket('images').has('evidence/live/photo.jpg'),
        'live feed and task URLs keep their evidence'
      )
    } finally {
      frostbyteClock = null
      frostbyteEndedAt = null
    }
  })

  await t.step('a stopped clock preserves evidence for voting until results finalise', async () => {
    resetStorage()
    frostbyteClock = '2026-12-23T18:00:00Z'
    frostbyteEndedAt = '2026-12-23T19:40:00Z'
    storageBucket('images').set('evidence/aaa/photo.jpg', { size: 10, mimetype: 'image/jpeg' })
    try {
      const pending = await post(JSON.stringify({ action: 'archive-media' }), host)
      eq(pending.status, 409)
      eq(pending.body.code, 'results_not_finalised')
      eq(storageMoves.length, 0)
      resultsFinalisedAt = '2026-12-23T19:52:00Z'
      const { status, body } = await post(JSON.stringify({ action: 'archive-media' }), host)
      eq(status, 200)
      eq(body.moved, 1)
    } finally {
      frostbyteClock = null
      frostbyteEndedAt = null
      resultsFinalisedAt = null
    }
  })

  await t.step('archive-media is host-only', async () => {
    resetStorage()
    storageBucket('images').set('evidence/aaa/photo.jpg', { size: 10, mimetype: 'image/jpeg' })
    const denied = await post(JSON.stringify({ action: 'archive-media' }))
    eq(denied.status, 401)
    eq(storageMoves.length, 0)
    ok(storageBucket('images').has('evidence/aaa/photo.jpg'), 'nothing moved without the code')
  })

  await t.step('moves every evidence blob into one dated folder', async () => {
    resetStorage()
    storageBucket('images').set('evidence/aaa/photo.jpg', { size: 2048, mimetype: 'image/jpeg' })
    storageBucket('media').set('evidence/bbb/video', { size: 4096, mimetype: 'video/webm' })

    const { status, body } = await post(JSON.stringify({ action: 'archive-media' }), host)
    eq(status, 200)
    eq(body.ok, true)
    eq(body.action, 'archive-media')
    eq(body.moved, 2)
    eq(body.failed.length, 0)
    ok(
      /^archive\/\d{4}-\d{2}-\d{2}T\d{4}Z$/.test(String(body.folder)),
      `dated archive folder: ${body.folder}`
    )
    deq(storageMoves.map((move) => `${move.bucketId}:${move.destinationKey}`).sort(), [
      `images:${body.folder}/evidence/aaa/photo.jpg`,
      `media:${body.folder}/evidence/bbb/video`,
    ])
    // The response is the phone download list: both buckets, sizes, and types.
    deq(
      body.files.map((file: { bucket: string; path: string; size: number }) => [
        file.bucket,
        file.path,
        file.size,
      ]),
      [
        ['images', `${body.folder}/evidence/aaa/photo.jpg`, 2048],
        ['media', `${body.folder}/evidence/bbb/video`, 4096],
      ]
    )

    // A second sweep moves nothing and still returns the archived list, so a
    // retried download tap is safe.
    const again = await post(JSON.stringify({ action: 'archive-media' }), host)
    eq(again.status, 200)
    eq(again.body.moved, 0)
    eq(again.body.folder, body.folder)
    eq(again.body.files.length, 2)
    eq(storageMoves.length, 2)
  })

  await t.step('an earlier game folder is never in the download list', async () => {
    resetStorage()
    const old = 'archive/2026-11-01T1200Z'
    storageBucket('images').set(`${old}/evidence/old/photo.jpg`, {
      size: 10,
      mimetype: 'image/jpeg',
    })
    storageBucket('images').set('evidence/new/photo.jpg', { size: 10, mimetype: 'image/jpeg' })

    const { status, body } = await post(JSON.stringify({ action: 'archive-media' }), host)
    eq(status, 200)
    eq(body.moved, 1)
    deq(
      body.files.map((file: { path: string }) => file.path),
      [`${body.folder}/evidence/new/photo.jpg`],
      'only the reported folder'
    )
  })

  await t.step('a restart (scoring-start force) sweeps the wiped game', async () => {
    resetStorage()
    storageBucket('media').set('evidence/ggg/video', { size: 10, mimetype: 'video/webm' })
    const { status, body } = await post(
      JSON.stringify({
        action: 'scoring-start',
        force: true,
        bypassExportGuard: true,
        startLat: 51.5,
        startLng: -0.12,
        softLimitMinutes: 60,
        hardLimitMinutes: 90,
      }),
      host
    )
    eq(status, 200)
    eq(body.restarted, true)
    eq(body.media.moved, 1)
    ok(/^archive\/\d{4}-\d{2}-\d{2}T\d{4}Z$/.test(String(body.media.folder)), 'dated folder')
    eq(storageMoves.length, 1)
    eq(storageMoves[0].sourceKey, 'evidence/ggg/video')
  })

  await t.step('a rejected move is reported without failing the sweep', async () => {
    resetStorage()
    storageBucket('images').set('evidence/aaa/photo.jpg', { size: 10, mimetype: 'image/jpeg' })
    storageBucket('images').set('evidence/bbb/photo.jpg', { size: 10, mimetype: 'image/jpeg' })
    storageFailMoves.add('evidence/bbb/photo.jpg')

    const { status, body } = await post(JSON.stringify({ action: 'archive-media' }), host)
    eq(status, 200)
    eq(body.ok, true)
    eq(body.moved, 1)
    eq(body.failed.length, 1)
    eq(body.failed[0].path, 'evidence/bbb/photo.jpg')
    eq(body.failed[0].bucket, 'images')
    ok(String(body.failed[0].error).includes('Object not found'), 'the storage error text is kept')
    ok(
      storageBucket('images').has('evidence/bbb/photo.jpg'),
      'the rejected object stays for the next sweep'
    )
  })

  await t.step('reset-game archives media after the reset commits', async () => {
    resetStorage()
    storageBucket('images').set('evidence/ccc/photo.jpg', { size: 10, mimetype: 'image/jpeg' })
    captured.length = 0
    storedResetError = null

    const { status, body } = await post(JSON.stringify({ action: 'reset-game' }), host)
    eq(status, 200)
    eq(body.ok, true)
    eq(body.phase, 'idle')
    eq(captured.length, 1, 'the reset RPC still runs exactly once')
    eq(captured[0].kind, 'reset_stored_game')
    eq(body.media.moved, 1)
    eq(body.media.files.length, 1)
    ok(/^archive\/\d{4}-\d{2}-\d{2}T\d{4}Z$/.test(String(body.media.folder)), 'dated folder')
    eq(storageMoves.length, 1)
    eq(storageMoves[0].sourceKey, 'evidence/ccc/photo.jpg')
  })

  await t.step('a guarded reset (P17IX) leaves the bucket untouched', async () => {
    resetStorage()
    storageBucket('images').set('evidence/ddd/photo.jpg', { size: 10, mimetype: 'image/jpeg' })
    storedResetError = {
      message:
        'Results were not exported after the game ended — export first, or call reset with force',
      code: 'P17IX',
    }
    try {
      const { status, body } = await post(JSON.stringify({ action: 'reset-game' }), host)
      eq(status, 409)
      eq(body.code, 'results_not_exported')
      eq(body.media, undefined, 'a refused reset must not touch the media buckets')
      eq(storageMoves.length, 0)
      ok(
        storageBucket('images').has('evidence/ddd/photo.jpg'),
        'live posts keep their evidence when the reset is refused'
      )
    } finally {
      storedResetError = null
    }
  })

  await t.step('clock-reset with wipe archives the orphaned evidence', async () => {
    resetStorage()
    storageBucket('media').set('evidence/eee/video', { size: 10, mimetype: 'video/webm' })
    clockResetError = null

    const { status, body } = await post(JSON.stringify({ action: 'clock-reset', wipe: true }), host)
    eq(status, 200)
    eq(body.wiped, true)
    eq(body.media.moved, 1)
    eq(storageMoves.length, 1)

    // Without the wipe the clock clears but the submissions still point at
    // their evidence, so nothing moves.
    storageBucket('media').set('evidence/fff/video', { size: 10, mimetype: 'video/webm' })
    const noWipe = await post(JSON.stringify({ action: 'clock-reset' }), host)
    eq(noWipe.status, 200)
    eq(noWipe.body.media, null)
    eq(storageMoves.length, 1)
  })

  // P-1611: the phone gets ONE file. The zip is streamed by the edge from
  // the archived folder, so the download is a single navigation.
  async function archivedFolder(): Promise<string> {
    resetStorage()
    zipLabelQueries.length = 0
    storageBucket('images').set(`evidence/${ZIP_PHOTO_ID}/photo.jpg`, {
      size: 10,
      mimetype: 'image/jpeg',
      body: 'jpeg-bytes',
    })
    storageBucket('images').set(`evidence/${ZIP_COLLIDING_ID}/photo.jpg`, {
      size: 10,
      mimetype: 'image/jpeg',
      body: 'other-jpeg',
    })
    storageBucket('media').set(`evidence/${ZIP_VIDEO_ID}/video`, {
      size: 12,
      mimetype: 'video/webm',
      body: 'webm-bytes',
    })
    const { status, body } = await post(JSON.stringify({ action: 'archive-media' }), host)
    eq(status, 200)
    return String(body.folder)
  }

  function zipUrl(folder: string): string {
    return `http://localhost:${EDGE_PORT}/?action=media-zip&folder=${encodeURIComponent(folder)}`
  }

  const photoName = 'snow-bells-team-selfie-eva-11111111.jpg'
  const collidingName = 'snow-bells-team-selfie-eva-11111111-2.jpg'
  const videoName = 'video-22222222.webm'
  const zipFilter = `in.(${ZIP_PHOTO_ID},${ZIP_COLLIDING_ID},${ZIP_VIDEO_ID})`

  await t.step('the whole folder leaves as one zip', async () => {
    const folder = await archivedFolder()
    const res = await fetch(zipUrl(folder))
    eq(res.status, 200)
    eq(res.headers.get('content-type'), 'application/zip')
    eq(
      res.headers.get('content-disposition'),
      `attachment; filename="christmas-quest-media-${folder.replace('archive/', '')}.zip"`
    )
    eq(res.headers.get('access-control-allow-origin'), '*', 'the panel can read the header')
    const entries = unzipSync(new Uint8Array(await res.arrayBuffer()))
    ok(
      Object.keys(entries).every((name) => !/[/\\]/.test(name)),
      'all entries are at the root'
    )
    deq(Object.keys(entries).sort(), [collidingName, photoName, videoName])
    eq(new TextDecoder().decode(entries[photoName]), 'jpeg-bytes')
    eq(new TextDecoder().decode(entries[collidingName]), 'other-jpeg')
    eq(new TextDecoder().decode(entries[videoName]), 'webm-bytes')
    deq(zipLabelQueries, [zipFilter], 'one submission lookup for the download')
  })

  await t.step('the plan names the one download and proves the folder', async () => {
    const folder = await archivedFolder()
    const { status, body } = await post(JSON.stringify({ action: 'media-zip', folder }), host)
    eq(status, 200)
    eq(body.action, 'media-zip')
    eq(body.folder, folder)
    eq(body.filename, `christmas-quest-media-${folder.replace('archive/', '')}.zip`)
    deq(
      body.files.map(({ path, entryName }: { path: string; entryName: string }) => [
        path,
        entryName,
      ]),
      [
        [`${folder}/evidence/${ZIP_PHOTO_ID}/photo.jpg`, photoName],
        [`${folder}/evidence/${ZIP_COLLIDING_ID}/photo.jpg`, collidingName],
        [`${folder}/evidence/${ZIP_VIDEO_ID}/video`, videoName],
      ]
    )
    deq(zipLabelQueries, [zipFilter], 'one submission lookup for the plan')
    eq(body.failed.length, 0)
  })

  await t.step('the plan refuses an unknown or empty folder', async () => {
    const folder = await archivedFolder()
    const bad = await post(JSON.stringify({ action: 'media-zip', folder: 'archive/../etc' }), host)
    eq(bad.status, 404)
    eq(bad.body.error, 'Unknown archive folder')
    const empty = await post(
      JSON.stringify({ action: 'media-zip', folder: 'archive/2026-11-01T1200Z' }),
      host
    )
    eq(empty.status, 404)
    eq(empty.body.error, 'No archived media in that folder')
    deq(zipLabelQueries, [], 'unknown and empty folders do not query submissions')
    ok(folder, 'the swept folder still plans')
  })

  await t.step('media-zip is host-only', async () => {
    const folder = await archivedFolder()
    const denied = await post(JSON.stringify({ action: 'media-zip', folder }))
    eq(denied.status, 401)
  })

  await t.step('unavailable submission labels do not stop the download', async () => {
    const folder = await archivedFolder()
    zipLabelsUnavailable = true
    try {
      const res = await fetch(zipUrl(folder))
      eq(res.status, 200)
      const entries = unzipSync(new Uint8Array(await res.arrayBuffer()))
      deq(Object.keys(entries).sort(), ['photo-11111111-2.jpg', 'photo-11111111.jpg', videoName])
    } finally {
      zipLabelsUnavailable = false
    }
  })

  await t.step('the zip route refuses a folder that is not an archive stamp', async () => {
    const folder = await archivedFolder()
    eq((await fetch(zipUrl('archive/../etc'))).status, 404)
    eq((await fetch(zipUrl('evidence'))).status, 404)
    eq((await fetch(zipUrl('archive/2026-11-01T1200Z'))).status, 404, 'nothing in that folder')
    eq((await fetch(zipUrl(folder))).status, 200, 'the swept folder still downloads')
  })

  await t.step('an unreadable object is reported inside the zip, never fatal', async () => {
    const folder = await archivedFolder()
    storageFailReads.add(`media:${folder}/evidence/${ZIP_VIDEO_ID}/video`)
    const entries = unzipSync(new Uint8Array(await (await fetch(zipUrl(folder))).arrayBuffer()))
    deq(Object.keys(entries).sort(), ['failed-files.txt', collidingName, photoName])
    const report = new TextDecoder().decode(entries['failed-files.txt'])
    ok(report.includes(videoName), report)
    ok(report.includes(`${folder}/evidence/${ZIP_VIDEO_ID}/video`), report)
    ok(report.includes('HTTP 404'), report)
  })
})

// Stop servers after tests settle.
globalThis.addEventListener('unload', () => {
  try {
    mock.shutdown()
  } catch {
    /* noop */
  }
  try {
    proc.kill()
  } catch {
    /* noop */
  }
})
