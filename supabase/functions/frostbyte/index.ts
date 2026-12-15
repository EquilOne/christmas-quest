// Frostbyte — LLM narrator bot (P-1451, hardened per P-1453). Posts playful
// game-status updates to the feed every configured number of game-clock
// minutes (host setting `game_state.frostbyte_interval_minutes`, default 10,
// P-1586) and a game-over wrap-up (tick 0).
//
// Server-side standings (C6/C18): the function computes standings itself from
// the DB with the service role — earliest approved submission per (team,
// task), the same configurable-limit decay as the client scoreboard, sweep
// bonuses from the locked formula, the per-task first-mover award, and stored
// awards. The client invokes with ONLY `{ tick }`; any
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
import type {
  BonusAwardRow,
  BonusRow,
  SubmissionRow,
  TaskRow,
  TeamRow,
} from '../_shared/scoring.ts'
import { pagedAll, tableOrder } from '../_shared/paged.ts'
import { preciseTimestamp, limitsFromRow } from '../_shared/game.ts'
import { isTeamColor, TEAM_COLOR_NAMES } from '../_shared/team-identity.ts'

const OPENROUTER_API_KEY = Deno.env.get('OPENROUTER_API_KEY') ?? ''
const OPENROUTER_MODEL = Deno.env.get('OPENROUTER_MODEL') ?? 'google/gemini-3.8-flash'
const OPENROUTER_BASE_URL = Deno.env.get('OPENROUTER_BASE_URL') ?? 'https://openrouter.ai/api/v1'
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

// Numeric ticks are game-clock minutes; 0 is the 'over' (wrap-up) sentinel.
// The cadence is a pre-game host setting (P-1586); 10 is the default and the
// fallback for a missing or out-of-range row value.
const DEFAULT_TICK_INTERVAL_MIN = 10
const MIN_TICK_INTERVAL_MIN = 1
const MAX_TICK_INTERVAL_MIN = 60
const TEST_TICK_CAP_MIN = 120
const OVER_TICK = 0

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

function teamName(t: TeamRow): string {
  if (t.name) return t.name
  const c = (t.color ?? '').trim()
  const hex = c.toLowerCase()
  return `Team ${isTeamColor(hex) ? TEAM_COLOR_NAMES[hex] : c}`
}

interface GameStateLite {
  game_start: string
  ended_at: string | null
  soft_limit_minutes: number | null
  hard_limit_minutes: number | null
  max_penalty?: number | null
  test_mode: boolean
  frostbyte_interval_minutes?: number | null
}

// P-1586: the configured cadence, clamped to the host-setting range. A null,
// non-integer, or out-of-range value falls back to 10 so a bad row can never
// zero out the schedule or divide by zero.
function tickInterval(gs: GameStateLite | null): number {
  const value = Number(gs?.frostbyte_interval_minutes)
  return Number.isInteger(value) && value >= MIN_TICK_INTERVAL_MIN && value <= MAX_TICK_INTERVAL_MIN
    ? value
    : DEFAULT_TICK_INTERVAL_MIN
}

