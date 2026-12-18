// VENDORED from src/lib/game.ts — keep in sync (scoring dependencies).
// Only the DB readers stay client-side; the pure scoring math must match.
// Sync check: diff against src/lib/game.ts; only the import specifier differs.
import type { Supabase } from './supabase.ts'

// Game clock + host-configurable time limits, read from game_state.
//
// Fail-closed contract (review C21): a query ERROR is distinct from "not
// started". getGameState returns status 'error' and the caller must retain its
// last known good state, show a "clock unavailable" indicator, and disable
// submissions instead of assuming full points.

export const DECAY_START_MIN = 60
export const HARD_STOP_MIN = 90
export const DEFAULT_MAX_PENALTY = 50
// P-1586: Frostbyte's mid-game cadence is a host setting on game_state.
export const DEFAULT_FROSTBYTE_INTERVAL_MIN = 10
export const MIN_FROSTBYTE_INTERVAL_MIN = 1
export const MAX_FROSTBYTE_INTERVAL_MIN = 60

export interface GameLimits {
  soft: number
  hard: number
  maxPenalty: number
  testMode?: boolean
}

export interface StartMarker {
  lat: number
  lng: number
  accuracy: number | null
}

export const DEFAULT_LIMITS: GameLimits = {
  soft: DECAY_START_MIN,
  hard: HARD_STOP_MIN,
  maxPenalty: DEFAULT_MAX_PENALTY,
}

/** Validated scoring limits from a game_state row. A 0 maxPenalty stays 0
 * (it disables the penalty); only a missing or invalid value falls back to
 * the defaults. Shared by the client and the edge functions (Frostbyte) so
 * the narrator and the scoreboard can never disagree. */
export function limitsFromRow(row: {
  soft_limit_minutes?: unknown
  hard_limit_minutes?: unknown
  max_penalty?: unknown
  test_mode?: unknown
}): GameLimits {
  const soft = Number(row.soft_limit_minutes)
  const hard = Number(row.hard_limit_minutes)
  const maxPenalty = row.max_penalty == null ? DEFAULT_MAX_PENALTY : Number(row.max_penalty)
  const limits =
    Number.isFinite(soft) &&
    soft >= 1 &&
    Number.isFinite(hard) &&
    hard >= soft &&
    Number.isFinite(maxPenalty) &&
    maxPenalty >= 0 &&
    maxPenalty <= 1000
      ? { soft, hard, maxPenalty }
      : DEFAULT_LIMITS
  return row.test_mode === true ? { ...limits, testMode: true } : limits
}

export function preciseTimestamp(value: string): number {
  const tail = value.match(/\.\d{3}(\d{1,3})(?:Z|[+-])/i)?.[1]
  return Date.parse(value) + (tail ? Number(`0.${tail}`) : 0)
}

/** Validated Frostbyte cadence from a game_state row. A missing, non-integer,
 * or out-of-range value reads as the 10-minute default, so the narrator and
 * the host panel always agree on the schedule. */
function frostbyteIntervalFromRow(row: { frostbyte_interval_minutes?: unknown }): number {
  const value = Number(row.frostbyte_interval_minutes)
  return Number.isInteger(value) &&
    value >= MIN_FROSTBYTE_INTERVAL_MIN &&
    value <= MAX_FROSTBYTE_INTERVAL_MIN
    ? value
    : DEFAULT_FROSTBYTE_INTERVAL_MIN
}

export interface GameState {
  gameStart: number | null
  /** Clock stop timestamp; decay and the return penalty freeze here. */
  endedAt: number | null
  resultsFinalisedAt: number | null
  votesOpenAt: number | null
  testMode: boolean
  limits: GameLimits
  /** Game-clock minutes between Frostbyte narrator posts (default 10). */
  frostbyteInterval: number
  /** Host phone position captured at clock start (the return-task anchor). */
  startMarker: StartMarker | null
  status: 'ok' | 'error'
}

