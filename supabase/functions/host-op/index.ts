import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

// Service-role key lives ONLY here (function env), never in the static bundle.
const HOST_CODE = Deno.env.get('HOST_CODE') ?? ''
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

const RULE_TYPES = ['sweep_category', 'first_team', 'manual', 'vote'] as const

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-host-code',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function fail(error: string, status = 400): Response {
  return json({ ok: false, error }, status)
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
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
}

function isStr(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && v.trim().length >= min && v.trim().length <= max
}

function isInt(v: unknown, min = 0): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min
}

const DIFFICULTIES = ['easy', 'medium', 'hard'] as const
const TIEBREAKS = ['earliest', 'latest'] as const

function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)
}

function isNum(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
}

interface TaskDef {
  title: string
  description: string
  category: string
  difficulty: string
  points: number
  lat: number | null
  lng: number | null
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
  if (t.lng != null && !isNum(t.lng, -180, 180)) return { error: 'lng must be between -180 and 180' }
  return {
    def: {
      title: (t.title as string).trim(),
      description: typeof t.description === 'string' ? t.description.trim() : '',
      category: (t.category as string).trim(),
      difficulty: t.difficulty as string,
      points: t.points as number,
      lat: (t.lat as number) ?? null,
      lng: (t.lng as number) ?? null,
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

interface HostRequest {
  action?: unknown
  [k: string]: unknown
}

interface AwardInput {
  bonusId?: unknown
  teamId?: unknown
  submissionId?: unknown
}

function normalizeAward(a: unknown): { bonusId: string; teamId: string; submissionId: string | null } | null {
  if (typeof a !== 'object' || a === null) return null
  const r = a as AwardInput
  if (!isUuid(r.bonusId) || !isUuid(r.teamId)) return null
  if (r.submissionId != null && !isUuid(r.submissionId)) return null
  return { bonusId: r.bonusId, teamId: r.teamId, submissionId: r.submissionId ?? null }
}

// Hard stop for awards: submissions at/after the game's configured hard
// limit cannot back an award, no matter what the client computed.
async function assertAwardsBeforeHardStop(
  admin: SupabaseClient,
  awards: { submissionId: string | null }[],
): Promise<Response | null> {
  const ids = [...new Set(awards.map((a) => a.submissionId).filter((s): s is string => s != null))]
  if (ids.length === 0) return null
  const { data: gs } = await admin
    .from('game_state')
    .select('game_start, hard_limit_minutes')
    .eq('id', 1)
    .maybeSingle()
  if (!gs?.game_start) return null
  const hardMin = Number(gs.hard_limit_minutes) || 90
  const startMs = new Date(gs.game_start).getTime()
  const { data: subs, error } = await admin
    .from('submissions')
    .select('id, created_at')
    .in('id', ids)
  if (error) return fail(error.message, 400)
  for (const s of subs ?? []) {
    if (new Date(s.created_at).getTime() - startMs >= hardMin * 60_000) {
      return fail(`Submission is past the ${hardMin}-minute hard stop and cannot earn bonuses`)
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// C12: award validation shared by award-bonus and award-computed. A stored
// award must reference an approved submission owned by the award's team; vote
// bonuses may only award their own task's submissions; first_team honors the
// #10 canonical cap (one winner per task_ids entry when task_ids is set, else
// config.n winners).
// ---------------------------------------------------------------------------
async function validateAward(
  admin: SupabaseClient,
  a: { bonusId: string; teamId: string; submissionId: string | null },
  existingCounts: Map<string, number>,
  bonusById: Map<string, { rule_type: string; config: Record<string, unknown> | null }>,
): Promise<Response | null> {
  const bonus = bonusById.get(a.bonusId)
  if (!bonus) return fail(`Bonus ${a.bonusId} not found`, 404)
  if (bonus.rule_type === 'sweep_category') {
    return fail('Sweep bonuses are computed live and can never be stored as awards', 409)
  }

  if (a.submissionId) {
    const { data: sub, error } = await admin
      .from('submissions')
      .select('id, team_id, task_id, status')
      .eq('id', a.submissionId)
      .maybeSingle()
    if (error) return fail(error.message, 400)
    if (!sub) return fail(`Submission ${a.submissionId} not found`, 404)
    if (sub.status !== 'approved') {
      return fail('Awards can only reference approved submissions', 409)
    }
    if (sub.team_id !== a.teamId) {
      return fail("The submission's team does not match the award's team", 409)
    }
    if (bonus.rule_type === 'vote') {
      const cfgTaskId = (bonus.config as { task_id?: unknown } | null)?.task_id
      if (cfgTaskId !== sub.task_id) {
        return fail('A vote bonus can only be awarded for a submission on its own task', 409)
      }
    }
    if (bonus.rule_type === 'first_team') {
      const taskIds = (bonus.config as { task_ids?: unknown } | null)?.task_ids
      if (Array.isArray(taskIds) && taskIds.length > 0 && !taskIds.includes(sub.task_id)) {
        return fail('first_team award references a submission outside the configured task set', 409)
      }
    }
  }

  // n-limit (#10, CANONICAL task_ids semantics): with task_ids configured the
  // cap is ONE winner per task_ids entry (earliest non-already-winning team,
  // teams dedupe across entries — same computation as the client scoreboard
  // and the vendored _shared/bonuses.ts), so the stored-award cap is
  // task_ids.length, NOT config.n. Without task_ids the whole task set is one
  // pool of config.n winners.
  if (bonus.rule_type === 'first_team') {
    const cfg = bonus.config as { n?: unknown; task_ids?: unknown } | null
    const taskIds = Array.isArray(cfg?.task_ids) ? (cfg!.task_ids as string[]) : null
    const nRaw = Number(cfg?.n ?? 1)
    const n = Number.isFinite(nRaw) && nRaw >= 1 ? Math.floor(nRaw) : 1
    const cap = taskIds && taskIds.length > 0 ? taskIds.length : n
    const existing = existingCounts.get(a.bonusId) ?? 0
    if (existing >= cap) {
      return fail(
        taskIds
          ? `first_team bonus already has its ${cap} task_ids winner(s)`
          : `first_team bonus already has its ${n} winner(s)`,
        409,
      )
    }
    existingCounts.set(a.bonusId, existing + 1)
  }
  return null
}

async function loadBonusMap(
  admin: SupabaseClient,
  bonusIds: string[],
): Promise<Map<string, { rule_type: string; config: Record<string, unknown> | null }>> {
  const { data } = await admin
    .from('bonuses')
    .select('id, rule_type, config')
    .in('id', bonusIds)
  return new Map((data ?? []).map((b) => [b.id, b as { rule_type: string; config: Record<string, unknown> | null }]))
}

async function loadAwardCounts(admin: SupabaseClient, bonusIds: string[]): Promise<Map<string, number>> {
  if (bonusIds.length === 0) return new Map()
  const { data } = await admin
    .from('bonus_awards')
    .select('bonus_id')
    .in('bonus_id', bonusIds)
  const counts = new Map<string, number>()
  for (const a of data ?? []) counts.set(a.bonus_id, (counts.get(a.bonus_id) ?? 0) + 1)
  return counts
}

// M9: vote bonus config validation — task must exist, judged must be a bool,
// tiebreak must be a known value.
async function validateVoteConfig(
  admin: SupabaseClient,
  config: Record<string, unknown>,
): Promise<Response | null> {
  const taskId = config.task_id
  if (!isUuid(taskId)) return fail('vote bonus config.task_id must be a task uuid')
  const { data: task } = await admin.from('tasks').select('id').eq('id', taskId).maybeSingle()
  if (!task) return fail('vote bonus config.task_id must reference an existing task', 409)
  if (typeof config.judged !== 'boolean') {
    return fail('vote bonus config.judged must be a boolean')
  }
  if (config.tiebreak != null && !TIEBREAKS.includes(config.tiebreak as never)) {
    return fail(`vote bonus config.tiebreak must be one of: ${TIEBREAKS.join(', ')}`)
  }
  return null
}

// M1: durable global rate limiting backed by the rate_limit table (atomic
// per-key upsert in the DB). X-Forwarded-For is client-supplied and never
// trusted, so limits are global per tick bucket, not per claimed IP.
async function consumeLimit(
  admin: SupabaseClient,
  key: string,
  max: number,
  windowSecs: number,
): Promise<boolean> {
  const { data, error } = await admin.rpc('consume_rate_limit', {
    p_key: key,
    p_max: max,
    p_window_secs: windowSecs,
  })
  if (error) throw new Error(error.message)
  return data === true
}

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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return fail('POST only', 405)

  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return fail('Server misconfigured: service-role env not set', 500)
  }

  const body = (await req.json().catch(() => null)) as HostRequest | null
  if (!body || typeof body.action !== 'string') return fail('Missing action')

  const admin: SupabaseClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  })

  try {
    // Player actions need no host code; everything else does. create-person
    // upgrades to the unrestricted host path when a valid code is presented.
    const presentedCode = req.headers.get('x-host-code') ?? ''
    const isPlayerAction = body.action === 'flag' || body.action === 'create-person' ||
      body.action === 'cast-vote' || body.action === 'claim-player'
    if (!isPlayerAction || (body.action === 'create-person' && presentedCode.length > 0)) {
      if (!HOST_CODE) return fail('Server misconfigured: HOST_CODE secret not set', 500)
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
          locked ? 429 : 401,
        )
      }
      await clearHostFailures(admin, lockKey)
    }

    switch (body.action) {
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
        const { data: sub } = await admin
          .from('submissions')
          .select('id, status')
          .eq('id', submissionId!)
          .maybeSingle()
        if (!sub) return fail('Submission not found', 404)
        if (sub.status !== 'approved') {
          return fail(`Submission is ${sub.status} — only approved submissions can be flagged`, 409)
        }
        const { error } = await admin
          .from('submissions')
          .update({ status: 'flagged' })
          .eq('id', submissionId!)
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'flag', submissionId, status: 'flagged' })
      }

      // -------------------------------------------------------------
      // C2: voting moved here. Anon has no INSERT/UPDATE path onto
      // bonus_votes anymore; this is the only write path.
      // -------------------------------------------------------------
      case 'cast-vote': {
        const { bonusId, submissionId, voterKey } = body as {
          bonusId?: unknown
          submissionId?: unknown
          voterKey?: unknown
        }
        if (!isUuid(bonusId)) return fail('bonusId must be a uuid')
        if (!isUuid(submissionId)) return fail('submissionId must be a uuid')
        if (!isStr(voterKey, 1, 60)) return fail('voterKey must be a name (1–60 characters)')

        if (!(await consumeLimit(admin, 'cast-vote', 120, 60))) {
          return fail('Too many votes — try again in a minute.', 429)
        }

        const { data: bonus } = await admin
          .from('bonuses')
          .select('id, rule_type, active')
          .eq('id', bonusId!)
          .maybeSingle()
        if (!bonus) return fail('Bonus not found', 404)
        if (bonus.rule_type !== 'vote') return fail('That bonus does not accept votes', 409)
        if (!bonus.active) return fail('Voting is closed for this bonus', 409)

        const { data: submission } = await admin
          .from('submissions')
          .select('id, team_id, status')
          .eq('id', submissionId!)
          .maybeSingle()
        if (!submission) return fail('Submission not found', 404)
        if (submission.status !== 'approved') {
          return fail('Votes can only be cast on approved submissions', 409)
        }

        const { data: voter } = await admin
          .from('people')
          .select('id, team_id')
          .eq('name', (voterKey as string).trim())
          .maybeSingle()
        if (!voter) return fail('Voter not found', 404)
        if (!voter.team_id) return fail('Voter is not on a team yet', 409)
        if (voter.team_id === submission.team_id) {
          return fail("You can't vote for your own team's submission", 409)
        }

        // Upsert: changing your vote replaces it (unique on bonus+voter).
        const { error } = await admin
          .from('bonus_votes')
          .upsert(
            {
              bonus_id: bonusId as string,
              submission_id: submissionId as string,
              voter_key: (voterKey as string).trim(),
              created_at: new Date().toISOString(),
            },
            { onConflict: 'bonus_id,voter_key' },
          )
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'cast-vote', bonusId, submissionId, voterKey })
      }

      // -------------------------------------------------------------
      // C3: joining a team moved here. Anon has no UPDATE on people;
      // claims are atomic (team_id must still be null), resuming your own
      // seat is allowed, and moving a seated person is a host action.
      // -------------------------------------------------------------
      case 'claim-player': {
        const { personId, teamId, joinCode } = body as {
          personId?: unknown
          teamId?: unknown
          joinCode?: unknown
        }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (!isUuid(teamId)) return fail('teamId must be a uuid')

        if (!(await consumeLimit(admin, 'claim-player', 60, 60))) {
          return fail('Too many claims — try again in a minute.', 429)
        }

        const { data: team } = await admin
          .from('teams')
          .select('id, join_code')
          .eq('id', teamId!)
          .maybeSingle()
        if (!team) return fail('Team not found', 404)
        // Optional but enforced when present: proves knowledge of the join code.
        if (joinCode != null) {
          if (typeof joinCode !== 'string' || joinCode.toUpperCase() !== team.join_code) {
            return fail('Invalid join code for that team', 403)
          }
        }

        const { data: person } = await admin
          .from('people')
          .select('id, team_id')
          .eq('id', personId!)
          .maybeSingle()
        if (!person) return fail('Person not found', 404)
        if (person.team_id === teamId) {
          return json({ ok: true, action: 'claim-player', personId, teamId, resumed: true })
        }
        if (person.team_id != null) {
          return fail('That person is already on a team — the host can move them', 409)
        }

        // Atomic claim: only succeeds while the seat is still empty. The
        // pairing trigger propagates to paired people under the service role.
        const { data: claimed, error } = await admin
          .from('people')
          .update({ team_id: teamId })
          .eq('id', personId!)
          .is('team_id', null)
          .select('id')
        if (error) return fail(error.message, 400)
        if (!claimed?.length) {
          return fail('That person was just claimed by someone else', 409)
        }
        return json({ ok: true, action: 'claim-player', personId, teamId, resumed: false })
      }

      // -------------------------------------------------------------
      // M6: closing a vote bonus tallies, awards, and deactivates in one
      // SQL function (single transaction — no partial states).
      // -------------------------------------------------------------
      case 'close-vote': {
        const { bonusId } = body as { bonusId?: unknown }
        if (!isUuid(bonusId)) return fail('bonusId must be a uuid')
        const { data, error } = await admin.rpc('close_vote', { p_bonus: bonusId })
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'close-vote', ...(data as Record<string, unknown>) })
      }

      case 'ping':
        return json({ ok: true, action: 'ping' })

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

      case 'set-captain': {
        const { teamId, personId } = body as { teamId?: unknown; personId?: unknown }
        if (!isUuid(teamId)) return fail('teamId must be a uuid')
        if (personId !== null && !isUuid(personId)) return fail('personId must be a uuid or null')
        if (personId !== null) {
          const { data: person, error } = await admin
            .from('people')
            .select('id, team_id')
            .eq('id', personId)
            .maybeSingle()
          if (error) return fail(error.message, 400)
          if (!person) return fail('Person not found', 404)
          if (person.team_id !== teamId) {
            return fail('Captain must be a member of the team')
          }
        }
        const { error } = await admin
          .from('teams')
          .update({ captain_person_id: personId })
          .eq('id', teamId)
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'set-captain', teamId, personId })
      }

      case 'rename-team': {
        const { teamId, name } = body as { teamId?: unknown; name?: unknown }
        if (!isUuid(teamId)) return fail('teamId must be a uuid')
        if (!isStr(name, 1, 40)) return fail('name must be 1–40 characters')
        const { error } = await admin
          .from('teams')
          .update({ name: (name as string).trim() })
          .eq('id', teamId)
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'rename-team', teamId, name: (name as string).trim() })
      }

      case 'clock-start': {
        // One-way: refuses when a clock already exists unless force restarts.
        // M21: a restart gets a fresh narrator-claim namespace via the
        // game_start column on narrator_posts, so old claims never collide.
        const force = (body as { force?: unknown }).force === true
        const { data: gs } = await admin
          .from('game_state')
          .select('game_start')
          .eq('id', 1)
          .maybeSingle()
        if (gs?.game_start && !force) return fail('Game clock already started', 409)
        const now = new Date().toISOString()
        const { error } = await admin
          .from('game_state')
          .update({ game_start: now, ended_at: null })
          .eq('id', 1)
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'clock-start', game_start: now, restarted: force })
      }

      case 'clock-stop': {
        const now = new Date().toISOString()
        const { error } = await admin.from('game_state').update({ ended_at: now }).eq('id', 1)
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'clock-stop', ended_at: now })
      }

      case 'set-limits': {
        const { softLimitMinutes, hardLimitMinutes } = body as {
          softLimitMinutes?: unknown
          hardLimitMinutes?: unknown
        }
        if (!isInt(softLimitMinutes, 1)) return fail('softLimitMinutes must be an integer ≥ 1')
        if (!isInt(hardLimitMinutes, 1)) return fail('hardLimitMinutes must be an integer ≥ 1')
        if ((hardLimitMinutes as number) > 600) return fail('hardLimitMinutes capped at 600')
        if ((softLimitMinutes as number) >= (hardLimitMinutes as number)) {
          return fail('softLimitMinutes must be strictly less than hardLimitMinutes')
        }
        const { error, data } = await admin
          .from('game_state')
          .update({
            soft_limit_minutes: softLimitMinutes as number,
            hard_limit_minutes: hardLimitMinutes as number,
          })
          .eq('id', 1)
          .select('soft_limit_minutes, hard_limit_minutes')
        if (error) return fail(error.message, 400)
        return json({
          ok: true,
          action: 'set-limits',
          soft_limit_minutes: data?.[0]?.soft_limit_minutes,
          hard_limit_minutes: data?.[0]?.hard_limit_minutes,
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
        if (typeof b.ruleType !== 'string' || !RULE_TYPES.includes(b.ruleType as never)) {
          return fail(`ruleType must be one of: ${RULE_TYPES.join(', ')}`)
        }
        if (b.config != null && (typeof b.config !== 'object' || Array.isArray(b.config) || b.config === null)) {
          return fail('config must be a JSON object')
        }
        const config = (b.config as Record<string, unknown> | undefined) ?? {}
        if (b.ruleType === 'vote') {
          const cfgErr = await validateVoteConfig(admin, config)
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
        // Vote bonuses open/close via this flag (no status column in the schema).
        if ('active' in p) {
          if (typeof p.active !== 'boolean') return fail('active must be a boolean')
          update.active = p.active
        }
        if (Object.keys(update).length === 0) return fail('patch has no updatable fields')
        if ('config' in update) {
          const { data: bonus } = await admin
            .from('bonuses')
            .select('rule_type')
            .eq('id', bonusId!)
            .maybeSingle()
          if (!bonus) return fail('Bonus not found', 404)
          if (bonus.rule_type === 'vote') {
            const cfgErr = await validateVoteConfig(admin, update.config as Record<string, unknown>)
            if (cfgErr) return cfgErr
          }
        }
        const { data, error } = await admin
          .from('bonuses')
          .update(update)
          .eq('id', bonusId!)
          .select('id')
        if (error) return fail(error.message, 400)
        if (!data?.length) return fail('Bonus not found', 404)
        return json({ ok: true, action: 'update-bonus', bonusId, update })
      }

      case 'award-bonus': {
        const award = normalizeAward(body)
        if (!award) return fail('bonusId/teamId (uuid) and optional submissionId required')
        const deadlineErr = await assertAwardsBeforeHardStop(admin, [award])
        if (deadlineErr) return deadlineErr
        const bonusById = await loadBonusMap(admin, [award.bonusId])
        const counts = await loadAwardCounts(admin, [award.bonusId])
        const invalid = await validateAward(admin, award, counts, bonusById)
        if (invalid) return invalid
        // Idempotent: skip an identical (bonus, team, submission) award.
        let q = admin
          .from('bonus_awards')
          .select('id')
          .eq('bonus_id', award.bonusId)
          .eq('team_id', award.teamId)
        q = award.submissionId ? q.eq('submission_id', award.submissionId) : q.is('submission_id', null)
        const { data: existing } = await q
        if (existing?.length) {
          return json({ ok: true, action: 'award-bonus', inserted: false, alreadyAwarded: true })
        }
        const { error } = await admin.from('bonus_awards').insert({
          bonus_id: award.bonusId,
          team_id: award.teamId,
          submission_id: award.submissionId,
        })
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'award-bonus', inserted: true })
      }

      case 'award-computed': {
        // Host backfill for awards the scoreboard computes client-side
        // (first_team winners; sweep results are live-computed every render and
        // would double-count if persisted, so they are rejected here).
        const raw = (body as { awards?: unknown }).awards
        if (!Array.isArray(raw) || raw.length === 0) return fail('awards must be a non-empty array')
        if (raw.length > 64) return fail('awards limited to 64 per call')
        const awards = raw.map(normalizeAward)
        if (awards.some((a) => a === null)) return fail('each award needs bonusId + teamId (uuids)')
        const list = awards as NonNullable<(typeof awards)[number]>[]

        const deadlineErr = await assertAwardsBeforeHardStop(admin, list)
        if (deadlineErr) return deadlineErr

        const bonusIds = [...new Set(list.map((a) => a.bonusId))]
        const bonusById = await loadBonusMap(admin, bonusIds)
        for (const a of list) {
          const b = bonusById.get(a.bonusId)
          if (!b) return fail(`Bonus ${a.bonusId} not found`, 404)
          if (b.rule_type !== 'first_team') {
            return fail(
              `award-computed only backfills first_team bonuses (got ${b.rule_type}); sweeps are computed live`,
              400,
            )
          }
        }
        const counts = await loadAwardCounts(admin, bonusIds)
        for (const a of list) {
          const invalid = await validateAward(admin, a, counts, bonusById)
          if (invalid) return invalid
        }

        const seen = new Set<string>()
        const { data: existingAwards } = await admin
          .from('bonus_awards')
          .select('bonus_id, team_id, submission_id')
          .in('bonus_id', bonusIds)
        for (const a of existingAwards ?? []) {
          seen.add(`${a.bonus_id}:${a.team_id}:${a.submission_id ?? ''}`)
        }
        const toInsert = list.filter((a) => {
          const k = `${a.bonusId}:${a.teamId}:${a.submissionId ?? ''}`
          if (seen.has(k)) return false
          seen.add(k)
          return true
        })
        if (toInsert.length === 0) {
          return json({ ok: true, action: 'award-computed', inserted: 0, skipped: list.length })
        }
        const { error } = await admin.from('bonus_awards').insert(
          toInsert.map((a) => ({
            bonus_id: a.bonusId,
            team_id: a.teamId,
            submission_id: a.submissionId,
          })),
        )
        if (error) return fail(error.message, 400)
        return json({
          ok: true,
          action: 'award-computed',
          inserted: toInsert.length,
          skipped: list.length - toInsert.length,
        })
      }

      // ---------------------------------------------------------------
      // Setup actions (P-1452). Host code required (create-person also
      // runs host-free when game_state.allow_free_names is on).
      // ---------------------------------------------------------------
      case 'create-team': {
        const { color, name } = body as { color?: unknown; name?: unknown }
        if (!isHexColor(color)) return fail('color must be a hex value like #e63946')
        if (name != null && name !== '' && !isStr(name, 1, 40)) {
          return fail('name must be 1–40 characters')
        }
        const joinCode = await generateJoinCode(admin)
        const { data, error } = await admin
          .from('teams')
          .insert({
            join_code: joinCode,
            color: (color as string).toLowerCase(),
            name: typeof name === 'string' && name.trim() ? name.trim() : null,
          })
          .select('id, join_code')
          .single()
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'create-team', teamId: data!.id, joinCode: data!.join_code })
      }

      case 'update-team': {
        const { teamId, patch } = body as { teamId?: unknown; patch?: unknown }
        if (!isUuid(teamId)) return fail('teamId must be a uuid')
        if (typeof patch !== 'object' || patch === null) return fail('patch must be an object')
        const p = patch as Record<string, unknown>
        const update: Record<string, unknown> = {}
        if ('color' in p) {
          if (!isHexColor(p.color)) return fail('color must be a hex value like #e63946')
          update.color = (p.color as string).toLowerCase()
        }
        if ('name' in p) {
          if (p.name != null && !isStr(p.name, 1, 40)) return fail('name must be 1–40 characters')
          update.name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : null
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
        const { data, error } = await admin.from('teams').update(update).eq('id', teamId!).select('id')
        if (error) return fail(error.message, 400)
        if (!data?.length) return fail('Team not found', 404)
        return json({ ok: true, action: 'update-team', teamId, update })
      }

      case 'delete-team': {
        const { teamId } = body as { teamId?: unknown }
        if (!isUuid(teamId)) return fail('teamId must be a uuid')
        const [{ data: members }, { data: subs }] = await Promise.all([
          admin.from('people').select('id').eq('team_id', teamId!).limit(1),
          admin.from('submissions').select('id').eq('team_id', teamId!).limit(1),
        ])
        if (members?.length) return fail('Team still has members — move or remove them first', 409)
        if (subs?.length) return fail('Team has submissions — they must be preserved for scoring', 409)
        const { data, error } = await admin.from('teams').delete().eq('id', teamId!).select('id')
        if (error) return fail(error.message, 400)
        if (!data?.length) return fail('Team not found', 404)
        return json({ ok: true, action: 'delete-team', teamId })
      }

      case 'create-person': {
        // Host path (valid code) is unrestricted. Free path requires the
        // game_state flag — an accepted trust rule (see README): the join
        // screen can add names not on the roster, rate-limited to 5/min
        // globally because X-Forwarded-For is untrustworthy.
        const name = (body as { name?: unknown }).name
        if (!isStr(name, 1, 60)) return fail('name must be 1–60 characters')
        if (presentedCode.length === 0) {
          const { data: gs } = await admin
            .from('game_state')
            .select('allow_free_names')
            .eq('id', 1)
            .maybeSingle()
          if (!gs?.allow_free_names) {
            return fail("Free names aren't enabled for this game", 403)
          }
          if (!(await consumeLimit(admin, 'create-person', 5, 60))) {
            return fail('Too many names added — try again in a minute.', 429)
          }
        }
        const { data, error } = await admin
          .from('people')
          .insert({ name: (name as string).trim() })
          .select('id, name')
          .single()
        if (error) {
          if (error.code === '23505' || /duplicate key/i.test(error.message)) {
            return fail(`The name “${(name as string).trim()}” is already taken`, 409)
          }
          return fail(error.message, 400)
        }
        return json({ ok: true, action: 'create-person', personId: data!.id, name: data!.name })
      }

      case 'update-person': {
        const { personId, patch } = body as { personId?: unknown; patch?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        if (typeof patch !== 'object' || patch === null) return fail('patch must be an object')
        const name = (patch as { name?: unknown }).name
        if (!isStr(name, 1, 60)) return fail('name must be 1–60 characters')
        // M11: renames break attribution. Blocked unless the person has no
        // submissions (person_name) and no votes (voter_key stores the name).
        // player_pairs references people by id, so renames never break pairs.
        const { data: person } = await admin
          .from('people')
          .select('id, name')
          .eq('id', personId!)
          .maybeSingle()
        if (!person) return fail('Person not found', 404)
        if ((name as string).trim() !== person.name) {
          const [{ data: subs }, { data: votes }] = await Promise.all([
            admin.from('submissions').select('id').eq('person_name', person.name).limit(1),
            admin.from('bonus_votes').select('id').eq('voter_key', person.name).limit(1),
          ])
          if (subs?.length || votes?.length) {
            return fail('This person has submissions or votes — their name cannot be changed', 409)
          }
        }
        const { error } = await admin
          .from('people')
          .update({ name: (name as string).trim() })
          .eq('id', personId!)
        if (error) {
          if (/duplicate key/i.test(error.message)) return fail('That name is already taken', 409)
          return fail(error.message, 400)
        }
        return json({ ok: true, action: 'update-person', personId })
      }

      case 'delete-person': {
        const { personId } = body as { personId?: unknown }
        if (!isUuid(personId)) return fail('personId must be a uuid')
        const { data: person } = await admin
          .from('people')
          .select('id, name')
          .eq('id', personId!)
          .maybeSingle()
        if (!person) return fail('Person not found', 404)
        const { data: subs } = await admin
          .from('submissions')
          .select('id')
          .eq('person_name', person.name)
          .limit(1)
        if (subs?.length) {
          return fail('This person has submissions — their evidence must stay attributed', 409)
        }
        const { error } = await admin.from('people').delete().eq('id', personId!)
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'delete-person', personId })
      }

      case 'create-pair': {
        const { personA, personB, label } = body as {
          personA?: unknown
          personB?: unknown
          label?: unknown
        }
        if (!isUuid(personA) || !isUuid(personB)) return fail('personA/personB must be uuids')
        if (personA === personB) return fail('A pair needs two different people')
        if (label != null && !isStr(label, 0, 40)) return fail('label must be ≤40 characters')
        const { data: existing } = await admin
          .from('player_pairs')
          .select('id, person_a, person_b')
        const clash = (existing ?? []).find(
          (p) =>
            (p.person_a === personA && p.person_b === personB) ||
            (p.person_a === personB && p.person_b === personA),
        )
        if (clash) return fail('Those two people are already paired', 409)
        const { data, error } = await admin
          .from('player_pairs')
          .insert({
            person_a: personA as string,
            person_b: personB as string,
            label: typeof label === 'string' && label.trim() ? label.trim() : null,
          })
          .select('id')
          .single()
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'create-pair', pairId: data!.id })
      }

      case 'delete-pair': {
        const { pairId } = body as { pairId?: unknown }
        if (!isUuid(pairId)) return fail('pairId must be a uuid')
        const { data, error } = await admin.from('player_pairs').delete().eq('id', pairId!).select('id')
        if (error) return fail(error.message, 400)
        if (!data?.length) return fail('Pair not found', 404)
        return json({ ok: true, action: 'delete-pair', pairId })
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
          if (/duplicate key/i.test(error.message)) return fail('A category with that name exists', 409)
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
          if (/duplicate key/i.test(error.message)) return fail('A category with that name exists', 409)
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
        if (used?.length) return fail('Tasks still use this category — reassign them first', 409)
        const { error } = await admin.from('categories').delete().eq('id', categoryId!)
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'delete-category', categoryId })
      }

      case 'create-task': {
        const check = validateTaskDef(body)
        if (!check.def) return fail(check.error ?? 'Invalid task')
        const { data: cat } = await admin
          .from('categories')
          .select('name')
          .eq('name', check.def.category)
          .maybeSingle()
        if (!cat) return fail(`Unknown category “${check.def.category}” — add it first`, 400)
        const { data, error } = await admin.from('tasks').insert(check.def).select('id').single()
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
          if (!isInt(p.points, 1) || (p.points as number) > 1000) {
            return fail('points must be an integer between 1 and 1000')
          }
          merged.points = p.points
        }
        if ('lat' in p) {
          if (p.lat != null && !isNum(p.lat, -90, 90)) return fail('lat must be between -90 and 90')
          merged.lat = p.lat ?? null
        }
        if ('lng' in p) {
          if (p.lng != null && !isNum(p.lng, -180, 180)) return fail('lng must be between -180 and 180')
          merged.lng = p.lng ?? null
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
        const { data, error } = await admin.from('tasks').update(merged).eq('id', taskId!).select('id')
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
        if (subs?.length) return fail('Task has submissions — it must be preserved for scoring', 409)
        const { data, error } = await admin.from('tasks').delete().eq('id', taskId!).select('id')
        if (error) return fail(error.message, 400)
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
          .select('id, title, description, category, difficulty, points, lat, lng, submissions (id)')
        for (const t of existing ?? []) {
          const subCount = (t as { submissions?: { id: string }[] }).submissions?.length ?? 0
          if (subCount === 0) continue
          const def = payloadByTitle.get(t.title)
          if (!def) return fail(`Task “${t.title}” has submissions and cannot be deleted`, 409)
          if (
            def.description !== t.description ||
            def.category !== t.category ||
            def.difficulty !== t.difficulty ||
            def.points !== t.points ||
            def.lat !== (t.lat === null ? null : Number(t.lat)) ||
            def.lng !== (t.lng === null ? null : Number(t.lng))
          ) {
            return fail(`Task “${t.title}” has submissions and cannot be modified`, 409)
          }
        }

        const { data, error } = await admin.rpc('replace_tasks', {
          p_tasks: defs.map((d) => ({
            title: d.title,
            description: d.description,
            category: d.category,
            difficulty: d.difficulty,
            points: d.points,
            lat: d.lat,
            lng: d.lng,
          })),
        })
        if (error) return fail(error.message, 400)
        const counts = data as { inserted: number; updated: number; removed: number }
        return json({ ok: true, action: 'replace-tasks', ...counts })
      }

      case 'set-free-names': {
        const { allowFreeNames } = body as { allowFreeNames?: unknown }
        if (typeof allowFreeNames !== 'boolean') return fail('allowFreeNames must be a boolean')
        const { error } = await admin
          .from('game_state')
          .update({ allow_free_names: allowFreeNames })
          .eq('id', 1)
        if (error) return fail(error.message, 400)
        return json({ ok: true, action: 'set-free-names', allowFreeNames })
      }

      default:
        return fail(`Unknown action: ${String(body.action)}`)
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Unexpected error', 500)
  }
})
