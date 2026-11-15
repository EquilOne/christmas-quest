import type { Supabase } from './supabase'

// Game clock: the host panel (separate issue) owns the game start time. Until a
// clock exists, getGameStart() returns null and all decay/blocking UI hides.
export async function getGameStart(supabase: Supabase): Promise<number | null> {
  try {
    const { data, error } = await supabase
      .from('game_state')
      .select('game_start')
      .order('game_start', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error || !data?.game_start) return null
    const t = new Date(data.game_start).getTime()
    return Number.isFinite(t) ? t : null
  } catch {
    return null
  }
}

export const DECAY_START_MIN = 60
export const HARD_STOP_MIN = 90

export function elapsedMinutes(gameStart: number | null, now: number = Date.now()): number {
  if (!gameStart) return 0
  return Math.max(0, (now - gameStart) / 60000)
}

// points = full − ((minutes_past_60 / 30) × full), rounded; 0 at ≥90 min.
export function decayedPoints(full: number, minutes: number): number {
  if (minutes <= DECAY_START_MIN) return full
  if (minutes >= HARD_STOP_MIN) return 0
  const past = minutes - DECAY_START_MIN
  return Math.max(0, Math.round(full - (past / 30) * full))
}

export function fmtCountdown(minutes: number): string {
  const s = Math.max(0, Math.round((HARD_STOP_MIN - minutes) * 60))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
