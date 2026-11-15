import type { Supabase } from './supabase'
import { colorName } from './config'
import type { TaskRow, TeamRow, SubmissionRow } from './config'
import type { BonusRow, BonusAwardRow } from './bonuses'
import { computeScoreboard } from './scoring'
import { getGameLimits, type GameLimits } from './game'

// Frostbyte narrator posts. The table is NOT in database.types.ts (that file
// belongs to another lane) — local interface instead. tick is the game-clock
// minute; the game-over wrap-up is stored as tick 0.
export interface NarratorPostRow {
  id: string
  tick: number
  body: string
  created_at: string
}

export type NarratorTick = 15 | 30 | 45 | 60 | 75 | 'over'

const TICK_MINUTES = [15, 30, 45, 60, 75] as const
export const NARRATOR_TICKS: readonly number[] = TICK_MINUTES

export interface StandingEntry {
  name: string
  score: number
  lastActivityMin: number | null
}

export interface NarratorGameState {
  gameStart: number | null
  endedAt: number | null
}

export async function getNarratorGameState(sb: Supabase): Promise<NarratorGameState> {
  try {
    const { data } = await sb
      .from('game_state')
      .select('game_start, ended_at')
      .eq('id', 1)
      .maybeSingle()
    const start = data?.game_start ? new Date(data.game_start).getTime() : NaN
    const end = data?.ended_at ? new Date(data.ended_at).getTime() : NaN
    return {
      gameStart: Number.isFinite(start) ? start : null,
      endedAt: Number.isFinite(end) ? end : null,
    }
  } catch {
    return { gameStart: null, endedAt: null }
  }
}

// database.types.ts is another lane's file and has no narrator_posts entry, so
// the table is reached through a locally-typed narrow view of the client.
interface NarratorOnlyClient {
  from: (table: 'narrator_posts') => {
    select: (columns: string) => PromiseLike<{
      data: NarratorPostRow[] | null
      error: { message: string } | null
    }>
  }
}

function narratorPostsFrom(sb: Supabase) {
  return (sb as unknown as NarratorOnlyClient).from('narrator_posts')
}

// Full snapshot fetch for the feed (feed.ts). Null on error → feed reports a
// load failure like any other table.
export async function fetchAllNarratorPosts(sb: Supabase): Promise<NarratorPostRow[] | null> {
  try {
    const { data, error } = await narratorPostsFrom(sb).select('*')
    if (error) return null
    return data ?? []
  } catch {
    return null
  }
}

export async function fetchPostedNarratorTicks(sb: Supabase): Promise<Set<number>> {
  try {
    const { data, error } = await narratorPostsFrom(sb).select('tick')
    if (error) return new Set()
    return new Set((data ?? []).map((r) => r.tick))
  } catch {
    return new Set()
  }
}

export type NarratorInvokeResult = 'posted' | 'skipped' | 'unconfigured' | 'error'

// One invoke attempt. 'unconfigured' means the server has no key — the watcher
// stops entirely instead of retry-spamming a graceful no-op.
export async function invokeNarrator(
  sb: Supabase,
  tick: NarratorTick,
  standings: StandingEntry[],
): Promise<NarratorInvokeResult> {
  try {
    const { data, error } = await sb.functions.invoke('frostbyte', {
      body: { tick, standings },
    })
    if (error) return 'error'
    const body = data as { ok?: boolean; skipped?: boolean; error?: string } | null
    if (!body?.ok) return body?.error === 'not configured' ? 'unconfigured' : 'error'
    return body.skipped ? 'skipped' : 'posted'
  } catch {
    return 'error'
  }
}

export interface StandingsInput {
  teams: TeamRow[]
  tasks: TaskRow[]
  submissions: SubmissionRow[]
  bonuses: BonusRow[]
  bonusAwards: BonusAwardRow[]
  gameStart: number | null
  limits: GameLimits | null
}

