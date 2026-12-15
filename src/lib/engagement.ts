import { callFn, HostOpError } from './host'
import { pagedAll, tableOrder } from './paged'
import type { Supabase } from './supabase'
import type { Database } from './database.types'
import { isReactionEmoji } from '../../supabase/functions/_shared/reaction-emoji.ts'

// ---------------------------------------------------------------------------
// P-1515: feed engagement client (likes + comments). Every host-op call for
// engagement lives here so a P-1514 review tweak (payload shape, limits,
// error codes) lands in one file. Likes/comments never touch scoring; the
// vote path reuses host.ts castVote.
// Server contract (P-1514 host-op):
//   toggle-like  { personId, submissionId } → { liked, count }
//   add-comment  { personId, submissionId, body } → { comment }
//   delete-comment { personId, commentId } → { commentId }
// P-1545: comments are likable the same way —
//   toggle-comment-like { personId, commentId } → { liked, count }
// P-1551: posts also carry one emoji reaction per person —
//   toggle-emoji-reaction { personId, submissionId, emoji } → { emoji, counts }
// Reads are anon SELECT (public read policy on all four tables + people).
// ---------------------------------------------------------------------------

// The allowed reaction set lives in the shared module so the SQL CHECK, the
// edge validation, and this picker cannot drift apart.
export { REACTION_EMOJIS, reactionLabel } from '../../supabase/functions/_shared/reaction-emoji.ts'

export type ReactionRow = Database['public']['Tables']['submission_reactions']['Row']
export type CommentReactionRow = Database['public']['Tables']['submission_comment_reactions']['Row']
export type EmojiReactionRow = Database['public']['Tables']['submission_emoji_reactions']['Row']
export type CommentRow = Database['public']['Tables']['submission_comments']['Row']

export interface PersonLabel {
  name: string
  teamId: string | null
}

export interface CommentView {
  id: string
  body: string
  createdAt: string
  personId: string
  authorName: string
  authorTeamId: string | null
}

// Structural inputs (not the full feed snapshot) so the pure helpers stay
// unit-testable without dragging the feed module in.
export interface VoteBonusLike {
  id: string
  rule_type: string
  active: boolean
  config: unknown
}

export interface SubmissionLike {
  id: string
  task_id: string
  team_id: string
  status: string
}

function configOf(bonus: VoteBonusLike): Record<string, unknown> | null {
  const c = bonus.config
  return c && typeof c === 'object' ? (c as Record<string, unknown>) : null
}

function judged(bonus: VoteBonusLike): boolean {
  // Mirrors cast_bonus_vote: `b.config->>'judged' = 'true'`.
  const j = configOf(bonus)?.judged
  return j === true || j === 'true'
}

/**
 * An open player vote: rule_type vote, still active, not judged. With a taskId
 * the bonus must also target that task.
 */
export function isOpenVoteBonus(bonus: VoteBonusLike, taskId?: string): boolean {
  if (bonus.rule_type !== 'vote' || !bonus.active || judged(bonus)) return false
  return taskId === undefined || configOf(bonus)?.task_id === taskId
}

/** The open, non-judged vote bonus targeting a task, if any. */
export function voteBonusForTask(bonuses: VoteBonusLike[], taskId: string): VoteBonusLike | null {
  return bonuses.find((b) => isOpenVoteBonus(b, taskId)) ?? null
}

/** The open, non-judged vote bonus targeting this submission's task, if any. */
export function voteBonusForSubmission(
  bonuses: VoteBonusLike[],
  submission: SubmissionLike
): VoteBonusLike | null {
  return voteBonusForTask(bonuses, submission.task_id)
}

/**
 * Mirrors cast_bonus_vote eligibility: the submission must be approved, and
 * the voter must be seated on a DIFFERENT team (a pool player with no team
 * is rejected server-side, so they see Like instead of Vote).
 */
export function isVoteEligible(
  bonus: VoteBonusLike | null,
  submission: SubmissionLike,
  viewerTeamId: string | null
): boolean {
  if (!bonus || submission.status !== 'approved') return false
  if (!viewerTeamId || viewerTeamId === submission.team_id) return false
  return true
}

