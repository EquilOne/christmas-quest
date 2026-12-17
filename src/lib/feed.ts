import type { Supabase } from './supabase'
import type { TaskRow, TeamRow, SubmissionRow } from './config'
import { colorHex, teamDisplayName } from './config'
import type { Database } from './database.types'
import { flagSubmission as flagViaHostOp } from './host'
import { effectiveBonusAwards, sweepBasePoints } from './bonuses'
import { pagedAll, pagedTable, tableOrder } from './paged'
import { DEFAULT_LIMITS, preciseTimestamp } from './game'
import type { BallotWindow } from './ballot'
import { fetchNarratorHistory, type NarratorPostRow } from './narrator'

export type MediaRow = Database['public']['Tables']['media']['Row']
export type BonusRow = Database['public']['Tables']['bonuses']['Row']
export type BonusAwardRow = Database['public']['Tables']['bonus_awards']['Row']
export type { NarratorPostRow }

export interface FeedSnapshot {
  tasks: TaskRow[]
  teams: TeamRow[]
  submissions: SubmissionRow[]
  media: MediaRow[]
  bonuses: BonusRow[]
  awards: BonusAwardRow[]
  narratorPosts: NarratorPostRow[]
  narratorGameStart: string | null
  /** game_state.votes_open_at — the host's ballot switch (P-1529), ms epoch. */
  votesOpenAt: number | null
  /**
   * The tally's game window (P-1529): the ballot requires a pick only for
   * entries the tally can still count. Absent on a failed game_state read.
   */
  voteWindow?: BallotWindow | null
}

// The quiz ballot shows up only after the host taps Open votes, so the feed
// snapshot carries that one flag plus the window its tally counts. A failed
// read is non-fatal and reads as "closed": it can only hide the ballot entry
// point, never invent one.
async function fetchVoteSwitch(
  sb: Supabase
): Promise<{ votesOpenAt: number | null; window: BallotWindow | null }> {
  const { data } = await sb
    .from('game_state')
    .select('votes_open_at, game_start, ended_at, hard_limit_minutes, test_mode')
    .eq('id', 1)
    .maybeSingle()
  const raw = data?.votes_open_at
  const at = raw ? preciseTimestamp(raw) : Number.NaN
  const start = data?.game_start ? preciseTimestamp(data.game_start) : Number.NaN
  const endedAt = data?.ended_at ? preciseTimestamp(data.ended_at) : Number.NaN
  const hard = Number(data?.hard_limit_minutes)
  return {
    votesOpenAt: Number.isFinite(at) ? at : null,
    window: {
      start: Number.isFinite(start) ? start : null,
      endedAt: Number.isFinite(endedAt) ? endedAt : null,
      hardLimitMinutes: Number.isFinite(hard) ? hard : DEFAULT_LIMITS.hard,
      testMode: data?.test_mode === true,
    },
  }
}

export interface MyBallot {
  submittedAt: string
  picks: number
}

// A player's final ballot (P-1529). Existence alone closes the ballot for
// that person; the picks themselves live in bonus_votes.
export async function fetchMyBallot(sb: Supabase, personId: string): Promise<MyBallot | null> {
  const { data } = await sb
    .from('vote_ballots')
    .select('submitted_at, picks')
    .eq('person_id', personId)
    .maybeSingle()
  return data ? { submittedAt: data.submitted_at, picks: data.picks } : null
}

export async function fetchFeedSnapshot(sb: Supabase): Promise<FeedSnapshot | null> {
  // Every list read pages (keyset — see paged.ts; C20/#22). The narrator
  // fetch is deliberately non-fatal (M31): a narrator_posts failure yields an
  // empty list instead of failing the whole feed.
  const [tasks, teams, subs, media, bonuses, awards, narrator, vote] = await Promise.all([
    pagedTable<TaskRow>(sb, 'tasks'),
    pagedTable<TeamRow>(sb, 'teams'),
    pagedAll<SubmissionRow>(() => sb.from('submissions').select('*'), tableOrder('submissions')),
    pagedAll<MediaRow>(() => sb.from('media').select('*'), tableOrder('media')),
    pagedAll<BonusRow>(() => sb.from('bonuses').select('*'), tableOrder('bonuses')),
    pagedAll<BonusAwardRow>(() => sb.from('bonus_awards').select('*'), tableOrder('bonus_awards')),
    fetchNarratorHistory(sb),
    fetchVoteSwitch(sb),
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
    narratorPosts: narrator.posts,
    narratorGameStart: narrator.gameStart,
    votesOpenAt: vote.votesOpenAt,
    voteWindow: vote.window,
  }
}

// Images live in the `images` bucket, videos in `media` (migration 000003).
export function mediaPublicUrl(sb: Supabase, m: Pick<MediaRow, 'type' | 'storage_path'>): string {
  const bucket = m.type === 'video' ? 'media' : 'images'
  return sb.storage.from(bucket).getPublicUrl(m.storage_path).data.publicUrl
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
  closed: boolean
}

function compareCreated(a: { created_at: string; id: string }, b: typeof a): number {
  return Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id)
}

