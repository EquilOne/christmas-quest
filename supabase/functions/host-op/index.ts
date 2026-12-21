import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { bugReportAction, readHostBody, REPORT_BODY_LIMIT, HOST_BODY_LIMIT } from './bug-reports.ts'
import { normalizePersonName, personNameKey } from '../_shared/person-name.ts'
import {
  isTeamColor,
  isTeamMascot,
  MAX_TEAMS,
  MIN_TEAMS,
  nextTeamMascot,
  normalizeTeamName,
  randomTeamMascot,
  TEAM_COLORS,
  TEAM_MASCOTS,
  TEAM_MASCOT_LABELS,
  TEAM_NAME_MAX,
  teamDisplayName,
  validateTeamIdentity,
} from '../_shared/team-identity.ts'
import { withScoreboard, type ResultsDocument } from '../_shared/results.ts'
import { archiveMedia, type MediaArchive, type MediaBucket } from './media-archive.ts'
import { isArchiveFolder, planMediaZip, type ArchiveReadPort, zipArchive } from './media-zip.ts'
import { parsePushSubscription, pushEndpoint } from '../_shared/push-subscription.ts'
import { isReactionEmoji } from '../_shared/reaction-emoji.ts'

// Service-role key lives ONLY here (function env), never in the static bundle.
const HOST_CODE = Deno.env.get('HOST_CODE') ?? ''
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

// #40: server-side host-push authorization deadline, aligned with the
// client's one-hour sliding host code: the client reports its REMAINING
// login time on save and touch, the server caps it at this ceiling, and
// delivery drops host-only events past the deadline — fail-closed for the
// expiry and offline-Lock cases where the device cannot demote itself.
const HOST_PUSH_TTL_MS = 60 * 60 * 1000

// The deadline is stamped from the client's remaining time at SERVER arrival,
// so network transit would otherwise extend it past the original client
// expiry by the transit time. A fixed conservative allowance is subtracted —
// it matches the client's own 10s call timeout, so every request that could
// complete reports a remaining time that still bounds the deadline, and a
// slower one is aborted and retried by the client anyway. The allowance is
// deliberately conservative-early: the deadline may expire up to this much
// before the client login, never after it.
const HOST_PUSH_TRANSIT_MARGIN_MS = 10_000

// The client reports the code's remaining time on its own clock (skew-free
// as a duration). The server caps it: never above the one-hour ceiling, never
// below zero minus the transit allowance, and a missing or invalid report is
// immediately expired (fail-closed).
function hostPushDeadline(ttlMs: unknown): string {
  const reported =
    typeof ttlMs === 'number' && Number.isFinite(ttlMs)
      ? Math.max(0, Math.min(ttlMs, HOST_PUSH_TTL_MS))
      : 0
  const remaining = Math.max(0, reported - HOST_PUSH_TRANSIT_MARGIN_MS)
  return new Date(Date.now() + remaining).toISOString()
}

const RULE_TYPES = ['sweep_category', 'manual', 'vote'] as const

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-host-code, x-host-instance',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Expose-Headers': 'Retry-After, Content-Disposition',
}

function json(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', ...headers },
  })
}

function fail(error: string, status = 400): Response {
  return json({ ok: false, error }, status)
}

function resultsNotFinalised(error: string): Response {
  return json({ ok: false, error, code: 'results_not_finalised' }, 409)
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// Constant-time-ish compare: a family game, not a bank — but free to do right.
// The code must be long: M2 documents a >=12-char requirement and a shared
// 10-fails-per-minute global lockout (rate_limit table, see migration).
function hostCodeMatches(presented: string): boolean {
  if (!HOST_CODE || presented.length !== HOST_CODE.length) return false
  let diff = 0
  for (let i = 0; i < HOST_CODE.length; i++) {
    diff |= presented.charCodeAt(i) ^ HOST_CODE.charCodeAt(i)
  }
  return diff === 0
}

function isUuid(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
  )
}

function isStr(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && v.trim().length >= min && v.trim().length <= max
}

function isInt(v: unknown, min = 0): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min
}

const DIFFICULTIES = ['easy', 'medium', 'hard'] as const
const TIEBREAKS = ['earliest', 'latest'] as const
const RETURN_TASK_ROLE_ERROR = 'The return task role is set by the game seed'

function isNum(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
}

// P-1586: Frostbyte cadence, shared by every pre-game settings writer so the
// bound can never drift between them.
const FROSTBYTE_INTERVAL_ERROR =
  'frostbyteIntervalMinutes must be a whole number of minutes between 1 and 60'

function frostbyteIntervalPatch(v: unknown): number | string {
  return isInt(v, 1) && v <= 60 ? v : FROSTBYTE_INTERVAL_ERROR
}

interface TaskDef {
  title: string
  description: string
  category: string
  difficulty: string
  points: number
  lat: number | null
  lng: number | null
  /** P-1527 task roles. `null` = omitted (keep the existing row's value). */
  is_return: boolean | null
  first_team: boolean | null
  votable: boolean | null
}

// Shared shape for create-task and the replace-tasks bulk action — same task
// shape as config/game.json.
function validateTaskDef(raw: unknown): { def?: TaskDef; error?: string } {
  if (typeof raw !== 'object' || raw === null) return { error: 'each task must be an object' }
  const t = raw as Record<string, unknown>
  if (!isStr(t.title, 1, 80)) return { error: 'title must be 1–80 characters' }
  if (t.description != null && !isStr(t.description, 0, 500)) {
    return { error: 'description must be ≤500 characters' }
  }
  if (!isStr(t.category, 1, 40)) return { error: 'category must be 1–40 characters' }
  if (typeof t.difficulty !== 'string' || !DIFFICULTIES.includes(t.difficulty as never)) {
    return { error: `difficulty must be one of: ${DIFFICULTIES.join(', ')}` }
  }
  if (!isInt(t.points, 0) || (t.points as number) > 1000) {
    return { error: 'points must be an integer between 0 and 1000' }
  }
  if (t.lat != null && !isNum(t.lat, -90, 90)) return { error: 'lat must be between -90 and 90' }
  if (t.lng != null && !isNum(t.lng, -180, 180))
    return { error: 'lng must be between -180 and 180' }
  // P-1527: the flags are part of the task shape (bulk replace carries them).
  // An absent flag is null = "keep the existing value" in replace-tasks and
  // defaults to false on create. A task cannot be both.
  if (t.is_return != null && typeof t.is_return !== 'boolean') {
    return { error: 'is_return must be a boolean' }
  }
  if (t.first_team != null && typeof t.first_team !== 'boolean') {
    return { error: 'first_team must be a boolean' }
  }
  if (t.votable != null && typeof t.votable !== 'boolean') {
    return { error: 'votable must be a boolean' }
  }
  if (t.is_return === true && t.first_team === true) {
    return { error: 'a task cannot be both the return task and a first-mover task' }
  }
  return {
    def: {
      title: (t.title as string).trim(),
      description: typeof t.description === 'string' ? t.description.trim() : '',
      category: (t.category as string).trim(),
      difficulty: t.difficulty as string,
      points: t.points as number,
      lat: (t.lat as number) ?? null,
      lng: (t.lng as number) ?? null,
      is_return: typeof t.is_return === 'boolean' ? t.is_return : null,
      first_team: typeof t.first_team === 'boolean' ? t.first_team : null,
      votable: typeof t.votable === 'boolean' ? t.votable : null,
    },
  }
}

// 4-letter join codes: random A–Z, retried until unique.
async function generateJoinCode(admin: SupabaseClient): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const code = Array.from(crypto.getRandomValues(new Uint8Array(4)))
      .map((b) => String.fromCharCode(65 + (b % 26)))
      .join('')
    const { data } = await admin.from('teams').select('id').eq('join_code', code)
    if (!data?.length) return code
  }
  throw new Error('Could not generate a unique join code')
}

// Colors for teams added by set-team-count: picked in order, skipping any
// already in use. Mascots follow the same rule (nextTeamMascot), so a resize
// never duplicates a mascot and the Nth added team is predictable.
function nextTeamColor(usedColors: Set<string>): string {
  return TEAM_COLORS.find((color) => !usedColors.has(color)) ?? TEAM_COLORS[0]
}

// Shared removal guard for delete-team and set-team-count: a team with
// members, submissions, or bonus awards participates in scoring/history and
// cannot be dropped (evidence_intents cascades, bug_reports null out).
// Returns a message naming the first blocking team, or null when all clear.
// Teams are referenced by NAME (color fallback) — never by join code, which
// is host setup data that must not leak into player-visible error strings.
async function teamRemovalBlocker(
  admin: SupabaseClient,
  teams: { id: string; name: string | null; color: string }[],
  checkMembers = true
): Promise<string | null> {
  for (const team of teams) {
    const [{ data: members }, { data: subs }, { data: awards }] = await Promise.all([
      checkMembers
        ? admin.from('people').select('id').eq('team_id', team.id).limit(1).throwOnError()
        : { data: null },
      admin.from('submissions').select('id').eq('team_id', team.id).limit(1).throwOnError(),
      admin.from('bonus_awards').select('id').eq('team_id', team.id).limit(1).throwOnError(),
    ])
    if (members?.length)
      return `${teamDisplayName(team)} still has members — move or remove them first`
    if (subs?.length)
      return `${teamDisplayName(team)} has submissions — they must be preserved for scoring`
    if (awards?.length)
      return `${teamDisplayName(team)} has bonus awards — they must be preserved for scoring`
  }
  return null
}

interface HostRequest {
  action?: unknown
  [k: string]: unknown
}

interface AwardInput {
  bonusId?: unknown
  teamId?: unknown
  submissionId?: unknown
}

function normalizeAward(
  a: unknown
): { bonusId: string; teamId: string; submissionId: string | null } | null {
  if (typeof a !== 'object' || a === null) return null
  const r = a as AwardInput
  if (!isUuid(r.bonusId) || !isUuid(r.teamId)) return null
  if (r.submissionId != null && !isUuid(r.submissionId)) return null
  return { bonusId: r.bonusId, teamId: r.teamId, submissionId: r.submissionId ?? null }
}

// M9: vote bonus config validation — task must exist, judged must be a bool,
// tiebreak must be a known value.
async function validateVoteConfig(
  admin: SupabaseClient,
  config: Record<string, unknown>
): Promise<Response | null> {
  const taskId = config.task_id
  if (!isUuid(taskId)) return fail('vote bonus config.task_id must be a task uuid')
  const { data: task, error } = await admin
    .from('tasks')
    .select('votable')
    .eq('id', taskId)
    .maybeSingle()
  if (error) return fail('Could not check the vote task. Try again.', 503)
  if (!task) return fail('vote bonus config.task_id must reference an existing task', 409)
  if (typeof config.judged !== 'boolean') {
    return fail('vote bonus config.judged must be a boolean')
  }
  if (config.tiebreak != null && !TIEBREAKS.includes(config.tiebreak as never)) {
    return fail(`vote bonus config.tiebreak must be one of: ${TIEBREAKS.join(', ')}`)
  }
  if (!config.judged && !task.votable) {
    return fail('Pick a votable task or turn on host judging.', 409)
  }
  return null
}

async function validateSweepConfig(
  admin: SupabaseClient,
  config: Record<string, unknown>
): Promise<Response | null> {
  const category = config.category
  const errorText = 'sweep bonus config.category must name an existing category'
  if (typeof category !== 'string' || !category.trim()) return fail(errorText)
  const { data, error } = await admin
    .from('categories')
    .select('name')
    .eq('name', category)
    .maybeSingle()
  if (error) return fail('Could not check the sweep category. Try again.', 503)
  return data ? null : fail(errorText, 409)
}