async function computeStandings(
  admin: SupabaseClient,
  gs: GameStateLite
): Promise<Standing[] | null> {
  const [teamsR, tasksR, subsR, bonusesR, awardsR] = await Promise.all([
    pagedAll<TeamRow>(() => admin.from('teams').select('*'), tableOrder('teams')),
    pagedAll<TaskRow>(() => admin.from('tasks').select('*'), tableOrder('tasks')),
    pagedAll<SubmissionRow>(() => admin.from('submissions').select('*'), tableOrder('submissions')),
    pagedAll<BonusRow>(() => admin.from('bonuses').select('*'), tableOrder('bonuses')),
    pagedAll<BonusAwardRow>(
      () => admin.from('bonus_awards').select('*'),
      tableOrder('bonus_awards')
    ),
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
    gameStart: preciseTimestamp(gs.game_start),
    endedAt: gs.ended_at ? preciseTimestamp(gs.ended_at) : null,
    limits: limitsFromRow(gs),
  })

  // M20: bound the prompt payload by characters, not team count.
  return rankScores(board.scores).map((sc) => {
    const team = teamsR.data.find((t) => t.id === sc.teamId)
    const lastActivityMin = sc.taskLines.reduce<number | null>(
      (acc, l) => (l.minutes == null ? acc : acc == null ? l.minutes : Math.max(acc, l.minutes)),
      null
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
    const last =
      s.lastActivityMin != null ? `, last submission ~${Math.round(s.lastActivityMin)} min in` : ''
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

const SYSTEM_PROMPT = `You are Frostbyte, the narrator of a family Christmas quest. You post short big-picture status updates to the event's live feed as the game unfolds.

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
  finish_reason?: unknown
  error?: unknown
  message?: { content?: unknown }
}

interface OpenRouterResponse {
  choices?: OpenRouterChoice[]
  error?: unknown
}

async function generatePost(
  tick: number,
  minute: number,
  standings: Standing[]
): Promise<string | null> {
  const res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OPENROUTER_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: OPENROUTER_MODEL,
      max_tokens: 1024,
      reasoning: { effort: 'low' },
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
  if (data?.error != null || !Array.isArray(data?.choices)) return null
  const choice = data.choices[0]
  if (choice?.finish_reason !== 'stop' || choice.error != null) return null
  const content = choice.message?.content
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
type ClaimResult = { id: string } | 'posted' | 'in-flight' | 'error'

async function tryClaim(
  admin: SupabaseClient,
  tick: number,
  gameStartIso: string
): Promise<ClaimResult> {
  const ins = await admin
    .from('narrator_posts')
    .insert({ tick, body: '', game_start: gameStartIso })
    .select('id')
    .single()
  if (!ins.error) return { id: ins.data.id }
  if (ins.error.code !== '23505') return 'error'

  const { data: mine, error } = await admin
    .from('narrator_posts')
    .select('id, body, created_at')
    .eq('tick', tick)
    .eq('game_start', gameStartIso)
    .maybeSingle()
  if (error) return 'error'
  if (!mine) return 'in-flight'
  if (mine.body && mine.body.length > 0) return 'posted'
  if (Date.now() - new Date(mine.created_at).getTime() < CLAIM_STALE_MS) return 'in-flight'

  // Stale empty claim: recycle it (delete + re-claim).
  const del = await admin
    .from('narrator_posts')
    .delete()
    .eq('id', mine.id)
    .eq('body', '')
    .select('id')
  if (del.error) return 'error'
  if (!del.data.length) return 'in-flight'
  const reclaim = await admin
    .from('narrator_posts')
    .insert({ tick, body: '', game_start: gameStartIso })
    .select('id')
    .single()
  if (!reclaim.error) return { id: reclaim.data.id }
  if (reclaim.error.code === '23505') return 'in-flight'
  return 'error'
}

async function releaseClaim(admin: SupabaseClient, id: string): Promise<void> {
  await admin.from('narrator_posts').delete().eq('id', id).eq('body', '')
}

async function runTick(admin: SupabaseClient, tick: number, gs: GameStateLite): Promise<Response> {
  const claim = await tryClaim(admin, tick, gs.game_start)
  if (claim === 'posted' || claim === 'in-flight') {
    return json({
      ok: true,
      tick,
      posted: false,
      skipped: true,
      reason: claim === 'posted' ? 'already posted' : 'in flight',
    })
  }
  if (claim === 'error') return fail('Could not claim the tick', 500)

  const nowMs = Date.now()
  const prev = lastClaim.get(tick)
  if (prev != null && nowMs - prev < RATE_WINDOW_MS) {
    await releaseClaim(admin, claim.id)
    return fail('Rate limited — one narrator attempt per tick per 10s', 429)
  }
  lastClaim.set(tick, nowMs)

  const minuteForPrompt =
    tick === OVER_TICK && gs.ended_at
      ? Math.round((Date.parse(gs.ended_at) - Date.parse(gs.game_start)) / 60_000)
      : tick
  let text: string | null = null
  try {
    const standings = await computeStandings(admin, gs)
    if (standings) text = await generatePost(tick, minuteForPrompt, standings)
  } catch {
    text = null
  }
  if (text === null) {
    // LLM failure: post nothing. Roll back the claim so the tick can be
    // retried by any caller later; the next tick also tries on its own.
    await releaseClaim(admin, claim.id)
    return fail('Narrator generation failed — tick left unclaimed', 502)
  }

  const upd = await admin
    .from('narrator_posts')
    .update({ body: text })
    .eq('id', claim.id)
    .eq('body', '')
    .select('id')
  if (upd.error || !upd.data?.length) {
    await releaseClaim(admin, claim.id)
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

  const admin: SupabaseClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  })

  try {
    const { data: gs, error: gsErr } = await admin
      .from('game_state')
      .select(
        'game_start, ended_at, soft_limit_minutes, hard_limit_minutes, max_penalty, test_mode, frostbyte_interval_minutes'
      )
      .eq('id', 1)
      .maybeSingle()
    if (gsErr) return fail(gsErr.message, 400)

    const interval = tickInterval(gs)

    // Any client-provided standings are ignored (C6).
    let tick: number | 'watch'
    if (body.tick === 'watch') {
      tick = 'watch'
    } else if (body.tick === 'over') {
      tick = OVER_TICK
    } else if (typeof body.tick === 'number' && Number.isSafeInteger(body.tick) && body.tick > 0) {
      if (body.tick % interval !== 0) {
        return fail(
          `tick must be a positive safe integer multiple of ${interval}, 'over', or 'watch'`
        )
      }
      tick = body.tick
    } else {
      return fail(
        `tick must be a positive safe integer multiple of ${interval}, 'over', or 'watch'`
      )
    }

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
      if (endedAtMs != null) {
        return await runTick(admin, OVER_TICK, gs)
      }
      const due: number[] = []
      for (
        let t = interval;
        t <= elapsedMin && (gs.test_mode ? t <= TEST_TICK_CAP_MIN : t < gs.hard_limit_minutes);
        t += interval
      ) {
        due.push(t)
      }
      if (due.length) {
        const { data: posts, error } = await admin
          .from('narrator_posts')
          .select('tick')
          .eq('game_start', gs.game_start)
          .in('tick', due)
          .neq('body', '')
        if (error) return fail('Could not read narrator status', 500)
        const selected = due.reverse().find((t) => !posts.some((p) => p.tick === t))
        if (selected != null) return await runTick(admin, selected, gs)
      }
      return json({ ok: true, tick: 'watch', posted: false, skipped: true, reason: 'no due tick' })
    }

    if (tick === OVER_TICK) {
      if (!endedAtMs)
        return fail("Game has not ended — 'over' only fires after ended_at is set", 409)
    } else {
      if (endedAtMs) return fail('Game has ended — only the wrap-up tick is allowed', 409)
      if (elapsedMin < tick)
        return fail(
          `Tick ${tick} has not been reached yet (${Math.floor(elapsedMin)} min elapsed)`,
          409
        )
    }

    // Graceful no-key path: return before claiming so the tick stays open for
    // when the secret gets configured. The app treats this as silence.
    if (!OPENROUTER_API_KEY) {
      return json({ ok: false, error: 'not configured' })
    }

    return await runTick(admin, tick, gs)
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Unexpected error', 500)
  }
})
