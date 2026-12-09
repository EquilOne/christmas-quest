import gameJson from '../../config/game.json'
import type { Database } from './database.types'

export type TaskRow = Database['public']['Tables']['tasks']['Row']
export type TeamRow = Database['public']['Tables']['teams']['Row']
export type CategoryRow = Database['public']['Tables']['categories']['Row']
// Subset of teams columns used by the join flow / UI (join select is column-limited).
export type TeamInfo = Pick<TeamRow, 'id' | 'join_code' | 'color' | 'name'>
export type SubmissionRow = Database['public']['Tables']['submissions']['Row']

export interface PairConfig {
  a: string
  b: string
  label?: string
}

interface GameJson {
  roster?: string[]
  pairs?: PairConfig[]
  teams?: { join_code: string; color: string; name: string | null }[]
  difficultyPoints?: { easy?: number; medium?: number; hard?: number }
}

// App-level fallback only — the runtime source is the `people`/`teams`/
// `player_pairs`/`categories` tables. This ships the Dec 23 event data so a
// fresh deploy works before the host seeds anything; other events replace it
// via the seed script (scripts/seed-game.mjs) or the host panel.
const json = gameJson as GameJson

export const ROSTER: string[] = json.roster ?? []
export const PAIRS: PairConfig[] = json.pairs ?? []
export const TEAMS: { join_code: string; color: string; name: string | null }[] = json.teams ?? []

export const CONFIG_LOADED = ROSTER.length > 0 && TEAMS.length > 0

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

// Placeholder team colors from config/game.json → friendly names until captains
// pick real ones in-app. The extra entries back the set-team-count palette in
// supabase/functions/host-op (host-op TEAM_PALETTE).
const HEX_NAMES: Record<string, string> = {
  '#e63946': 'Red',
  '#457b9d': 'Snow',
  '#2a9d8f': 'Green',
  '#e9c46a': 'Gold',
  '#7c3aed': 'Purple',
  '#ea580c': 'Orange',
  '#db2777': 'Pink',
  '#2563eb': 'Blue',
}

function isHexColor(c: string): boolean {
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)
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
