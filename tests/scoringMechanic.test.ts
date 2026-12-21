// Unit tests for the P-1527 scoring mechanic: the linear submission decay
// boundaries, the quadratic return-to-start penalty curve, the first-mover
// award, and the scoreboard wiring (penalty subtracted live, decayer stops at
// the approved return). Run via scripts/run-tests.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import gameConfig from '../config/game.json'
import { decayedPoints, teamLatePenalty, limitsFromRow, DEFAULT_LIMITS } from '../src/lib/game'
import { computeScoreboard, firstMoverPoints } from '../src/lib/scoring'
import { completedTaskPoints, taskBadgeState } from '../src/lib/taskBadge'
import { teamStandingFor, teamStandingsFor } from '../src/lib/teamStanding'
import type { BonusRow, BonusAwardRow, TaskRow, TeamRow, SubmissionRow } from '../src/lib/scoring'

const LIMITS = { soft: 60, hard: 90, maxPenalty: 50 }
const START = Date.UTC(2026, 11, 23, 18, 0, 0)
const MIN = 60_000

function task(id: string, points: number, extra: Partial<TaskRow> = {}): TaskRow {
  return {
    id,
    title: `Task ${id}`,
    description: '',
    category: 'challenges',
    difficulty: 'easy',
    points,
    lat: null,
    lng: null,
    is_return: false,
    first_team: false,
    created_at: new Date(START).toISOString(),
    ...extra,
  }
}

function team(id: string): TeamRow {
  return {
    id,
    join_code: id.toUpperCase(),
    color: '#123456',
    name: null,
    captain_person_id: null,
    created_at: new Date(START).toISOString(),
  }
}

function submission(
  id: string,
  taskId: string,
  teamId: string,
  minutes: number,
  status = 'approved'
): SubmissionRow {
  return {
    id,
    task_id: taskId,
    team_id: teamId,
    person_id: 'p1',
    person_name: 'Player',
    lat: null,
    lng: null,
    status,
    revision: 0,
    created_at: new Date(START + minutes * MIN).toISOString(),
  }
}

// --- Linear submission decay (soft → full, hard → 0) -----------------------

test('decay: full points at the soft boundary', () => {
  assert.equal(decayedPoints(50, 60, LIMITS), 50)
  assert.equal(decayedPoints(50, 0, LIMITS), 50)
})

test('decay: midpoint is half the full points', () => {
  assert.equal(decayedPoints(50, 75, LIMITS), 25)
  assert.equal(decayedPoints(10, 75, LIMITS), 5)
})

test('decay: zero at the hard boundary and after it', () => {
  assert.equal(decayedPoints(50, 90, LIMITS), 0)
  assert.equal(decayedPoints(50, 120, LIMITS), 0)
})

test('decay: follows the configured window, not the legacy 60/90 pair', () => {
  const short = { soft: 10, hard: 20, maxPenalty: 10 }
  assert.equal(decayedPoints(40, 10, short), 40)
  assert.equal(decayedPoints(40, 15, short), 20)
  assert.equal(decayedPoints(40, 20, short), 0)
  assert.equal(decayedPoints(40, 75, DEFAULT_LIMITS), 20)
})

test('test mode keeps full points after soft and hard and never penalizes late returns', () => {
  const limits = { ...LIMITS, testMode: true }
  for (const minutes of [75, 90, 120]) {
    assert.equal(decayedPoints(50, minutes, limits), 50)
    assert.equal(teamLatePenalty(minutes, limits), 0)
  }
})

test('task completion uses points from the earliest eligible approval, not the live clock', () => {
  const tasks = [task('photo', 10)]
  const subs = [
    submission('hard', 'photo', 'a', 90),
    submission('second', 'photo', 'a', 80),
    submission('first', 'photo', 'a', 75),
    submission('rejected', 'photo', 'a', 55, 'rejected'),
  ]
  const completed = completedTaskPoints(tasks, subs, START, LIMITS, START + 95 * MIN)
  assert.deepEqual([...completed], [['photo', 5]])
  assert.equal(taskBadgeState(completed.get('photo'), true, START, 95, LIMITS), 'approved')
})

