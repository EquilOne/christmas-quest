// Frostbyte — narrator bot (P-1451, hardened per P-1453, split per P-1608).
// Two kinds of post, both rendered as Frostbyte cards in the feed:
//
//   deterministic (no LLM, no API key): ten minutes before the soft limit, ten
//   minutes before the hard stop, and the game-end notice. Their content is
//   fixed for the game (limits, decay window, penalty cap), so it is rendered
//   from `game_state` and posted without asking a model.
//
//   LLM: anything that narrates state that can change — standings every
//   configured number of game-clock minutes (`game_state.frostbyte_interval_minutes`,
//   default 10, P-1586), first-place changes, the halfway beat (elapsed ≥
//   soft / 2, a state-of-game commentary post), and the game-over wrap-up
//   (tick 0). Without `OPENROUTER_API_KEY` these stay silent; they never fall
//   back to canned text.
//
// Server-side standings (C6/C18): the function computes standings itself from
// the DB with the service role — earliest approved submission per (team,
// task), the same configurable-limit decay as the client scoreboard, sweep
// bonuses from the locked formula, the per-task first-mover award, and stored
// awards. The client invokes with ONLY `{ tick }`; any
// payload standings are ignored — untrusted input never reaches the prompt.
//
// Scheduler (tick-watch): the push-notify cron invokes
// `frostbyte { tick: 'watch' }` every 10s while the game clock is live, and the
// host panel does the same every 30s while it is open. The function decides
// which reminders, lead change and tick are due. Everything is idempotent, so
// overlapping drivers are safe and either one alone keeps the schedule.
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
import { teamDisplayName } from '../_shared/team-identity.ts'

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

// P-1608: event posts carry a reserved negative tick for display and audit
// only. Uniqueness comes from `event_key`, so several lead-change rows share
// one tick; the host test post walks further into the negatives and stays
// tick-keyed.
const EVENT_TICK = {
  halfway: -101,
  'soft-warning': -102,
  'hard-warning': -103,
  'game-end': -104,
} as const
const LEAD_TICK = -110
// At most one lead-change post per five minutes, however often the watcher
// polls. A change inside the window is announced when the window closes, if
// the new leader still leads.
const LEAD_DEBOUNCE_MS = 5 * 60_000
// Deadline warnings fire this many minutes before their limit, and only while
// there are still that many minutes left: a game whose soft limit is shorter
// than the lead time never gets a "ten minutes left" post at the start gun.
const DEADLINE_WARNING_MIN = 10

// M18: a claim row with an empty body older than this is recyclable — the
// generator that claimed it died before posting.
const CLAIM_STALE_MS = 5 * 60_000

// M20: the prompt is bounded by characters, not team count — no team cap.
const STANDINGS_CHAR_BUDGET = 1200
const MAX_NAME_LEN = 48

// In-memory rate limit for LLM spend safety (~1 LLM call per post key per 10s,
// global). Edge instances are ephemeral, so this bounds retry bursts; the
// narrator_posts unique indexes are the durable guard.
const RATE_WINDOW_MS = 10_000
const lastClaim = new Map<string, number>()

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
  teamId: string
  name: string
  score: number
  lastActivityMin: number | null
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
      teamId: sc.teamId,
      name: (team ? teamDisplayName(team) : 'Unknown team').slice(0, MAX_NAME_LEN),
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

function statusPrompt(minute: number, standings: Standing[]): string {
  return `Game clock: minute ${minute} of the hunt. Write the status post for this moment. Current standings:\n\n${standingsBlock(standings)}\n\nNarrate where the race stands right now — who leads, who's lurking, what it means for the rest of the hunt.`
}

// The halfway beat (P-1608 trigger, LLM content): halfway to the SOFT limit is
// the first moment the board can start moving backwards, so this post reads as
// a mid-game state-of-the-game commentary: who leads, who is chasing, and what
// the fading clock means for them.
function halfwayPrompt(
  minute: number,
  standings: Standing[],
  limits: { soft: number; hard: number }
): string {
  return `Game clock: minute ${minute}, the halfway mark to the soft deadline at minute ${limits.soft}. From minute ${limits.soft} every task's points slide from full value down to zero at the ${limits.hard}-minute hard stop. Write the halfway post for this moment. Current standings:\n\n${standingsBlock(standings)}\n\nNarrate the state of the game at halfway — who leads, who's lurking, and what the fading clock means for everyone chasing.`
}

function overPrompt(minute: number, standings: Standing[]): string {
  return `The game just ended (it ran ${minute} minutes total). Write the final wrap-up post. Final standings:\n\n${standingsBlock(standings)}\n\nCelebrate the winner, give the chase a dramatic send-off, and wish everyone a merry finish.`
}

