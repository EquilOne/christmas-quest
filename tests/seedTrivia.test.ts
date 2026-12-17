// seed-trivia.mjs (P-1519): the script posts the question set to
// rpc/reset_trivia — validation happens inside SQL (exactly 12 questions,
// answer ∈ options), so the suite pins the wire contract: payload
// passthrough, object-shape refusal, and message/detail/hint error
// propagation with a nonzero exit path.
//
// Runs via scripts/run-tests.mjs (esbuild + node's built-in test runner).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seedTrivia } from '../scripts/seed-trivia.mjs'

const definition = {
  questions: [
    { ordinal: 1, prompt: 'P1', options: ['Alpha', 'Bravo'], answer: 'Alpha' },
    { ordinal: 2, prompt: 'P2', options: ['Alpha', 'Bravo'], answer: 'Bravo' },
    { ordinal: 3, prompt: 'P3', options: ['Alpha', 'Bravo'], answer: 'Alpha' },
    { ordinal: 4, prompt: 'P4', options: ['Alpha', 'Bravo'], answer: 'Alpha' },
    { ordinal: 5, prompt: 'P5', options: ['Alpha', 'Bravo'], answer: 'Alpha' },
    { ordinal: 6, prompt: 'P6', options: ['Alpha', 'Bravo'], answer: 'Alpha' },
    { ordinal: 7, prompt: 'P7', options: ['Alpha', 'Bravo'], answer: 'Alpha' },
    { ordinal: 8, prompt: 'P8', options: ['Alpha', 'Bravo'], answer: 'Bravo' },
    { ordinal: 9, prompt: 'P9', options: ['Alpha', 'Bravo'], answer: 'Alpha' },
    { ordinal: 10, prompt: 'P10', options: ['Alpha', 'Bravo'], answer: 'Alpha' },
    { ordinal: 11, prompt: 'P11', options: ['Alpha', 'Bravo'], answer: 'Alpha' },
    { ordinal: 12, prompt: 'P12', options: ['Alpha', 'Bravo'], answer: 'Bravo' },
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

test('seed posts the WHOLE definition to reset_trivia (answers included — scoring happens in SQL)', async () => {
  calls.length = 0
  const result = await seedTrivia(definition, {
    baseUrl: 'http://mock',
    apiKey: 'k',
    transport: transportOf(200, { questions: 12 }),
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.counts, { questions: 12 })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].path, '/rest/v1/rpc/reset_trivia')
  // Passthrough — the payload is NOT rewritten client-side; the answers ride
  // along and reset_trivia puts them in the private key table.
  assert.deepEqual(calls[0].payload.p_questions, definition)
  // The payload is snapshotted for the host-panel full reset; a null game
  // preserves the stored game config.
  assert.equal(calls[1].path, '/rest/v1/rpc/store_setup')
  assert.deepEqual(calls[1].payload, { p_game: null, p_trivia: definition })
})

test('non-object definitions are refused without any RPC', async () => {
  calls.length = 0
  for (const bad of [null, [definition], 'nope']) {
    const result = await seedTrivia(bad, {
      baseUrl: 'http://mock',
      apiKey: 'k',
      transport: transportOf(200, {}),
    })
    assert.equal(result.ok, false)
    assert.ok(String(result.error.message).includes('must be a JSON object'))
  }
  assert.equal(calls.length, 0)
})

test('Postgres errors surface message, detail, and hint', async () => {
  calls.length = 0
  const result = await seedTrivia(definition, {
    baseUrl: 'http://mock',
    apiKey: 'k',
    transport: transportOf(400, {
      message: 'Exactly 12 questions are required (got 7)',
      details: null,
      hint: 'Check the questions array.',
    }),
  })
  assert.equal(result.ok, false)
  assert.equal(result.error.message, 'Exactly 12 questions are required (got 7)')
  assert.equal(result.error.hint, 'Check the questions array.')
  assert.equal(calls.length, 1)
})

test('a failed snapshot save is an error even though the questions were seeded', async () => {
  calls.length = 0
  let n = 0
  const result = await seedTrivia(definition, {
    baseUrl: 'http://mock',
    apiKey: 'k',
    transport: async (path, _headers, payload) => {
      calls.push({ path, payload })
      n += 1
      return new Response(
        JSON.stringify(n === 1 ? { questions: 12 } : { message: 'snapshot unavailable' }),
        { status: n === 1 ? 200 : 400, headers: { 'content-type': 'application/json' } }
      )
    },
  })
  assert.equal(result.ok, false)
  assert.match(
    String(result.error.message),
    /saving the setup snapshot failed: snapshot unavailable/
  )
})

test('non-JSON responses fail with the HTTP status', async () => {
  const result = await seedTrivia(definition, {
    baseUrl: 'http://mock',
    apiKey: 'k',
    transport: async () => new Response('<html>', { status: 502 }),
  })
  assert.equal(result.ok, false)
  assert.ok(String(result.error.message).includes('HTTP 502'))
})
