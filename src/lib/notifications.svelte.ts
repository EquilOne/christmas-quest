import {
  activeAlert,
  allowsAlert,
  intendedRecipient,
  type AlertLevel,
  type NotificationEvent,
  type Recipient,
} from '../../supabase/functions/_shared/notifications'
import { serializeRefresh } from './refresh'
import type { Supabase } from './supabase'

const COLUMNS =
  'id, kind, title, body, route, audience, person_id, team_id, exclude_person_id, important, sticky, created_at, expires_at'
const LEVEL_KEY = 'cq:alert-level'

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    return
  }
}

export function watchNotifications(supabase: Supabase, personId: string) {
  const knownSince = `cq:notifications:${personId}`
  const joinedAt = read(knownSince) ?? new Date().toISOString()
  write(knownSince, joinedAt)
  const readFeed = `${knownSince}:feed`
  const readScores = `${knownSince}:scoreboard`
  const savedLevel = read(LEVEL_KEY)
  let level = $state<AlertLevel>(
    savedLevel === 'all' || savedLevel === 'muted' ? savedLevel : 'important'
  )
  let lastSeenFeedAt = $state(read(readFeed) ?? joinedAt)
  let lastSeenScoresAt = $state(read(readScores) ?? joinedAt)
  let rows = $state.raw<NotificationEvent[]>([])
  let toasts = $state.raw<NotificationEvent[]>([])
  let now = $state(Date.now())
  let stopped = false
  let ready = $state(false)
  const announced = new Set<number>()
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  const sessionStarted = Date.now()

  function dismiss(id: number) {
    clearTimeout(timers.get(id))
    timers.delete(id)
    toasts = toasts.filter((event) => event.id !== id)
  }

  const refresh = serializeRefresh(async () => {
    if (stopped || document.hidden) return
    const { data, error } = await supabase
      .from('notification_events')
      .select(COLUMNS)
      .or(`created_at.gte.${joinedAt},sticky.eq.true`)
      .order('id', { ascending: false })
      .limit(500)
    if (!stopped && !error) {
      ready = true
      rows = data
      now = Date.now()
    }
  })

  async function poll() {
    if (stopped || document.hidden) return
    await supabase.rpc('refresh_game_notifications')
    void refresh()
  }

  const channel = supabase
    .channel(`notifications:${personId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'notification_events' }, refresh)
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') void refresh()
    })
  void poll()
  const timer = setInterval(() => {
    now = Date.now()
    void poll()
  }, 15_000)
  document.addEventListener('visibilitychange', poll)

  function unread(recipient: Recipient, route: 'feed' | 'scoreboard') {
    const since = route === 'feed' ? lastSeenFeedAt : lastSeenScoresAt
    return rows.some(
      (event) =>
        event.route === route &&
        event.audience !== 'host' &&
        Date.parse(event.created_at) > Date.parse(since) &&
        intendedRecipient(event, recipient)
    )
  }

  function sync(recipient: Recipient, view: string | null) {
    if (!ready) return
    const eligible = rows.filter((event) => intendedRecipient(event, recipient))
    if (view === 'feed' || view === 'scoreboard') {
      const latest = eligible.find((event) => event.route === view && event.audience !== 'host')
      if (latest && view === 'feed' && Date.parse(latest.created_at) > Date.parse(lastSeenFeedAt)) {
        lastSeenFeedAt = latest.created_at
        write(readFeed, lastSeenFeedAt)
      } else if (
        latest &&
        view === 'scoreboard' &&
        Date.parse(latest.created_at) > Date.parse(lastSeenScoresAt)
      ) {
        lastSeenScoresAt = latest.created_at
        write(readScores, lastSeenScoresAt)
      }
    }
    const visible = eligible.filter(
      (event) =>
        event.kind !== 'captain-offer' &&
        activeAlert(event, now) &&
        allowsAlert(event, level) &&
        !(event.kind === 'feed-post' && view === 'feed')
    )
    const active = new Set(visible.map(({ id }) => id))
    for (const event of toasts) if (!active.has(event.id)) dismiss(event.id)
    for (const event of visible.reverse()) {
      if (announced.has(event.id)) continue
      announced.add(event.id)
      if (!event.sticky && Date.parse(event.created_at) < Math.max(sessionStarted, now - 60_000))
        continue
      toasts = [...toasts, event]
      if (!event.sticky)
        timers.set(
          event.id,
          setTimeout(() => dismiss(event.id), 6_000)
        )
    }
  }

  return {
    get level() {
      return level
    },
    setLevel(next: AlertLevel) {
      level = next
      write(LEVEL_KEY, next)
    },
    get toasts() {
      return toasts
    },
    unread,
    sync,
    dismiss,
    stop() {
      stopped = true
      clearInterval(timer)
      for (const timeout of timers.values()) clearTimeout(timeout)
      document.removeEventListener('visibilitychange', poll)
      void supabase.removeChannel(channel)
    },
  }
}

export type NotificationStore = ReturnType<typeof watchNotifications>