export function buildThreads(
  snap: FeedSnapshot,
  rejectionTimes: Readonly<Record<string, string>> = {}
): FeedThread[] {
  const taskById = new Map(snap.tasks.map((t) => [t.id, t]))
  const teamById = new Map(snap.teams.map((t) => [t.id, t]))
  const mediaBySub = new Map<string, MediaRow[]>()
  for (const m of snap.media) {
    const list = mediaBySub.get(m.submission_id)
    if (list) list.push(m)
    else mediaBySub.set(m.submission_id, [m])
  }

  const threads: FeedThread[] = []
  const latest = new Map<string, { epoch: number; thread: FeedThread }>()
  for (const s of [...snap.submissions].sort(compareCreated)) {
    const task = taskById.get(s.task_id)
    const team = teamById.get(s.team_id)
    if (!task || !team) continue
    const pair = `${s.team_id}:${s.task_id}`
    let current = latest.get(pair)
    if (!current || current.thread.closed) {
      const epoch = current ? current.epoch + 1 : 0
      const key = epoch === 0 ? pair : `${pair}:${epoch}`
      const thread = {
        key,
        team,
        task,
        submissions: [],
        lastActivityAt: s.created_at,
        closed: false,
      }
      current = { epoch, thread }
      latest.set(pair, current)
      threads.push(thread)
    }
    const { thread } = current
    const media = (mediaBySub.get(s.id) ?? []).sort(compareCreated)
    thread.submissions.push({ ...s, media })
    if (s.status === 'rejected') {
      thread.closed = true
      thread.lastActivityAt = rejectionTimes[s.id] ?? s.created_at
    } else {
      for (const at of [s.created_at, ...media.map((m) => m.created_at)]) {
        if (Date.parse(at) > Date.parse(thread.lastActivityAt)) thread.lastActivityAt = at
      }
    }
  }
  return threads
}

// A realtime INSERT carries no epoch: the same (team, task) pair may already
// hold a closed rejected card, so the new row belongs to whichever thread the
// chronological rebuild actually placed it in. Never construct the bare key.
export function threadKeyForSubmission(
  threads: readonly FeedThread[],
  submissionId: string
): string | null {
  for (const thread of threads) {
    if (thread.submissions.some((s) => s.id === submissionId)) return thread.key
  }
  return null
}

export function mediaTagFor(status: string): 'Rejected' | null {
  return status === 'rejected' ? 'Rejected' : null
}

export interface FeedBonusEvent {
  id: string
  bonusName: string
  points: number
  team: TeamRow
  awardedAt: string
  /** True when the amount is the sweep formula, not bonuses.points (C19). */
  isSweep: boolean
}