export interface LikeState {
  counts: Map<string, number>
  liked: Set<string>
}

export function buildLikeState(reactions: ReactionRow[], myPersonId: string): LikeState {
  const counts = new Map<string, number>()
  const liked = new Set<string>()
  for (const r of reactions) {
    counts.set(r.submission_id, (counts.get(r.submission_id) ?? 0) + 1)
    if (r.person_id === myPersonId) liked.add(r.submission_id)
  }
  return { counts, liked }
}

/** Like state keyed by comment id instead of submission id. */
export function buildCommentLikeState(
  reactions: CommentReactionRow[],
  myPersonId: string
): LikeState {
  const counts = new Map<string, number>()
  const liked = new Set<string>()
  for (const r of reactions) {
    counts.set(r.comment_id, (counts.get(r.comment_id) ?? 0) + 1)
    if (r.person_id === myPersonId) liked.add(r.comment_id)
  }
  return { counts, liked }
}

export interface EmojiCount {
  emoji: string
  count: number
}

/**
 * A per-emoji tally plus the time its first reaction landed (tie-break).
 * The RPC's counts arrive already ordered and without firstAt, so it stays
 * optional: a re-sort keeps that order because the sort is stable.
 */
export interface EmojiTally extends EmojiCount {
  firstAt?: string
}

export interface EmojiReactionState {
  /** submission id → tallies in display order (count desc, then first-created) */
  tallies: Map<string, EmojiTally[]>
  /** submission id → the viewer's emoji, when they left one */
  mine: Map<string, string>
}

function byCountThenFirst(a: EmojiTally, b: EmojiTally): number {
  if (a.count !== b.count) return b.count - a.count
  return (a.firstAt ?? '').localeCompare(b.firstAt ?? '')
}

/**
 * The reactions shown as pills: highest count first, ties broken by the
 * earliest reaction of that emoji so a live count never reshuffles a tie.
 * Never mutates its input.
 */
export function topReactions(tallies: EmojiTally[], limit = 3): EmojiTally[] {
  return sortReactions(tallies).slice(0, limit)
}

/** Display order for every emoji on a post (topReactions without the cut). */
function sortReactions(tallies: EmojiTally[]): EmojiTally[] {
  return [...tallies].sort(byCountThenFirst)
}

/**
 * The optimistic half of the toggle, mirroring the RPC: my previous emoji
 * loses a count (the tally disappears at zero), the chosen one gains it, and
 * the result is back in display order. `next` undefined is the toggle-off
 * case. Pure; `at` is the new tally's first-created stamp. The server's counts
 * replace this when the call returns.
 */
export function withMyReaction(
  tallies: EmojiTally[],
  previous: string | undefined,
  next: string | undefined,
  at: string = new Date().toISOString()
): EmojiTally[] {
  const byEmoji = new Map(tallies.map((t) => [t.emoji, { ...t }]))
  if (previous) {
    const was = byEmoji.get(previous)
    if (was) {
      was.count -= 1
      if (was.count <= 0) byEmoji.delete(previous)
    }
  }
  if (next) {
    const now = byEmoji.get(next)
    if (now) now.count += 1
    else byEmoji.set(next, { emoji: next, count: 1, firstAt: at })
  }
  return sortReactions([...byEmoji.values()])
}

export function buildEmojiReactionState(
  rows: EmojiReactionRow[],
  myPersonId: string
): EmojiReactionState {
  const grouped = new Map<string, Map<string, EmojiTally>>()
  const mine = new Map<string, string>()
  for (const r of rows) {
    let byEmoji = grouped.get(r.submission_id)
    if (!byEmoji) {
      byEmoji = new Map<string, EmojiTally>()
      grouped.set(r.submission_id, byEmoji)
    }
    const tally = byEmoji.get(r.emoji)
    if (!tally) byEmoji.set(r.emoji, { emoji: r.emoji, count: 1, firstAt: r.created_at })
    else {
      tally.count += 1
      if (!tally.firstAt || r.created_at < tally.firstAt) tally.firstAt = r.created_at
    }
    if (r.person_id === myPersonId) mine.set(r.submission_id, r.emoji)
  }
  const tallies = new Map<string, EmojiTally[]>()
  for (const [submissionId, byEmoji] of grouped) {
    tallies.set(submissionId, [...byEmoji.values()].sort(byCountThenFirst))
  }
  return { tallies, mine }
}

