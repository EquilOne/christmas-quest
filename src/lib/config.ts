import type { Database } from './database.types'

export type TaskRow = Database['public']['Tables']['tasks']['Row']
export type TeamRow = Database['public']['Tables']['teams']['Row']
// Subset of teams columns used by the join flow / UI (join select is column-limited).
export type TeamInfo = Pick<TeamRow, 'id' | 'join_code' | 'color' | 'name'>
export type SubmissionRow = Database['public']['Tables']['submissions']['Row']

export interface KidPair {
  name: string
  mom: string
}

export interface TeamConfig {
  join_code: string
  color: string
  name: string | null
}

interface RosterModule {
  ROSTER?: string[]
  KIDS?: KidPair[]
}

interface TeamsModule {
  TEAMS?: TeamConfig[]
}

interface JsonConfig {
  default?: {
    roster?: string[]
    kids?: KidPair[]
    teams?: TeamConfig[]
  }
}

interface AppConfig {
  ROSTER: string[]
  KIDS: KidPair[]
  TEAMS: TeamConfig[]
  loaded: boolean
}

const mods = import.meta.glob('../../config/{roster,teams}.js', {
  eager: true,
}) as Record<string, RosterModule | TeamsModule>

const jsonMods = import.meta.glob('../../config/config.json', {
  eager: true,
}) as Record<string, JsonConfig>

function pick(): AppConfig {
  const roster = mods['../../config/roster.js'] as RosterModule | undefined
  const teams = mods['../../config/teams.js'] as TeamsModule | undefined
  if (roster?.ROSTER?.length && teams?.TEAMS?.length) {
    return {
      ROSTER: roster.ROSTER,
      KIDS: roster.KIDS ?? [],
      TEAMS: teams.TEAMS,
      loaded: true,
    }
  }
  const json = jsonMods['../../config/config.json']?.default
  if (json?.roster?.length && json?.teams?.length) {
    return {
      ROSTER: json.roster,
      KIDS: json.kids ?? [],
      TEAMS: json.teams,
      loaded: true,
    }
  }
  return { ROSTER: [], KIDS: [], TEAMS: [], loaded: false }
}

export const { ROSTER, KIDS, TEAMS, loaded: CONFIG_LOADED } = pick()

const COLOR_MAP: Record<string, string> = {
  red: '#c0392b',
  blue: '#2563eb',
  green: '#15803d',
  gold: '#b8860b',
  purple: '#7c3aed',
  orange: '#ea580c',
}

// Placeholder team colors from config/teams.js → friendly names until captains
// pick real ones in-app.
const HEX_NAMES: Record<string, string> = {
  '#e63946': 'Red',
  '#457b9d': 'Snow',
  '#2a9d8f': 'Green',
  '#e9c46a': 'Gold',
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
