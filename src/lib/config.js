const mods = import.meta.glob('../../config/{roster,teams}.js', { eager: true })
const jsonMods = import.meta.glob('../../config/config.json', { eager: true })

function pick() {
  const roster = mods['../../config/roster.js']
  const teams = mods['../../config/teams.js']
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

export function colorName(team) {
  if (team.name) return team.name
  const c = team.color ?? ''
  return `Team ${c.charAt(0).toUpperCase()}${c.slice(1)}`
}

export function colorHex(team) {
  const map = {
    red: '#c0392b',
    blue: '#2563eb',
    green: '#15803d',
    gold: '#b8860b',
    purple: '#7c3aed',
    orange: '#ea580c',
  }
  return map[(team.color ?? '').toLowerCase()] ?? '#374151'
}