export function sortCommentsOldestFirst<T extends { created_at: string }>(comments: T[]): T[] {
  return [...comments].sort((a, b) => a.created_at.localeCompare(b.created_at))
}

export function commentCodePoints(body: string): number {
  return [...body].length
}

/** Comment bodies are trimmed server-side; validate the same way here. */
export function isValidCommentBody(body: string): boolean {
  const trimmed = body.trim()
  return trimmed.length > 0 && commentCodePoints(trimmed) <= 500
}

export async function toggleLike(
  sb: Supabase,
  personId: string,
  submissionId: string
): Promise<{ liked: boolean; count: number }> {
  const res = await callFn(sb, { action: 'toggle-like', personId, submissionId })
  if (typeof res.liked !== 'boolean' || typeof res.count !== 'number') {
    throw new HostOpError('Unexpected like response — try again.')
  }
  return { liked: res.liked, count: res.count }
}

export async function toggleCommentLike(
  sb: Supabase,
  personId: string,
  commentId: string
): Promise<{ liked: boolean; count: number }> {
  const res = await callFn(sb, { action: 'toggle-comment-like', personId, commentId })
  if (typeof res.liked !== 'boolean' || typeof res.count !== 'number') {
    throw new HostOpError('Unexpected like response — try again.')
  }
  return { liked: res.liked, count: res.count }
}

export async function addComment(
  sb: Supabase,
  personId: string,
  submissionId: string,
  body: string
): Promise<CommentRow> {
  const res = await callFn(sb, { action: 'add-comment', personId, submissionId, body })
  const comment = res.comment as CommentRow | undefined
  if (!comment || typeof comment.id !== 'string') {
    throw new HostOpError('Unexpected comment response — try again.')
  }
  return comment
}

export async function deleteComment(
  sb: Supabase,
  personId: string,
  commentId: string
): Promise<void> {
  await callFn(sb, { action: 'delete-comment', personId, commentId })
}

/** 429 carries the server's retry hint; everything else gets a friendly line. */
export function friendlyEngagementError(e: unknown, fallback: string): string {
  if (e instanceof HostOpError) {
    if (e.status === 429) return e.message || 'Too many requests — try again in a minute.'
    if (e.message) return e.message
  }
  return fallback
}

export async function fetchReactionRows(
  sb: Supabase,
  submissionIds: string[]
): Promise<ReactionRow[] | null> {
  if (submissionIds.length === 0) return []
  const rows = await pagedAll<ReactionRow>(
    () => sb.from('submission_reactions').select('*').in('submission_id', submissionIds),
    tableOrder('submission_reactions')
  )
  return rows.error ? null : (rows.data ?? [])
}

// Family-party scale: the whole table is a few dozen rows, so the comment
// like state is one unfiltered read and any thread can open with counts.
export async function fetchCommentReactionRows(sb: Supabase): Promise<CommentReactionRow[] | null> {
  const rows = await pagedAll<CommentReactionRow>(
    () => sb.from('submission_comment_reactions').select('*'),
    tableOrder('submission_comment_reactions')
  )
  return rows.error ? null : (rows.data ?? [])
}

// Family-party scale: one read covers every post on the feed, same as likes.
export async function fetchEmojiReactionRows(
  sb: Supabase,
  submissionIds: string[]
): Promise<EmojiReactionRow[] | null> {
  if (submissionIds.length === 0) return []
  const rows = await pagedAll<EmojiReactionRow>(
    () => sb.from('submission_emoji_reactions').select('*').in('submission_id', submissionIds),
    tableOrder('submission_emoji_reactions')
  )
  return rows.error ? null : (rows.data ?? [])
}

