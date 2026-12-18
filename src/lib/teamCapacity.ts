import { MAX_TEAMS, MIN_TEAMS } from '../../supabase/functions/_shared/team-identity.ts'

export const SMALL_TEAM_SIZE = 4
export const STANDARD_TEAM_SIZE = 5

// P-1618: the flag is a host logistics marker, so it never labels a player. It
// only decides two things: a flagged team holds one flag and four seats, and a
// flagged candidate is not offered to a captain whose team already holds one.
export function flagConflicts(teamFlagged: boolean, incomingFlagged: boolean): boolean {
  return teamFlagged && incomingFlagged
}

export function hasSeatFor(
  members: readonly { small_team: boolean }[],
  incomingSmall: boolean
): boolean {
  const hasFlag = members.some(({ small_team }) => small_team)
  return (
    !flagConflicts(hasFlag, incomingSmall) &&
    members.length < (incomingSmall || hasFlag ? SMALL_TEAM_SIZE : STANDARD_TEAM_SIZE)
  )
}

export function derivedTeamCount(players: number, flagged: number): number | null {
  if (players <= 0) return null
  return Math.min(
    MAX_TEAMS,
    Math.max(MIN_TEAMS, flagged, Math.ceil((players + flagged) / SMALL_TEAM_SIZE))
  )
}

export function minimumTeams(players: number, flagged: number): number {
  return Math.max(MIN_TEAMS, flagged, Math.ceil((players + flagged) / STANDARD_TEAM_SIZE))
}