function leadPrompt(
  newLeader: Standing,
  overtaken: string | null,
  minute: number,
  standings: Standing[]
): string {
  const change = overtaken
    ? `${newLeader.name} has just taken first place from ${overtaken}, on ${newLeader.score} points`
    : `${newLeader.name} has just taken first place, on ${newLeader.score} points`
  return `${change}. Game clock: minute ${minute} of the hunt. Current standings:\n\n${standingsBlock(standings)}\n\nWrite the lead-change post: celebrate the new leader, name the team that got overtaken when there is one, and make the chase feel alive.`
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

async function generatePost(prompt: string): Promise<string | null> {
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
        { role: 'user', content: prompt },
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
// Post keys. A post is either tick-keyed (interval ticks, the wrap-up, the
// host test post) or event-keyed (kind + event_key). Both live in
// narrator_posts, and both indexes include game_start, so a clock restart gets
// a fresh namespace (M21) and old claims never collide. An empty claim body
// means generation is in flight; older than CLAIM_STALE_MS it is recyclable
// (M18) — the claiming instance died before posting.
// ---------------------------------------------------------------------------
type EventKind = 'soft-warning' | 'hard-warning' | 'game-end'
type PostKind = 'interval' | 'over' | 'lead-change' | 'halfway' | EventKind

interface PostKey {
  kind: PostKind
  tick: number
  eventKey: string | null
}

function tickKey(tick: number): PostKey {
  return { kind: tick === OVER_TICK ? 'over' : 'interval', tick, eventKey: null }
}

function rateKey(key: PostKey): string {
  return `${key.kind}:${key.eventKey ?? key.tick}`
}

type ClaimResult = { id: string } | 'posted' | 'in-flight' | 'error'

async function tryClaim(
  admin: SupabaseClient,
  key: PostKey,
  gameStartIso: string
): Promise<ClaimResult> {
  const claim = {
    tick: key.tick,
    kind: key.kind,
    event_key: key.eventKey,
    body: '',
    game_start: gameStartIso,
  }
  const ins = await admin.from('narrator_posts').insert(claim).select('id').single()
  if (!ins.error) return { id: ins.data.id }
  if (ins.error.code !== '23505') return 'error'

  const scoped = admin
    .from('narrator_posts')
    .select('id, body, created_at')
    .eq('game_start', gameStartIso)
    .eq('kind', key.kind)
  const { data: mine, error } = await (
    key.eventKey == null ? scoped.eq('tick', key.tick) : scoped.eq('event_key', key.eventKey)
  ).maybeSingle()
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
  const reclaim = await admin.from('narrator_posts').insert(claim).select('id').single()
  if (!reclaim.error) return { id: reclaim.data.id }
  if (reclaim.error.code === '23505') return 'in-flight'
  return 'error'
}

async function releaseClaim(admin: SupabaseClient, id: string): Promise<void> {
  await admin.from('narrator_posts').delete().eq('id', id).eq('body', '')
}

async function runTick(
  admin: SupabaseClient,
  key: PostKey,
  gs: GameStateLite,
  promptFor: (standings: Standing[]) => string
): Promise<Response> {
  const claim = await tryClaim(admin, key, gs.game_start)
  if (claim === 'posted' || claim === 'in-flight') {
    return json({
      ok: true,
      tick: key.tick,
      posted: false,
      skipped: true,
      reason: claim === 'posted' ? 'already posted' : 'in flight',
    })
  }
  if (claim === 'error') return fail('Could not claim the post', 500)

  const nowMs = Date.now()
  const prev = lastClaim.get(rateKey(key))
  if (prev != null && nowMs - prev < RATE_WINDOW_MS) {
    await releaseClaim(admin, claim.id)
    return fail('Rate limited — one narrator attempt per post per 10s', 429)
  }
  lastClaim.set(rateKey(key), nowMs)

  let text: string | null = null
  try {
    const standings = await computeStandings(admin, gs)
    if (standings) text = await generatePost(promptFor(standings))
  } catch {
    text = null
  }
  if (text === null) {
    // LLM failure: post nothing. Roll back the claim so the post can be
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
  return json({ ok: true, tick: key.tick, posted: true })
}

// ---------------------------------------------------------------------------
// Deterministic reminders (P-1608). Their content does not change while the
// game runs: it is rendered from the same validated limits the scoreboard
// uses. Each one is posted complete in a single insert, so there is no claim
// dance, no LLM call, and no API key to miss.
// ---------------------------------------------------------------------------
interface EventContext {
  soft: number
  hard: number
  maxPenalty: number
  hasReturn: boolean
}

function penaltyClause(ctx: EventContext, open: boolean): string {
  if (!ctx.hasReturn || ctx.maxPenalty <= 0) return ''
  return open
    ? ` The return-to-start task starts collecting its late penalty after minute ${ctx.soft}, and that penalty stops growing at ${ctx.maxPenalty} points.`
    : ` The return-to-start late penalty is already at its ${ctx.maxPenalty}-point cap and cannot grow any further.`
}

function eventBody(kind: EventKind, ctx: EventContext, elapsedMin: number): string {
  switch (kind) {
    case 'soft-warning':
      return `${DEADLINE_WARNING_MIN} minutes until the soft deadline at minute ${ctx.soft}. From then on every approved task loses value minute by minute: full points at ${ctx.soft}, sliding to nothing at the ${ctx.hard}-minute hard stop, and the board updates live as it goes. Submit what you have now.${penaltyClause(ctx, true)}`
    case 'hard-warning':
      return `${DEADLINE_WARNING_MIN} minutes until the hard stop at minute ${ctx.hard}. At ${ctx.hard} the hunt closes: submissions after that are rejected, so anything still unsent will not count.${penaltyClause(ctx, false)}`
    case 'game-end':
      return `The clock has stopped at minute ${elapsedMin} and the hunt is over. No further submissions count, and the board is final once the host clears any last flagged photos. Frostbyte is signing off until next Christmas.`
  }
}

// The reminder schedule, in game-clock minutes. A warning only fires while its
// window is still open, so a watcher that was down for the whole window skips
// the post instead of announcing a deadline that has already passed.
function dueEvents(
  gs: GameStateLite,
  limits: { soft: number; hard: number },
  elapsedMin: number
): EventKind[] {
  if (gs.ended_at) return ['game-end']
  const due: EventKind[] = []
  if (
    limits.soft > DEADLINE_WARNING_MIN &&
    elapsedMin >= limits.soft - DEADLINE_WARNING_MIN &&
    elapsedMin < limits.soft
  ) {
    due.push('soft-warning')
  }
  if (
    limits.hard > DEADLINE_WARNING_MIN &&
    elapsedMin >= limits.hard - DEADLINE_WARNING_MIN &&
    elapsedMin < limits.hard
  ) {
    due.push('hard-warning')
  }
  return due
}

async function postDueEvents(
  admin: SupabaseClient,
  gs: GameStateLite,
  elapsedMin: number
): Promise<void> {
  const limits = limitsFromRow(gs)
  const due = dueEvents(gs, limits, elapsedMin)
  if (!due.length) return

  let hasReturn = false
  if (due.some((kind) => kind === 'soft-warning' || kind === 'hard-warning')) {
    const { data, error } = await admin.from('tasks').select('id').eq('is_return', true).limit(1)
    if (error) return
    hasReturn = (data?.length ?? 0) > 0
  }

  const ctx: EventContext = {
    soft: limits.soft,
    hard: limits.hard,
    maxPenalty: limits.maxPenalty,
    hasReturn,
  }
  const playedMin = gs.ended_at
    ? Math.max(0, Math.round((Date.parse(gs.ended_at) - Date.parse(gs.game_start)) / 60_000))
    : Math.round(elapsedMin)

  for (const kind of due) {
    const { error } = await admin.from('narrator_posts').insert({
      tick: EVENT_TICK[kind],
      kind,
      event_key: kind,
      body: eventBody(kind, ctx, playedMin),
      game_start: gs.game_start,
    })
    // 23505: another driver already posted this reminder.
    if (error && error.code !== '23505') return
  }
}

// ---------------------------------------------------------------------------
// Halfway (P-1608 trigger, LLM post). Same beat as the old fixed line —
// elapsed ≥ soft / 2, the first moment the board can start moving backwards —
// but the body is now state-of-game commentary from the model, so it is
// claimed and generated like every other LLM post. The pre-check skips the
// claim attempt once the row exists, so the 10-second cron does not hammer a
// duplicate key for the rest of the game; the claim row is still the durable
// guard against two racers generating at once.
// ---------------------------------------------------------------------------
async function halfwayDue(
  admin: SupabaseClient,
  gs: GameStateLite,
  elapsedMin: number
): Promise<PostKey | null> {
  if (gs.ended_at) return null
  if (elapsedMin < limitsFromRow(gs).soft / 2) return null
  const { data, error } = await admin
    .from('narrator_posts')
    .select('id')
    .eq('game_start', gs.game_start)
    .eq('kind', 'halfway')
    .eq('event_key', 'halfway')
    .neq('body', '')
    .limit(1)
  if (error || data?.length) return null
  return { kind: 'halfway', tick: EVENT_TICK.halfway, eventKey: 'halfway' }
}

// ---------------------------------------------------------------------------
// Lead changes. The last announced change is one cheap read, and it gates the
// standings computation behind the debounce window. A tie at the top is not a
// lead, so nobody gets announced for passing a team that was level with them.
// ---------------------------------------------------------------------------
interface LeadChange {
  key: PostKey
  newLeader: Standing
  overtaken: string | null
}

interface LeadPostRow {
  event_key: string | null
  created_at: string
}

async function lastLeadPost(
  admin: SupabaseClient,
  gameStartIso: string
): Promise<LeadPostRow | null> {
  const { data, error } = await admin
    .from('narrator_posts')
    .select('event_key, created_at')
    .eq('game_start', gameStartIso)
    .eq('kind', 'lead-change')
    .neq('body', '')
  if (error) return null
  let latest: LeadPostRow | null = null
  for (const row of (data ?? []) as LeadPostRow[]) {
    if (!latest || row.created_at > latest.created_at) latest = row
  }
  return latest
}

async function leadChangeDue(
  admin: SupabaseClient,
  gs: GameStateLite,
  elapsedMin: number,
  nowMs: number
): Promise<LeadChange | null> {
  const previous = await lastLeadPost(admin, gs.game_start)
  if (previous && nowMs - Date.parse(previous.created_at) < LEAD_DEBOUNCE_MS) return null

  const standings = await computeStandings(admin, gs)
  if (!standings?.length) return null
  const [leader, runnerUp] = standings
  if (leader.score <= 0 || (runnerUp && runnerUp.score >= leader.score)) return null
  if ((previous?.event_key ?? '').startsWith(`lead:${leader.teamId}:`)) return null

  const overtakenId = previous?.event_key?.split(':')[1]
  return {
    key: {
      kind: 'lead-change',
      tick: LEAD_TICK,
      eventKey: `lead:${leader.teamId}:${Math.floor(elapsedMin)}`,
    },
    newLeader: leader,
    overtaken: overtakenId ? (standings.find((s) => s.teamId === overtakenId)?.name ?? null) : null,
  }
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
      // Scheduler entry point. Deterministic reminders go first: they must
      // fire with no API key and with no host panel open. Then, when a model
      // is configured, the wrap-up (M19: from the real end) or the highest due
      // unposted tick (due-ness from server time), the one-off halfway post,
      // or a lead change.
      await postDueEvents(admin, gs, elapsedMin)

      if (endedAtMs != null) {
        if (!OPENROUTER_API_KEY) return json({ ok: false, error: 'not configured' })
        const totalMin = Math.round((endedAtMs - startMs) / 60_000)
        return await runTick(admin, tickKey(OVER_TICK), gs, (standings) =>
          overPrompt(totalMin, standings)
        )
      }

      if (!OPENROUTER_API_KEY) return json({ ok: false, error: 'not configured' })

      // Halfway before the periodic ticks: it fires once per game, so a
      // catch-up backlog of missed ticks must not starve it.
      const halfway = await halfwayDue(admin, gs, elapsedMin)
      if (halfway) {
        const limits = limitsFromRow(gs)
        return await runTick(admin, halfway, gs, (standings) =>
          halfwayPrompt(Math.floor(elapsedMin), standings, limits)
        )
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
        if (selected != null) {
          return await runTick(admin, tickKey(selected), gs, (standings) =>
            statusPrompt(selected, standings)
          )
        }
      }

      // A lead change is worth a post of its own, so it is checked only when
      // no interval tick is waiting: the tick is finite and the change is
      // debounced anyway.
      const change = await leadChangeDue(admin, gs, elapsedMin, now)
      if (change) {
        return await runTick(admin, change.key, gs, (standings) =>
          leadPrompt(change.newLeader, change.overtaken, Math.floor(elapsedMin), standings)
        )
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

    if (tick === OVER_TICK) {
      // The check above guarantees the game has ended.
      const totalMin = Math.round(((endedAtMs ?? now) - startMs) / 60_000)
      return await runTick(admin, tickKey(OVER_TICK), gs, (standings) =>
        overPrompt(totalMin, standings)
      )
    }
    return await runTick(admin, tickKey(tick), gs, (standings) => statusPrompt(tick, standings))
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Unexpected error', 500)
  }
})