// The RPC is a TOGGLE: it returns the resulting emoji (null when toggled off)
// and the post's per-emoji counts already in display order.
export async function toggleEmojiReaction(
  sb: Supabase,
  personId: string,
  submissionId: string,
  emoji: string
): Promise<{ emoji: string | null; counts: EmojiCount[] }> {
  if (!isReactionEmoji(emoji)) throw new HostOpError('Pick one of the reaction emoji.')
  const res = await callFn(sb, {
    action: 'toggle-emoji-reaction',
    personId,
    submissionId,
    emoji,
  })
  const resulting = res.emoji ?? null
  if (resulting !== null && typeof resulting !== 'string') {
    throw new HostOpError('Unexpected reaction response — try again.')
  }
  const counts = parseEmojiCounts(res.counts)
  if (!counts) throw new HostOpError('Unexpected reaction response — try again.')
  return { emoji: resulting, counts }
}

/** The RPC's counts array, or null when it is not the documented shape. */
function parseEmojiCounts(raw: unknown): EmojiCount[] | null {
  if (!Array.isArray(raw)) return null
  const counts: EmojiCount[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') return null
    const { emoji, count } = entry as { emoji?: unknown; count?: unknown }
    if (!isReactionEmoji(emoji) || typeof count !== 'number') return null
    counts.push({ emoji, count })
  }
  return counts
}

export async function fetchCommentCounts(
  sb: Supabase,
  submissionIds: string[]
): Promise<Map<string, number> | null> {
  if (submissionIds.length === 0) return new Map()
  const rows = await pagedAll<{ id: string; submission_id: string }>(
    () =>
      sb.from('submission_comments').select('id,submission_id').in('submission_id', submissionIds),
    tableOrder('submission_comments')
  )
  if (rows.error) return null
  const counts = new Map<string, number>()
  for (const r of rows.data ?? []) {
    counts.set(r.submission_id, (counts.get(r.submission_id) ?? 0) + 1)
  }
  return counts
}

export async function fetchComments(
  sb: Supabase,
  submissionId: string
): Promise<CommentRow[] | null> {
  const rows = await pagedAll<CommentRow>(
    () => sb.from('submission_comments').select('*').eq('submission_id', submissionId),
    tableOrder('submission_comments')
  )
  if (rows.error) return null
  return sortCommentsOldestFirst(rows.data ?? [])
}

export async function fetchPeopleNames(
  sb: Supabase,
  personIds: string[]
): Promise<Map<string, PersonLabel>> {
  const people = new Map<string, PersonLabel>()
  if (personIds.length === 0) return people
  const rows = await pagedAll<{ id: string; name: string; team_id: string | null }>(
    () => sb.from('people').select('id,name,team_id').in('id', personIds),
    tableOrder('people')
  )
  for (const r of rows.data ?? []) people.set(r.id, { name: r.name, teamId: r.team_id })
  return people
}

/** Ballot state for the viewer: bonus_id → submission_id. */
export async function fetchMyVotes(sb: Supabase, personId: string): Promise<Map<string, string>> {
  const votes = new Map<string, string>()
  const rows = await pagedAll<{ id: string; bonus_id: string; submission_id: string }>(
    () => sb.from('bonus_votes').select('id,bonus_id,submission_id').eq('person_id', personId),
    tableOrder('bonus_votes')
  )
  for (const r of rows.data ?? []) votes.set(r.bonus_id, r.submission_id)
  return votes
}

export function toCommentViews(
  comments: CommentRow[],
  people: Map<string, PersonLabel>
): CommentView[] {
  return comments.map((c) => {
    const person = people.get(c.person_id)
    return {
      id: c.id,
      body: c.body,
      createdAt: c.created_at,
      personId: c.person_id,
      authorName: person?.name ?? 'A player',
      authorTeamId: person?.teamId ?? null,
    }
  })
}