test('zero-point approvals do not complete tasks or override Closed', () => {
  const tasks = [task('hard', 10), task('after-end', 10), task('rounds-to-zero', 10)]
  const subs = [
    submission('s1', 'hard', 'a', 90),
    submission('s2', 'after-end', 'a', 75),
    submission('s3', 'rounds-to-zero', 'a', 89),
  ]
  const afterHard = completedTaskPoints(tasks, subs, START, LIMITS, null)
  assert.deepEqual([...afterHard], [['after-end', 5]])
  const afterEarlyEnd = completedTaskPoints(tasks, subs, START, LIMITS, START + 70 * MIN)
  assert.equal(afterEarlyEnd.size, 0)
  assert.equal(taskBadgeState(afterEarlyEnd.get('after-end'), true, START, 70, LIMITS), 'closed')
  assert.equal(taskBadgeState(0, true, START, 90, LIMITS), 'closed')
  assert.equal(taskBadgeState(0, false, START, 89, LIMITS), 'decaying')
})

test('task completion in test mode ignores the timer but honors the end of the game', () => {
  const tasks = [task('photo', 10)]
  const subs = [submission('late', 'photo', 'a', 100)]
  const limits = { ...LIMITS, testMode: true }
  assert.equal(completedTaskPoints(tasks, subs, START, limits, null).get('photo'), 10)
  assert.equal(completedTaskPoints(tasks, subs, START, limits, START + 95 * MIN).size, 0)
})

test('test mode standings count late tasks, first-mover and a voted award, but nothing after end', () => {
  const standing = teamStandingFor(
    {
      teams: [team('a')],
      tasks: [task('t1', 50, { first_team: true }), task('ret', 10, { is_return: true })],
      subs: [submission('s1', 't1', 'a', 120), submission('s2', 'ret', 'a', 140)],
      bonuses: [
        {
          id: 'vote',
          name: 'Best entry',
          description: '',
          points: 5,
          rule_type: 'vote',
          config: {},
          active: true,
          automatic_vote: false,
          ballot_selected: false,
          creation_order: 1,
          vote_round: 1,
        },
      ],
      awards: [
        {
          id: 'award',
          bonus_id: 'vote',
          team_id: 'a',
          submission_id: 's1',
          awarded_at: new Date(START + 130 * MIN).toISOString(),
          is_vote: true,
          superseded_at: null,
        },
      ],
      gameStart: START,
      endedAt: START + 130 * MIN,
      limits: limitsFromRow({ soft_limit_minutes: 60, hard_limit_minutes: 90, test_mode: true }),
    },
    'a',
    START + 150 * MIN
  )
  assert.equal(standing?.total, 65)
  assert.equal(standing?.latePenalty, 0)
})

// --- Quadratic return-to-start penalty -------------------------------------

test('penalty: zero at and before the soft deadline', () => {
  assert.equal(teamLatePenalty(0, LIMITS), 0)
  assert.equal(teamLatePenalty(59, LIMITS), 0)
  assert.equal(teamLatePenalty(60, LIMITS), 0)
})

test('penalty: first minute late is still ~0 (quadratic, not linear)', () => {
  assert.equal(teamLatePenalty(61, LIMITS), 0)
  assert.equal(teamLatePenalty(62, LIMITS), 0)
})

test('penalty: midpoint is a quarter of the cap', () => {
  // 75 min is half the 60→90 window: 50 × 0.5² = 12.5 → 13.
  assert.equal(teamLatePenalty(75, LIMITS), 13)
})

test('penalty: caps at maxPenalty at hard and stays flat after it', () => {
  assert.equal(teamLatePenalty(89, LIMITS), 47)
  assert.equal(teamLatePenalty(90, LIMITS), 50)
  assert.equal(teamLatePenalty(180, LIMITS), 50)
})

