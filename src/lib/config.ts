import gameJson from '../../config/game.json'
import { TEAM_COLORS, TEAM_COLOR_NAMES } from '../../supabase/functions/_shared/team-identity.ts'
import type { Database } from './database.types'

export type TaskRow = Database['public']['Tables']['tasks']['Row']
export type TeamRow = Database['public']['Tables']['teams']['Row']
export type RosterPerson = Pick<
  Database['public']['Tables']['people']['Row'],
  'id' | 'name' | 'team_id' | 'small_team'
>
export type CategoryRow = Database['public']['Tables']['categories']['Row']
// Subset of teams columns used by the join flow / UI (join select is column-limited).
export type TeamInfo = Pick<TeamRow, 'id' | 'join_code' | 'color' | 'name'>
export type SubmissionRow = Database['public']['Tables']['submissions']['Row']

interface GameJson {
  teams?: { join_code: string; color: string; name: string | null }[]
  difficultyPoints?: { easy?: number; medium?: number; hard?: number }
}

// App-level fallback only — the runtime source is the `teams`/`categories`
// tables. This ships the Dec 23 event data so a fresh deploy works before
// the host seeds anything; other events replace it via the seed script
// (scripts/seed-game.mjs) or the host panel. People are never in the config:
// joining creates them at runtime (P-1517).
const json = gameJson as GameJson

export const TEAMS: { join_code: string; color: string; name: string | null }[] = json.teams ?? []

// Configured canonical points per difficulty (#24/#3): task forms default the
// points field from this, never from literals — overriding it requires the
// explicit custom-points toggle. Seeded defaults live in config/game.json.
export type Difficulty = 'easy' | 'medium' | 'hard'

export const DIFFICULTY_POINTS: Record<Difficulty, number> = {
  easy: json.difficultyPoints?.easy ?? 10,
  medium: json.difficultyPoints?.medium ?? 25,
  hard: json.difficultyPoints?.hard ?? 50,
}

const COLOR_MAP: Record<string, string> = {
  red: '#c0392b',
  blue: '#2563eb',
  green: '#15803d',
  gold: '#b8860b',
  purple: '#7c3aed',
  orange: '#ea580c',
}

const HEX_NAMES: Partial<Record<string, string>> = Object.fromEntries(
  TEAM_COLORS.map((hex) => [hex, TEAM_COLOR_NAMES[hex]])
)

function isHexColor(c: string): boolean {
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)
}

function relativeLuminance(hex: string): number {
  const rgb = hex.length === 4 ? Array.from(hex.slice(1), (c) => c + c).join('') : hex.slice(1)
  const [r, g, b] = [0, 2, 4].map((i) => {
    const channel = parseInt(rgb.slice(i, i + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const DARK_TEAM_INK = '#1c1917'
const TEAM_INK_CROSSOVER = Math.sqrt(1.05 * (relativeLuminance(DARK_TEAM_INK) + 0.05)) - 0.05

export function teamInk(hex: string): string {
  return relativeLuminance(hex) >= TEAM_INK_CROSSOVER ? DARK_TEAM_INK : '#ffffff'
}

interface TeamLike {
  name?: string | null
  color?: string | null
}

export function colorName(team: TeamLike): string {
  if (team.name) return team.name
  const c = (team.color ?? '').trim()
  if (!c) return 'Team'
  if (isHexColor(c)) {
    const label = HEX_NAMES[c.toLowerCase()]
    return label ? `Team ${label}` : `Team ${c}`
  }
  return `Team ${c.charAt(0).toUpperCase()}${c.slice(1)}`
}

export function colorHex(team: TeamLike): string {
  const c = (team.color ?? '').trim().toLowerCase()
  if (isHexColor(c)) return c
  return COLOR_MAP[c] ?? '#374151'
}

// Task-list/map styling keyed by well-known category names; host-defined
// categories fall back to a generic style.
const CATEGORY_META_FALLBACK: Record<string, { label: string; emoji: string }> = {
  fetch: { label: '🎯 Fetch Quest', emoji: '🎯' },
  sightings: { label: '📍 Sightings', emoji: '📍' },
  challenges: { label: '🎭 Challenges', emoji: '🎭' },
}

export function categoryMeta(name: string): { label: string; emoji: string } {
  return CATEGORY_META_FALLBACK[name] ?? { label: `📌 ${name}`, emoji: '📌' }
}
