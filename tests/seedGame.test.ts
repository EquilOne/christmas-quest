// seed-game.mjs (P-1517): seed = reset. The script posts the game definition
// to rpc/reset_game — no uuidv5, no two-phase merge, no roster logic. The
// suite pins the wire contract: team mascot defaults, taskTitle passthrough
// (reset_game resolves it in SQL), force flag, and
// message/detail/hint error propagation with a nonzero exit path.
//
// Runs via scripts/run-tests.mjs (esbuild + node's built-in test runner).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import gameJson from '../config/game.json'
import { seedGame } from '../scripts/seed-game.mjs'
import { isTeamColor, isTeamMascot, TEAM_MASCOTS } from '../supabase/functions/_shared/team-identity.ts'

const definition = {
  teams: [
    { join_code: 'AAAA', color: '#a61b1b', name: 'Red' },
    { join_code: 'BBBB', color: '#1e4e36', name: null },
  ],
  categories: ['sightings', 'challenges'],
  difficultyPoints: { easy: 10, medium: 25, hard: 50 },
  tasks: [{ title: 'T1', description: '', category: 'sightings', difficulty: 'easy', points: 10 }],
  bonuses: [
    { name: 'Vote', description: '', points: 10, ruleType: 'vote', config: { taskTitle: 'T1' } },
  ],
}

const calls = []
const transportOf = (status, body) => async (path, _headers, payload) => {
  calls.push({ path, payload })
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

test('configured teams have four distinct, valid palette colors', () => {
  const colors = gameJson.teams.map((team) => team.color)
  assert.equal(colors.length, 4)
  assert.equal(new Set(colors).size, 4)
  assert.ok(colors.every(isTeamColor))
})

test('seed posts the whole definition and supplies team mascots (taskTitle is resolved in SQL)', async () => {
  calls.length = 0
  const result = await seedGame(definition, {
    baseUrl: 'http://mock',
    apiKey: 'k',
    transport: transportOf(200, { teams: 2, categories: 2, tasks: 1, bonuses: 1 }),
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.counts, { teams: 2, categories: 2, tasks: 1, bonuses: 1 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/rest/v1/rpc/reset_game')
  assert.equal(calls[0].payload.p_force, false)
  const { teams, ...setup } = calls[0].payload.p_setup
  const { teams: originalTeams, ...originalSetup } = definition
  assert.deepEqual(setup, originalSetup)
  assert.ok(teams.every((team) => isTeamMascot(team.mascot_key)))
  assert.deepEqual(
    teams.map(({ mascot_key, ...team }) => team),
    originalTeams
  )
})

test('each seed draws fresh mascot defaults with replacement and preserves a configured mascot', async (t) => {
  const draws = [0, 0, 0.999, 0.999]
  const random = t.mock.method(Math, 'random', () => draws.shift())
  const seeded = {
    ...definition,
    teams: [...definition.teams, { join_code: 'CCCC', color: '#a67c00', mascot: 'Snowman' }],
  }
  calls.length = 0
  for (let i = 0; i < 2; i++) {
    const result = await seedGame(seeded, { transport: transportOf(200, {}) })
    assert.equal(result.ok, true)
  }
  assert.equal(random.mock.callCount(), 4)
  const first = TEAM_MASCOTS[0]
  const last = TEAM_MASCOTS.at(-1)
  assert.deepEqual(
    calls.map(({ payload }) => payload.p_setup.teams.map((team) => team.mascot_key)),
    [
      [first, first, 'Snowman'],
      [last, last, 'Snowman'],
    ]
  )
  assert.ok(seeded.teams.every((team) => !('mascot_key' in team)))
})

test('GAME_RESET_FORCE / force flag passes p_force to the export guard', async () => {
  calls.length = 0
  await seedGame(definition, { baseUrl: 'http://mock', apiKey: 'k', force: true, transport: transportOf(200, {}) })
  assert.equal(calls[0].payload.p_force, true)
})

test('Postgres message/detail/hint propagate to the returned error', async () => {
  const result = await seedGame(definition, {
    baseUrl: 'http://mock',
    apiKey: 'k',
    transport: transportOf(400, {
      message: 'Results were not exported after the game ended — export first, or call reset with force',
      details: null,
      hint: 'Export results or pass force',
      code: 'P17IX',
    }),
  })
  assert.equal(result.ok, false)
  assert.match(result.error.message, /export first, or call reset with force/)
  assert.equal(result.error.hint, 'Export results or pass force')
})

test('a non-JSON failure is an error, not a crash', async () => {
  const result = await seedGame(definition, {
    baseUrl: 'http://mock',
    apiKey: 'k',
    transport: async () => new Response('<html>gateway error</html>', { status: 502 }),
  })
  assert.equal(result.ok, false)
  assert.match(result.error.message, /Non-JSON response/)
})

test('a first_team bonus row never reaches reset_game (P-1528: retired)', async () => {
  for (const bad of [
    { ...definition, bonuses: [{ name: 'First', points: 5, ruleType: 'first_team', config: {} }] },
    { ...definition, bonuses: [{ name: 'First', points: 5, rule_type: 'first_team', config: {} }] },
  ]) {
    calls.length = 0
    const result = await seedGame(bad, {
      baseUrl: 'http://mock',
      apiKey: 'k',
      transport: transportOf(200, {}),
    })
    assert.equal(result.ok, false)
    assert.match(result.error.message, /per-task toggle/)
    assert.equal(calls.length, 0, 'nothing may be posted for a retired first_team row')
  }
})

test('a bare JSON array (or any payload without teams) never reaches reset_game', async () => {
  // reset_game wipes first and seeds from the payload — an array payload
  // would destroy an active game while seeding nothing.
  for (const bad of [
    [{ join_code: 'AAAA' }],
    null,
    'not a game',
    { categories: ['x'], tasks: [] },
    { teams: 'not-an-array' },
  ]) {
    calls.length = 0
    const result = await seedGame(bad, {
      baseUrl: 'http://mock',
      apiKey: 'k',
      transport: transportOf(200, {}),
    })
    assert.equal(result.ok, false)
    assert.match(result.error.message, /"teams" array/)
    assert.equal(calls.length, 0, `nothing may be posted for ${JSON.stringify(bad)?.slice(0, 40)}`)
  }
})