test('penalty: maxPenalty 0 disables the penalty entirely', () => {
  const none = { soft: 60, hard: 90, maxPenalty: 0 }
  assert.equal(teamLatePenalty(75, none), 0)
  assert.equal(teamLatePenalty(120, none), 0)
})

test('penalty: scales with a configured window and cap', () => {
  const custom = { soft: 20, hard: 40, maxPenalty: 80 }
  assert.equal(teamLatePenalty(20, custom), 0)
  assert.equal(teamLatePenalty(30, custom), 20) // 80 × 0.5²
  assert.equal(teamLatePenalty(40, custom), 80)
})

// --- First-mover award ------------------------------------------------------

test('first-mover award is 20% of the task points, rounded', () => {
  assert.equal(firstMoverPoints(10), 2)
  assert.equal(firstMoverPoints(25), 5)
  assert.equal(firstMoverPoints(50), 10)
  assert.equal(firstMoverPoints(7), 1)
  assert.equal(firstMoverPoints(0), 0)
})

// --- Settings from a game_state row (Frostbyte parity) ----------------------

test('limitsFromRow: a 0 maxPenalty stays 0 (it disables the penalty)', () => {
  const limits = limitsFromRow({ soft_limit_minutes: 60, hard_limit_minutes: 90, max_penalty: 0 })
  assert.deepEqual(limits, { soft: 60, hard: 90, maxPenalty: 0 })
  assert.equal(teamLatePenalty(120, limits), 0)
})

test('limitsFromRow: 50 and a missing/null penalty both read as the default', () => {
  assert.equal(
    limitsFromRow({ soft_limit_minutes: 60, hard_limit_minutes: 90, max_penalty: 50 }).maxPenalty,
    50
  )
  assert.equal(limitsFromRow({ soft_limit_minutes: 60, hard_limit_minutes: 90 }).maxPenalty, 50)
  assert.equal(
    limitsFromRow({ soft_limit_minutes: 60, hard_limit_minutes: 90, max_penalty: null }).maxPenalty,
    50
  )
})

test('limitsFromRow: invalid values fall back to the whole default set', () => {
  assert.deepEqual(
    limitsFromRow({ soft_limit_minutes: 90, hard_limit_minutes: 60, max_penalty: 50 }),
    DEFAULT_LIMITS
  )
  assert.deepEqual(
    limitsFromRow({ soft_limit_minutes: 60, hard_limit_minutes: 90, max_penalty: 1001 }),
    DEFAULT_LIMITS
  )
})

test('frostbyte reads max_penalty and scores with the shared limits helper', () => {
  // Static guard: the narrator's game_state select must include the column,
  // and its standings must come from the shared mapping (a 0 must survive).
  const src = readFileSync(
    join(import.meta.env.TEST_REPO_ROOT, 'supabase/functions/frostbyte/index.ts'),
    'utf8'
  )
  assert.match(src, /\.select\(\s*'[^']*max_penalty[^']*'\s*\)/)
  assert.match(src, /\.select\(\s*'[^']*frostbyte_interval_minutes[^']*'\s*\)/)
  assert.match(src, /limits: limitsFromRow\(gs\)/)
})

test('frostbyte parity: a row with maxPenalty 0 scores like explicit limits', () => {
  const rowLimits = limitsFromRow({
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    max_penalty: 0,
  })
  const explicit = { soft: 60, hard: 90, maxPenalty: 0 }
  const tasks = [task('t1', 50), task('ret', 10, { is_return: true })]
  const subs = [submission('s1', 't1', 'a', 70)]
  const at = START + 120 * MIN
  const viaRow = computeScoreboard({
    teams: [team('a'), team('b')],
    tasks,
    submissions: subs,
    bonuses: [],
    bonusAwards: [],
    gameStart: START,
    endedAt: null,
    limits: rowLimits,
    now: at,
  })
  const viaExplicit = computeScoreboard({
    teams: [team('a'), team('b')],
    tasks,
    submissions: subs,
    bonuses: [],
    bonusAwards: [],
    gameStart: START,
    endedAt: null,
    limits: explicit,
    now: at,
  })
  assert.deepEqual(viaRow.scores, viaExplicit.scores)
  assert.equal(viaRow.scores.find((s) => s.teamId === 'a')!.latePenalty, 0)
})

