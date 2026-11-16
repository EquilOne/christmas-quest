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
// Canonical scoring (re-review #21): standings come from the VENDORED client
// modules in ../_shared — never a hand-ported copy. Same decay, same sweep
// formula, same voided-award and microsecond handling as the scoreboard.
import { computeScoreboard, rankScores } from '../_shared/scoring.ts'
import type { BonusAwardRow, BonusRow, SubmissionRow, TaskRow, TeamRow } from '../_shared/scoring.ts'
import { pagedAll, tableOrder } from '../_shared/paged.ts'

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
// Server-side standings — computed by the VENDORED canonical modules
// (../_shared/scoring.ts + bonuses.ts, #21). List reads are keyset-paged via
// ../_shared/paged.ts so no server max-rows cap can truncate the inputs (#22).
// ---------------------------------------------------------------------------

interface Standing {
  name: string
  score: number
  lastActivityMin: number | null
}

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

interface GameStateLite {
  game_start: string
  ended_at: string | null
  soft_limit_minutes: number | null
  hard_limit_minutes: number | null
}

async function computeStandings(
  admin: SupabaseClient,
  gs: GameStateLite,
): Promise<Standing[] | null> {
  const [teamsR, tasksR, subsR, bonusesR, awardsR] = await Promise.all([
    pagedAll<TeamRow>(() => admin.from('teams').select('*'), tableOrder('teams')),
    pagedAll<TaskRow>(() => admin.from('tasks').select('*'), tableOrder('tasks')),
    pagedAll<SubmissionRow>(() => admin.from('submissions').select('*'), tableOrder('submissions')),
    pagedAll<BonusRow>(() => admin.from('bonuses').select('*'), tableOrder('bonuses')),
    pagedAll<BonusAwardRow>(() => admin.from('bonus_awards').select('*'), tableOrder('bonus_awards')),
  ])
  if (teamsR.error || tasksR.error || subsR.error || bonusesR.error || awardsR.error) {
    return null
  }

  const board = computeScoreboard({
    teams: teamsR.data,
    tasks: tasksR.data,
    submissions: subsR.data,
    bonuses: bonusesR.data,
    bonusAwards: awardsR.data,
    gameStart: new Date(gs.game_start).getTime(),
    endedAt: gs.ended_at ? new Date(gs.ended_at).getTime() : null,
    limits: {
      soft: Number(gs.soft_limit_minutes) || 60,
      hard: Number(gs.hard_limit_minutes) || 90,
    },
  })

  // M20: bound the prompt payload by characters, not team count.
  return rankScores(board.scores).map((sc) => {
    const team = teamsR.data.find((t) => t.id === sc.teamId)
    const lastActivityMin = sc.taskLines.reduce<number | null>(
      (acc, l) => (l.minutes == null ? acc : acc == null ? l.minutes : Math.max(acc, l.minutes)),
      null,
    )
    return {
      name: (team ? teamName(team) : 'Unknown team').slice(0, MAX_NAME_LEN),
      score: sc.total,
      lastActivityMin,
    }
  })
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
// NOTE (#23): Postgres renders timestamptz as `+00:00` while JS emits `Z`, so
// game_start values are ALWAYS compared as parsed epoch ms — raw string
// equality would never match and posted rows / stale claims would be missed.
// SQL-side .eq('game_start', iso) comparisons stay string-based: Postgres
// parses the literal before comparing timestamptz values.
// ---------------------------------------------------------------------------
type ClaimResult = 'claimed' | 'posted' | 'in-flight' | 'error'

function sameGameStart(rowGameStart: string, gameStartMs: number): boolean {
  const t = new Date(rowGameStart).getTime()
  return Number.isFinite(t) && t === gameStartMs
}

async function tryClaim(
  admin: SupabaseClient,
  tick: number,
  gameStartMs: number,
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
  const mine = (rows ?? []).find((r) => sameGameStart(r.game_start, gameStartMs))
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
  gameStartMs: number,
): Promise<boolean> {
  const { data: rows } = await admin
    .from('narrator_posts')
    .select('body, game_start')
    .eq('tick', tick)
  return (rows ?? []).some((r) => sameGameStart(r.game_start, gameStartMs) && r.body && r.body.length > 0)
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

  const claim = await tryClaim(admin, tick, gameStartMs, gameStartIso)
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
      const standings = await computeStandings(admin, gs)
      if (standings === null) return fail('Could not compute standings', 500)
      if (endedAtMs != null) {
        if (await isPosted(admin, OVER_TICK, startMs)) {
          return json({ ok: true, tick: 'watch', posted: false, skipped: true })
        }
        return await runTick(admin, OVER_TICK, startMs, endedAtMs, standings)
      }
      for (const t of [...TICK_MINUTES].reverse()) {
        if (t > elapsedMin) continue
        if (await isPosted(admin, t, startMs)) continue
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

    const standings = await computeStandings(admin, gs)
    if (standings === null) return fail('Could not compute standings', 500)
    return await runTick(admin, tick, startMs, endedAtMs, standings)
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Unexpected error', 500)
  }
})
