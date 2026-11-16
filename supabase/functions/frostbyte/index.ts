// Frostbyte — LLM narrator bot (P-1451, hardened per P-1453). Posts playful
// game-status updates to the feed at clock ticks 15/30/45/60/75 and a
// game-over wrap-up (tick 0).
//
// Server-side standings (C6/C18): the function computes standings itself from
// the DB with the service role — earliest approved submission per (team,
// task), the same configurable-limit decay as the client scoreboard, sweep
// bonuses from the locked formula, stored awards, and computed first_team
// winners not already persisted. The client invokes with ONLY `{ tick }`; any
// payload standings are ignored — untrusted input never reaches the prompt.
//
// Scheduler (tick-watch): the host panel invokes `frostbyte { tick: 'watch' }`
// every 30s while the game runs; the function decides which tick is due and
// whether the wrap-up should fire. It is idempotent and self-sufficient, so
// any caller (or a Supabase cron schedule via `supabase secrets`/scheduled
// functions — see README) can drive it instead.
//
// Provider: OpenRouter chat-completions API. The key lives ONLY in the Edge
// Function secret `OPENROUTER_API_KEY`. If the LLM call fails we post nothing,
// roll back the claim row, and return an error so a later invocation can retry
// the tick. We never fall back to canned lines.
//
// Test hook: `OPENROUTER_BASE_URL` overrides the API origin so verification
// can mock the endpoint (default https://openrouter.ai/api/v1).
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

const OPENROUTER_API_KEY = Deno.env.get('OPENROUTER_API_KEY') ?? ''
const OPENROUTER_MODEL = Deno.env.get('OPENROUTER_MODEL') ?? 'google/gemini-3.8-flash'
const OPENROUTER_BASE_URL = Deno.env.get('OPENROUTER_BASE_URL') ?? 'https://openrouter.ai/api/v1'
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

// Numeric ticks are game-clock minutes; 0 is the 'over' (wrap-up) sentinel.
const TICK_MINUTES = [15, 30, 45, 60, 75] as const
const OVER_TICK = 0
const VALID_TICKS = new Set<number>([...TICK_MINUTES, OVER_TICK])

// M18: a claim row with an empty body older than this is recyclable — the
// generator that claimed it died before posting.
const CLAIM_STALE_MS = 5 * 60_000

// M20: the prompt is bounded by characters, not team count — no team cap.
const STANDINGS_CHAR_BUDGET = 1200
const MAX_NAME_LEN = 48

// In-memory rate limit for LLM spend safety (~1 LLM call per tick per 10s,
// global). Edge instances are ephemeral, so this bounds retry bursts; the
// narrator_posts unique (tick, game_start) index is the durable guard.
const RATE_WINDOW_MS = 10_000
const lastClaim = new Map<number, number>()

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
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

// ---------------------------------------------------------------------------
// Server-side standings — mirrors src/lib/scoring.ts so the narrator always
// sees the same numbers the scoreboard shows.
// ---------------------------------------------------------------------------

interface TeamRow { id: string; name: string | null; color: string }
interface TaskRow { id: string; title: string; category: string; points: number }
interface SubRow { id: string; task_id: string; team_id: string; status: string; created_at: string }
interface BonusRow {
  id: string
  name: string
  points: number
  rule_type: string
  active: boolean
  config: Record<string, unknown> | null
}
interface AwardRow { bonus_id: string; team_id: string; submission_id: string | null }

const HEX_NAMES: Record<string, string> = {
  '#e63946': 'Red',
  '#457b9d': 'Snow',
  '#2a9d8f': 'Green',
  '#e9c46a': 'Gold',
}

function teamName(t: TeamRow): string {
  if (t.name) return t.name
  const c = (t.color ?? '').trim()
  const label = HEX_NAMES[c.toLowerCase()]
  return label ? `Team ${label}` : `Team ${c}`
}

interface Standing {
  name: string
  score: number
  lastActivityMin: number | null
}

function decayedPoints(full: number, minutes: number, soft: number, hard: number): number {
  if (minutes <= soft) return full
  if (minutes >= hard) return 0
  return Math.max(0, Math.round((full * (hard - minutes)) / (hard - soft)))
}

