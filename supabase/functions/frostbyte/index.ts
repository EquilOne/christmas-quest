// Frostbyte — LLM narrator bot (P-1451). Posts playful game-status updates to
// the feed at clock ticks 15/30/45/60/75 and a game-over wrap-up (tick 0).
//
// Provider: OpenRouter chat-completions API. The key lives ONLY in the Edge
// Function secret `OPENROUTER_API_KEY` — never in the static bundle. Model via
// `OPENROUTER_MODEL` (default: google/gemini-3.8-flash — cheap-but-capable,
// ~$0.8/M input tokens; ~7 short calls per game cost well under a cent).
//
// Error semantics: if the LLM call fails we post nothing, roll back the claim
// row, and return an error so a later invocation can retry the tick. We never
// fall back to canned lines — a wrong-tone robot post is worse than silence.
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

// In-memory rate limit for LLM spend safety (~1 LLM call per tick per 10s,
// global). Edge instances are ephemeral, so this bounds retry bursts; the
// narrator_posts unique tick index is the durable idempotency guard.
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

interface StandingInput {
  name?: unknown
  score?: unknown
  lastActivityMin?: unknown
}

interface Standing {
  name: string
  score: number
  lastActivityMin: number | null
}

// The client's live score computation is canonical — the function does NOT
// recompute scoring (that would drift). It only sanity-checks shape and caps
// the payload before it reaches the prompt.
const MAX_STANDINGS = 8
const MAX_NAME_LEN = 48

function normalizeStandings(raw: unknown): Standing[] | null {
  if (!Array.isArray(raw)) return null
  if (raw.length > MAX_STANDINGS) return null
  const out: Standing[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return null
    const s = item as StandingInput
    if (typeof s.name !== 'string' || s.name.trim().length === 0 || s.name.length > MAX_NAME_LEN) {
      return null
    }
    if (typeof s.score !== 'number' || !Number.isFinite(s.score) || s.score < 0 || s.score > 100_000) {
      return null
    }
    let last: number | null = null
    if (s.lastActivityMin != null) {
      if (typeof s.lastActivityMin !== 'number' || !Number.isFinite(s.lastActivityMin) || s.lastActivityMin < 0) {
        return null
      }
      last = s.lastActivityMin
    }
    out.push({ name: s.name.trim(), score: Math.round(s.score), lastActivityMin: last })
  }
  return out
}

function standingsBlock(standings: Standing[]): string {
  if (standings.length === 0) return 'No scores reported yet.'
  return standings
    .map((s) => {
      const last = s.lastActivityMin != null ? `, last submission ~${Math.round(s.lastActivityMin)} min in` : ''
      return `- ${s.name}: ${s.score} pts${last}`
    })
    .join('\n')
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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return fail('POST only', 405)

  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return fail('Server misconfigured: service-role env not set', 500)
  }

  const body = (await req.json().catch(() => null)) as { tick?: unknown; standings?: unknown } | null
  if (!body) return fail('JSON body required')

  // Accept 15/30/45/60/75 as numbers and 'over' as the string sentinel.
  let tick: number
  if (body.tick === 'over') {
    tick = OVER_TICK
  } else if (typeof body.tick === 'number' && Number.isInteger(body.tick)) {
    tick = body.tick
  } else {
    return fail("tick must be 15/30/45/60/75 or 'over'")
  }
  if (!VALID_TICKS.has(tick)) return fail('Unknown tick')
  const standings = normalizeStandings(body.standings)
  if (standings === null) return fail('standings must be an array of {name, score, lastActivityMin?}')

  const admin: SupabaseClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  })

  try {
    const { data: gs, error: gsErr } = await admin
      .from('game_state')
      .select('game_start, ended_at, hard_limit_minutes')
      .eq('id', 1)
      .maybeSingle()
    if (gsErr) return fail(gsErr.message, 400)
    if (!gs?.game_start) return fail('Game clock has not started', 409)

    const startMs = new Date(gs.game_start).getTime()
    const endedAt = gs.ended_at ? new Date(gs.ended_at).getTime() : null
    const now = Date.now()
    const elapsedMin = Math.max(0, (now - startMs) / 60_000)

    if (tick === OVER_TICK) {
      if (!endedAt) return fail("Game has not ended — 'over' only fires after ended_at is set", 409)
    } else {
      if (endedAt) return fail('Game has ended — only the wrap-up tick is allowed', 409)
      if (elapsedMin < tick) return fail(`Tick ${tick} has not been reached yet (${Math.floor(elapsedMin)} min elapsed)`, 409)
    }

    // Graceful no-key path: return before claiming so the tick stays open for
    // when the secret gets configured. The app treats this as silence.
    if (!OPENROUTER_API_KEY) {
      return json({ ok: false, error: 'not configured' })
    }

    // Claim the tick first-come; the unique index on tick enforces exactly one
    // post per tick across all racing clients. If the existing claim predates
    // the current game_start (host restarted the clock), recycle it.
    const claim = await admin
      .from('narrator_posts')
      .insert({ tick, body: '' })
      .select('id')
      .single()
    if (claim.error) {
      if (claim.error.code !== '23505') return fail(claim.error.message, 400)
      const { data: existing } = await admin
        .from('narrator_posts')
        .select('id, created_at')
        .eq('tick', tick)
        .maybeSingle()
      const rowStart = existing ? new Date(existing.created_at).getTime() : 0
      if (!existing || rowStart >= startMs) {
        // Genuine duplicate for this game — someone else already posted/claimed.
        return json({ ok: true, skipped: true })
      }
      const del = await admin.from('narrator_posts').delete().eq('id', existing.id)
      if (del.error) return fail(del.error.message, 400)
      const reclaim = await admin.from('narrator_posts').insert({ tick, body: '' }).select('id').single()
      if (reclaim.error) return fail(reclaim.error.message, 400)
    }

    const nowMs = Date.now()
    const prev = lastClaim.get(tick)
    if (prev != null && nowMs - prev < RATE_WINDOW_MS) {
      // Our fresh claim would otherwise block this tick forever — roll it back.
      await admin.from('narrator_posts').delete().eq('tick', tick)
      return fail('Rate limited — one narrator attempt per tick per 10s', 429)
    }
    lastClaim.set(tick, nowMs)

    const minuteForPrompt = tick === OVER_TICK ? Math.round((endedAt! - startMs) / 60_000) : tick
    let text: string | null = null
    try {
      text = await generatePost(tick, minuteForPrompt, standings)
    } catch {
      // Network/parse errors from the provider are handled like any LLM failure.
      text = null
    }
    if (text === null) {
      // LLM failure: post nothing. Roll back the claim so the tick can be
      // retried by any client later; the next tick also tries on its own.
      await admin.from('narrator_posts').delete().eq('tick', tick)
      return fail('Narrator generation failed — tick left unclaimed', 502)
    }

    const upd = await admin.from('narrator_posts').update({ body: text }).eq('tick', tick).select('id')
    if (upd.error || !upd.data?.length) {
      await admin.from('narrator_posts').delete().eq('tick', tick)
      return fail(upd.error?.message ?? 'Failed to store narrator post', 500)
    }
    return json({ ok: true, tick: body.tick, posted: true })
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Unexpected error', 500)
  }
})
