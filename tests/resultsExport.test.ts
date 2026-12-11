// P-1526 export helpers: archive filename and fail-soft standings.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resultsFilename } from '../src/lib/results'
import { withScoreboard, type ResultsDocument } from '../supabase/functions/_shared/results'

test('archive filename is christmas-quest-<local date>.json, zero-padded', () => {
  assert.equal(resultsFilename(new Date(2026, 11, 23, 9, 5)), 'christmas-quest-2026-12-23.json')
  assert.equal(resultsFilename(new Date(2026, 0, 2, 23, 59)), 'christmas-quest-2026-01-02.json')
})

test('an empty game scores to empty standings', () => {
  const doc: ResultsDocument = {
    schema_version: '1',
    exported_at: '2026-12-23T10:00:00.000000+00:00',
    fingerprint: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    game: { game_start: null, ended_at: null, soft_limit_minutes: 60, hard_limit_minutes: 90 },
    teams: [],
    people: [],
    categories: [],
    tasks: [],
    bonuses: [],
    submissions: [],
    bonus_awards: [],
    bonus_votes: [],
    vote_decisions: [],
    narrator_posts: [],
    draft_state: [],
    draft_order: [],
    draft_log: [],
    draft_pool: [],
    captain_offers: [],
    trivia_questions: [],
    trivia_attempts: [],
  }
  const out = withScoreboard(doc)
  assert.deepEqual(out.scoreboard, { teams: [], sweeps: [] })
  assert.equal(out.scoreboard_error, undefined)
  assert.equal(out.schema_version, '1')
})

test('a scoring failure still ships the raw document', () => {
  const doc = {
    schema_version: '1',
    exported_at: '2026-12-23T10:00:00.000000+00:00',
    game: null,
  } as unknown as ResultsDocument
  const out = withScoreboard(doc)
  assert.equal(out.scoreboard, null)
  assert.match(out.scoreboard_error ?? '', /Cannot read properties of null/)
  assert.equal(out.exported_at, doc.exported_at)
})