function sweepBasePoints(tasksInCategory: number, totalTasks: number): number {
  if (totalTasks <= 0 || tasksInCategory <= 0) return 0
  return Math.round(50 * (tasksInCategory / totalTasks))
}

async function computeStandings(admin: SupabaseClient): Promise<Standing[] | null> {
  const [teamsR, tasksR, subsR, bonusesR, awardsR, gsR] = await Promise.all([
    admin.from('teams').select('id, name, color'),
    admin.from('tasks').select('id, title, category, points'),
    admin.from('submissions').select('id, task_id, team_id, status, created_at'),
    admin.from('bonuses').select('id, name, points, rule_type, active, config'),
    admin.from('bonus_awards').select('bonus_id, team_id, submission_id'),
    admin.from('game_state').select('game_start, soft_limit_minutes, hard_limit_minutes').eq('id', 1).maybeSingle(),
  ])
  if (teamsR.error || tasksR.error || subsR.error || bonusesR.error || awardsR.error || gsR.error) {
    return null
  }
  const teams = (teamsR.data ?? []) as TeamRow[]
  const tasks = (tasksR.data ?? []) as TaskRow[]
  const subs = (subsR.data ?? []) as SubRow[]
  const bonuses = (bonusesR.data ?? []) as BonusRow[]
  const awards = (awardsR.data ?? []) as AwardRow[]

  const gameStart = gsR.data?.game_start ? new Date(gsR.data.game_start).getTime() : null
  const soft = Number(gsR.data?.soft_limit_minutes ?? 60)
  const hard = Number(gsR.data?.hard_limit_minutes ?? 90)

  const at = (s: SubRow): number => new Date(s.created_at).getTime()
  const earns = (s: SubRow): boolean =>
    gameStart == null || !Number.isFinite(at(s)) || at(s) - gameStart < hard * 60_000

  // Earliest approved submission per (team, task).
  const best = new Map<string, SubRow>()
  for (const s of subs) {
    if (s.status !== 'approved' || !earns(s) || !Number.isFinite(at(s))) continue
    const key = `${s.team_id}:${s.task_id}`
    const cur = best.get(key)
    if (!cur || at(s) < at(cur)) best.set(key, s)
  }

  const scores = new Map<string, number>()
  for (const t of teams) scores.set(t.id, 0)
  const lastActivity = new Map<string, number | null>()
  for (const t of teams) lastActivity.set(t.id, null)

  const taskById = new Map(tasks.map((t) => [t.id, t]))
  for (const s of best.values()) {
    const task = taskById.get(s.task_id)
    if (!task) continue
    const minutes = gameStart != null ? Math.max(0, (at(s) - gameStart) / 60_000) : 0
    scores.set(s.team_id, (scores.get(s.team_id) ?? 0) + decayedPoints(task.points, minutes, soft, hard))
    const prev = lastActivity.get(s.team_id)
    if (prev == null || minutes > prev) lastActivity.set(s.team_id, minutes)
  }

  // Sweeps: locked formula, computed live — never stored amounts.
  const byCategory = new Map<string, TaskRow[]>()
  for (const t of tasks) {
    const list = byCategory.get(t.category)
    if (list) list.push(t)
    else byCategory.set(t.category, [t])
  }
  for (const [category, catTasks] of byCategory) {
    const taskIds = new Set(catTasks.map((t) => t.id))
    const perTeam = new Map<string, Map<string, SubRow>>()
    for (const s of best.values()) {
      if (!taskIds.has(s.task_id)) continue
      let m = perTeam.get(s.team_id)
      if (!m) {
        m = new Map()
        perTeam.set(s.team_id, m)
      }
      m.set(s.task_id, s)
    }
    const covered: { teamId: string; coveredAt: number }[] = []
    for (const [teamId, m] of perTeam) {
      if (m.size < catTasks.length) continue
      let coveredAt = 0
      for (const s of m.values()) coveredAt = Math.max(coveredAt, at(s))
      covered.push({ teamId, coveredAt })
    }
    if (covered.length === 0) continue
    covered.sort((a, b) => a.coveredAt - b.coveredAt || a.teamId.localeCompare(b.teamId))
    const base = sweepBasePoints(catTasks.length, tasks.length)
    covered.forEach((c, i) => {
      scores.set(c.teamId, (scores.get(c.teamId) ?? 0) + (i === 0 ? base * 2 : base))
    })
  }

  // Stored awards (manual / vote / first_team backfill). Sweep awards cannot
  // exist (DB trigger), so every stored row adds bonuses.points.
  const bonusById = new Map(bonuses.map((b) => [b.id, b]))
  for (const a of awards) {
    const b = bonusById.get(a.bonus_id)
    if (!b) continue
    scores.set(a.team_id, (scores.get(a.team_id) ?? 0) + b.points)
  }

  // first_team: computed winners not already persisted (rows win).
  const awardedPairs = new Set(awards.map((a) => `${a.bonus_id}:${a.team_id}`))
  const approved = subs
    .filter((s) => s.status === 'approved' && earns(s) && Number.isFinite(at(s)))
    .sort((a, b) => at(a) - at(b) || a.id.localeCompare(b.id))
  for (const b of bonuses) {
    if (b.rule_type !== 'first_team') continue
    const nRaw = Number(b.config?.n ?? 1)
    const n = Number.isFinite(nRaw) && nRaw >= 1 ? Math.floor(nRaw) : 1
    const taskIds = Array.isArray(b.config?.task_ids) ? new Set(b.config.task_ids as string[]) : null
    const seenTeams = new Set<string>()
    let winners = 0
    for (const s of approved) {
      if (taskIds && !taskIds.has(s.task_id)) continue
      if (seenTeams.has(s.team_id)) continue
      seenTeams.add(s.team_id)
      if (awardedPairs.has(`${b.id}:${s.team_id}`)) continue
      scores.set(s.team_id, (scores.get(s.team_id) ?? 0) + b.points)
      winners++
      if (winners >= n) break
    }
  }

  // M20: bound the prompt payload by characters, not team count.
  const standings: Standing[] = teams
    .map((t) => ({
      name: teamName(t).slice(0, MAX_NAME_LEN),
      score: scores.get(t.id) ?? 0,
      lastActivityMin: lastActivity.get(t.id) ?? null,
    }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))

  return standings
}