// --- Scoreboard wiring ------------------------------------------------------

const scoresFor = (
  tasks: TaskRow[],
  submissions: SubmissionRow[],
  opts: { now: number; endedAt?: number | null; limits?: typeof LIMITS }
) =>
  computeScoreboard({
    teams: [team('a'), team('b')],
    tasks,
    submissions,
    bonuses: [],
    bonusAwards: [],
    gameStart: START,
    endedAt: opts.endedAt ?? null,
    limits: opts.limits ?? LIMITS,
    now: opts.now,
  }).scores

test('scoreboard: decayed submission value is what lands in the score', () => {
  const scores = scoresFor([task('t1', 50)], [submission('s1', 't1', 'a', 75)], {
    now: START + 76 * MIN,
  })
  const a = scores.find((s) => s.teamId === 'a')!
  assert.equal(a.taskLines[0].points, 25)
  assert.equal(a.base, 25)
})

test('scoreboard: duplicate approved submissions count once, earliest wins', () => {
  // P-1580: extra proof never earns extra task points. The earliest approved
  // row is the only one that scores (65 min → 50 × 25/30 = 42).
  const tasks = [task('t1', 50)]
  const submissions = [submission('s2', 't1', 'a', 75), submission('s1', 't1', 'a', 65)]
  const scores = scoresFor(tasks, submissions, { now: START + 76 * MIN })
  const a = scores.find((s) => s.teamId === 'a')!
  assert.equal(a.taskLines.length, 1)
  assert.equal(a.taskLines[0].points, 42)
  assert.equal(a.base, 42)
})

test('scoreboard: a replacement after rejection scores as the completion', () => {
  // The rejected row is not approved, so the replacement is the earliest
  // approved row and scores normally (75 min → 25).
  const tasks = [task('t1', 50)]
  const submissions = [submission('s1', 't1', 'a', 65, 'rejected'), submission('s2', 't1', 'a', 75)]
  const scores = scoresFor(tasks, submissions, { now: START + 76 * MIN })
  const a = scores.find((s) => s.teamId === 'a')!
  assert.equal(a.taskLines.length, 1)
  assert.equal(a.taskLines[0].points, 25)
  assert.equal(a.base, 25)
})

test('scoreboard: a team that has not returned accrues the penalty live', () => {
  const tasks = [task('t1', 50), task('ret', 10, { is_return: true })]
  const submissions = [submission('s1', 't1', 'a', 50)]
  for (const [minutes, penalty] of [
    [62, 0],
    [77, 16],
  ]) {
    const now = START + minutes * MIN
    const [a] = scoresFor(tasks, submissions, { now })
    assert.equal(a.base, 50)
    assert.equal(a.latePenalty, penalty)
    assert.equal(a.total, 50 - penalty)
    const mini = teamStandingsFor(
      {
        teams: [team('a'), team('b')],
        tasks,
        subs: submissions,
        bonuses: [],
        awards: [],
        gameStart: START,
        endedAt: null,
        limits: LIMITS,
      },
      'a',
      now
    )
    assert.equal(mini.topThree[0].total, a.total)
    assert.equal(mini.topThree[0].latePenalty, penalty)
  }
})