// P-1528: first_team bonus rows are retired. First-mover is a per-task
// toggle (tasks.first_team, P-1527), not a bonus row — the DB CHECK no
// longer accepts rule_type 'first_team'. Reject it here with an actionable
// message instead of a raw constraint error (insert-bonus entry point;
// update-bonus cannot change rule_type, and seed rejects it before the RPC).
const FIRST_TEAM_RETIRED =
  'First-mover is a per-task toggle (Tasks → first-team), not a bonus row — remove the bonus and set the task flag instead'
const VOTE_BONUS_FROZEN = 'That vote has already opened. Change the bonus before the ballot opens.'

// M1: durable global rate limiting backed by the rate_limit table (atomic
// per-key upsert in the DB). X-Forwarded-For is client-supplied and never
// trusted, so limits are global per tick bucket, not per claimed IP.
async function consumeLimit(
  admin: SupabaseClient,
  key: string,
  max: number,
  windowSecs: number
): Promise<boolean> {
  const { data, error } = await admin.rpc('consume_rate_limit', {
    p_key: key,
    p_max: max,
    p_window_secs: windowSecs,
  })
  if (error) throw new Error(error.message)
  return data === true
}

// P-1550 (#41): deterministic narrator post content for the admin test
// trigger — no LLM call and no claim dance, so it works before the API key
// is configured.
const FROSTBYTE_TEST_BODY =
  'Frostbyte test: the narrator pipeline is live. Real updates will land here while the hunt runs.'

// #13: host-code lockout — per-instance buckets with exempt-success and
// exponential backoff, backed by the host_lockout table (migration
// 20261221000001). The bucket key is the caller's untrusted x-host-instance
// id: anonymous bad attempts from other instances/browsers can never fill
// THIS instance's bucket, and a correct code always succeeds and clears the
// bucket. A global per-minute cap (M1 primitive) stays as the brute-force
// floor — see README for the honest residual exposure.
const HOST_FAIL_THRESHOLD = 20
const HOST_FAIL_EXPIRY_SECS = 600 // 10 clean minutes resets the counter
const HOST_MAX_BACKOFF_SECS = 600

// One atomic statement in SQL (INSERT ... ON CONFLICT ... RETURNING): the
// failure count, its 10-minute clean-window expiry, and the exponential
// backoff all advance together — no read-then-write race can slip through.
// Returns true when this failure armed/re-armed the instance's backoff.
async function recordHostFailure(admin: SupabaseClient, key: string): Promise<boolean> {
  const { data, error } = await admin.rpc('record_host_failure', {
    p_key: key,
    p_threshold: HOST_FAIL_THRESHOLD,
    p_expiry_secs: HOST_FAIL_EXPIRY_SECS,
    p_max_backoff_secs: HOST_MAX_BACKOFF_SECS,
  })
  if (error) throw new Error(error.message)
  return data === true // true = this failure (re)armed the lockout
}

// Exempt-success: a correct code clears its bucket so accumulated failures
// (from earlier bad attempts on this instance) never punish the real host.
async function clearHostFailures(admin: SupabaseClient, key: string): Promise<void> {
  const { error } = await admin.rpc('clear_host_failures', { p_key: key })
  if (error) throw new Error(error.message)
}

// P-1519: team inserts/deletes are refused by the SQL guard while the
// onboarding phase is 'offers'/'draft' OR the game clock is running. This
// pre-flight surfaces a clean 409 and runs the documented force path:
// force=true stops the clock, clears pending evidence reservations, and
// clears the onboarding chain (captains/seats/offers/draft; questions kept)
// via clear_onboarding_for_team_change(p_stop_clock := true) — one SQL
// transaction — then the mutation proceeds and the host reopens the round
// with start-trivia.
async function teamChangeGuard(admin: SupabaseClient, force: boolean): Promise<Response | null> {
  const { data, error } = await admin.rpc('get_onboarding_state')
  if (error) return fail(error.message, 400)
  const state = data as { phase?: string; clockRunning?: boolean }
  const locked = state.phase === 'offers' || state.phase === 'draft' || state.clockRunning === true
  if (!locked) return null
  if (!force)
    return teamCountLocked(
      'Teams are locked while captain offers, the draft, or a live game are running'
    )
  const { error: clearError } = await admin.rpc('clear_onboarding_for_team_change', {
    p_stop_clock: true,
  })
  if (clearError) return fail(clearError.message, 409)
  return null
}

function teamCountLocked(error: string): Response {
  return json({ ok: false, error, code: 'team_count_locked' }, 409)
}

// P-1573: a team-count change runs this BEFORE the guard clears onboarding.
// A target that cannot seat the current roster (people + small_team flags,
// draft capacity 5/4) is refused with the reason, so a wiped captain/draft
// chain is never left behind an impossible resize.
async function rosterCapacityError(
  admin: SupabaseClient,
  target: number
): Promise<Response | null> {
  const { data, error } = await admin.rpc('team_count_error', { p_teams: target })
  if (error) return fail(error.message, 400)
  return typeof data === 'string' && data.length > 0 ? fail(data, 409) : null
}

function rpcFail(error: { code?: string; message: string }): Response {
  if (error.code === 'P17AU') return fail(error.message, 403)
  if (error.code === 'P0002') return fail(error.message, 404)
  if (error.code === 'P17TC') {
    const code = /^([a-z_]+):/.exec(error.message)?.[1]
    return json({ ok: false, error: error.message, ...(code ? { code } : {}) }, 409)
  }
  return fail(error.message, 400)
}