function standingsBlock(standings: Standing[]): string {
  if (standings.length === 0) return 'No scores reported yet.'
  const lines: string[] = []
  let used = 0
  let omitted = 0
  for (const s of standings) {
    const last = s.lastActivityMin != null ? `, last submission ~${Math.round(s.lastActivityMin)} min in` : ''
    const line = `- ${s.name}: ${s.score} pts${last}`
    if (used + line.length + 1 > STANDINGS_CHAR_BUDGET) {
      omitted++
      continue
    }
    lines.push(line)
    used += line.length + 1
  }
  if (omitted > 0) lines.push(`(+${omitted} more teams not shown)`)
  return lines.join('\n')
}

const SYSTEM_PROMPT = `You are Frostbyte, the narrator of a family Christmas scavenger hunt. You post short big-picture status updates to the event's live feed as the game unfolds.

Voice: playful Christmas narrator with competitive-drama energy — like a sports commentator who loves the holidays. Think cozy-and-festive meets breaking-news hype: rivalries heating up, comeback stakes, snow-dusted suspense.

Hard rules:
- 2 to 3 sentences. Never longer.
- Weave in the actual standings you are given (team names, scores, who's hot or stalling) — never invent scores, teams, or events.
- At most one emoji per post, if any. No sign-offs, no hashtags, no markdown.
- Plain prose only.`

function userPrompt(tick: number, minute: number, standings: Standing[]): string {
  if (tick === OVER_TICK) {
    return `The game just ended (it ran ${minute} minutes total). Write the final wrap-up post. Final standings:\n\n${standingsBlock(standings)}\n\nCelebrate the winner, give the chase a dramatic send-off, and wish everyone a merry finish.`
  }
  return `Game clock: minute ${minute} of the hunt. Write the status post for this moment. Current standings:\n\n${standingsBlock(standings)}\n\nNarrate where the race stands right now — who leads, who's lurking, what it means for the rest of the hunt.`
}

interface OpenRouterChoice {
  message?: { content?: unknown }
}