test('scoreboard: an approved seeded return stops only that team’s penalty clock', () => {
  const seededReturn = gameConfig.tasks.find((task) => task.is_return === true)!
  const tasks = [task('t1', 50), task('ret', seededReturn.points, seededReturn)]
  const submissions = [
    submission('s1', 't1', 'a', 70),
    submission('s2', 'ret', 'a', 72), // returned at minute 72
    submission('s3', 't1', 'b', 65),
  ]
  for (const minutes of [75, 90]) {
    const scores = scoresFor(tasks, submissions, { now: START + minutes * MIN })
    const a = scores.find((score) => score.teamId === 'a')!
    const b = scores.find((score) => score.teamId === 'b')!
    assert.equal(a.latePenalty, 8)
    assert.equal(
      a.total,
      decayedPoints(50, 70, LIMITS) + decayedPoints(seededReturn.points, 72, LIMITS) - 8
    )
    assert.equal(b.latePenalty, minutes === 75 ? 13 : 50)
  }
})

test('scoreboard: a flagged return does not stop the penalty (approved only)', () => {
  const tasks = [task('ret', 10, { is_return: true })]
  const submissions = [submission('s1', 'ret', 'a', 61, 'flagged')]
  const scores = scoresFor(tasks, submissions, { now: START + 120 * MIN })
  const a = scores.find((s) => s.teamId === 'a')!
  assert.equal(a.latePenalty, 50)
})

test('scoreboard: the penalty freezes at ended_at', () => {
  const tasks = [task('ret', 10, { is_return: true })]
  const submissions = [submission('after-end', 'ret', 'a', 76)]
  for (const minutes of [75, 90]) {
    const scores = scoresFor(tasks, submissions, {
      now: START + minutes * MIN,
      endedAt: START + 75 * MIN,
    })
    assert.deepEqual(
      scores.map((s) => [s.total, s.latePenalty]),
      [
        [-13, 13],
        [-13, 13],
      ]
    )
  }
})

test('scoreboard: first-mover goes to the first APPROVED submission only', () => {
  const tasks = [task('t1', 50, { first_team: true })]
  const submissions = [
    submission('s1', 't1', 'a', 61, 'flagged'),
    submission('s2', 't1', 'b', 65),
    submission('s3', 't1', 'a', 70),
  ]
  const scores = scoresFor(tasks, submissions, { now: START + 71 * MIN })
  const a = scores.find((s) => s.teamId === 'a')!
  const b = scores.find((s) => s.teamId === 'b')!
  assert.equal(a.bonusLines.filter((l) => l.source === 'first_mover').length, 0)
  assert.equal(b.bonusLines.filter((l) => l.source === 'first_mover').length, 1)
  assert.equal(b.bonusLines.find((l) => l.source === 'first_mover')!.points, 10)
})

test('scoreboard: the first-team bonus appears when the submission is approved', () => {
  const tasks = [task('t1', 50, { first_team: true })]
  const pending = submission('s1', 't1', 'a', 10, 'flagged')
  const options = { now: START + 11 * MIN }
  const scoreForA = (sub: SubmissionRow) =>
    scoresFor(tasks, [sub], options).find((s) => s.teamId === 'a')!
  const before = scoreForA(pending)
  const after = scoreForA({ ...pending, status: 'approved' })
  assert.equal(before.total, 0)
  assert.equal(before.bonusLines.length, 0)
  assert.equal(after.total, 60)
  assert.deepEqual(
    after.bonusLines.map((line) => [line.source, line.points]),
    [['first_mover', 10]]
  )
})

test('scoreboard: no return task means no penalty', () => {
  const tasks = [task('t1', 50)]
  const submissions = [submission('s1', 't1', 'a', 70)]
  for (const minutes of [75, 90]) {
    const scores = scoresFor(tasks, submissions, { now: START + minutes * MIN })
    assert.deepEqual(
      scores.map((s) => [s.total, s.latePenalty]),
      [
        [33, 0],
        [0, 0],
      ]
    )
  }
})

