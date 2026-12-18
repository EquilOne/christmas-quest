// P-1573: the host panel's roster-derived team count and seating floor.
// The server stays the authority: public.team_count_error refuses an
// infeasible target before a resize clears onboarding. These tests pin the
// recommendation against the issue's worked example and the two formulas
// against each other so the client can't show a number the server rejects.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_TEAMS } from '../supabase/functions/_shared/team-identity.ts'
import {
  SMALL_TEAM_SIZE,
  STANDARD_TEAM_SIZE,
  derivedTeamCount,
  flagConflicts,
  hasSeatFor,
  minimumTeams,
} from '../src/lib/teamCapacity'

test('derivedTeamCount: the issue example, 9 players + 0 flagged at max 4 → 3 teams', () => {
  assert.equal(derivedTeamCount(9, 0), 3)
  assert.equal(SMALL_TEAM_SIZE, 4)
  assert.equal(STANDARD_TEAM_SIZE, 5)
})

test('derivedTeamCount: flagged players are counted in the numerator', () => {
  assert.equal(derivedTeamCount(8, 0), 2)
  assert.equal(derivedTeamCount(8, 1), 3)
  assert.equal(derivedTeamCount(12, 3), 4)
  assert.equal(derivedTeamCount(6, 5), 5)
})

test('derivedTeamCount: clamps to 2–8 and has no opinion on an empty roster', () => {
  assert.equal(derivedTeamCount(0, 0), null)
  assert.equal(derivedTeamCount(1, 0), 2)
  assert.equal(derivedTeamCount(4, 0), 2)
  assert.equal(derivedTeamCount(200, 40), MAX_TEAMS)
})

test('minimumTeams: a standard team seats 5, converting for flags costs one seat each', () => {
  assert.equal(minimumTeams(9, 0), 2)
  assert.equal(minimumTeams(10, 0), 2)
  assert.equal(minimumTeams(11, 0), 3)
  assert.equal(minimumTeams(10, 4), 4)
  assert.equal(minimumTeams(9, 3), 3)
  assert.equal(minimumTeams(0, 0), 2)
  assert.equal(minimumTeams(1, 0), 2)
})

test('minimumTeams: never above the recommendation', () => {
  const rosters: [number, number][] = [
    [1, 0],
    [4, 1],
    [5, 2],
    [9, 0],
    [9, 4],
    [12, 6],
    [20, 8],
  ]
  for (const [players, flagged] of rosters) {
    const derived = derivedTeamCount(players, flagged)
    assert.ok(derived !== null)
    assert.ok(
      minimumTeams(players, flagged) <= derived,
      `${players} players / ${flagged} flagged: floor above recommendation`
    )
  }
})

test('a single flagged player lowers a live team’s cap to four', () => {
  const plain = { small_team: false }
  const flagged = { small_team: true }
  assert.equal(hasSeatFor([plain, plain, plain], true), true)
  assert.equal(hasSeatFor([flagged, plain, plain], true), false)
  assert.equal(hasSeatFor([flagged, plain, plain], false), true)
  assert.equal(hasSeatFor([flagged, plain, plain, plain], false), false)
  assert.equal(hasSeatFor([plain, plain, plain, plain], false), true)
})

// P-1618: the flag is host logistics, so the only client use is dropping the
// second flagged candidate from a flagged captain's pick list. The server still
// refuses the pick with `flagged_spread`; this keeps the option from appearing.
test('flagConflicts: only a flagged team refuses a flagged candidate', () => {
  assert.equal(flagConflicts(false, false), false)
  assert.equal(flagConflicts(false, true), false)
  assert.equal(flagConflicts(true, false), false)
  assert.equal(flagConflicts(true, true), true)
})
