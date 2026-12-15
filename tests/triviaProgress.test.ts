// P-1569 / P-1571 / P-1574 client-side rules. The browser suites prove the
// rendered host list and review screen against a mocked backend; these are the
// parsing and ordering rules those screens depend on.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toTriviaReview } from '../src/lib/triviaReview'
import {
  nextTriviaProgress,
  sortPlayersByTrivia,
  toTriviaProgress,
  triviaHostRow,
  triviaPlaceLabel,
  triviaProgressSummary,
  type TriviaProgressRow,
} from '../src/lib/triviaProgress'

const row = (over: Partial<TriviaProgressRow> = {}): TriviaProgressRow => ({
  personId: 'p1',
  name: 'Ada',
  teamId: null,
  smallTeam: false,
  submitted: false,
  score: null,
  total: 8,
  rank: null,
  place: null,
  ...over,
})

test('progress parsing keeps well-formed rows and drops junk', () => {
  const rows = toTriviaProgress([
    {
      personId: 'p1',
      name: 'Ada',
      teamId: 't1',
      smallTeam: true,
      submitted: true,
      score: 6,
      total: 8,
      rank: 2,
      place: 2,
    },
    { personId: 'p2', name: 'Ben' },
    { personId: 'p3' },
    { name: 'No id' },
    null,
    'nope',
    { personId: 'p4', name: 'Dov', score: 'six', submitted: 'yes', total: null },
  ])
  assert.equal(rows.length, 3)
  assert.deepEqual(rows[0], {
    personId: 'p1',
    name: 'Ada',
    teamId: 't1',
    smallTeam: true,
    submitted: true,
    score: 6,
    total: 8,
    rank: 2,
    place: 2,
  })
  // Missing optional fields degrade to "not played" rather than throwing.
  assert.deepEqual(rows[1], {
    personId: 'p2',
    name: 'Ben',
    teamId: null,
    smallTeam: false,
    submitted: false,
    score: null,
    total: 0,
    rank: null,
    place: null,
  })
  // Wrong-typed numbers are not accepted as scores.
  assert.equal(rows[2].score, null)
  assert.equal(rows[2].submitted, false)
  assert.equal(rows[2].total, 0)
  assert.deepEqual(toTriviaProgress('nope'), [])
  assert.deepEqual(toTriviaProgress(null), [])
})

test('review parsing resolves picks, correct answers and the verdict', () => {
  const review = toTriviaReview({
    cycle: 1,
    score: 1,
    total: 2,
    questions: [
      { id: 'q1', ordinal: 1, prompt: 'P1', picked: 'Red', correct: 'Red', isCorrect: true },
      { id: 'q2', ordinal: 2, prompt: 'P2', picked: 3, correct: 7, isCorrect: false },
      { id: 'q3', ordinal: 3, prompt: 'P3', picked: null, correct: 'Green', isCorrect: false },
    ],
  })
  assert.ok(review)
  assert.equal(review.score, 1)
  assert.equal(review.total, 2)
  assert.equal(review.questions.length, 3)
  assert.equal(review.questions[0].isCorrect, true)
  // Numeric options are compared as text, exactly like the server.
  assert.equal(review.questions[1].picked, '3')
  assert.equal(review.questions[1].correct, '7')
  // A question the player never answered has no pick.
  assert.equal(review.questions[2].picked, null)

  // A payload without the aggregate fields or question shape is rejected as a
  // whole instead of rendering a half-filled review.
  assert.equal(toTriviaReview({ score: 1, questions: [] }), null)
  assert.equal(toTriviaReview({ cycle: 1, score: 1, total: 2, questions: 'x' }), null)
  assert.equal(
    toTriviaReview({ cycle: 1, score: 1, total: 2, questions: [{ id: 'q1', ordinal: 1 }] }),
    null
  )
  assert.equal(toTriviaReview(null), null)
})

