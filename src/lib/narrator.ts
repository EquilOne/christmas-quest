import type { Database } from './database.types'
import { pagedAll, tableOrder } from './paged'
import type { Supabase } from './supabase'

export type NarratorPostRow = Database['public']['Tables']['narrator_posts']['Row']

export async function fetchNarratorHistory(sb: Supabase) {
  const { data } = await sb.from('game_state').select('game_start').eq('id', 1).maybeSingle()
  const gameStart = data?.game_start ?? null
  if (!gameStart) return { gameStart, posts: [] }
  const rows = await pagedAll<NarratorPostRow>(
    () => sb.from('narrator_posts').select('*').eq('game_start', gameStart).neq('body', ''),
    tableOrder('narrator_posts')
  )
  return { gameStart, posts: rows.data ?? [] }
}

export function startNarratorWatcher(
  sb: Supabase,
  readClock: () => { gameStart: number | null; ended: boolean },
  pollMs = 30_000
) {
  const cancel = new AbortController()
  let release: (() => void) | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let inflight = false
  let wrappedGame: number | null = null

  function stop() {
    cancel.abort()
    clearInterval(timer)
    release?.()
  }

  async function poll() {
    const { gameStart, ended } = readClock()
    if (cancel.signal.aborted || inflight || gameStart == null || wrappedGame === gameStart) return
    inflight = true
    try {
      const { data, error } = await sb.functions.invoke('frostbyte', { body: { tick: 'watch' } })
      if (error) return
      if (data?.error === 'not configured') stop()
      if (
        ended &&
        data?.ok &&
        data.tick === 0 &&
        (data.posted || data.reason === 'already posted')
      ) {
        wrappedGame = gameStart
      }
    } finally {
      inflight = false
    }
  }

  function watch() {
    if (cancel.signal.aborted) return
    timer = setInterval(() => void poll(), pollMs)
    void poll()
  }

  if (navigator.locks) {
    void navigator.locks
      .request('christmas-quest-narrator', { signal: cancel.signal }, () => {
        if (cancel.signal.aborted) return
        return new Promise<void>((resolve) => {
          release = resolve
          watch()
        })
      })
      .catch(() => watch())
  } else {
    watch()
  }

  return { stop }
}