test('scoreboard: no first-mover award when the first submission is worth 0', () => {
  // Approved at minute 90 (hard stop): the decayed value is 0, so it cannot
  // win the first-mover award even though it is the first approved.
  const tasks = [task('t1', 50, { first_team: true })]
  const submissions = [submission('s1', 't1', 'a', 90)]
  const scores = scoresFor(tasks, submissions, { now: START + 91 * MIN })
  const a = scores.find((s) => s.teamId === 'a')!
  assert.equal(a.bonusLines.filter((l) => l.source === 'first_mover').length, 0)
  // At the hard stop the submission earns nothing at all (no task line).
  assert.equal(a.base, 0)
  assert.equal(a.taskLines.length, 0)
})

test('scoreboard: first-mover still awards a partially decayed submission', () => {
  const tasks = [task('t1', 50, { first_team: true })]
  const submissions = [submission('s1', 't1', 'a', 89)]
  const scores = scoresFor(tasks, submissions, { now: START + 90 * MIN })
  const a = scores.find((s) => s.teamId === 'a')!
  assert.equal(a.bonusLines.filter((l) => l.source === 'first_mover').length, 1)
  assert.ok(a.taskLines[0].points > 0)
})

test('scoreboard: no first-mover award when the toggle is off', () => {
  const scores = scoresFor([task('t1', 50)], [submission('s1', 't1', 'a', 61)], {
    now: START + 62 * MIN,
  })
  const a = scores.find((s) => s.teamId === 'a')!
  assert.equal(a.bonusLines.filter((l) => l.source === 'first_mover').length, 0)
})

// --- First-team retirement (P-1528): the toggle is the only mechanism -------

const scoresWith = (tasks: TaskRow[], submissions: SubmissionRow[], bonuses: BonusRow[]) =>
  computeScoreboard({
    teams: [team('a'), team('b')],
    tasks,
    submissions,
    bonuses,
    bonusAwards: [],
    gameStart: START,
    endedAt: null,
    limits: LIMITS,
    now: START + 71 * MIN,
  }).scores

test('retirement: the flag award pays exactly once', () => {
  const tasks = [task('t1', 50, { first_team: true })]
  const submissions = [submission('s1', 't1', 'a', 61)]
  const scores = scoresWith(tasks, submissions, [])
  const a = scores.find((s) => s.teamId === 'a')!
  assert.equal(a.bonusLines.length, 1)
  assert.equal(a.bonusLines[0].source, 'first_mover')
  assert.equal(a.bonusLines[0].points, 10)
  assert.equal(a.bonusTotal, 10)
})

test('retirement: a legacy-shaped first_team row pays nothing', () => {
  // Such rows can no longer be inserted (DB CHECK), but scoring must never
  // pay one if it is handed one: the toggle award is the only first pay.
  const legacy: BonusRow = {
    id: 'bonus-ft',
    name: 'First team',
    description: '',
    points: 25,
    rule_type: 'first_team',
    active: true,
    automatic_vote: false,
    ballot_selected: false,
    creation_order: 1,
    vote_round: 0,
    config: {},
  }
  const tasks = [task('t1', 50, { first_team: true })]
  const submissions = [submission('s1', 't1', 'a', 61)]
  const scores = scoresWith(tasks, submissions, [legacy])
  const a = scores.find((s) => s.teamId === 'a')!
  assert.equal(a.bonusLines.length, 1)
  assert.equal(a.bonusLines[0].source, 'first_mover')
  assert.equal(a.bonusTotal, 10)
})

// --- P-1529: vote tasks keep normal task points -----------------------------

const voteBonus = (points = 10): BonusRow => ({
  id: 'vote',
  name: 'Best entry',
  description: '',
  points,
  rule_type: 'vote',
  active: true,
  automatic_vote: false,
  ballot_selected: false,
  creation_order: 1,
  vote_round: 1,
  config: {},
})