// C19: sweep awards must never display bonuses.points — the amount is the
// locked formula round(50 × tasks_in_category / total_tasks), 2× for the
// first team to cover the category (earliest award timestamp of that bonus).
export function buildBonusEvents(snap: FeedSnapshot): FeedBonusEvent[] {
  const teamById = new Map(snap.teams.map((t) => [t.id, t]))
  const bonusById = new Map(snap.bonuses.map((b) => [b.id, b]))
  const sweepBaseByBonus = new Map<string, number>()
  for (const b of snap.bonuses) {
    if (b.rule_type !== 'sweep_category') continue
    const category = (b.config as { category?: unknown } | null)?.category
    if (typeof category !== 'string') continue
    const catTasks = snap.tasks.filter((t) => t.category === category).length
    sweepBaseByBonus.set(b.id, sweepBasePoints(catTasks, snap.tasks.length))
  }
  // Earliest award per sweep bonus is the 2× first-team line.
  const firstAwardId = new Set<string>()
  for (const b of snap.bonuses) {
    if (!sweepBaseByBonus.has(b.id)) continue
    const rows = snap.awards
      .filter((a) => a.bonus_id === b.id)
      .sort((a, c) => (a.awarded_at < c.awarded_at ? -1 : a.awarded_at > c.awarded_at ? 1 : 0))
    const first = rows[0]
    if (first) firstAwardId.add(first.id)
  }
  const events: FeedBonusEvent[] = []
  for (const a of effectiveBonusAwards(snap.awards)) {
    const bonus = bonusById.get(a.bonus_id)
    const team = teamById.get(a.team_id)
    if (!bonus || !team) continue
    const isSweep = sweepBaseByBonus.has(a.bonus_id)
    const points = isSweep
      ? sweepBaseByBonus.get(a.bonus_id)! * (firstAwardId.has(a.id) ? 2 : 1)
      : bonus.points
    events.push({
      id: a.id,
      bonusName: bonus.name,
      points,
      team,
      awardedAt: a.awarded_at,
      isSweep,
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
  return { id: team.id, name: teamDisplayName(team), hex: colorHex(team) }
}

export function fmtFeedTime(iso: string, now: number = Date.now()): string {
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return ''
  const mins = Math.floor((now - t) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

// Flag-for-review: RLS grants no anon UPDATE on submissions.status (status
// changes are host/service-role only), so flagging routes through the
// `host-op` Edge Function's public `flag` action. On failure the UI shows a
// friendly "tell the host" state; nothing is queued.
export type FlagResult = 'flagged' | 'host-side'

export async function flagSubmission(sb: Supabase, id: string): Promise<FlagResult> {
  try {
    await flagViaHostOp(sb, id)
    return 'flagged'
  } catch {
    return 'host-side'
  }
}

export interface FeedRealtimeHandlers {
  onSubmissionInsert: (row: SubmissionRow) => void
  onSubmissionUpdate: (row: SubmissionRow, committedAt: string) => void
  onMediaInsert: (row: MediaRow) => void
  onNarratorInsert: (row: NarratorPostRow) => void
  onNarratorUpdate: (row: NarratorPostRow) => void
  onResync: () => void
  onConnected: (connected: boolean) => void
  // P-1515: any like/comment change. Payloads carry no submission scope
  // (DELETE has no row), so the screen refetches engagement counts.
  onReactionChange?: () => void
  onCommentChange?: () => void
  // P-1545: any comment-like change — same refetch contract.
  onCommentLikeChange?: () => void
  // P-1551: any emoji-reaction change — same refetch contract.
  onEmojiReactionChange?: () => void
  // P-1515 C1: vote-vs-like reads the bonuses table. Closing a vote without a
  // winner sets active=false and writes no award, so bonus_awards/onResync
  // never fires — the table itself must be watched.
  onBonusesChange?: () => void
}

export async function fetchBonuses(sb: Supabase): Promise<BonusRow[] | null> {
  const rows = await pagedAll<BonusRow>(() => sb.from('bonuses').select('*'), tableOrder('bonuses'))
  return rows.error ? null : rows.data
}

// Realtime over the supabase_realtime publication (submissions, media,
// bonus_awards, narrator_posts are members per migrations 000002 and
// 20261121000001). Returns an unsubscribe fn.
// After a drop/reconnect the channel re-SUBSCRIBEs; we then refetch a full
// snapshot so events missed while offline are not lost.
export function subscribeFeed(sb: Supabase, h: FeedRealtimeHandlers): () => void {
  let connected = false

  const channel = sb
    .channel('feed')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'game_state' }, h.onResync)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'teams' }, h.onResync)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, h.onResync)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'submissions' }, (payload) => {
      const row = payload.new as unknown as SubmissionRow
      if (!row?.id) return
      if (payload.eventType === 'INSERT') h.onSubmissionInsert(row)
      else if (payload.eventType === 'UPDATE') h.onSubmissionUpdate(row, payload.commit_timestamp)
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'media' }, (payload) => {
      const row = payload.new as unknown as MediaRow
      if (row?.id) h.onMediaInsert(row)
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bonus_awards' }, h.onResync)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'narrator_posts' },
      (payload) => {
        const row = payload.new as unknown as NarratorPostRow
        if (row?.id) h.onNarratorInsert(row)
      }
    )
    // The frostbyte function claims a tick with an empty body, then fills it
    // in after generation — the post's content arrives on UPDATE.
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'narrator_posts' },
      (payload) => {
        const row = payload.new as unknown as NarratorPostRow
        if (row?.id) h.onNarratorUpdate(row)
      }
    )
    .on('postgres_changes', { event: '*', schema: 'public', table: 'submission_reactions' }, () =>
      h.onReactionChange?.()
    )
    .on('postgres_changes', { event: '*', schema: 'public', table: 'submission_comments' }, () =>
      h.onCommentChange?.()
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'submission_comment_reactions' },
      () => h.onCommentLikeChange?.()
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'submission_emoji_reactions' },
      () => h.onEmojiReactionChange?.()
    )
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bonuses' }, () =>
      h.onBonusesChange?.()
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        if (!connected) {
          connected = true
          h.onConnected(true)
        }
        h.onResync()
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