export async function getGameState(supabase: Supabase): Promise<GameState> {
  try {
    const { data, error } = await supabase
      .from('game_state')
      .select(
        'game_start, ended_at, results_finalised_at, votes_open_at, soft_limit_minutes, hard_limit_minutes, max_penalty, test_mode, start_lat, start_lng, start_accuracy, frostbyte_interval_minutes'
      )
      .limit(1)
      .maybeSingle()
    if (error || !data)
      return {
        gameStart: null,
        endedAt: null,
        resultsFinalisedAt: null,
        votesOpenAt: null,
        testMode: false,
        limits: DEFAULT_LIMITS,
        frostbyteInterval: DEFAULT_FROSTBYTE_INTERVAL_MIN,
        startMarker: null,
        status: 'error',
      }
    const start = data.game_start ? preciseTimestamp(data.game_start) : NaN
    const end = data.ended_at ? preciseTimestamp(data.ended_at) : NaN
    const finalised = data.results_finalised_at ? preciseTimestamp(data.results_finalised_at) : NaN
    const votesAt = data.votes_open_at ? preciseTimestamp(data.votes_open_at) : NaN
    const markerLat = Number(data?.start_lat)
    const markerLng = Number(data?.start_lng)
    const markerAccuracy = Number(data?.start_accuracy)
    return {
      gameStart: Number.isFinite(start) ? start : null,
      endedAt: Number.isFinite(end) ? end : null,
      resultsFinalisedAt: Number.isFinite(finalised) ? finalised : null,
      votesOpenAt: Number.isFinite(votesAt) ? votesAt : null,
      testMode: data.test_mode === true,
      limits: limitsFromRow(data),
      frostbyteInterval: frostbyteIntervalFromRow(data),
      startMarker:
        data?.start_lat != null &&
        data?.start_lng != null &&
        Number.isFinite(markerLat) &&
        Number.isFinite(markerLng)
          ? {
              lat: markerLat,
              lng: markerLng,
              accuracy: Number.isFinite(markerAccuracy) ? markerAccuracy : null,
            }
          : null,
      status: 'ok',
    }
  } catch {
    return {
      gameStart: null,
      endedAt: null,
      resultsFinalisedAt: null,
      votesOpenAt: null,
      testMode: false,
      limits: DEFAULT_LIMITS,
      frostbyteInterval: DEFAULT_FROSTBYTE_INTERVAL_MIN,
      startMarker: null,
      status: 'error',
    }
  }
}

// Legacy single-purpose readers kept for callers that only want one field.
export async function getGameStart(supabase: Supabase): Promise<number | null> {
  return (await getGameState(supabase)).gameStart
}

export async function getGameLimits(supabase: Supabase): Promise<GameLimits> {
  return (await getGameState(supabase)).limits
}

// Realtime subscription to game_state (M12): host clock/limit edits reach
// TaskList/TaskDetail live instead of on next full load. game_state is in the
// supabase_realtime publication. Returns an unsubscribe fn.
//
// The pill and the task list watch game_state at the same time, and
// supabase-js hands back the EXISTING channel for a repeated topic — whose
// postgres_changes filters can no longer be added once subscribed. One
// unique topic per subscription keeps every listener independent.
let gameStateSubscriptions = 0

export function subscribeGameState(sb: Supabase, onChange: () => void): () => void {
  const channel = sb
    .channel(`game-state:${++gameStateSubscriptions}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'game_state' }, onChange)
    .subscribe()
  return () => {
    void sb.removeChannel(channel)
  }
}

export function elapsedMinutes(gameStart: number | null, now: number = Date.now()): number {
  if (!gameStart) return 0
  return Math.max(0, (now - gameStart) / 60000)
}

// Elapsed play-time used for decay: the clock stops at ended_at (C13) —
// submissions are scored as if the moment the game ended, never past it.
export function effectiveMinutes(
  gameStart: number | null,
  endedAt: number | null,
  at: number = Date.now()
): number {
  if (!gameStart) return 0
  const effective = endedAt != null && at > endedAt ? endedAt : at
  return Math.max(0, (effective - gameStart) / 60000)
}

// points = full × (hard − minutes) / (hard − soft), rounded; 0 at ≥hard.
// Linear decay from full value at soft to zero at hard (span = hard − soft).
export function decayedPoints(
  full: number,
  minutes: number,
  limits: GameLimits = DEFAULT_LIMITS
): number {
  const { soft, hard } = limits
  if (limits.testMode || minutes <= soft) return full
  if (minutes >= hard) return 0
  const span = hard - soft
  return Math.max(0, Math.round((full * (hard - minutes)) / span))
}

// Return-to-start penalty (P-1527): quadratic in the fraction of the
// decay window elapsed past soft, flat at maxPenalty from hard onward.
// 0 at soft, maxPenalty at hard; a team that has returned stops the clock
// at its return minute (the caller picks the evaluation minute).
export function teamLatePenalty(minutes: number, limits: GameLimits = DEFAULT_LIMITS): number {
  const { soft, hard, maxPenalty } = limits
  if (limits.testMode || minutes <= soft || maxPenalty <= 0) return 0
  if (minutes >= hard) return maxPenalty
  const span = hard - soft
  const fraction = (minutes - soft) / span
  return Math.min(maxPenalty, Math.round(maxPenalty * fraction * fraction))
}

export function fmtCountdown(minutes: number, hard: number = HARD_STOP_MIN): string {
  const s = Math.max(0, Math.round((hard - minutes) * 60))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