const voteAward = (over: Partial<BonusAwardRow> = {}): BonusAwardRow => ({
  id: 'award',
  bonus_id: 'vote',
  team_id: 'a',
  submission_id: 's1',
  awarded_at: new Date(START + 80 * MIN).toISOString(),
  is_vote: true,
  superseded_at: null,
  ...over,
})

const voteScores = (
  submissions: SubmissionRow[],
  bonusAwards: BonusAwardRow[],
  bonus = voteBonus()
) =>
  computeScoreboard({
    teams: [team('a'), team('b')],
    tasks: [task('t1', 50)],
    submissions,
    bonuses: [bonus],
    bonusAwards,
    gameStart: START,
    endedAt: null,
    limits: LIMITS,
    now: START + 81 * MIN,
  }).scores

test('vote task: a votable task pays its normal points once per team', () => {
  // Two teams entered the vote task, and team a's second member submitted the
  // same task again: the task line stays one per team, at full (soft-window)
  // points — being votable changes nothing about the base score.
  const scores = voteScores(
    [
      submission('s1', 't1', 'a', 30),
      submission('s2', 't1', 'a', 40),
      submission('s3', 't1', 'b', 45),
    ],
    []
  )
  const a = scores.find((s) => s.teamId === 'a')!
  const b = scores.find((s) => s.teamId === 'b')!
  assert.equal(a.taskLines.length, 1)
  assert.equal(a.base, 50)
  assert.equal(b.taskLines.length, 1)
  assert.equal(b.base, 50)
})

test('vote award: the winning entry is paid the bonus once, never its task points again', () => {
  const scores = voteScores(
    [submission('s1', 't1', 'a', 30), submission('s3', 't1', 'b', 45)],
    [voteAward()]
  )
  const a = scores.find((s) => s.teamId === 'a')!
  const b = scores.find((s) => s.teamId === 'b')!
  // Same task points as every other team, plus exactly one vote bonus line.
  assert.equal(a.base, 50)
  assert.equal(a.bonusLines.length, 1)
  assert.equal(a.bonusLines[0].points, 10)
  assert.equal(a.bonusTotal, 10)
  assert.equal(a.total, 60)
  // Losing a vote costs nothing: team b keeps its normal task points.
  assert.equal(b.base, 50)
  assert.equal(b.bonusTotal, 0)
  assert.equal(b.total, 50)
})

test('vote award: deactivation keeps the award line but removes its points', () => {
  const bonus = voteBonus()
  const submissions = [submission('s1', 't1', 'a', 30)]
  const awards = [voteAward()]
  const active = voteScores(submissions, awards, bonus).find((s) => s.teamId === 'a')!
  const inactive = voteScores(submissions, awards, { ...bonus, active: false }).find(
    (s) => s.teamId === 'a'
  )!
  assert.equal(active.bonusLines[0]?.points, bonus.points)
  assert.deepEqual(inactive.bonusLines, [
    { name: bonus.name, source: 'award', points: 0, detail: 'bonus deactivated', voided: true },
  ])
  assert.equal(inactive.total, active.total - bonus.points)
})

test('vote award: only the current round counts (superseded rows pay nothing)', () => {
  const scores = voteScores(
    [submission('s1', 't1', 'a', 30), submission('s3', 't1', 'b', 45)],
    [
      // A reopen/close cycle supersedes the first winner's row and awards again.
      voteAward({
        id: 'award-1',
        awarded_at: new Date(START + 70 * MIN).toISOString(),
        superseded_at: new Date(START + 80 * MIN).toISOString(),
      }),
      voteAward({
        id: 'award-2',
        team_id: 'b',
        submission_id: 's3',
        awarded_at: new Date(START + 80 * MIN).toISOString(),
      }),
    ]
  )
  const a = scores.find((s) => s.teamId === 'a')!
  const b = scores.find((s) => s.teamId === 'b')!
  assert.equal(a.bonusTotal, 0)
  assert.equal(b.bonusTotal, 10)
})
