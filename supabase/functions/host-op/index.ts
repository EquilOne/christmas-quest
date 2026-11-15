import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

// Service-role key lives ONLY here (function env), never in the static bundle.
const HOST_CODE = Deno.env.get('HOST_CODE') ?? ''
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

const RULE_TYPES = ['sweep_category', 'first_team', 'manual', 'vote'] as const

// Best-effort in-memory rate limit for the host-code-free `flag` action
// (~20/min per IP). Edge instances are ephemeral, so this bounds bursts
// rather than being a durable quota.
const FLAG_WINDOW_MS = 60_000
const FLAG_MAX_PER_WINDOW = 20
const flagTimestamps = new Map<string, number[]>()

function flagAllowedForIp(ip: string): boolean {
  const now = Date.now()
  const recent = (flagTimestamps.get(ip) ?? []).filter((t) => now - t < FLAG_WINDOW_MS)
  if (recent.length >= FLAG_MAX_PER_WINDOW) {
    flagTimestamps.set(ip, recent)
    return false
  }
  recent.push(now)
  flagTimestamps.set(ip, recent)
  return true
}

function clientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for')
  if (fwd) return fwd.split(',')[0].trim()
  return req.headers.get('cf-connecting-ip') ?? 'unknown'
}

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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return fail('POST only', 405)

  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return fail('Server misconfigured: service-role env not set', 500)
  }

  const body = (await req.json().catch(() => null)) as HostRequest | null

  // `flag` is a player action (feed "flag for review" button) — no host code.
  // Everything else requires it.
  if (body?.action !== 'flag') {
    if (!HOST_CODE) return fail('Server misconfigured: HOST_CODE secret not set', 500)
    const presented = req.headers.get('x-host-code') ?? ''
    if (!hostCodeMatches(presented)) return fail('Invalid host code', 401)
  }

  if (!body || typeof body.action !== 'string') return fail('Missing action')

  const admin: SupabaseClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  })

  try {
    switch (body.action) {
      case 'flag': {
        const ip = clientIp(req)
        if (!flagAllowedForIp(ip)) return fail('Too many flags — try again in a minute.', 429)
        const submissionId = (body as { submissionId?: unknown }).submissionId
        if (!isUuid(submissionId)) return fail('submissionId must be a uuid')
        const { data, error } = await admin
          .from('submissions')
          .update({ status: 'flagged' })
          .eq('id', submissionId)
          .select('id, status')
        if (error) return fail(error.message, 400)
        if (!data?.length) return fail('Submission not found', 404)
        return json({ ok: true, action: 'flag', submissionId, status: 'flagged' })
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
        const { data, error } = await admin
          .from('bonuses')
          .insert({
            name: (b.name as string).trim(),
            description: typeof b.description === 'string' ? b.description.trim() : '',
            points: b.points as number,
            rule_type: b.ruleType as string,
            config: (b.config as Record<string, unknown> | undefined) ?? {},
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
        const { data: bonus } = await admin
          .from('bonuses')
          .select('id, rule_type')
          .eq('id', award.bonusId)
          .maybeSingle()
        if (!bonus) return fail('Bonus not found', 404)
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
        const { data: bonuses, error: bErr } = await admin
          .from('bonuses')
          .select('id, rule_type')
          .in('id', bonusIds)
        if (bErr) return fail(bErr.message, 400)
        const byId = new Map((bonuses ?? []).map((b) => [b.id, b]))
        for (const a of list) {
          const b = byId.get(a.bonusId)
          if (!b) return fail(`Bonus ${a.bonusId} not found`, 404)
          if (b.rule_type !== 'first_team') {
            return fail(
              `award-computed only backfills first_team bonuses (got ${b.rule_type}); sweeps are computed live`,
              400,
            )
          }
        }

        const { data: existingAwards } = await admin
          .from('bonus_awards')
          .select('bonus_id, team_id')
          .in('bonus_id', bonusIds)
        const seen = new Set(
          (existingAwards ?? []).map((a) => `${a.bonus_id}:${a.team_id}`),
        )
        const toInsert = list.filter((a) => {
          const k = `${a.bonusId}:${a.teamId}`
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

      default:
        return fail(`Unknown action: ${String(body.action)}`)
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Unexpected error', 500)
  }
})