interface OpenRouterResponse {
  choices?: OpenRouterChoice[]
  error?: { message?: unknown }
}

async function generatePost(tick: number, minute: number, standings: Standing[]): Promise<string | null> {
  const res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OPENROUTER_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: OPENROUTER_MODEL,
      max_tokens: 200,
      temperature: 0.9,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt(tick, minute, standings) },
      ],
    }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) return null
  const data = (await res.json().catch(() => null)) as OpenRouterResponse | null
  const content = data?.choices?.[0]?.message?.content
  if (typeof content !== 'string') return null
  const text = content.trim()
  if (text.length === 0 || text.length > 600) return null
  return text
}

// ---------------------------------------------------------------------------
// Tick claiming. narrator_posts rows are keyed by (tick, game_start): a clock
// restart gets a fresh namespace (M21) and old claims never collide. An empty
// claim body means generation is in flight; older than CLAIM_STALE_MS it is
// recyclable (M18) — the claiming instance died before posting.
// ---------------------------------------------------------------------------
type ClaimResult = 'claimed' | 'posted' | 'in-flight' | 'error'

async function tryClaim(
  admin: SupabaseClient,
  tick: number,
  gameStartIso: string,
): Promise<ClaimResult> {
  const ins = await admin
    .from('narrator_posts')
    .insert({ tick, body: '', game_start: gameStartIso })
    .select('id')
    .single()
  if (!ins.error) return 'claimed'
  if (ins.error.code !== '23505') return 'error'

  const { data: rows } = await admin
    .from('narrator_posts')
    .select('id, body, created_at, game_start')
    .eq('tick', tick)
  const mine = (rows ?? []).find((r) => r.game_start === gameStartIso)
  if (!mine) return 'in-flight' // raced under a game_start we can't see; be safe
  if (mine.body && mine.body.length > 0) return 'posted'
  if (Date.now() - new Date(mine.created_at).getTime() < CLAIM_STALE_MS) return 'in-flight'

  // Stale empty claim: recycle it (delete + re-claim).
  const del = await admin.from('narrator_posts').delete().eq('id', mine.id)
  if (del.error) return 'error'
  const reclaim = await admin
    .from('narrator_posts')
    .insert({ tick, body: '', game_start: gameStartIso })
    .select('id')
    .single()
  if (!reclaim.error) return 'claimed'
  if (reclaim.error.code === '23505') return 'in-flight'
  return 'error'
}

async function isPosted(
  admin: SupabaseClient,
  tick: number,
  gameStartIso: string,
): Promise<boolean> {
  const { data: rows } = await admin
    .from('narrator_posts')
    .select('body, game_start')
    .eq('tick', tick)
  return (rows ?? []).some((r) => r.game_start === gameStartIso && r.body && r.body.length > 0)
}

async function releaseClaim(admin: SupabaseClient, tick: number, gameStartIso: string): Promise<void> {
  await admin
    .from('narrator_posts')
    .delete()
    .eq('tick', tick)
    .eq('game_start', gameStartIso)
}

