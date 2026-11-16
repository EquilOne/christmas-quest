import type { Supabase } from './supabase'

// Frostbyte narrator posts. The table is NOT in database.types.ts (that file
// belongs to another lane) — local interface instead. tick is the game-clock
// minute; the game-over wrap-up is stored as tick 0.
export interface NarratorPostRow {
  id: string
  tick: number
  body: string
  created_at: string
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
type NarrResp<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>

interface NarratorOnlyClient {
  from: (table: 'narrator_posts') => {
    select: (columns: string) => NarrResp<NarratorPostRow> & {
      order: (
        column: string,
        options: { ascending: boolean },
      ) => NarrResp<NarratorPostRow> & {
        order: (column: string) => NarrResp<NarratorPostRow>
      }
      range: (from: number, to: number) => NarrResp<{ tick: number }>
    }
  }
}

function narratorPostsFrom(sb: Supabase) {
  return (sb as unknown as NarratorOnlyClient).from('narrator_posts')
}

// Full snapshot fetch for the feed (feed.ts). Null on error → caller decides;
// the feed treats a narrator failure as an empty list, not a feed failure (M31).
export async function fetchAllNarratorPosts(sb: Supabase): Promise<NarratorPostRow[] | null> {
  try {
    const { data, error } = await narratorPostsFrom(sb)
      .select('*')
      .order('created_at', { ascending: true })
      .order('id')
    if (error) return null
    return data ?? []
  } catch {
    return null
  }
}

export type NarratorInvokeResult = 'posted' | 'skipped' | 'unconfigured' | 'error'

// One invoke attempt. 'unconfigured' means the server has no key — the watcher
// stops entirely instead of retry-spamming a graceful no-op.
export async function invokeNarrator(sb: Supabase): Promise<NarratorInvokeResult> {
  try {
    const { data, error } = await sb.functions.invoke('frostbyte', {
      body: { tick: 'watch' },
    })
    if (error) return 'error'
    const body = data as { ok?: boolean; skipped?: boolean; error?: string } | null
    if (!body?.ok) return body?.error === 'not configured' ? 'unconfigured' : 'error'
    return body.skipped ? 'skipped' : 'posted'
  } catch {
    return 'error'
  }
}

export interface NarratorWatcher {
  stop: () => void
}

// Watch loop for the final Frostbyte contract: invoke `{ tick: 'watch' }` on a
// ~30s interval while the game runs — the server picks the highest due
// unposted tick, computes standings itself, and handles wrap-up + restart
// namespaces. The client builds nothing: no client standings, no tick
// thresholds. After `ended_at` is observed, one final invoke triggers the
// wrap-up; if the server later restarts (ended_at cleared), watching resumes.
//
// Failure semantics: 'unconfigured' → permanent silence (no key server-side);
// network errors → retried on the next interval. isReady gates the first
// invokes until the feed snapshot has resolved (C18 guard kept meaningful —
// never fire before there is anything to narrate about).
export function startNarratorWatcher(
  sb: Supabase,
  isReady: () => boolean,
  pollMs = 30_000,
  onPosted?: () => void,
): NarratorWatcher {
  let stopped = false
  let timer: ReturnType<typeof setInterval> | null = null
  let inflight = false
  let stoppedForUnconfigured = false
  let wrapupDone = false

  async function pollOnce(): Promise<void> {
    if (inflight || stopped) return
    inflight = true
    try {
      const gs = await getNarratorGameState(sb)
      if (!gs.gameStart) return

      if (gs.endedAt != null) {
        if (wrapupDone || !isReady()) return
        const result = await invokeNarrator(sb)
        if (result === 'posted') onPosted?.()
        if (result !== 'error') wrapupDone = true
        // 'error' → retried on a later interval.
        return
      }

      // Game running (or restarted after a wrap-up — watch again).
      wrapupDone = false
      if (!isReady()) return
      const result = await invokeNarrator(sb)
      if (result === 'posted') onPosted?.()
      if (result === 'unconfigured') {
        stoppedForUnconfigured = true
        if (timer) clearInterval(timer)
        timer = null
      }
    } finally {
      inflight = false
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
