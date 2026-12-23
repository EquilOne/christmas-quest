// seed-game.mjs (P-1517): seed = reset. The script posts the game definition
// to rpc/reset_game — no uuidv5, no two-phase merge, no roster logic. The
// suite pins the wire contract: team mascot defaults, taskTitle passthrough
// (reset_game resolves it in SQL), force flag, and
// message/detail/hint error propagation with a nonzero exit path.
//
// Runs via scripts/run-tests.mjs (esbuild + node's built-in test runner).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { promisify } from 'node:util'
import gameJson from '../config/game.json'
import triviaJson from '../config/trivia.json'
import { seedGame } from '../scripts/seed-game.mjs'
import {
  isTeamColor,
  isTeamMascot,
  TEAM_MASCOT_LABELS,
} from '../supabase/functions/_shared/team-identity.ts'

const returnTask = gameJson.tasks.find((task) => task.is_return === true)!
const definition = {
  teams: [
    { join_code: 'AAAA', color: '#a61b1b', name: 'Red' },
    { join_code: 'BBBB', color: '#1e4e36', name: null },
  ],
  categories: ['sightings', 'challenges'],
  difficultyPoints: { easy: 10, medium: 25, hard: 50 },
  tasks: [
    {
      title: 'T1',
      description: '',
      category: 'sightings',
      difficulty: 'easy',
      points: 10,
      votable: true,
    },
    returnTask,
  ],
  bonuses: [
    { name: 'Vote', description: '', points: 10, ruleType: 'vote', config: { taskTitle: 'T1' } },
  ],
}

const calls = []
const transportOf = (status, body) => async (path, _headers, payload) => {
  calls.push({ path, payload })
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

test('configured teams have four distinct, valid palette colors', () => {
  const colors = gameJson.teams.map((team) => team.color)
  assert.equal(colors.length, 4)
  assert.equal(new Set(colors).size, 4)
  assert.ok(colors.every(isTeamColor))
})

test('configured teams have four distinct, valid mascots', () => {
  const mascots = gameJson.teams.map((team) => team.mascot_key)
  assert.equal(mascots.length, 4)
  assert.equal(new Set(mascots).size, 4, 'no two seeded teams share a mascot')
  assert.ok(mascots.every(isTeamMascot))
})

test('the game seed includes exactly one return task with the team-selfie criteria', () => {
  assert.equal(gameJson.tasks.filter((task) => task.is_return === true).length, 1)
  assert.equal(returnTask.title, 'Home for Christmas')
  assert.match(returnTask.description, /team selfie at the start location/)
  assert.ok(Number.isInteger(returnTask.points))
})

test('missing and duplicate return tasks are refused before any seed RPC', async () => {
  for (const tasks of [[], [...definition.tasks, returnTask]]) {
    const result = await seedGame(
      { ...definition, tasks },
      { transport: async () => assert.fail('invalid seed reached the RPC') }
    )
    assert.equal(result.ok, false)
    assert.match(result.error.message, /exactly one task with is_return: true/)
  }
})

test('zero or one team is refused before any seed RPC', async () => {
  for (const teams of [[], definition.teams.slice(0, 1)]) {
    const result = await seedGame(
      { ...definition, teams },
      { transport: async () => assert.fail('invalid seed reached the RPC') }
    )
    assert.equal(result.ok, false)
    assert.match(result.error.message, /at least 2 teams\. Nothing was reset\./)
  }
})

test('seed posts the whole definition and supplies team mascots (taskTitle is resolved in SQL)', async () => {
  calls.length = 0
  const result = await seedGame(definition, {
    baseUrl: 'http://mock',
    apiKey: 'k',
    transport: transportOf(200, { teams: 2, categories: 2, tasks: 2, bonuses: 1 }),
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.counts, { teams: 2, categories: 2, tasks: 2, bonuses: 1 })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].path, '/rest/v1/rpc/reset_game')
  assert.equal(calls[0].payload.p_force, false)
  const { teams, ...setup } = calls[0].payload.p_setup
  const { teams: originalTeams, ...originalSetup } = definition
  assert.deepEqual(setup, originalSetup)
  assert.ok(teams.every((team) => isTeamMascot(team.mascot_key)))
  // A null config name is replaced by the label of the resolved mascot; an
  // explicit name always wins.
  assert.deepEqual(
    teams.map(({ mascot_key, ...team }) => team),
    originalTeams.map((team, i) => ({
      ...team,
      name: team.name ?? TEAM_MASCOT_LABELS[teams[i].mascot_key as keyof typeof TEAM_MASCOT_LABELS],
    }))
  )
  assert.equal(teams[0].name, 'Red')
  assert.equal(teams[1].name, TEAM_MASCOT_LABELS[teams[1].mascot_key])
  assert.notEqual(teams[1].name, null)
  // The exact payload (resolved mascots included) is the stored snapshot a
  // host-panel reset rebuilds from, so names/mascots/colors return as seeded.
  assert.equal(calls[1].path, '/rest/v1/rpc/store_setup')
  assert.deepEqual(calls[1].payload, { p_game: calls[0].payload.p_setup })
})