// Standings for the narrator prompt come from the canonical client-side
// scoring (computeScoreboard) — the Edge Function never recomputes scores.
export function buildStandings(input: StandingsInput): StandingEntry[] {
  const { scores } = computeScoreboard({
    teams: input.teams,
    tasks: input.tasks,
    submissions: input.submissions,
    bonuses: input.bonuses,
    bonusAwards: input.bonusAwards,
    gameStart: input.gameStart,
    limits: input.limits,
  })
  const teamById = new Map(input.teams.map((t) => [t.id, t]))
  const entries: StandingEntry[] = []
  for (const sc of scores) {
    const team = teamById.get(sc.teamId)
    if (!team) continue
    const lastAt = sc.taskLines.length ? Math.max(...sc.taskLines.map((l) => l.at)) : null
    entries.push({
      name: colorName(team),
      score: sc.total,
      lastActivityMin:
        lastAt != null && input.gameStart != null
          ? Math.max(0, Math.round((lastAt - input.gameStart) / 60_000))
          : null,
    })
  }
  entries.sort((a, b) => b.score - a.score)
  return entries
}

export interface NarratorWatcher {
  stop: () => void
}

// Tick watcher: while a game is running, when the elapsed clock crosses an
// unposted tick, invoke the frostbyte function with the current standings; on
// game end, trigger the wrap-up once. Posting is idempotent server-side
// (unique tick), so multiple clients racing is fine — losers get `skipped`.
// Polls game_state on an interval (game_state is also in the realtime
// publication, but polling keeps the watcher independent of channel state).
export function startNarratorWatcher(
  sb: Supabase,
  getStandings: (gameStart: number | null, limits: GameLimits | null) => StandingEntry[] | null,
  pollMs = 20_000,
  onPosted?: (tick: NarratorTick) => void,
): NarratorWatcher {
  let stopped = false
  let timer: ReturnType<typeof setInterval> | null = null
  // Claimed ticks (posted, skipped, or in-flight) — narrator_posts is queried
  // once at start; after that we track locally and let the server's unique
  // index settle any races.
  const claimed = new Set<number>()
  let postedLoaded = false
  let inflight = false
  let limits: GameLimits | null = null
  let stoppedForUnconfigured = false

  async function pollOnce(): Promise<void> {
    if (inflight) return
    inflight = true
    try {
      const gs = await getNarratorGameState(sb)
      if (!gs.gameStart) return
      if (!limits) limits = await getGameLimits(sb)

      if (!postedLoaded) {
        const posted = await fetchPostedNarratorTicks(sb)
        for (const t of posted) claimed.add(t)
        postedLoaded = true
      }

      const elapsedMin = (Date.now() - gs.gameStart) / 60_000

      if (gs.endedAt != null) {
        await maybeInvoke('over', gs.gameStart)
        return
      }

      for (const minute of TICK_MINUTES) {
        if (elapsedMin < minute) break
        await maybeInvoke(minute, gs.gameStart)
      }
    } finally {
      inflight = false
    }
  }

  async function maybeInvoke(tick: NarratorTick, gameStart: number): Promise<void> {
    const key = tick === 'over' ? 0 : tick
    if (claimed.has(key) || stopped) return
    claimed.add(key)
    const standings = getStandings(gameStart, limits) ?? []
    const result = await invokeNarrator(sb, tick, standings)
    if (result === 'posted') {
      onPosted?.(tick)
    } else if (result === 'error') {
      // Leave unclaimed so the next poll retries this tick.
      claimed.delete(key)
    } else if (result === 'unconfigured') {
      // No key server-side: stay silent for good instead of polling forever.
      stoppedForUnconfigured = true
      if (timer) clearInterval(timer)
      timer = null
    }
  }

  if (!stoppedForUnconfigured) {
    void pollOnce()
    timer = setInterval(() => void pollOnce(), pollMs)
  }

  return {
    stop: () => {
      stopped = true
      if (timer) clearInterval(timer)
      timer = null
    },
  }
}