test('place labels are ordinals and blank when unplayed', () => {
  assert.equal(triviaPlaceLabel(1), '1st')
  assert.equal(triviaPlaceLabel(2), '2nd')
  assert.equal(triviaPlaceLabel(3), '3rd')
  assert.equal(triviaPlaceLabel(4), '4th')
  assert.equal(triviaPlaceLabel(11), '11th')
  assert.equal(triviaPlaceLabel(12), '12th')
  assert.equal(triviaPlaceLabel(13), '13th')
  assert.equal(triviaPlaceLabel(21), '21st')
  assert.equal(triviaPlaceLabel(22), '22nd')
  assert.equal(triviaPlaceLabel(null), '')
  assert.equal(triviaPlaceLabel(0), '')
  assert.equal(triviaPlaceLabel(1.5), '')
})

test('host rows show rank and score only for a completed player', () => {
  assert.deepEqual(triviaHostRow(undefined), { rankLabel: '', scoreLabel: '', done: false })
  assert.deepEqual(triviaHostRow(row()), { rankLabel: '', scoreLabel: '', done: false })
  // Before the host closes the round only `place` exists.
  assert.deepEqual(triviaHostRow(row({ submitted: true, score: 6, place: 2 })), {
    rankLabel: '2nd',
    scoreLabel: '6/8',
    done: true,
  })
  // After close the persisted rank wins.
  assert.deepEqual(triviaHostRow(row({ submitted: true, score: 6, place: 2, rank: 3 })), {
    rankLabel: '3rd',
    scoreLabel: '6/8',
    done: true,
  })
  assert.deepEqual(triviaHostRow(row({ submitted: true, score: 0, place: 5 })), {
    rankLabel: '5th',
    scoreLabel: '0/8',
    done: true,
  })
})

test('progress summary counts completed players', () => {
  assert.deepEqual(triviaProgressSummary([]), { done: 0, total: 0 })
  assert.deepEqual(
    triviaProgressSummary([
      row({ personId: 'p1', submitted: true, score: 8, place: 1 }),
      row({ personId: 'p2' }),
      row({ personId: 'p3', submitted: true, score: 4, place: 2 }),
    ]),
    { done: 2, total: 3 }
  )
})

test('a failed progress poll keeps the last known rows', () => {
  const rows = [row({ personId: 'p1', submitted: true, score: 8, place: 1 })]
  // Nothing has ever loaded: no rows, so the host shows no count and no badges.
  assert.equal(nextTriviaProgress(null, null), null)
  // A later failure keeps what the host already saw instead of blanking it.
  assert.deepEqual(nextTriviaProgress(rows, null), rows)
  // A successful read replaces it, including with an empty roster.
  assert.deepEqual(nextTriviaProgress(rows, []), [])
})

test('players sort by trivia place with unplayed last, then by name', () => {
  const progress = new Map<string, TriviaProgressRow>([
    ['a', row({ personId: 'a', name: 'Ada', submitted: true, score: 4, place: 3 })],
    ['b', row({ personId: 'b', name: 'Ben', submitted: true, score: 8, place: 1 })],
    ['d', row({ personId: 'd', name: 'Dov', submitted: true, score: 6, place: 2 })],
  ])
  const players = [
    { id: 'z', name: 'Zoe' },
    { id: 'a', name: 'Ada' },
    { id: 'c', name: 'Cleo' },
    { id: 'b', name: 'Ben' },
    { id: 'd', name: 'Dov' },
  ]
  assert.deepEqual(
    sortPlayersByTrivia(players, progress).map((p) => p.name),
    ['Ben', 'Dov', 'Ada', 'Cleo', 'Zoe']
  )
  // Equal places (defensive) fall back to name order, never to input order.
  const tied = new Map<string, TriviaProgressRow>([
    ['c', row({ personId: 'c', name: 'Cleo', submitted: true, score: 4, place: 1 })],
    ['d', row({ personId: 'd', name: 'Dov', submitted: true, score: 4, place: 1 })],
  ])
  assert.deepEqual(
    sortPlayersByTrivia(players, tied).map((p) => p.name),
    ['Cleo', 'Dov', 'Ada', 'Ben', 'Zoe']
  )
})
