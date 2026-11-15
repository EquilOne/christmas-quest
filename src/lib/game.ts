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

// Time limits are host-configurable (game_state columns, P-1448). These
// defaults only cover legacy/missing rows — never hardcode 60/90 in scoring
// logic; read the row instead.
export interface GameLimits {
  soft: number
  hard: number
}

export const DEFAULT_LIMITS: GameLimits = { soft: DECAY_START_MIN, hard: HARD_STOP_MIN }

export async function getGameLimits(supabase: Supabase): Promise<GameLimits> {
  try {
    const { data } = await supabase
      .from('game_state')
      .select('soft_limit_minutes, hard_limit_minutes')
      .limit(1)
      .maybeSingle()
    const soft = Number(data?.soft_limit_minutes)
    const hard = Number(data?.hard_limit_minutes)
    if (Number.isFinite(soft) && soft >= 1 && Number.isFinite(hard) && hard >= soft) {
      return { soft, hard }
    }
  } catch {
    // fall through to defaults
  }
  return DEFAULT_LIMITS
}

export function elapsedMinutes(gameStart: number | null, now: number = Date.now()): number {
  if (!gameStart) return 0
  return Math.max(0, (now - gameStart) / 60000)
}

// points = full × (hard − minutes) / (hard − soft), rounded; 0 at ≥hard.
// Linear decay from full value at soft to zero at hard (span = hard − soft).
export function decayedPoints(
  full: number,
  minutes: number,
  limits: GameLimits = DEFAULT_LIMITS,
): number {
  const { soft, hard } = limits
  if (minutes <= soft) return full
  if (minutes >= hard) return 0
  const span = hard - soft
  return Math.max(0, Math.round((full * (hard - minutes)) / span))
}

export function fmtCountdown(minutes: number, hard: number = HARD_STOP_MIN): string {
  const s = Math.max(0, Math.round((hard - minutes) * 60))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
