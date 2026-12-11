import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_LIMITS } from '../src/lib/game'
import { teamStandingsFor, type TeamStandingInputs } from '../src/lib/teamStanding'

const createdAt = '2026-12-23T18:00:00Z'

function standingsInputs(pointsByTeam: Record<string, number>): TeamStandingInputs {
  const entries = Object.entries(pointsByTeam)
  return {
    teams: entries.map(([id]) => ({
      id,
      name: id,
      join_code: id,
      color: '#a61b1b',
      captain_person_id: null,
      mascot_key: null,
      created_at: createdAt,
    })),
    tasks: entries.map(([id, points]) => ({
      id,
      points,
      title: id,
      category: 'challenges',
      description: '',
      difficulty: 'easy',
      lat: null,
      lng: null,
      is_return: false,
      first_team: false,
      created_at: createdAt,
    })),
    subs: entries.map(([id]) => ({
      id,
      task_id: id,
      team_id: id,
      person_id: id,
      person_name: id,
      status: 'approved',
      lat: null,
      lng: null,
      revision: 0,
      created_at: createdAt,
    })),
    bonuses: [],
    awards: [],
    gameStart: null,
    endedAt: null,
    limits: DEFAULT_LIMITS,
  }
}

test('standings expose the full ranking, top three scores and a viewer rank outside the preview', () => {
  const inputs = standingsInputs({ cedar: 20, fir: 5, holly: 20, pine: 35, spruce: 10 })
  const { ranked, topThree, viewerRank } = teamStandingsFor(inputs, 'spruce')
  assert.deepEqual(
    ranked.map((score) => score.teamId),
    ['pine', 'cedar', 'holly', 'spruce', 'fir']
  )
  assert.deepEqual(
    topThree.map((score) => [score.teamId, score.total]),
    [
      ['pine', 35],
      ['cedar', 20],
      ['holly', 20],
    ]
  )
  assert.equal(viewerRank, 4)
})

test('standings show every team if there are fewer than three', () => {
  const inputs = standingsInputs({ cedar: 5, pine: 10 })
  const { ranked, topThree, viewerRank } = teamStandingsFor(inputs, 'cedar')
  assert.equal(ranked.length, 2)
  assert.deepEqual(topThree, ranked)
  assert.equal(viewerRank, 2)
  assert.equal(teamStandingsFor(inputs, 'unknown').viewerRank, null)
})
