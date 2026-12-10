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
  '#e63946',
  '#457b9d',
  '#2a9d8f',
  '#e9c46a',
  '#7c3aed',
  '#ea580c',
  '#db2777',
  '#2563eb',
] as const

export type TeamColor = (typeof TEAM_COLORS)[number]

export const TEAM_COLOR_NAMES: Record<TeamColor, string> = {
  '#e63946': 'Red',
  '#457b9d': 'Snow',
  '#2a9d8f': 'Green',
  '#e9c46a': 'Gold',
  '#7c3aed': 'Purple',
  '#ea580c': 'Orange',
  '#db2777': 'Pink',
  '#2563eb': 'Blue',
}

export const TEAM_NAME_MAX = 40

export interface TeamIdentity {
  name: string
  mascotKey: TeamMascot
  color: TeamColor
}

export function isTeamMascot(value: unknown): value is TeamMascot {
  return typeof value === 'string' && (TEAM_MASCOTS as readonly string[]).includes(value)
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
  if (!isTeamMascot(mascotKey)) return { error: `mascotKey must be one of: ${TEAM_MASCOTS.join(', ')}` }
  const color = typeof raw.color === 'string' ? raw.color.toLowerCase() : raw.color
  if (!isTeamColor(color)) return { error: `color must be one of: ${TEAM_COLORS.join(', ')}` }
  return { value: { name, mascotKey, color } }
}
