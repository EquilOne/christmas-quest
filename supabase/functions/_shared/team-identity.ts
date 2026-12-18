export const TEAM_MASCOTS = [
  'Santa',
  'Reindeer',
  'Snowman',
  'Elf',
  'Penguin',
  'PolarBear',
  'Gingerbread',
  'Nutcracker',
] as const

export type TeamMascot = (typeof TEAM_MASCOTS)[number]

export const TEAM_MASCOT_LABELS: Record<TeamMascot, string> = {
  Santa: 'Santa',
  Reindeer: 'Reindeer',
  Snowman: 'Snowman',
  Elf: 'Elf',
  Penguin: 'Penguin',
  PolarBear: 'Polar bear',
  Gingerbread: 'Gingerbread',
  Nutcracker: 'Nutcracker',
}

export const TEAM_COLORS = [
  '#a61b1b',
  '#7e1f2e',
  '#1e4e36',
  '#2f6b4f',
  '#5e7f2e',
  '#a67c00',
  '#e9d8a6',
  '#9cc5dc',
  '#1d3a63',
  '#5b2e7e',
] as const

export type TeamColor = (typeof TEAM_COLORS)[number]

export const TEAM_COLOR_NAMES: Record<TeamColor, string> = {
  '#a61b1b': 'Holly',
  '#7e1f2e': 'Cranberry',
  '#1e4e36': 'Pine',
  '#2f6b4f': 'Evergreen',
  '#5e7f2e': 'Mistletoe',
  '#a67c00': 'Gold',
  '#e9d8a6': 'Eggnog',
  '#9cc5dc': 'Icicle',
  '#1d3a63': 'Midnight',
  '#5b2e7e': 'Sugarplum',
}

export const TEAM_NAME_MAX = 40
export const MIN_TEAMS = 2
export const MAX_TEAMS = 8

export interface TeamIdentity {
  name: string
  mascotKey: TeamMascot
  color: TeamColor
}

export interface TeamDisplaySource {
  name?: string | null
  color?: string | null
}

// P-1596: the ONE display name for a team — draft, app shell, scoreboard,
// feed, map, team card, host panel, and notifications all call this.
// An explicit name always wins; an unnamed team is named by its palette color
// ("Team Holly"), never by its join code, which is host setup data. Duplicate
// colors would mean duplicate names, so every path that creates an unnamed
// team (the checked-in seed, set-team-count) hands out distinct palette
// colors, and the identity form that can change a color always sets a name.
export function teamDisplayName(team: TeamDisplaySource | null | undefined): string {
  const name = typeof team?.name === 'string' ? team.name.trim() : ''
  if (name) return name
  const raw = typeof team?.color === 'string' ? team.color.trim() : ''
  if (!raw) return 'Team'
  const hex = raw.toLowerCase()
  if (isTeamColor(hex)) return `Team ${TEAM_COLOR_NAMES[hex]}`
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw)) return `Team ${hex}`
  return `Team ${raw.charAt(0).toUpperCase()}${raw.slice(1)}`
}

export function isTeamMascot(value: unknown): value is TeamMascot {
  return typeof value === 'string' && (TEAM_MASCOTS as readonly string[]).includes(value)
}

export function randomTeamMascot(): TeamMascot {
  return TEAM_MASCOTS[Math.floor(Math.random() * TEAM_MASCOTS.length)]
}

// The mascot catalog is assigned in order, skipping any key already in use, so
// the Nth team of a batch (the seed, set-team-count) gets mascot N and a
// reseed is reproducible. Falls back to the first mascot only when every key
// is taken (more teams than mascots).
export function nextTeamMascot(used: Iterable<string>): TeamMascot {
  const taken = new Set(used)
  return TEAM_MASCOTS.find((mascot) => !taken.has(mascot)) ?? TEAM_MASCOTS[0]
}

export function isTeamColor(value: unknown): value is TeamColor {
  return typeof value === 'string' && (TEAM_COLORS as readonly string[]).includes(value)
}

export function normalizeTeamName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim()
  const length = Array.from(name).length
  return length >= 1 && length <= TEAM_NAME_MAX ? name : null
}

export function validateTeamIdentity(raw: {
  name?: unknown
  mascotKey?: unknown
  color?: unknown
}): { value?: TeamIdentity; error?: string } {
  const name = normalizeTeamName(raw.name)
  if (name === null) return { error: `name must be 1–${TEAM_NAME_MAX} characters` }
  const mascotKey = raw.mascotKey
  if (!isTeamMascot(mascotKey))
    return { error: `mascotKey must be one of: ${TEAM_MASCOTS.join(', ')}` }
  const color = typeof raw.color === 'string' ? raw.color.toLowerCase() : raw.color
  if (!isTeamColor(color)) return { error: `color must be one of: ${TEAM_COLORS.join(', ')}` }
  return { value: { name, mascotKey, color } }
}
