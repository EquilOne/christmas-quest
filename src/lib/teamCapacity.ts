// P-1573: the roster-derived team count the host panel recommends, plus the
// hard seating floor a manual override may not go below. Both mirror the
// server rules: the recommendation is (players + flagged) / 4 (the small-team
// cap), the floor is the draft's capacity rule, enforced before a resize
// clears onboarding by public.team_count_error (20270115000004).
export const MAX_TEAMS = 8
export const SMALL_TEAM_SIZE = 4
export const STANDARD_TEAM_SIZE = 5

// Flagged players are counted twice: once for the seat they take and once
// for the seat their team loses when it turns small.
export function derivedTeamCount(players: number, flagged: number): number | null {
  if (players <= 0) return null
  const count = Math.ceil((players + flagged) / SMALL_TEAM_SIZE)
  return Math.min(Math.max(count, 1), MAX_TEAMS)
}

// Fewest teams that seat the whole roster: ceil(flagged / 4) teams turn
// small, each costing one of the 5-seat teams. Same loop as
// public.team_count_error, which stays the authority.
export function minimumTeams(players: number, flagged: number): number {
  if (players <= 0) return 1
  const converted = Math.ceil(flagged / SMALL_TEAM_SIZE)
  for (let teams = 1; teams <= MAX_TEAMS; teams++) {
    if (converted <= teams && STANDARD_TEAM_SIZE * teams - converted >= players) return teams
  }
  return MAX_TEAMS
}
