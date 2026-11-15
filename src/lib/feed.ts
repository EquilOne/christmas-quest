import type { Supabase } from './supabase'
import type { TaskRow, TeamRow, SubmissionRow } from './config'
import { colorHex, colorName } from './config'
import type { Database } from './database.types'

export type MediaRow = Database['public']['Tables']['media']['Row']
export type BonusRow = Database['public']['Tables']['bonuses']['Row']
export type BonusAwardRow = Database['public']['Tables']['bonus_awards']['Row']

export interface FeedSnapshot {
  tasks: TaskRow[]
  teams: TeamRow[]
  submissions: SubmissionRow[]
  media: MediaRow[]
  bonuses: BonusRow[]
  awards: BonusAwardRow[]
}

export async function fetchFeedSnapshot(sb: Supabase): Promise<FeedSnapshot | null> {
  const [tasks, teams, subs, media, bonuses, awards] = await Promise.all([
    sb.from('tasks').select('*'),
    sb.from('teams').select('*'),
    sb
      .from('submissions')
      .select('*')
      .order('created_at'),
    sb
      .from('media')
      .select('*')
      .order('created_at'),
    sb.from('bonuses').select('*'),
    sb
      .from('bonus_awards')
      .select('*')
      .order('awarded_at'),
  ])
  if (tasks.error || teams.error || subs.error || media.error || bonuses.error || awards.error) {
    return null
  }
  return {
    tasks: tasks.data ?? [],
    teams: teams.data ?? [],
    submissions: subs.data ?? [],
    media: media.data ?? [],
    bonuses: bonuses.data ?? [],
    awards: awards.data ?? [],
  }
}

// Images live in the `images` bucket, videos in `media` (migration 000003).
export function mediaPublicUrl(sb: Supabase, m: Pick<MediaRow, 'type' | 'storage_path'>): string {
  const bucket = m.type === 'video' ? 'media' : 'images'
  return sb.storage.from(bucket).getPublicUrl(m.storage_path).data.publicUrl
}

export function submissionKey(s: Pick<SubmissionRow, 'team_id' | 'task_id'>): string {
  return `${s.team_id}:${s.task_id}`
}

export interface FeedSubmission extends SubmissionRow {
  media: MediaRow[]
}

export interface FeedThread {
  key: string
  team: TeamRow
  task: TaskRow
  submissions: FeedSubmission[]
  lastActivityAt: string
}

// One card per (team, task). Every submission stays an individual row inside
// the card; all media for the pair clusters in the same card.
export function buildThreads(snap: FeedSnapshot): FeedThread[] {
  const taskById = new Map(snap.tasks.map((t) => [t.id, t]))
  const teamById = new Map(snap.teams.map((t) => [t.id, t]))
  const mediaBySub = new Map<string, MediaRow[]>()
  for (const m of snap.media) {
    const list = mediaBySub.get(m.submission_id)
    if (list) list.push(m)
    else mediaBySub.set(m.submission_id, [m])
  }

  const byKey = new Map<string, FeedThread>()
  for (const s of snap.submissions) {
    const task = taskById.get(s.task_id)
    const team = teamById.get(s.team_id)
    if (!task || !team) continue
    const key = submissionKey(s)
    let thread = byKey.get(key)
    if (!thread) {
      thread = { key, team, task, submissions: [], lastActivityAt: s.created_at }
      byKey.set(key, thread)
    }
    const media = mediaBySub.get(s.id) ?? []
    thread.submissions.push({ ...s, media })
    if (s.created_at > thread.lastActivityAt) thread.lastActivityAt = s.created_at
    for (const m of media) {
      if (m.created_at > thread.lastActivityAt) thread.lastActivityAt = m.created_at
    }
  }

  const threads = [...byKey.values()]
  for (const t of threads) {
    t.submissions.sort((a, b) => a.created_at.localeCompare(b.created_at))
  }
  return threads
}

export interface FeedBonusEvent {
  id: string
  bonusName: string
  points: number
  team: TeamRow
  awardedAt: string
}

export function buildBonusEvents(snap: FeedSnapshot): FeedBonusEvent[] {
  const teamById = new Map(snap.teams.map((t) => [t.id, t]))
  const bonusById = new Map(snap.bonuses.map((b) => [b.id, b]))
  const events: FeedBonusEvent[] = []
  for (const a of snap.awards) {
    const bonus = bonusById.get(a.bonus_id)
    const team = teamById.get(a.team_id)
    if (!bonus || !team) continue
    events.push({
      id: a.id,
      bonusName: bonus.name,
      points: bonus.points,
      team,
      awardedAt: a.awarded_at,
    })
  }
  return events
}

export interface TeamView {
  id: string
  name: string
  hex: string
}

export function teamView(team: TeamRow): TeamView {
  return { id: team.id, name: colorName(team), hex: colorHex(team) }
}

export function fmtFeedTime(iso: string, now: number = Date.now()): string {
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return ''
  const mins = Math.floor((now - t) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

// Flag-for-review: migration 000002 grants no anon UPDATE policy on
// submissions.status (status changes are host/service-role only), so this
// UPDATE is expected to fail against today's RLS. We still attempt the real
// update so the button starts working the moment a flag path is granted.
// On failure the UI shows a friendly "tell the host" state; nothing is queued.
export type FlagResult = 'flagged' | 'host-side'

export async function flagSubmission(sb: Supabase, id: string): Promise<FlagResult> {
  const { data, error } = await sb
    .from('submissions')
    .update({ status: 'flagged' })
    .eq('id', id)
    .select('id')
  if (!error && data && data.length === 1) return 'flagged'
  return 'host-side'
}

export interface FeedRealtimeHandlers {
  onSubmissionInsert: (row: SubmissionRow) => void
  onSubmissionUpdate: (row: SubmissionRow) => void
  onMediaInsert: (row: MediaRow) => void
  onAwardInsert: (row: BonusAwardRow) => void
  onResync: () => void
  onConnected: (connected: boolean) => void
}

// Realtime over the supabase_realtime publication (submissions, media,
// bonus_awards are members per migration 000002). Returns an unsubscribe fn.
// After a drop/reconnect the channel re-SUBSCRIBEs; we then refetch a full
// snapshot so events missed while offline are not lost.
export function subscribeFeed(sb: Supabase, h: FeedRealtimeHandlers): () => void {
  let everSubscribed = false
  let connected = false

  const channel = sb
    .channel('feed')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'submissions' },
      (payload) => {
        const row = payload.new as unknown as SubmissionRow
        if (!row?.id) return
        if (payload.eventType === 'INSERT') h.onSubmissionInsert(row)
        else if (payload.eventType === 'UPDATE') h.onSubmissionUpdate(row)
      },
    )
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'media' },
      (payload) => {
        const row = payload.new as unknown as MediaRow
        if (row?.id) h.onMediaInsert(row)
      },
    )
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'bonus_awards' },
      (payload) => {
        const row = payload.new as unknown as BonusAwardRow
        if (row?.id) h.onAwardInsert(row)
      },
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        const first = !everSubscribed
        everSubscribed = true
        if (!connected) {
          connected = true
          h.onConnected(true)
        }
        if (!first) h.onResync()
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        if (connected) {
          connected = false
          h.onConnected(false)
        }
      }
    })

  return () => {
    void sb.removeChannel(channel)
  }
}