test('unconfigured teams get distinct mascots in catalog order, and a reseed is identical', async () => {
  const seeded = {
    ...definition,
    teams: [
      { join_code: 'AAAA', color: '#a61b1b', name: 'Red' },
      { join_code: 'BBBB', color: '#1e4e36', name: null },
      { join_code: 'CCCC', color: '#a67c00', mascot: 'Snowman' },
      { join_code: 'DDDD', color: '#1d3a63' },
    ],
  }
  calls.length = 0
  for (let i = 0; i < 2; i++) {
    const result = await seedGame(seeded, { transport: transportOf(200, {}) })
    assert.equal(result.ok, true)
  }
  assert.equal(seeded.teams.length, 4)
  assert.ok(seeded.teams.every((team) => !('mascot_key' in team)))
  // Deterministic and distinct: the explicit 'Snowman' keeps its key, and the
  // unconfigured teams take the catalog in order, skipping what is taken.
  // Index 3 therefore skips Snowman and lands on Elf.
  const resetPayloads = calls
    .filter(({ path }) => path === '/rest/v1/rpc/reset_game')
    .map(({ payload }) => payload.p_setup.teams)
  assert.deepEqual(
    resetPayloads.map((teams) => teams.map((team) => team.mascot_key)),
    [
      ['Santa', 'Reindeer', 'Snowman', 'Elf'],
      ['Santa', 'Reindeer', 'Snowman', 'Elf'],
    ]
  )
  assert.deepEqual(resetPayloads[0], resetPayloads[1], 'a reseed reproduces the same teams')
  // The name follows the resolved mascot; an explicit name still wins.
  assert.deepEqual(
    resetPayloads[0].map(({ mascot_key, ...team }) => team),
    [
      { join_code: 'AAAA', color: '#a61b1b', name: 'Red' },
      { join_code: 'BBBB', color: '#1e4e36', name: TEAM_MASCOT_LABELS.Reindeer },
      { join_code: 'CCCC', color: '#a67c00', name: TEAM_MASCOT_LABELS.Snowman },
      { join_code: 'DDDD', color: '#1d3a63', name: TEAM_MASCOT_LABELS.Elf },
    ]
  )
})

test('an explicit config name is preserved even when the mascot has a label', async () => {
  calls.length = 0
  const result = await seedGame(
    {
      ...definition,
      teams: [
        { join_code: 'AAAA', color: '#a61b1b', name: 'Snow Patrol', mascot: 'PolarBear' },
        { join_code: 'BBBB', color: '#1e4e36', name: '', mascot: 'Elf' },
      ],
    },
    { baseUrl: 'http://mock', apiKey: 'k', transport: transportOf(200, {}) }
  )
  assert.equal(result.ok, true)
  assert.deepEqual(
    calls[0].payload.p_setup.teams.map(({ name, mascot_key }) => ({ name, mascot_key })),
    [
      { name: 'Snow Patrol', mascot_key: 'PolarBear' },
      // Only null/undefined default; reset_game's nullif blanks '' on insert.
      { name: '', mascot_key: 'Elf' },
    ]
  )
})

const execFileAsync = promisify(execFile)
const gameCounts = { teams: 4, categories: 3, tasks: 44, bonuses: 6 }