async function runTick(
  admin: SupabaseClient,
  tick: number,
  gameStartMs: number,
  endedAtMs: number | null,
  standings: Standing[],
): Promise<Response> {
  const gameStartIso = new Date(gameStartMs).toISOString()

  const claim = await tryClaim(admin, tick, gameStartIso)
  if (claim === 'posted' || claim === 'in-flight') {
    return json({ ok: true, tick, posted: false, skipped: true })
  }
  if (claim === 'error') return fail('Could not claim the tick', 500)

  const nowMs = Date.now()
  const prev = lastClaim.get(tick)
  if (prev != null && nowMs - prev < RATE_WINDOW_MS) {
    await releaseClaim(admin, tick, gameStartIso)
    return fail('Rate limited — one narrator attempt per tick per 10s', 429)
  }
  lastClaim.set(tick, nowMs)

  const minuteForPrompt =
    tick === OVER_TICK ? Math.round(((endedAtMs ?? Date.now()) - gameStartMs) / 60_000) : tick
  let text: string | null = null
  try {
    text = await generatePost(tick, minuteForPrompt, standings)
  } catch {
    text = null
  }
  if (text === null) {
    // LLM failure: post nothing. Roll back the claim so the tick can be
    // retried by any caller later; the next tick also tries on its own.
    await releaseClaim(admin, tick, gameStartIso)
    return fail('Narrator generation failed — tick left unclaimed', 502)
  }

  const upd = await admin
    .from('narrator_posts')
    .update({ body: text })
    .eq('tick', tick)
    .eq('game_start', gameStartIso)
    .select('id')
  if (upd.error || !upd.data?.length) {
    await releaseClaim(admin, tick, gameStartIso)
    return fail(upd.error?.message ?? 'Failed to store narrator post', 500)
  }
  return json({ ok: true, tick, posted: true })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return fail('POST only', 405)

  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return fail('Server misconfigured: service-role env not set', 500)
  }

  const body = (await req.json().catch(() => null)) as { tick?: unknown } | null
  if (!body) return fail('JSON body required')

  // Accept 15/30/45/60/75 as numbers, 'over' as the wrap-up sentinel, and
  // 'watch' as the scheduler entry point. Any client-provided standings in
  // the body are ignored — standings are computed server-side (C6).
  let tick: number | 'watch'
  if (body.tick === 'over') {
    tick = OVER_TICK
  } else if (body.tick === 'watch') {
    tick = 'watch'
  } else if (typeof body.tick === 'number' && Number.isInteger(body.tick)) {
    tick = body.tick
  } else {
    return fail("tick must be 15/30/45/60/75, 'over', or 'watch'")
  }
  if (tick !== 'watch' && !VALID_TICKS.has(tick)) return fail('Unknown tick')

  const admin: SupabaseClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  })

  try {
    const { data: gs, error: gsErr } = await admin
      .from('game_state')
      .select('game_start, ended_at, soft_limit_minutes, hard_limit_minutes')
      .eq('id', 1)
      .maybeSingle()
    if (gsErr) return fail(gsErr.message, 400)
    if (!gs?.game_start) {
      if (tick === 'watch') return json({ ok: true, skipped: true, reason: 'clock not started' })
      return fail('Game clock has not started', 409)
    }

    const startMs = new Date(gs.game_start).getTime()
    const endedAtMs = gs.ended_at ? new Date(gs.ended_at).getTime() : null
    const now = Date.now()
    const elapsedMin = Math.max(0, (now - startMs) / 60_000)

    if (tick === 'watch') {
      // Scheduler entry point: fire the highest due, unposted tick; fire the
      // wrap-up once ended_at is set (M19: honor current limits — tick due-ness
      // comes from server time, the wrap-up from the real end).
      if (!OPENROUTER_API_KEY) return json({ ok: false, error: 'not configured' })
      const standings = await computeStandings(admin)
      if (standings === null) return fail('Could not compute standings', 500)
      if (endedAtMs != null) {
        if (await isPosted(admin, OVER_TICK, new Date(startMs).toISOString())) {
          return json({ ok: true, tick: 'watch', posted: false, skipped: true })
        }
        return await runTick(admin, OVER_TICK, startMs, endedAtMs, standings)
      }
      for (const t of [...TICK_MINUTES].reverse()) {
        if (t > elapsedMin) continue
        if (await isPosted(admin, t, new Date(startMs).toISOString())) continue
        return await runTick(admin, t, startMs, null, standings)
      }
      return json({ ok: true, tick: 'watch', posted: false, skipped: true, reason: 'no due tick' })
    }

    if (tick === OVER_TICK) {
      if (!endedAtMs) return fail("Game has not ended — 'over' only fires after ended_at is set", 409)
    } else {
      if (endedAtMs) return fail('Game has ended — only the wrap-up tick is allowed', 409)
      if (elapsedMin < tick) return fail(`Tick ${tick} has not been reached yet (${Math.floor(elapsedMin)} min elapsed)`, 409)
    }

    // Graceful no-key path: return before claiming so the tick stays open for
    // when the secret gets configured. The app treats this as silence.
    if (!OPENROUTER_API_KEY) {
      return json({ ok: false, error: 'not configured' })
    }

    const standings = await computeStandings(admin)
    if (standings === null) return fail('Could not compute standings', 500)
    return await runTick(admin, tick, startMs, endedAtMs, standings)
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Unexpected error', 500)
  }
})