// P-1566/P-1567: the sweep runs on the service-role storage client so the
// host's phone never has to list or move a bucket. Storage errors surface per
// object inside the summary instead of failing the call.
function storagePort(admin: SupabaseClient): ArchiveReadPort {
  return {
    async listPage(bucket: MediaBucket, prefix: string, offset: number, limit: number) {
      const { data, error } = await admin.storage
        .from(bucket)
        .list(prefix, { limit, offset, sortBy: { column: 'name', order: 'asc' } })
      if (error) throw new Error(error.message)
      return (data ?? []).map((entry) => ({
        name: entry.name,
        id: (entry as { id?: string | null }).id ?? null,
        metadata: (entry.metadata ?? null) as { size?: number; mimetype?: string } | null,
      }))
    },
    async move(bucket: MediaBucket, from: string, to: string) {
      const { error } = await admin.storage.from(bucket).move(from, to)
      if (error) throw new Error(error.message)
    },
    // P-1611: one object at a time for the zip. `storage-js`'s `download`
    // buffers the same way, so this reads the object endpoint directly and
    // keeps the service-role key off the phone.
    async read(bucket: MediaBucket, path: string) {
      const encoded = path.split('/').map(encodeURIComponent).join('/')
      const response = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${encoded}`, {
        headers: { Authorization: `Bearer ${SERVICE_ROLE_KEY}`, apikey: SERVICE_ROLE_KEY },
      })
      if (!response.ok) throw new Error(`storage returned HTTP ${response.status}`)
      return new Uint8Array(await response.arrayBuffer())
    },
  }
}

// Best effort: a sweep failure must never turn a successful reset into an
// error response (the blobs stay where they are and the next sweep takes
// them), so the summary rides in the reset response as `media`.
async function sweepMedia(admin: SupabaseClient): Promise<MediaArchive | { error: string }> {
  try {
    return await archiveMedia(storagePort(admin))
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

interface MediaZipSubmission {
  id: string
  person_name: string
  teams: { name: string | null; color: string } | null
  tasks: { title: string } | null
}

function planArchiveDownload(admin: SupabaseClient, port: ArchiveReadPort, folder: string) {
  return planMediaZip(port, folder, async (ids) => {
    const { data, error } = await admin
      .from('submissions')
      .select('id,person_name,teams(name,color),tasks(title)')
      .in('id', ids)
      .overrideTypes<MediaZipSubmission[], { merge: false }>()
    if (error) throw new Error(error.message)
    return new Map(
      (data ?? []).map(({ id, person_name, teams, tasks }) => [
        id,
        { team: teamDisplayName(teams), task: tasks?.title, person: person_name },
      ])
    )
  })
}

// P-1611: ONE download for the whole archive. Streamed out of storage on the
// way to the browser: a stored zip would have to be uploaded first, and the
// buckets cap an object at 50 MiB while a game's evidence does not.
//
// No host code: a download triggered from an anchor is a plain navigation, so
// it cannot carry a header, and the archived media is already public (the
// buckets are, and the fallback file links point straight at them).
async function mediaZip(admin: SupabaseClient, req: Request): Promise<Response> {
  const folder = new URL(req.url).searchParams.get('folder') ?? ''
  if (!isArchiveFolder(folder)) return fail('Unknown archive folder', 404)

  const port = storagePort(admin)
  let plan
  try {
    plan = await planArchiveDownload(admin, port, folder)
  } catch (error) {
    return fail(`Could not list the archive folder: ${message(error)}`, 502)
  }
  if (!plan.files.length) return fail('No archived media in that folder', 404)

  const headers = {
    ...corsHeaders,
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${plan.filename}"`,
    'Cache-Control': 'no-store',
  }
  return new Response(zipArchive(port, plan), { status: 200, headers })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const isZip = req.method === 'GET'
  if (!isZip && req.method !== 'POST') return fail('POST only', 405)

  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return fail('Server misconfigured: service-role env not set', 500)
  }

  const admin: SupabaseClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  })

  if (isZip) return mediaZip(admin, req)

  const parsed = await readHostBody(req, HOST_BODY_LIMIT)
  if (!parsed) return fail('Request is too large', 413)
  const body = parsed.body as HostRequest | null
  if (!body || typeof body.action !== 'string') return fail('Missing action')
  const presentedCode = req.headers.get('x-host-code') ?? ''

  try {
    // Player actions need no host code; everything else does.
    const captainOrHost =
      body.action === 'update-team-identity' || body.action === 'pickup-free-agent'
    const isPlayerAction =
      body.action === 'flag' ||
      body.action === 'join-person' ||
      body.action === 'submit-ballot' ||
      body.action === 'submit-bug-report' ||
      body.action === 'trivia-questions' ||
      body.action === 'trivia-review' ||
      body.action === 'submit-trivia' ||
      body.action === 'respond-captain-offer' ||
      body.action === 'draft-pick' ||
      body.action === 'toggle-like' ||
      body.action === 'add-comment' ||
      body.action === 'delete-comment' ||
      body.action === 'toggle-comment-like' ||
      body.action === 'toggle-emoji-reaction' ||
      (body.action === 'save-push-subscription' && (body as { host?: unknown }).host !== true) ||
      body.action === 'remove-push-subscription' ||
      (captainOrHost && presentedCode === '')
    const requiresHostCode = !isPlayerAction
    if (requiresHostCode) {
      if (HOST_CODE.trim().length < 12)
        return fail('Server misconfigured: HOST_CODE must be at least 12 characters', 500)
      // #13: the code is checked FIRST — a correct code always succeeds
      // (exempt-success) and clears its bucket, so anonymous bad attempts can
      // never lock the real host out. Wrong attempts advance a per-INSTANCE
      // lockout bucket (keyed by the untrusted x-host-instance id, which only
      // partitions buckets) with exponential backoff. The global minute-cap
      // below is the brute-force floor bounding instance-rotating attacks —
      // residual exposure is documented in the README.
      const lockKey = `host-lock:${req.headers.get('x-host-instance') ?? 'unknown'}`
      // Global spam/brute-force floor (M1 primitive): 120 coded requests/min
      // across ALL instances. Normal host-panel use is far below this.
      if (!(await consumeLimit(admin, 'host-code-requests', 120, 60))) {
        return fail('Too many host requests — try again in a minute', 429)
      }
      if (!hostCodeMatches(presentedCode)) {
        const locked = await recordHostFailure(admin, lockKey)
        return fail(
          locked ? 'Too many failed attempts — try again in a few minutes' : 'Invalid host code',
          locked ? 429 : 401
        )
      }
      await clearHostFailures(admin, lockKey)
    }

    if (parsed.bytes > REPORT_BODY_LIMIT && !requiresHostCode) {
      return body.action === 'submit-bug-report'
        ? fail('Bug reports must be at most 32 KiB. Shorten the report and try again.', 413)
        : fail('Request is too large', 413)
    }

    switch (body.action) {
      case 'save-push-subscription': {
        const { personId, subscription, level, host } = body as {
          personId?: unknown
          subscription?: unknown
          level?: unknown
          host?: unknown
        }
        const values = parsePushSubscription(subscription)
        if (!isUuid(personId) || !values || (level !== 'all' && level !== 'important'))
          return fail('Invalid push subscription')
        // #40: the host deadline is server-side and capped at the client's
        // REMAINING login time (reported on the save), so a late enable or a
        // delayed touch can never outlive the login. No code, no deadline.
        const hostUntil =
          host === true ? hostPushDeadline((body as { ttlMs?: unknown }).ttlMs) : null
        const { error } = await admin.from('push_subscriptions').upsert(
          {
            ...values,
            person_id: personId,
            level,
            is_host: host === true,
            host_until: hostUntil,
          },
          { onConflict: 'endpoint' }
        )
        if (error) return fail('Could not save the push subscription', 400)
        return json({ ok: true })
      }
      case 'remove-push-subscription': {
        const { personId, endpoint } = body as { personId?: unknown; endpoint?: unknown }
        if (!isUuid(personId) || !pushEndpoint(endpoint)) return fail('Invalid push subscription')
        const { error } = await admin
          .from('push_subscriptions')
          .delete()
          .eq('endpoint', endpoint)
          .eq('person_id', personId)
        if (error) return fail('Could not remove the push subscription', 400)
        return json({ ok: true })
      }
      // #40: every successful host op slides the host-push deadline for THIS
      // device, so the server-side authorization expires exactly when the
      // client code does — and other devices still expire on their own.
      case 'touch-host-push': {
        const { personId, endpoint } = body as { personId?: unknown; endpoint?: unknown }
        if (!isUuid(personId) || !pushEndpoint(endpoint)) return fail('Invalid push subscription')
        const { error } = await admin
          .from('push_subscriptions')
          .update({ host_until: hostPushDeadline((body as { ttlMs?: unknown }).ttlMs) })
          .eq('person_id', personId)
          .eq('endpoint', endpoint)
          .eq('is_host', true)
        if (error) return fail('Could not renew host push', 500)
        return json({ ok: true })
      }
      case 'submit-bug-report':
      case 'list-bug-reports':
      case 'resolve-bug-report':
      case 'dismiss-bug-report':
      case 'retry-bug-report-github':
        return await bugReportAction(admin, body.action, body, {
          json,
          fail,
          isUuid,
          hostCode: HOST_CODE,
          consumeLimit: (key, max, seconds) => consumeLimit(admin, key, max, seconds),
        })

      case 'flag': {
        // M1: durable global limiter (~30/min) — the feed button is
        // player-facing, so the limit is loose but bounded.
        if (!(await consumeLimit(admin, 'flag', 30, 60))) {
          return fail('Too many flags — try again in a minute.', 429)
        }
        const submissionId = (body as { submissionId?: unknown }).submissionId
        if (!isUuid(submissionId)) return fail('submissionId must be a uuid')
        // C5: flagging is only meaningful for approved submissions — a
        // host-rejected submission stays rejected.
        // P-1527 M2: players cannot flag the return task. Its submission is
        // the penalty clock, so a self-serve flag would pause the penalty
        // until review; return questions go to the host's review surface.
        const { data: sub } = await admin
          .from('submissions')
          .select('id, task_id')
          .eq('id', submissionId)
          .eq('status', 'approved')
          .maybeSingle()
        if (!sub) return fail('Only approved submissions can be flagged', 409)
        const { data: task } = await admin
          .from('tasks')
          .select('is_return')
          .eq('id', sub.task_id)
          .maybeSingle()
        if (task?.is_return) {
          return fail(
            'The return-to-start task is reviewed by the host — it cannot be player-flagged',
            409
          )
        }
        const { data, error } = await admin
          .from('submissions')
          .update({ status: 'flagged' })
          .eq('id', submissionId)
          .eq('status', 'approved')
          .select('id')
        if (error) return fail(error.message, 400)
        if (!data.length) return fail('Only approved submissions can be flagged', 409)
        return json({ ok: true, action: 'flag', submissionId, status: 'flagged' })
      }

      // -------------------------------------------------------------
      // P-1529: the quiz ballot — one request, every pick, final. The player
      // action needs no host code (anon has no write path onto bonus_votes or
      // vote_ballots); public.submit_ballot re-checks the open switch, the
      // seated voter, one pick per task, every eligible task covered, no
      // own-team pick, and that this person has not already submitted.
      // P17VO ("voting is not open") and P17VB ("ballot rejected") ride along
      // as `code` so the ballot screen can say which.
      // -------------------------------------------------------------
      case 'submit-ballot': {
        const { personId, picks } = body as { personId?: unknown; picks?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (!Array.isArray(picks)) return fail('picks must be a list', 400)
        if (picks.length > 64) return fail('Too many picks on one ballot', 400)
        for (const pick of picks) {
          const p = (pick ?? {}) as { bonusId?: unknown; submissionId?: unknown }
          if (!isUuid(p.bonusId) || !isUuid(p.submissionId)) {
            return fail('each pick needs a bonusId and a submissionId')
          }
        }
        if (!(await consumeLimit(admin, 'submit-ballot', 30, 60))) {
          return fail('Too many ballots — try again in a minute.', 429)
        }
        const { data, error } = await admin.rpc('submit_ballot', {
          p_person: personId,
          p_picks: picks.map((pick) => {
            const p = pick as { bonusId: string; submissionId: string }
            return { bonusId: p.bonusId, submissionId: p.submissionId }
          }),
        })
        if (error) return json({ ok: false, error: error.message, code: error.code ?? null }, 409)
        return json({ ok: true, action: 'submit-ballot', ...data })
      }

      // -------------------------------------------------------------
      // P-1517: joining = resume-or-create on the identity key. No roster,
      // no join code, no free-name flag — the caller sends a name, the
      // shared normalization module shapes it, and the SQL function
      // converges concurrent joins onto one person row. team_id comes back
      // null for pool players; the host draft sets it (P-1518 removed the
      // claim-player seating bridge).
      // -------------------------------------------------------------
      case 'join-person': {
        const name = (body as { name?: unknown }).name
        const normalized = normalizePersonName(name)
        if (!normalized) {
          return fail("Names are 1–40 letters, numbers, spaces, or ' . - — nothing else.")
        }
        const { data, error } = await admin.rpc('join_person', {
          p_name: normalized,
          p_name_key: personNameKey(normalized),
        })
        if (error) return fail(error.message, error.code === 'P17RL' ? 429 : 400)
        const person = (
          data as { person_id: string; name: string; team_id: string | null; created: boolean }[]
        )[0]
        return json({
          ok: true,
          action: 'join-person',
          personId: person.person_id,
          name: person.name,
          teamId: person.team_id,
          created: person.created,
        })
      }

      case 'close-votes': {
        const { data, error } = await admin.rpc('close_votes')
        if (error) {
          return json({ ok: false, error: error.message, code: error.code ?? null }, 409)
        }
        return json({ ok: true, action: 'close-votes', ...data })
      }

      case 'ping':
        return json({ ok: true, action: 'ping' })

      // P-1550 (#41): post one narrator row with known-good content so the
      // admin panel can check the whole Frostbyte pipeline (feed card, in-app
      // alert, push) without an LLM call. Test ticks are allocated strictly
      // below zero, one below the lowest existing row: they stay unique per
      // game and can never claim wrap-up tick 0 or a positive game-clock tick,
      // so a test post cannot suppress the wrap-up or a scheduled update.
      case 'frostbyte-test': {
        const { data: gs, error } = await admin
          .from('game_state')
          .select('game_start')
          .eq('id', 1)
          .maybeSingle()
        if (error) return fail('Could not read the game clock', 400)
        if (!gs?.game_start)
          return fail('Start the game clock first. Frostbyte only posts while the game runs.', 409)
        const { data: lo } = await admin
          .from('narrator_posts')
          .select('tick')
          .eq('game_start', gs.game_start)
          .order('tick', { ascending: true })
          .limit(1)
          .maybeSingle()
        const tick = Math.min(lo?.tick ?? 0, 0) - 1
        const { error: insertError } = await admin.from('narrator_posts').insert({
          tick,
          body: FROSTBYTE_TEST_BODY,
          game_start: gs.game_start,
        })
        if (insertError) return fail('Could not post the Frostbyte test message', 500)
        return json({ ok: true, action: body.action, tick })
      }

      case 'reject-submission': {
        // Also used to approve a flagged submission (set-status semantics).
        const { submissionId, status } = body as { submissionId?: unknown; status?: unknown }
        if (!isUuid(submissionId)) return fail('submissionId must be a uuid')
        if (status !== 'rejected' && status !== 'approved') {
          return fail("status must be 'rejected' or 'approved'")
        }
        const { data, error } = await admin
          .from('submissions')
          .update({ status })
          .eq('id', submissionId)
          .select('id')
        if (error) return fail(error.message, 400)
        if (!data?.length) return fail('Submission not found', 404)
        return json({ ok: true, action: 'reject-submission', submissionId, status })
      }

      case 'rename-team': {
        const { teamId, name } = body as { teamId?: unknown; name?: unknown }
        if (!isUuid(teamId)) return fail('teamId must be a uuid')
        const teamName = normalizeTeamName(name)
        if (teamName === null) return fail(`name must be 1–${TEAM_NAME_MAX} characters`)
        const { error } = await admin.from('teams').update({ name: teamName }).eq('id', teamId)
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'rename-team', teamId, name: teamName })
      }

      case 'clock-start': {
        // Restarts are REFUSED here: a restart is a new game that wipes the
        // previous records (P-1527 H1), and only `scoring-start` carries the
        // start marker and runs that atomic wipe. A force restart through this
        // action would start a game on top of the old scoreboard.
        // P-1503: optional limits are applied in the SAME update as the fresh
        // game_start; the DB trigger allows that because game_start changes.
        const force = (body as { force?: unknown }).force === true
        if (force) {
          return fail(
            'Restart through scoring-start — a restart starts a clean game and wipes the previous one',
            409
          )
        }
        const now = new Date().toISOString()
        const { softLimitMinutes, hardLimitMinutes, testMode } = body as {
          softLimitMinutes?: unknown
          hardLimitMinutes?: unknown
          testMode?: unknown
        }
        if (testMode !== undefined && typeof testMode !== 'boolean')
          return fail('testMode must be a boolean')
        const patch: Record<string, unknown> = {
          game_start: now,
          ended_at: null,
          start_lat: null,
          start_lng: null,
          start_accuracy: null,
        }
        if (testMode !== undefined) patch.test_mode = testMode
        if (softLimitMinutes !== undefined || hardLimitMinutes !== undefined) {
          if (!isInt(softLimitMinutes, 1)) return fail('softLimitMinutes must be an integer ≥ 1')
          if (!isInt(hardLimitMinutes, 1)) return fail('hardLimitMinutes must be an integer ≥ 1')
          if ((hardLimitMinutes as number) > 600) return fail('hardLimitMinutes capped at 600')
          if ((softLimitMinutes as number) >= (hardLimitMinutes as number)) {
            return fail('softLimitMinutes must be strictly less than hardLimitMinutes')
          }
          patch.soft_limit_minutes = softLimitMinutes
          patch.hard_limit_minutes = hardLimitMinutes
        }
        const { data, error } = await admin
          .from('game_state')
          .update(patch)
          .eq('id', 1)
          .is('game_start', null)
          .select('id, soft_limit_minutes, hard_limit_minutes, test_mode')
        if (error) return fail(error.message, 400)
        if (!data.length) return fail('Clock state changed — refresh before starting', 409)
        return json({
          ok: true,
          action: 'clock-start',
          game_start: now,
          restarted: false,
          soft_limit_minutes: data?.[0]?.soft_limit_minutes,
          hard_limit_minutes: data?.[0]?.hard_limit_minutes,
          test_mode: data?.[0]?.test_mode,
        })
      }

      case 'clock-stop': {
        const { data: endedAt, error } = await admin.rpc('host_clock_stop')
        if (error) return fail(error.message, 400)
        if (endedAt === null) return fail('Game clock is not running', 409)
        return json({ ok: true, action: 'clock-stop', ended_at: endedAt })
      }

      case 'reset-game': {
        // Full reset from the stored seed snapshot (reset_game + reset_trivia
        // in one SQL transaction). The P-1526 export guard lives in reset_game,
        // so an ended, unexported game still maps to the same 409 as a restart.
        const force = (body as { force?: unknown }).force === true
        const { data, error } = await admin.rpc('reset_stored_game', { p_force: force })
        if (error) {
          if (error.code === 'P17XF') return resultsNotFinalised(error.message)
          if (error.code === 'P17IX') {
            return json({ ok: false, error: error.message, code: 'results_not_exported' }, 409)
          }
          if (error.code === 'P0002') return fail(error.message, 404)
          return fail(error.message, 400)
        }
        // P-1566: archive the media AFTER the reset commits, never before it.
        // The sweep is bucket-only, so it does not need the media rows the
        // wipe just dropped, and a refused reset (409 above) leaves live
        // posts' evidence where their rows still point.
        const media = await sweepMedia(admin)
        return json({ ok: true, action: 'reset-game', forced: force, ...(data as object), media })
      }

      case 'archive-media': {
        // P-1567: the Download media button. Also reachable on its own, so a
        // host can sweep/download without resetting anything.
        //
        const { data: gs, error: clockError } = await admin
          .from('game_state')
          .select('game_start, ended_at, results_finalised_at')
          .eq('id', 1)
          .maybeSingle()
        if (clockError) return fail('Could not read the game clock', 400)
        if (gs?.game_start && !gs?.ended_at) {
          return json(
            {
              ok: false,
              error: 'Media can only be archived after results are finalised.',
              code: 'game_running',
            },
            409
          )
        }
        if (gs?.game_start && !gs.results_finalised_at) {
          return resultsNotFinalised('Close voting before archiving media.')
        }
        const media = await archiveMedia(storagePort(admin))
        return json({ ok: true, action: 'archive-media', ...media })
      }

      case 'media-zip': {
        // P-1611: the plan behind the one download. It names the file, proves
        // the folder is readable, and reports anything the listing could not
        // read — so the panel can tell the host before the phone navigates to
        // the GET route that streams the zip.
        const folder = (body as { folder?: unknown }).folder
        if (typeof folder !== 'string' || !isArchiveFolder(folder))
          return fail('Unknown archive folder', 404)
        const plan = await planArchiveDownload(admin, storagePort(admin), folder)
        if (!plan.files.length) return fail('No archived media in that folder', 404)
        return json({ ok: true, action: 'media-zip', folder, ...plan })
      }

      case 'clock-reset': {
        // New game: clear the clock back to the pre-game row (game_start and
        // ended_at null). The lock-time-limits trigger permits limit edits
        // from here on because game_start itself changes, so the next
        // clock-start or set-limits configures the fresh game. Setup data
        // (teams, roster, tasks, bonuses) is never touched. wipe=true also
        // deletes per-game scoring data: vote decisions, awards, votes,
        // submissions (media rows cascade; uploaded storage blobs stay but
        // orphan), and narrator posts. Pending evidence reservations are
        // invalidated in the same transaction either way, and the P-1526
        // export guard refuses an ended, unexported game unless force=true
        // — one se-definer call keeps guard, clock, wipe, and reservation
        // invalidation atomic.
        const wipe = (body as { wipe?: unknown }).wipe === true
        const force = (body as { force?: unknown }).force === true
        const { error } = await admin.rpc('host_clock_reset', { p_wipe: wipe, p_force: force })
        if (error) {
          if (error.code === 'P17XF') return resultsNotFinalised(error.message)
          if (error.code === 'P17IX') {
            return json({ ok: false, error: error.message, code: 'results_not_exported' }, 409)
          }
          if (/No game to reset/.test(error.message)) return fail(error.message, 409)
          return fail(error.message, 400)
        }
        // P-1566: a wipe orphans the evidence blobs, so archive them to the
        // dated folder before returning (same post-commit rule as reset-game).
        const media = wipe ? await sweepMedia(admin) : null
        return json({ ok: true, action: 'clock-reset', wiped: wipe, forced: force, media })
      }

      case 'export-results': {
        const { data, error } = await admin.rpc('export_game_results')
        if (error?.code === 'P17XF') return resultsNotFinalised(error.message)
        if (error) return fail(error.message, 400)
        return json({
          ok: true,
          action: 'export-results',
          results: withScoreboard(data as ResultsDocument),
        })
      }

      case 'acknowledge-results-export': {
        const { fingerprint } = body as { fingerprint?: unknown }
        if (typeof fingerprint !== 'string' || !/^[0-9a-f]{32}$/.test(fingerprint)) {
          return fail('fingerprint must be the md5 returned by export-results')
        }
        const { data, error } = await admin.rpc('acknowledge_game_results_export', {
          p_fingerprint: fingerprint,
        })
        if (error) {
          if (error.code === 'P17XF') return resultsNotFinalised(error.message)
          if (error.code === 'P17XC') {
            return json({ ok: false, error: error.message, code: 'results_changed' }, 409)
          }
          return fail(error.message, 400)
        }
        return json({
          ok: true,
          action: 'acknowledge-results-export',
          ...(data as Record<string, unknown>),
        })
      }

      case 'set-limits': {
        const { softLimitMinutes, hardLimitMinutes, testMode, frostbyteIntervalMinutes } = body as {
          softLimitMinutes?: unknown
          hardLimitMinutes?: unknown
          testMode?: unknown
          frostbyteIntervalMinutes?: unknown
        }
        if (testMode !== undefined && typeof testMode !== 'boolean')
          return fail('testMode must be a boolean')
        if (!isInt(softLimitMinutes, 1)) return fail('softLimitMinutes must be an integer ≥ 1')
        if (!isInt(hardLimitMinutes, 1)) return fail('hardLimitMinutes must be an integer ≥ 1')
        if ((hardLimitMinutes as number) > 600) return fail('hardLimitMinutes capped at 600')
        if ((softLimitMinutes as number) >= (hardLimitMinutes as number)) {
          return fail('softLimitMinutes must be strictly less than hardLimitMinutes')
        }
        const interval =
          frostbyteIntervalMinutes === undefined
            ? null
            : frostbyteIntervalPatch(frostbyteIntervalMinutes)
        if (typeof interval === 'string') return fail(interval)
        // P-1503: limits lock once the clock starts; editable again whenever
        // game_start is null (fresh game). DB trigger is the backstop.
        const { error, data } = await admin
          .from('game_state')
          .update({
            soft_limit_minutes: softLimitMinutes as number,
            hard_limit_minutes: hardLimitMinutes as number,
            ...(testMode !== undefined ? { test_mode: testMode } : {}),
            ...(interval != null ? { frostbyte_interval_minutes: interval } : {}),
          })
          .eq('id', 1)
          .is('game_start', null)
          .select('soft_limit_minutes, hard_limit_minutes, test_mode, frostbyte_interval_minutes')
        if (error) return fail(error.message, 400)
        if (!data.length) return fail('Time limits are locked once the game starts', 409)
        return json({
          ok: true,
          action: 'set-limits',
          soft_limit_minutes: data?.[0]?.soft_limit_minutes,
          hard_limit_minutes: data?.[0]?.hard_limit_minutes,
          test_mode: data?.[0]?.test_mode,
          frostbyte_interval_minutes: data?.[0]?.frostbyte_interval_minutes,
        })
      }

      case 'insert-bonus': {
        const b = body as {
          name?: unknown
          description?: unknown
          points?: unknown
          ruleType?: unknown
          config?: unknown
          active?: unknown
        }
        if (!isStr(b.name, 1, 80)) return fail('name must be 1–80 characters')
        if (b.description != null && !isStr(b.description, 0, 300)) {
          return fail('description must be ≤300 characters')
        }
        if (!isInt(b.points)) return fail('points must be a non-negative integer')
        if (b.ruleType === 'first_team') return fail(FIRST_TEAM_RETIRED, 400)
        if (typeof b.ruleType !== 'string' || !RULE_TYPES.includes(b.ruleType as never)) {
          return fail(`ruleType must be one of: ${RULE_TYPES.join(', ')}`)
        }
        if (
          b.config != null &&
          (typeof b.config !== 'object' || Array.isArray(b.config) || b.config === null)
        ) {
          return fail('config must be a JSON object')
        }
        const config = (b.config as Record<string, unknown> | undefined) ?? {}
        if (b.ruleType === 'vote') {
          const cfgErr = await validateVoteConfig(admin, config)
          if (cfgErr) return cfgErr
        } else if (b.ruleType === 'sweep_category') {
          const cfgErr = await validateSweepConfig(admin, config)
          if (cfgErr) return cfgErr
        }
        const { data, error } = await admin
          .from('bonuses')
          .insert({
            name: (b.name as string).trim(),
            description: typeof b.description === 'string' ? b.description.trim() : '',
            points: b.points as number,
            rule_type: b.ruleType as string,
            config,
            active: b.active !== false,
          })
          .select('id')
          .single()
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'insert-bonus', bonusId: data!.id })
      }

      case 'update-bonus': {
        const { bonusId, patch } = body as { bonusId?: unknown; patch?: unknown }
        if (!isUuid(bonusId)) return fail('bonusId must be a uuid')
        if (typeof patch !== 'object' || patch === null) return fail('patch must be an object')
        const p = patch as Record<string, unknown>
        if (p.rule_type === 'first_team' || p.ruleType === 'first_team') {
          return fail(FIRST_TEAM_RETIRED, 400)
        }
        const update: Record<string, unknown> = {}
        if ('name' in p) {
          if (!isStr(p.name, 1, 80)) return fail('name must be 1–80 characters')
          update.name = (p.name as string).trim()
        }
        if ('description' in p) {
          if (!isStr(p.description, 0, 300)) return fail('description must be ≤300 characters')
          update.description = (p.description as string).trim()
        }
        if ('points' in p) {
          if (!isInt(p.points)) return fail('points must be a non-negative integer')
          update.points = p.points
        }
        if ('config' in p) {
          if (typeof p.config !== 'object' || Array.isArray(p.config) || p.config === null) {
            return fail('config must be a JSON object')
          }
          update.config = p.config
        }
        if ('active' in p) {
          if (typeof p.active !== 'boolean') return fail('active must be a boolean')
          update.active = p.active
        }
        if (Object.keys(update).length === 0) return fail('patch has no updatable fields')
        const changesBallot = 'config' in update || 'active' in update
        if (changesBallot) {
          const { data: bonus, error } = await admin
            .from('bonuses')
            .select('rule_type, ballot_selected')
            .eq('id', bonusId!)
            .maybeSingle()
          if (error) return fail(error.message, 400)
          if (!bonus) return fail('Bonus not found', 404)
          if (bonus.ballot_selected) return fail(VOTE_BONUS_FROZEN, 409)
          if (bonus.rule_type === 'vote') {
            if ('active' in update)
              return fail('Use voting round controls to change voting state', 409)
            const cfgErr = await validateVoteConfig(admin, update.config as Record<string, unknown>)
            if (cfgErr) return cfgErr
          } else if (bonus.rule_type === 'sweep_category' && 'config' in update) {
            const cfgErr = await validateSweepConfig(
              admin,
              update.config as Record<string, unknown>
            )
            if (cfgErr) return cfgErr
          }
        }
        const write = admin.from('bonuses').update(update).eq('id', bonusId!)
        if (changesBallot) write.eq('ballot_selected', false)
        const { data, error } = await write.select('id')
        if (error) return fail(error.message, error.code === 'P17VF' ? 409 : 400)
        if (!data?.length) {
          return changesBallot ? fail(VOTE_BONUS_FROZEN, 409) : fail('Bonus not found', 404)
        }
        return json({ ok: true, action: 'update-bonus', bonusId, update })
      }

      case 'award-bonus': {
        // Single manual/judged award. Computed backfill (the retired
        // award-computed, which persisted first_team winners) is gone: the
        // per-task first-mover toggle pays live and is never stored.
        const raw = [body]
        const awards = raw.map(normalizeAward)
        if (awards.some((a) => a === null)) return fail('each award needs bonusId + teamId (uuids)')
        const { data: inserted, error } = await admin.rpc('record_awards', {
          items: awards,
          computed: false,
        })
        if (error) return fail(error.message, 409)
        return json({
          ok: true,
          action: body.action,
          inserted: !!inserted,
          alreadyAwarded: !inserted,
        })
      }

      // ---------------------------------------------------------------
      // Setup actions (P-1452). Host code required.
      // ---------------------------------------------------------------
      case 'create-team': {
        const { color, name, mascotKey, force } = body as {
          color?: unknown
          name?: unknown
          mascotKey?: unknown
          force?: unknown
        }
        const hex = typeof color === 'string' ? color.toLowerCase() : color
        if (!isTeamColor(hex)) return fail(`color must be one of: ${TEAM_COLORS.join(', ')}`)
        if (mascotKey != null && !isTeamMascot(mascotKey)) {
          return fail(`mascotKey must be one of: ${TEAM_MASCOTS.join(', ')}`)
        }
        // A blank name defaults to the mascot label (same rule as the seed), so
        // a team created here never lands with a null name either.
        const resolvedMascot = isTeamMascot(mascotKey) ? mascotKey : randomTeamMascot()
        const teamName =
          name == null || name === '' ? TEAM_MASCOT_LABELS[resolvedMascot] : normalizeTeamName(name)
        if (name != null && name !== '' && teamName === null) {
          return fail(`name must be 1–${TEAM_NAME_MAX} characters`)
        }
        const guard = await teamChangeGuard(admin, force === true)
        if (guard) return guard
        const joinCode = await generateJoinCode(admin)
        const { data, error } = await admin
          .from('teams')
          .insert({
            join_code: joinCode,
            color: hex,
            name: teamName,
            mascot_key: resolvedMascot,
          })
          .select('id, join_code')
          .single()
        if (error) {
          if (error.code === 'P17TC') return fail(error.message, 409)
          return fail(error.message, 400)
        }
        return json({
          ok: true,
          action: 'create-team',
          teamId: data!.id,
          joinCode: data!.join_code,
        })
      }

      case 'update-team': {
        const { teamId, patch } = body as { teamId?: unknown; patch?: unknown }
        if (!isUuid(teamId)) return fail('teamId must be a uuid')
        if (typeof patch !== 'object' || patch === null) return fail('patch must be an object')
        const p = patch as Record<string, unknown>
        const update: Record<string, unknown> = {}
        if ('color' in p) {
          const hex = typeof p.color === 'string' ? p.color.toLowerCase() : p.color
          if (!isTeamColor(hex)) return fail(`color must be one of: ${TEAM_COLORS.join(', ')}`)
          update.color = hex
        }
        if ('name' in p) {
          const teamName = normalizeTeamName(p.name)
          if (teamName === null) return fail(`name must be 1–${TEAM_NAME_MAX} characters`)
          update.name = teamName
        }
        if ('joinCode' in p) {
          if (typeof p.joinCode !== 'string' || !/^[A-Z]{4}$/.test(p.joinCode)) {
            return fail('joinCode must be 4 uppercase letters')
          }
          const { data: clash } = await admin
            .from('teams')
            .select('id')
            .eq('join_code', p.joinCode)
            .neq('id', teamId!)
          if (clash?.length) return fail('That join code is already in use', 409)
          update.join_code = p.joinCode
        }
        if (Object.keys(update).length === 0) return fail('patch has no updatable fields')
        const { data, error } = await admin
          .from('teams')
          .update(update)
          .eq('id', teamId!)
          .select('id')
        if (error) return fail(error.message, 400)
        if (!data?.length) return fail('Team not found', 404)
        return json({ ok: true, action: 'update-team', teamId, update })
      }

      case 'delete-team': {
        const { teamId, force } = body as { teamId?: unknown; force?: unknown }
        if (!isUuid(teamId)) return fail('teamId must be a uuid')
        // Existence FIRST: a 404 must leave everything untouched — the
        // destructive clear may only run once the team is known to exist
        // (P-1519 review).
        const { data: team, error: fetchError } = await admin
          .from('teams')
          .select('id, name, color')
          .eq('id', teamId!)
          .maybeSingle()
        if (fetchError) return fail(fetchError.message, 400)
        if (!team) return fail('Team not found', 404)
        const blocked = await teamRemovalBlocker(admin, [team])
        if (blocked) return fail(blocked, 409)
        const { count: teamTotal, error: countError } = await admin
          .from('teams')
          .select('id', { count: 'exact', head: true })
        if (countError) return fail(countError.message, 400)
        if (teamTotal == null || teamTotal <= MIN_TEAMS) {
          return fail(`A game needs at least ${MIN_TEAMS} teams`, 409)
        }
        const capacity = await rosterCapacityError(admin, teamTotal - 1)
        if (capacity) return capacity
        const guard = await teamChangeGuard(admin, force === true)
        if (guard) return guard
        const { error: deleteError } = await admin.from('teams').delete().eq('id', teamId!)
        if (deleteError) {
          if (deleteError.code === 'P17TC') return fail(deleteError.message, 409)
          return fail(deleteError.message, 400)
        }
        return json({ ok: true, action: 'delete-team', teamId })
      }

      case 'set-team-count': {
        const { count, force } = body as { count?: unknown; force?: unknown }
        // Team competition needs at least two teams for a meaningful scoreboard and feed.
        if (!isInt(count, MIN_TEAMS) || count > MAX_TEAMS) {
          return fail(`count must be an integer between ${MIN_TEAMS} and ${MAX_TEAMS}`)
        }
        const target = count
        // Newest-first: shrinking drops the most recently added teams, so
        // seeded/renamed teams survive auto-resizing. Seeded teams share one
        // created_at; the join_code tie-break keeps the order deterministic.
        const { data: rows, error: fetchError } = await admin
          .from('teams')
          .select('id, name, join_code, color, mascot_key')
          .order('created_at', { ascending: false })
          .order('join_code', { ascending: false })
        if (fetchError) return fail(fetchError.message, 400)
        const teams = rows ?? []
        if (teams.length === target) {
          return json({
            ok: true,
            action: 'set-team-count',
            added: 0,
            removed: 0,
            joinCodes: [],
            removedCodes: [],
          })
        }
        const victims = teams.slice(0, Math.max(0, teams.length - target))
        const artifacts = await teamRemovalBlocker(admin, victims, false)
        if (artifacts) return fail(`Can't shrink to ${target} teams — ${artifacts}`, 409)
        // Capacity first, then the guard: an infeasible target must not clear
        // the onboarding chain on its way to failing (P-1573).
        const capacity = await rosterCapacityError(admin, target)
        if (capacity) return capacity
        // Guard AFTER the teams fetch: a no-op resize (equal count) never
        // trips the onboarding lock, and the lock check sees the real roster.
        const guard = await teamChangeGuard(admin, force === true)
        if (guard) return guard
        if (teams.length < target) {
          const usedColors = new Set(teams.map((t) => t.color.toLowerCase()))
          const usedMascots = new Set(
            teams.map((t) => t.mascot_key).filter((key): key is string => typeof key === 'string')
          )
          const joinCodes: string[] = []
          for (let i = teams.length; i < target; i++) {
            const joinCode = await generateJoinCode(admin)
            const color = nextTeamColor(usedColors)
            usedColors.add(color)
            const mascotKey = nextTeamMascot(usedMascots)
            usedMascots.add(mascotKey)
            const { data, error: insertError } = await admin
              .from('teams')
              .insert({ join_code: joinCode, color, name: null, mascot_key: mascotKey })
              .select('join_code')
              .single()
            if (insertError?.code === 'P17TC') return teamCountLocked(insertError.message)
            if (insertError) return fail(insertError.message, 400)
            joinCodes.push(data!.join_code)
          }
          return json({
            ok: true,
            action: 'set-team-count',
            added: joinCodes.length,
            removed: 0,
            joinCodes,
            removedCodes: [],
          })
        }
        // Shrink: all-or-nothing — one occupied team blocks the whole resize,
        // never a partial removal that leaves the count off-target.
        const blocked = await teamRemovalBlocker(admin, victims)
        if (blocked) return fail(`Can't shrink to ${target} teams — ${blocked}`, 409)
        const removedCodes: string[] = []
        for (const team of victims) {
          const { error: deleteError } = await admin.from('teams').delete().eq('id', team.id)
          if (deleteError?.code === 'P17TC') return teamCountLocked(deleteError.message)
          if (deleteError) return fail(deleteError.message, 400)
          removedCodes.push(team.join_code)
        }
        return json({
          ok: true,
          action: 'set-team-count',
          added: 0,
          removed: removedCodes.length,
          joinCodes: [],
          removedCodes,
        })
      }

      // -------------------------------------------------------------
      // P-1517 (owner amendment #1): renames are allowed only BEFORE the
      // game starts, through rename_person — name and name_key land
      // atomically from one shared normalization; a taken key is a 409.
      // The old plain name-rename path is gone (identity is name_key, and
      // it is immutable everywhere else).
      // -------------------------------------------------------------
      case 'rename-person': {
        const { personId, name } = body as { personId?: unknown; name?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        const normalized = normalizePersonName(name)
        if (!normalized) {
          return fail("Names are 1–40 letters, numbers, spaces, or ' . - — nothing else.")
        }
        const { error } = await admin.rpc('rename_person', {
          p_id: personId,
          p_name: normalized,
          p_name_key: personNameKey(normalized),
        })
        if (error) {
          if (error.code === 'P17IM') return fail('Names are locked once the game starts', 409)
          if (/duplicate key/i.test(error.message)) {
            return fail(`The name “${normalized}” is already taken`, 409)
          }
          return fail(error.message, 400)
        }
        return json({ ok: true, action: 'rename-person', personId, name: normalized })
      }

      case 'delete-person': {
        const { personId } = body as { personId?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        // Artifacts (submissions, ballots, likes, comments) reference the
        // person without a cascade — the FK is the guarantee, this is the
        // clean 409. The pre-check narrows the message; a 23503 from a
        // concurrent insert (artifact landed between check and delete) maps to
        // the same 409, and a vanished person is a 404, not a silent success.
        const [{ data: subs }, { data: votes }, { data: likes }, { data: comments }] =
          await Promise.all([
            admin
              .from('submissions')
              .select('id')
              .eq('person_id', personId)
              .limit(1)
              .throwOnError(),
            admin
              .from('bonus_votes')
              .select('id')
              .eq('person_id', personId)
              .limit(1)
              .throwOnError(),
            admin
              .from('submission_reactions')
              .select('id')
              .eq('person_id', personId)
              .limit(1)
              .throwOnError(),
            admin
              .from('submission_comments')
              .select('id')
              .eq('person_id', personId)
              .limit(1)
              .throwOnError(),
          ])
        if (subs?.length || votes?.length || likes?.length || comments?.length) {
          return fail(
            'This person has submissions, votes, likes, or comments — their evidence must stay attributed',
            409
          )
        }
        const { data, error } = await admin.from('people').delete().eq('id', personId!).select('id')
        if (error) {
          if (error.code === '23503') {
            return fail(
              'This person has submissions, votes, likes, or comments — their evidence must stay attributed',
              409
            )
          }
          return fail(error.message, error.code === 'P17TC' ? 409 : 400)
        }
        if (!data?.length) return fail('Person not found', 404)
        return json({ ok: true, action: 'delete-person', personId })
      }

      case 'create-category': {
        const { name, displayOrder } = body as { name?: unknown; displayOrder?: unknown }
        if (!isStr(name, 1, 40)) return fail('name must be 1–40 characters')
        if (displayOrder != null && !isInt(displayOrder, 0)) {
          return fail('displayOrder must be a non-negative integer')
        }
        let order = displayOrder as number | undefined
        if (order == null) {
          const { data: maxRow } = await admin
            .from('categories')
            .select('display_order')
            .order('display_order', { ascending: false })
            .limit(1)
          order = (maxRow?.[0]?.display_order ?? 0) + 1
        }
        const { data, error } = await admin
          .from('categories')
          .insert({ name: (name as string).trim(), display_order: order })
          .select('id')
          .single()
        if (error) {
          if (/duplicate key/i.test(error.message))
            return fail('A category with that name exists', 409)
          return fail(error.message, 400)
        }
        return json({ ok: true, action: 'create-category', categoryId: data!.id })
      }

      case 'update-category': {
        const { categoryId, patch } = body as { categoryId?: unknown; patch?: unknown }
        if (!isUuid(categoryId)) return fail('categoryId must be a uuid')
        if (typeof patch !== 'object' || patch === null) return fail('patch must be an object')
        const p = patch as Record<string, unknown>
        const update: Record<string, unknown> = {}
        if ('name' in p) {
          if (!isStr(p.name, 1, 40)) return fail('name must be 1–40 characters')
          update.name = (p.name as string).trim()
        }
        if ('displayOrder' in p) {
          if (!isInt(p.displayOrder, 0)) return fail('displayOrder must be a non-negative integer')
          update.display_order = p.displayOrder
        }
        if (Object.keys(update).length === 0) return fail('patch has no updatable fields')
        const { data, error } = await admin
          .from('categories')
          .update(update)
          .eq('id', categoryId!)
          .select('id')
        if (error) {
          if (/duplicate key/i.test(error.message))
            return fail('A category with that name exists', 409)
          return fail(error.message, 400)
        }
        if (!data?.length) return fail('Category not found', 404)
        return json({ ok: true, action: 'update-category', categoryId })
      }

      case 'delete-category': {
        const { categoryId } = body as { categoryId?: unknown }
        if (!isUuid(categoryId)) return fail('categoryId must be a uuid')
        const { data: cat } = await admin
          .from('categories')
          .select('id, name')
          .eq('id', categoryId!)
          .maybeSingle()
        if (!cat) return fail('Category not found', 404)
        const { data: used } = await admin
          .from('tasks')
          .select('id')
          .eq('category', cat.name)
          .limit(1)
          .throwOnError()
        if (used?.length) return fail('Tasks still use this category — reassign them first', 409)
        const { error } = await admin.from('categories').delete().eq('id', categoryId!)
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'delete-category', categoryId })
      }

      case 'create-task': {
        const check = validateTaskDef(body)
        if (!check.def) return fail(check.error ?? 'Invalid task')
        if (check.def.is_return) return fail(RETURN_TASK_ROLE_ERROR, 409)
        const { data: cat } = await admin
          .from('categories')
          .select('name')
          .eq('name', check.def.category)
          .maybeSingle()
        if (!cat) return fail(`Unknown category “${check.def.category}” — add it first`, 400)
        const { data, error } = await admin
          .from('tasks')
          .insert({
            ...check.def,
            is_return: false,
            first_team: check.def.first_team ?? false,
            votable: check.def.votable ?? false,
          })
          .select('id')
          .single()
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'create-task', taskId: data!.id })
      }

      case 'update-task': {
        const { taskId, patch } = body as { taskId?: unknown; patch?: unknown }
        if (!isUuid(taskId)) return fail('taskId must be a uuid')
        if (typeof patch !== 'object' || patch === null) return fail('patch must be an object')
        const merged: Record<string, unknown> = {}
        const p = patch as Record<string, unknown>
        if ('title' in p) {
          if (!isStr(p.title, 1, 80)) return fail('title must be 1–80 characters')
          merged.title = (p.title as string).trim()
        }
        if ('description' in p) {
          if (!isStr(p.description, 0, 500)) return fail('description must be ≤500 characters')
          merged.description = (p.description as string).trim()
        }
        if ('category' in p) {
          if (!isStr(p.category, 1, 40)) return fail('category must be 1–40 characters')
          merged.category = (p.category as string).trim()
        }
        if ('difficulty' in p) {
          if (typeof p.difficulty !== 'string' || !DIFFICULTIES.includes(p.difficulty as never)) {
            return fail(`difficulty must be one of: ${DIFFICULTIES.join(', ')}`)
          }
          merged.difficulty = p.difficulty
        }
        if ('points' in p) {
          // Explicit points only land when the client's custom-points toggle is
          // on (C15); otherwise the client snaps points to the new difficulty.
          if (!isInt(p.points, 0) || p.points > 1000) {
            return fail('points must be an integer between 0 and 1000')
          }
          merged.points = p.points
        }
        if ('lat' in p) {
          if (p.lat != null && !isNum(p.lat, -90, 90)) return fail('lat must be between -90 and 90')
          merged.lat = p.lat ?? null
        }
        if ('lng' in p) {
          if (p.lng != null && !isNum(p.lng, -180, 180))
            return fail('lng must be between -180 and 180')
          merged.lng = p.lng ?? null
        }
        if ('is_return' in p) return fail(RETURN_TASK_ROLE_ERROR, 409)
        for (const key of ['votable', 'first_team']) {
          if (!(key in p)) continue
          if (typeof p[key] !== 'boolean') return fail(`${key} must be a boolean`)
          merged[key] = p[key]
        }
        if (Object.keys(merged).length === 0) return fail('patch has no updatable fields')
        if (merged.category) {
          const { data: cat } = await admin
            .from('categories')
            .select('name')
            .eq('name', merged.category as string)
            .maybeSingle()
          if (!cat) return fail(`Unknown category “${merged.category}” — add it first`, 400)
        }
        // C9: clean error before the DB trigger rejects the write.
        const { data: frozen } = await admin
          .from('submissions')
          .select('id')
          .eq('task_id', taskId!)
          .limit(1)
        if (frozen?.length) {
          return fail('Task has submissions — it is frozen and cannot be modified', 409)
        }
        const { data, error } = await admin
          .from('tasks')
          .update(merged)
          .eq('id', taskId!)
          .select('id')
        if (error?.code === '23514' && error.message.includes('tasks_return_not_first_mover')) {
          return fail('A task cannot be both the return task and a first-mover task', 409)
        }
        if (error) return fail(error.message, 400)
        if (!data?.length) return fail('Task not found', 404)
        return json({ ok: true, action: 'update-task', taskId })
      }

      case 'delete-task': {
        const { taskId } = body as { taskId?: unknown }
        if (!isUuid(taskId)) return fail('taskId must be a uuid')
        const { data: subs } = await admin
          .from('submissions')
          .select('id')
          .eq('task_id', taskId!)
          .limit(1)
        if (subs?.length)
          return fail('Task has submissions — it must be preserved for scoring', 409)
        const { data, error } = await admin.from('tasks').delete().eq('id', taskId!).select('id')
        if (error) return fail(error.message, error.code === 'P17RT' ? 409 : 400)
        if (!data?.length) return fail('Task not found', 404)
        return json({ ok: true, action: 'delete-task', taskId })
      }

      case 'replace-tasks': {
        // Bulk delivery path for the real task list (P-1450). The whole call
        // runs inside the replace_tasks SQL function — one transaction, so a
        // failure anywhere rolls back everything (M25). Tasks with submissions
        // are frozen: including them with any change, or omitting them, is
        // rejected (C9).
        const raw = (body as { tasks?: unknown }).tasks
        if (!Array.isArray(raw) || raw.length === 0) return fail('tasks must be a non-empty array')
        if (raw.length > 200) return fail('tasks limited to 200 per call')
        const defs: TaskDef[] = []
        for (const r of raw) {
          const check = validateTaskDef(r)
          if (!check.def) return fail(check.error ?? 'Invalid task')
          defs.push(check.def)
        }
        const titles = new Set(defs.map((d) => d.title))
        if (titles.size !== defs.length) return fail('Duplicate titles in the payload')

        // Clean pre-check: a frozen task that would be modified or deleted
        // fails the call with a precise message before any write happens.
        const payloadByTitle = new Map(defs.map((d) => [d.title, d]))
        const { data: existing } = await admin
          .from('tasks')
          .select(
            'id, title, description, category, difficulty, points, lat, lng, is_return, first_team, votable, submissions (id)'
          )
        const existingByTitle = new Map((existing ?? []).map((t) => [t.title, t]))
        for (const def of defs) {
          const row = existingByTitle.get(def.title)
          const isReturn = row?.is_return === true
          if (def.is_return !== null && def.is_return !== isReturn) {
            return fail(RETURN_TASK_ROLE_ERROR, 409)
          }
          if (isReturn && (def.first_team ?? row?.first_team === true)) {
            return fail(
              `Task “${def.title}” cannot be both the return task and a first-mover task`,
              409
            )
          }
        }
        for (const t of existing ?? []) {
          const def = payloadByTitle.get(t.title)
          if (t.is_return && !def) {
            return fail(`Include the seeded return task “${t.title}” in the task list`, 409)
          }
          const subCount = (t as { submissions?: { id: string }[] }).submissions?.length ?? 0
          if (subCount === 0) continue
          if (!def) return fail(`Task “${t.title}” has submissions and cannot be deleted`, 409)
          if (
            def.description !== t.description ||
            def.category !== t.category ||
            def.difficulty !== t.difficulty ||
            def.points !== t.points ||
            def.lat !== (t.lat === null ? null : Number(t.lat)) ||
            def.lng !== (t.lng === null ? null : Number(t.lng)) ||
            (def.first_team ?? t.first_team === true) !== (t.first_team === true) ||
            (def.votable ?? t.votable) !== t.votable
          ) {
            return fail(`Task “${t.title}” has submissions and cannot be modified`, 409)
          }
        }

        const { data, error } = await admin.rpc('replace_tasks', {
          p_tasks: defs,
        })
        if (error) return fail(error.message, error.code === 'P17RT' ? 409 : 400)
        const counts = data as { inserted: number; updated: number; removed: number }
        return json({ ok: true, action: 'replace-tasks', ...counts })
      }

      // -------------------------------------------------------------
      // Trivia scoring and draft stage 1: captain selection.
      // -------------------------------------------------------------
      case 'trivia-questions': {
        const { personId } = body as { personId?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (!(await consumeLimit(admin, 'trivia-questions', 60, 60))) {
          return fail('Too many trivia fetches — try again in a minute.', 429)
        }
        const { data, error } = await admin.rpc('get_trivia_questions', { p_person: personId })
        if (error) return fail(error.message, error.code === 'P17TC' ? 409 : 400)
        const questions = (data as { cycle: number; questions: unknown[] }) ?? { questions: [] }
        return json({ ok: true, action: 'trivia-questions', personId, ...questions })
      }

      // P-1571: the person's own submitted attempt with the key resolved —
      // the player-facing review (no host code, like trivia-questions).
      case 'trivia-review': {
        const { personId } = body as { personId?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (!(await consumeLimit(admin, 'trivia-review', 60, 60))) {
          return fail('Too many review fetches — try again in a minute.', 429)
        }
        const { data, error } = await admin.rpc('get_trivia_review', { p_person: personId })
        if (error) return fail(error.message, error.code === 'P17TC' ? 409 : 400)
        return json({ ok: true, action: 'trivia-review', personId, ...(data as object) })
      }

      case 'submit-trivia': {
        const { personId, answers } = body as { personId?: unknown; answers?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) {
          return fail('answers must be an object of question id → option value')
        }
        if (!(await consumeLimit(admin, 'submit-trivia', 30, 60))) {
          return fail('Too many submissions — try again in a minute.', 429)
        }
        const { data, error } = await admin.rpc('submit_trivia', {
          p_person: personId,
          p_answers: answers,
        })
        if (error) return fail(error.message, error.code === 'P17TC' ? 409 : 400)
        return json({ ok: true, action: 'submit-trivia', personId, ...(data as object) })
      }

      case 'respond-captain-offer': {
        const { personId, accept } = body as { personId?: unknown; accept?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (typeof accept !== 'boolean') return fail('accept must be a boolean')
        if (!(await consumeLimit(admin, 'respond-captain-offer', 60, 60))) {
          return fail('Too many responses — try again in a minute.', 429)
        }
        const { data, error } = await admin.rpc('respond_captain_offer', {
          p_person: personId,
          p_accept: accept,
        })
        if (error) return fail(error.message, error.code === 'P17TC' ? 409 : 400)
        return json({ ok: true, action: 'respond-captain-offer', personId, ...(data as object) })
      }

      case 'start-trivia': {
        const { data, error } = await admin.rpc('start_trivia')
        if (error) return fail(error.message, error.code === 'P17TC' ? 409 : 400)
        return json({ ok: true, action: 'start-trivia', ...(data as object) })
      }

      // Recovery: candidatesExhausted in the onboarding state (fewer ranked
      // players than captainless teams) or a botched draft — clears seats,
      // offers, and attempts (questions kept) and reopens trivia.
      case 'restart-captains': {
        const { data, error } = await admin.rpc('restart_captains')
        if (error) return fail(error.message, error.code === 'P17TC' ? 409 : 400)
        return json({ ok: true, action: 'restart-captains', ...(data as object) })
      }

      case 'close-trivia': {
        const { data, error } = await admin.rpc('close_trivia')
        if (error) return fail(error.message, error.code === 'P17TC' ? 409 : 400)
        return json({ ok: true, action: 'close-trivia', ...(data as object) })
      }

      case 'skip-current-offer': {
        const { personId } = body
        if (!isUuid(personId)) return fail('personId must be a uuid')
        const { data, error } = await admin.rpc('skip_current_offer', { p_person: personId })
        if (error) return fail(error.message, error.code === 'P17TC' ? 409 : 400)
        return json({ ok: true, action: body.action, ...data })
      }

      case 'finalize-captains': {
        const { data, error } = await admin.rpc('finalize_captains')
        if (error) return rpcFail(error)
        return json({ ok: true, action: body.action, ...data })
      }

      case 'get-trivia-scores': {
        const { data, error } = await admin.rpc('get_trivia_scores')
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: body.action, scores: data })
      }

      // P-1569 / P-1574: per-player completion and score for the host's
      // Trivia & Captains list, ranked before the round closes.
      case 'trivia-progress': {
        const { data, error } = await admin.rpc('get_trivia_progress')
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: body.action, progress: data })
      }

      case 'start-draft':
      case 'draft-pick':
      case 'draft-skip':
      case 'draft-auto-pick': {
        const action = body.action
        const { personId, pickPersonId, turnSeq } = body
        const args: Record<string, string | number> = {}
        if (action !== 'start-draft') {
          if (!isInt(turnSeq, 1) || !Number.isSafeInteger(turnSeq)) {
            return fail('turnSeq must be a positive safe integer')
          }
          args.p_turn_seq = turnSeq
        }
        if (action === 'draft-pick') {
          if (!isUuid(personId)) return fail('personId must be a uuid')
          if (!isUuid(pickPersonId)) return fail('pickPersonId must be a uuid')
          if (!(await consumeLimit(admin, 'draft-pick', 60, 60))) {
            return fail('Too many draft picks — try again in a minute.', 429)
          }
          args.p_captain = personId
          args.p_pick = pickPersonId
        }
        const { data, error } = await admin.rpc(action.replaceAll('-', '_'), args)
        if (error?.code === 'P17TC') {
          const code = error.message.split(':', 1)[0]
          const currentTurn = code === 'stale_turn' ? JSON.parse(error.details) : undefined
          return json({ ok: false, error: error.message, code, currentTurn }, 409)
        }
        if (error) return fail(error.message, 400)
        return json({ ok: true, action, ...(data as object) })
      }

      case 'set-small-team': {
        const { personId, small } = body
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (typeof small !== 'boolean') return fail('small must be a boolean')
        const { data, error } = await admin
          .from('people')
          .update({ small_team: small })
          .eq('id', personId)
          .select('id, small_team')
        if (error) return rpcFail(error)
        if (!data?.length) return fail('Person not found', 404)
        return json({ ok: true, action: body.action, personId, smallTeam: data[0].small_team })
      }

      // -------------------------------------------------------------
      // P-1523: captain or host (x-host-code) team identity and free agents.
      // -------------------------------------------------------------
      case 'update-team-identity': {
        const { teamId, personId, name, mascotKey, color } = body as {
          teamId?: unknown
          personId?: unknown
          name?: unknown
          mascotKey?: unknown
          color?: unknown
        }
        if (!isUuid(teamId)) return fail('teamId must be a uuid')
        const identity = validateTeamIdentity({ name, mascotKey, color })
        if (!identity.value) return fail(identity.error ?? 'Invalid team identity')
        let captainId: string | null = null
        if (!requiresHostCode) {
          if (!isUuid(personId)) return fail('personId must be a uuid')
          if (!(await consumeLimit(admin, 'update-team-identity', 30, 60))) {
            return fail('Too many team changes — try again in a minute.', 429)
          }
          captainId = personId
        }
        const { data, error } = await admin.rpc('update_team_identity', {
          p_team: teamId,
          p_captain: captainId,
          p_name: identity.value.name,
          p_mascot: identity.value.mascotKey,
          p_color: identity.value.color,
        })
        if (error) return rpcFail(error)
        return json({ ok: true, action: body.action, ...(data as object) })
      }

      case 'pickup-free-agent': {
        const { captainPersonId, personId, teamId } = body as {
          captainPersonId?: unknown
          personId?: unknown
          teamId?: unknown
        }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        let captainId: string | null = null
        let targetTeamId: string | null = null
        if (requiresHostCode) {
          if (teamId != null && !isUuid(teamId)) return fail('teamId must be a uuid')
          targetTeamId = (teamId as string | undefined) ?? null
        } else {
          if (!isUuid(captainPersonId)) return fail('captainPersonId must be a uuid')
          if (!(await consumeLimit(admin, 'pickup-free-agent', 60, 60))) {
            return fail('Too many pickups — try again in a minute.', 429)
          }
          captainId = captainPersonId
        }
        const { data, error } = await admin.rpc('pickup_free_agent', {
          p_captain: captainId,
          p_person: personId,
          p_team: targetTeamId,
        })
        if (error) return rpcFail(error)
        return json({ ok: true, action: body.action, ...(data as object) })
      }

      // -------------------------------------------------------------
      // P-1527 scoring mechanic (appended block): the start marker
      // rides the clock start (the host phone's position captured
      // client-side before this call), the pre-game settings triad
      // (soft/hard/maxPenalty) shares set-limits' lock.
      // -------------------------------------------------------------
      case 'scoring-start': {
        const force = (body as { force?: unknown }).force === true
        // P-1527 H1: a restart is a NEW game. The export guard applies unless
        // the host explicitly bypasses it (distinct from `force`, which only
        // says "this is a restart").
        const bypassExportGuard =
          (body as { bypassExportGuard?: unknown }).bypassExportGuard === true
        const now = new Date().toISOString()
        const {
          softLimitMinutes,
          hardLimitMinutes,
          maxPenalty,
          testMode,
          startLat,
          startLng,
          startAccuracy,
        } = body as {
          softLimitMinutes?: unknown
          hardLimitMinutes?: unknown
          maxPenalty?: unknown
          testMode?: unknown
          startLat?: unknown
          startLng?: unknown
          startAccuracy?: unknown
        }
        if (testMode !== undefined && typeof testMode !== 'boolean')
          return fail('testMode must be a boolean')
        if (!isNum(startLat, -90, 90)) return fail('startLat must be between -90 and 90')
        if (!isNum(startLng, -180, 180)) return fail('startLng must be between -180 and 180')
        if (startAccuracy != null && !isNum(startAccuracy, 0, Number.MAX_VALUE)) {
          return fail('startAccuracy must be a finite number ≥ 0')
        }
        const accuracy = startAccuracy != null && startAccuracy <= 50000 ? startAccuracy : null
        const patch: Record<string, unknown> = {
          game_start: now,
          ended_at: null,
          start_lat: startLat as number,
          start_lng: startLng as number,
          start_accuracy: accuracy,
        }
        if (testMode !== undefined) patch.test_mode = testMode
        if (softLimitMinutes !== undefined || hardLimitMinutes !== undefined) {
          if (!isInt(softLimitMinutes, 1)) return fail('softLimitMinutes must be an integer ≥ 1')
          if (!isInt(hardLimitMinutes, 1)) return fail('hardLimitMinutes must be an integer ≥ 1')
          if ((hardLimitMinutes as number) > 600) return fail('hardLimitMinutes capped at 600')
          if ((softLimitMinutes as number) >= (hardLimitMinutes as number)) {
            return fail('softLimitMinutes must be strictly less than hardLimitMinutes')
          }
          patch.soft_limit_minutes = softLimitMinutes
          patch.hard_limit_minutes = hardLimitMinutes
        }
        if (maxPenalty !== undefined) {
          if (!isInt(maxPenalty, 0)) return fail('maxPenalty must be an integer ≥ 0')
          if ((maxPenalty as number) > 1000) return fail('maxPenalty capped at 1000')
          patch.max_penalty = maxPenalty
        }
        if (force) {
          // Restart = wipe (owner decision): guard + destructive wipe + fresh
          // clock and marker in ONE transaction, so an upload can never land
          // between the old game's records and the new one.
          const { data, error } = await admin.rpc('host_game_restart', {
            p_force: bypassExportGuard,
            p_start_lat: startLat as number,
            p_start_lng: startLng as number,
            p_start_accuracy: accuracy,
            p_soft: (softLimitMinutes as number | undefined) ?? null,
            p_hard: (hardLimitMinutes as number | undefined) ?? null,
            p_max_penalty: (maxPenalty as number | undefined) ?? null,
            p_test_mode: testMode ?? false,
          })
          if (error) {
            if (error.code === 'P17XF') return resultsNotFinalised(error.message)
            if (error.code === 'P17IX') {
              return json({ ok: false, error: error.message, code: 'results_not_exported' }, 409)
            }
            if (error.code === 'P17XR') return fail(error.message, 409)
            return fail(error.message, 400)
          }
          // P-1566: the restart wiped the old game's submissions and media
          // rows, so sweep the orphaned blobs into their own dated folder
          // before returning (same post-commit rule as reset-game: a refused
          // restart never reaches here, and a sweep failure is reported, never
          // fatal).
          const media = await sweepMedia(admin)
          return json({
            ok: true,
            action: 'scoring-start',
            restarted: true,
            wiped: true,
            ...(data as object),
            media,
          })
        }
        const { data, error } = await admin
          .from('game_state')
          .update(patch)
          .eq('id', 1)
          .is('game_start', null)
          .select(
            'id, soft_limit_minutes, hard_limit_minutes, max_penalty, test_mode, start_lat, start_lng, start_accuracy'
          )
        if (error) return fail(error.message, 400)
        if (!data.length) return fail('Clock state changed — refresh before starting', 409)
        return json({
          ok: true,
          action: 'scoring-start',
          game_start: now,
          restarted: false,
          wiped: false,
          soft_limit_minutes: data?.[0]?.soft_limit_minutes,
          hard_limit_minutes: data?.[0]?.hard_limit_minutes,
          max_penalty: data?.[0]?.max_penalty,
          test_mode: data?.[0]?.test_mode,
          start_lat: data?.[0]?.start_lat,
          start_lng: data?.[0]?.start_lng,
          start_accuracy: data?.[0]?.start_accuracy,
        })
      }

      case 'set-scoring-settings': {
        const {
          softLimitMinutes,
          hardLimitMinutes,
          maxPenalty,
          testMode,
          frostbyteIntervalMinutes,
        } = body as {
          softLimitMinutes?: unknown
          hardLimitMinutes?: unknown
          maxPenalty?: unknown
          testMode?: unknown
          frostbyteIntervalMinutes?: unknown
        }
        if (testMode !== undefined && typeof testMode !== 'boolean')
          return fail('testMode must be a boolean')
        if (!isInt(softLimitMinutes, 1)) return fail('softLimitMinutes must be an integer ≥ 1')
        if (!isInt(hardLimitMinutes, 1)) return fail('hardLimitMinutes must be an integer ≥ 1')
        if ((hardLimitMinutes as number) > 600) return fail('hardLimitMinutes capped at 600')
        if ((softLimitMinutes as number) >= (hardLimitMinutes as number)) {
          return fail('softLimitMinutes must be strictly less than hardLimitMinutes')
        }
        if (!isInt(maxPenalty, 0)) return fail('maxPenalty must be an integer ≥ 0')
        if ((maxPenalty as number) > 1000) return fail('maxPenalty capped at 1000')
        const interval =
          frostbyteIntervalMinutes === undefined
            ? null
            : frostbyteIntervalPatch(frostbyteIntervalMinutes)
        if (typeof interval === 'string') return fail(interval)
        const { error, data } = await admin
          .from('game_state')
          .update({
            soft_limit_minutes: softLimitMinutes as number,
            hard_limit_minutes: hardLimitMinutes as number,
            max_penalty: maxPenalty as number,
            ...(testMode !== undefined ? { test_mode: testMode } : {}),
            ...(interval != null ? { frostbyte_interval_minutes: interval } : {}),
          })
          .eq('id', 1)
          .is('game_start', null)
          .select(
            'soft_limit_minutes, hard_limit_minutes, max_penalty, test_mode, frostbyte_interval_minutes'
          )
        if (error) return fail(error.message, 400)
        if (!data.length) return fail('Scoring settings are locked once the game starts', 409)
        return json({
          ok: true,
          action: 'set-scoring-settings',
          soft_limit_minutes: data?.[0]?.soft_limit_minutes,
          hard_limit_minutes: data?.[0]?.hard_limit_minutes,
          max_penalty: data?.[0]?.max_penalty,
          test_mode: data?.[0]?.test_mode,
          frostbyte_interval_minutes: data?.[0]?.frostbyte_interval_minutes,
        })
      }

      case 'set-task-flags': {
        const {
          taskId,
          isReturn,
          firstTeam: firstTeamFlag,
        } = body as {
          taskId?: unknown
          isReturn?: unknown
          firstTeam?: unknown
        }
        if (!isUuid(taskId)) return fail('taskId must be a uuid')
        if (isReturn !== undefined) return fail(RETURN_TASK_ROLE_ERROR, 409)
        if (firstTeamFlag != null && typeof firstTeamFlag !== 'boolean') {
          return fail('firstTeam must be a boolean')
        }
        if (firstTeamFlag == null) return fail('firstTeam is required')
        const { data: task } = await admin
          .from('tasks')
          .select('id, is_return')
          .eq('id', taskId!)
          .maybeSingle()
        if (!task) return fail('Task not found', 404)
        if (task.is_return && firstTeamFlag) {
          return fail('A task cannot be both the return task and a first-mover task', 409)
        }
        const { data: frozen } = await admin
          .from('submissions')
          .select('id')
          .eq('task_id', taskId!)
          .limit(1)
        if (frozen?.length) {
          return fail('Task has submissions — it is frozen and cannot be modified', 409)
        }
        const { error } = await admin
          .from('tasks')
          .update({ first_team: firstTeamFlag })
          .eq('id', taskId!)
          .select('id')
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'set-task-flags', taskId })
      }

      // -------------------------------------------------------------
      // P-1514: feed engagement. Likes and comments bind to the caller's
      // person id (never a name) and never touch scoring. The SQL functions
      // validate the person + submission (P0002 → 404), serialize a toggle on
      // the submission row, and enforce comment authorship (P17AU → 403).
      // P-1545: comment likes share the contract — toggle_comment_like
      // validates the person + comment (P0002 → 404) and serializes a toggle
      // on the comment row.
      // -------------------------------------------------------------
      case 'toggle-like': {
        const { personId, submissionId } = body as { personId?: unknown; submissionId?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (!isUuid(submissionId)) return fail('submissionId must be a uuid')
        if (!(await consumeLimit(admin, `toggle-like:${personId}`, 60, 60))) {
          return fail('Too many likes — try again in a minute.', 429)
        }
        const { data, error } = await admin.rpc('toggle_submission_like', {
          p_person: personId,
          p_submission: submissionId,
        })
        if (error) return rpcFail(error)
        return json({ ok: true, action: 'toggle-like', submissionId, ...(data as object) })
      }

      case 'add-comment': {
        const { personId, submissionId } = body as { personId?: unknown; submissionId?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (!isUuid(submissionId)) return fail('submissionId must be a uuid')
        const raw = (body as { body?: unknown }).body
        const text = typeof raw === 'string' ? raw.trim() : ''
        if (!text || [...text].length > 500) return fail('Comment must be 1–500 characters')
        if (!(await consumeLimit(admin, `add-comment:${personId}`, 20, 60))) {
          return fail('Too many comments — try again in a minute.', 429)
        }
        const { data, error } = await admin.rpc('add_submission_comment', {
          p_person: personId,
          p_submission: submissionId,
          p_body: text,
        })
        if (error) return rpcFail(error)
        return json({ ok: true, action: 'add-comment', comment: data })
      }

      case 'delete-comment': {
        const { personId, commentId } = body as { personId?: unknown; commentId?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (!isUuid(commentId)) return fail('commentId must be a uuid')
        if (!(await consumeLimit(admin, `delete-comment:${personId}`, 60, 60))) {
          return fail('Too many comment changes — try again in a minute.', 429)
        }
        const { error } = await admin.rpc('delete_submission_comment', {
          p_person: personId,
          p_comment: commentId,
        })
        if (error) return rpcFail(error)
        return json({ ok: true, action: 'delete-comment', commentId })
      }

      case 'toggle-comment-like': {
        const { personId, commentId } = body as { personId?: unknown; commentId?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (!isUuid(commentId)) return fail('commentId must be a uuid')
        if (!(await consumeLimit(admin, `toggle-comment-like:${personId}`, 60, 60))) {
          return fail('Too many likes — try again in a minute.', 429)
        }
        const { data, error } = await admin.rpc('toggle_comment_like', {
          p_person: personId,
          p_comment: commentId,
        })
        if (error) return rpcFail(error)
        return json({ ok: true, action: 'toggle-comment-like', commentId, ...(data as object) })
      }

      // P-1551: post emoji reactions. One reaction per person per post, toggled
      // against a fixed set: the emoji is validated here (400, never a round
      // trip) and again by the SQL CHECK. The RPC returns the resulting emoji
      // (null when toggled off) plus the per-emoji counts in display order.
      case 'toggle-emoji-reaction': {
        const { personId, submissionId, emoji } = body as {
          personId?: unknown
          submissionId?: unknown
          emoji?: unknown
        }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (!isUuid(submissionId)) return fail('submissionId must be a uuid')
        if (!isReactionEmoji(emoji)) return fail('Unknown reaction emoji')
        if (!(await consumeLimit(admin, `toggle-emoji-reaction:${personId}`, 60, 60))) {
          return fail('Too many reactions — try again in a minute.', 429)
        }
        const { data, error } = await admin.rpc('toggle_submission_emoji_reaction', {
          p_person: personId,
          p_submission: submissionId,
          p_emoji: emoji,
        })
        if (error) return rpcFail(error)
        return json({
          ok: true,
          action: 'toggle-emoji-reaction',
          submissionId,
          ...(data as object),
        })
      }

      default:
        return fail(`Unknown action: ${String(body.action)}`)
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Unexpected error', 500)
  }
})