async function runSeedCli(t, replies) {
  const requests = []
  const server = createServer(async (request, response) => {
    assert.equal(request.method, 'POST', `Unexpected ${request.method} ${request.url}`)
    let payload = ''
    for await (const chunk of request) payload += chunk
    assert.ok(
      payload,
      `No body for ${request.url}; content-length=${request.headers['content-length']}`
    )
    const [status, body] = replies[requests.length] ?? [500, { message: 'Unexpected RPC' }]
    requests.push({ path: request.url, payload: JSON.parse(payload) })
    response
      .writeHead(status, { 'content-type': 'application/json', connection: 'close' })
      .end(JSON.stringify(body))
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
  )
  const result = await execFileAsync(process.execPath, ['scripts/seed-game.mjs'], {
    cwd: import.meta.env.TEST_REPO_ROOT,
    env: {
      SUPABASE_URL: `http://127.0.0.1:${server.address().port}`,
      SUPABASE_SERVICE_ROLE_KEY: 'k',
    },
    // The CLI is a cold node start plus RPC round trips; 5s flaked under
    // full-verify load (parallel lanes, shared CPU).
    timeout: 20_000,
  }).catch((error) => {
    if (typeof error.code !== 'number') throw error
    return error
  })
  return { ...result, requests }
}

test('game seed CLI posts checked-in trivia after reset_game and reports the question count', async (t) => {
  const {
    requests,
    code = 0,
    stdout,
    stderr,
  } = await runSeedCli(t, [
    [200, gameCounts],
    [200, { stored: true }],
    [200, { questions: 12 }],
    [200, { stored: true }],
  ])
  assert.equal(code, 0, stderr)
  assert.equal(requests[0].path, '/rest/v1/rpc/reset_game')
  const { teams: seededTeams, ...seededSetup } = requests[0].payload.p_setup
  assert.deepEqual(
    seededSetup,
    Object.fromEntries(Object.entries(gameJson).filter(([key]) => key !== 'teams'))
  )
  assert.ok(seededTeams.every((team) => isTeamMascot(team.mascot_key)))
  // The checked-in seed carries explicit mascot keys: they arrive verbatim and
  // are distinct, so no two teams look alike.
  assert.deepEqual(
    seededTeams.map((team) => team.mascot_key),
    gameJson.teams.map((team) => team.mascot_key)
  )
  assert.equal(new Set(seededTeams.map((team) => team.mascot_key)).size, seededTeams.length)
  assert.deepEqual(
    seededTeams.map(({ mascot_key, ...team }) => team),
    gameJson.teams.map(({ mascot_key, ...team }) => ({
      ...team,
      name: team.name ?? TEAM_MASCOT_LABELS[mascot_key as keyof typeof TEAM_MASCOT_LABELS],
    }))
  )
  // config/game.json leaves names null; the seeded names are mascot labels.
  assert.ok(seededTeams.every((team) => typeof team.name === 'string' && team.name.length > 0))
  // The snapshot is saved after each reset: the game payload first (so a full
  // reset can rebuild teams), then the trivia replacing only the questions.
  assert.equal(requests[1].path, '/rest/v1/rpc/store_setup')
  assert.deepEqual(requests[1].payload, { p_game: requests[0].payload.p_setup })
  assert.equal(requests[2].path, '/rest/v1/rpc/reset_trivia')
  assert.deepEqual(requests[2].payload, { p_questions: triviaJson })
  assert.equal(requests[3].path, '/rest/v1/rpc/store_setup')
  assert.deepEqual(requests[3].payload, { p_game: null, p_trivia: triviaJson })
  assert.match(stdout, /trivia: 12 questions/)
})

test('game seed CLI stops without reseeding trivia if reset_game fails', async (t) => {
  const { requests, code, stdout, stderr } = await runSeedCli(t, [
    [400, { message: 'Export results first' }],
  ])
  assert.deepEqual(
    requests.map(({ path }) => path),
    ['/rest/v1/rpc/reset_game']
  )
  assert.equal(code, 1)
  assert.equal(stdout, '')
  assert.match(stderr, /Export results first/)
})

test('game seed CLI reports partial failure and tells the host how to retry trivia alone', async (t) => {
  const { code, stdout, stderr } = await runSeedCli(t, [
    [200, gameCounts],
    [200, { stored: true }],
    [
      400,
      {
        message: 'Invalid trivia',
        details: 'Question 8 has no answer',
        hint: 'Check the questions array.',
      },
    ],
  ])
  assert.equal(code, 1)
  assert.equal(stdout, '')
  assert.match(stderr, /Game reset succeeded, but trivia seeding failed: Invalid trivia/)
  assert.match(stderr, /DETAIL: Question 8 has no answer/)
  assert.match(stderr, /HINT: Check the questions array/)
  assert.match(stderr, /node scripts\/seed-trivia\.mjs/)
})

test('game seed CLI fails loudly when the setup snapshot cannot be saved', async (t) => {
  const { code, stdout, stderr } = await runSeedCli(t, [
    [200, gameCounts],
    [400, { message: 'store_setup unavailable' }],
  ])
  assert.equal(code, 1)
  assert.equal(stdout, '')
  assert.match(stderr, /saving the setup snapshot failed: store_setup unavailable/)
})

test('GAME_RESET_FORCE / force flag passes p_force to the export guard', async () => {
  calls.length = 0
  await seedGame(definition, {
    baseUrl: 'http://mock',
    apiKey: 'k',
    force: true,
    transport: transportOf(200, {}),
  })
  assert.equal(calls[0].payload.p_force, true)
  assert.equal(calls[1].path, '/rest/v1/rpc/store_setup')
})

test('Postgres message/detail/hint propagate to the returned error', async () => {
  const result = await seedGame(definition, {
    baseUrl: 'http://mock',
    apiKey: 'k',
    transport: transportOf(400, {
      message:
        'Results were not exported after the game ended — export first, or call reset with force',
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
