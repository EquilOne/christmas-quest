// Unit tests for src/lib/ballot.ts (P-1529 quiz ballot, owner spec 2026-12-13):
// which tasks are on the ballot, who the candidates are, what is still
// unpicked, which set the screen shows when the host closes one mid-fill, and
// the final request body. The server (public.submit_ballot) re-checks every
// rule; tests/vote-ballot.sql pins the same matrix in SQL and
// tests/browser/ballot.browser.mjs covers the live player flow.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ballotBonusForTask,
  ballotBonusTaskId,
  ballotCandidates,
  ballotClosedSet,
  ballotProgress,
  ballotRequestPicks,
  ballotState,
  ballotStep,
  buildBallotSets,
  inBallotWindow,
  isSetPicked,
  type BallotBonusLike,
  type BallotSubmissionLike,
  type BallotTaskLike,
  type BallotWindow,
} from '../src/lib/ballot'

const RED = '11111111-4321-4321-4321-432143214321'
const SNOW = '22222222-4321-4321-4321-432143214321'
const GOLD = '33333333-4321-4321-4321-432143214321'
const TASK_A = 'aaaaaaaa-0000-4000-8000-000000000001'
const TASK_B = 'bbbbbbbb-0000-4000-8000-000000000002'
const TASK_OFF = 'cccccccc-0000-4000-8000-000000000003'

const bonus = (over: Partial<BallotBonusLike> = {}): BallotBonusLike => ({
  id: 'bonus-a',
  rule_type: 'vote',
  active: true,
  config: { task_id: TASK_A },
  ...over,
})

const task = (over: Partial<BallotTaskLike> = {}): BallotTaskLike => ({
  id: TASK_A,
  title: 'Best decoration',
  votable: true,
  ...over,
})

const sub = (id: string, teamId: string, over: Partial<BallotSubmissionLike> = {}) => ({
  id,
  task_id: TASK_A,
  team_id: teamId,
  status: 'approved',
  ...over,
})

test('ballotBonusTaskId / ballotBonusForTask: the non-judged vote on the task', () => {
  assert.equal(ballotBonusTaskId(bonus()), TASK_A)
  assert.equal(ballotBonusTaskId(bonus({ config: { task_id: 7 } })), null)
  assert.equal(ballotBonusForTask([bonus()], TASK_A)?.id, 'bonus-a')
  // Judged is the host's pick, never a ballot; inactive is closed.
  assert.equal(
    ballotBonusForTask([bonus({ config: { task_id: TASK_A, judged: true } })], TASK_A),
    null
  )
  assert.equal(
    ballotBonusForTask([bonus({ config: { task_id: TASK_A, judged: 'true' } })], TASK_A),
    null
  )
  assert.equal(ballotBonusForTask([bonus({ active: false })], TASK_A), null)
  assert.equal(ballotBonusForTask([bonus({ rule_type: 'manual' })], TASK_A), null)
  assert.equal(ballotBonusForTask([bonus({ config: { task_id: TASK_B } })], TASK_A), null)
})

test('ballotCandidates: approved entries from another team only', () => {
  const rows = [
    sub('mine', RED),
    sub('rival', SNOW),
    sub('pending', SNOW, { status: 'pending' }),
    sub('flagged', SNOW, { status: 'flagged' }),
    sub('elsewhere', SNOW, { task_id: TASK_B }),
  ]
  assert.deepEqual(
    ballotCandidates(rows, TASK_A, RED).map((s) => s.id),
    ['rival']
  )
  // A pool player has no team, so nothing is eligible (the server refuses too).
  assert.deepEqual(ballotCandidates(rows, TASK_A, null), [])
})

test('buildBallotSets: one set per votable task with something to pick', () => {
  const tasks = [
    task(),
    task({ id: TASK_B, title: 'Best snowman' }),
    task({ id: TASK_OFF, title: 'Not votable', votable: false }),
  ]
  const bonuses = [bonus(), bonus({ id: 'bonus-b', config: { task_id: TASK_B } })]
  const submissions = [sub('a1', RED), sub('a2', SNOW), sub('b1', SNOW, { task_id: TASK_B })]
  const sets = buildBallotSets({ tasks, bonuses, submissions, viewerTeamId: RED })
  assert.deepEqual(
    sets.map((s) => [s.taskId, s.bonusId, s.candidates.map((c) => c.id)]),
    [
      [TASK_A, 'bonus-a', ['a2']],
      [TASK_B, 'bonus-b', ['b1']],
    ]
  )
  // Task order is the ballot order (stable across renders).
  assert.deepEqual(
    buildBallotSets({ tasks: [...tasks].reverse(), bonuses, submissions, viewerTeamId: RED }).map(
      (s) => s.taskId
    ),
    [TASK_B, TASK_A]
  )
})

test('buildBallotSets: no sets without a team, a bonus, or a rival entry', () => {
  const tasks = [task(), task({ id: TASK_B, title: 'Best snowman' })]
  const submissions = [sub('a1', RED), sub('a2', SNOW), sub('b1', SNOW, { task_id: TASK_B })]
  assert.deepEqual(buildBallotSets({ tasks, bonuses: [], submissions, viewerTeamId: RED }), [])
  assert.deepEqual(
    buildBallotSets({ tasks, bonuses: [bonus()], submissions, viewerTeamId: null }),
    []
  )
  // Only the player's own team entered: nothing to pick, so no set (the
  // server's required-pick rule skips it the same way).
  assert.deepEqual(
    buildBallotSets({
      tasks: [task()],
      bonuses: [bonus()],
      submissions: [sub('a1', RED), sub('a9', RED)],
      viewerTeamId: RED,
    }),
    []
  )
})

const setsFor = () =>
  buildBallotSets({
    tasks: [task(), task({ id: TASK_B, title: 'Best snowman' })],
    bonuses: [bonus(), bonus({ id: 'bonus-b', config: { task_id: TASK_B } })],
    submissions: [sub('a2', SNOW), sub('b1', SNOW, { task_id: TASK_B })],
    viewerTeamId: RED,
  })

test('ballotProgress: picks are per task, nothing else counts', () => {
  const sets = setsFor()
  assert.deepEqual(ballotProgress(sets, {}), {
    picked: 0,
    total: 2,
    complete: false,
    missing: ['Best decoration', 'Best snowman'],
  })
  const one = ballotProgress(sets, { [TASK_A]: 'a2' })
  assert.equal(one.picked, 1)
  assert.deepEqual(one.missing, ['Best snowman'])
  assert.equal(one.complete, false)
  // A pick that is not one of the candidates does not count.
  const bogus = ballotProgress(sets, { [TASK_A]: 'mine', [TASK_B]: 'b1' })
  assert.equal(bogus.picked, 1)
  assert.equal(bogus.complete, false)
  const done = ballotProgress(sets, { [TASK_A]: 'a2', [TASK_B]: 'b1' })
  assert.deepEqual(done, { picked: 2, total: 2, complete: true, missing: [] })
  // An empty ballot (no sets) is not "complete" — nothing to submit.
  assert.equal(ballotProgress([], {}).complete, false)
})

test('isSetPicked: only a candidate of that set counts', () => {
  const [a] = setsFor()
  assert.equal(isSetPicked(a, { [TASK_A]: 'a2' }), true)
  assert.equal(isSetPicked(a, { [TASK_A]: 'nope' }), false)
  assert.equal(isSetPicked(a, { [TASK_B]: 'b1' }), false)
})

test('ballotRequestPicks: the exact submit body, and it refuses a gap', () => {
  const sets = setsFor()
  assert.deepEqual(ballotRequestPicks(sets, { [TASK_A]: 'a2', [TASK_B]: 'b1' }), [
    { bonusId: 'bonus-a', submissionId: 'a2' },
    { bonusId: 'bonus-b', submissionId: 'b1' },
  ])
  assert.throws(() => ballotRequestPicks(sets, { [TASK_A]: 'a2' }), /Best snowman/)
  assert.throws(
    () => ballotRequestPicks(sets, { [TASK_A]: 'a2', [TASK_B]: 'mine' }),
    /Best snowman/
  )
})

test('ballotState: the one branch the entry point renders', () => {
  const base = {
    votesOpenAt: 1 as number | null,
    viewerTeamId: RED as string | null,
    hasBallot: false,
    setCount: 2,
  }
  assert.deepEqual(ballotState(base), { kind: 'ready' })
  // The host has not opened votes (or closed them again).
  assert.deepEqual(ballotState({ ...base, votesOpenAt: null }), { kind: 'closed' })
  // Seated players only — a pool player never sees the ballot.
  assert.deepEqual(ballotState({ ...base, viewerTeamId: null }), { kind: 'unseated' })
  // Final: a submitted ballot is never editable.
  assert.deepEqual(ballotState({ ...base, hasBallot: true }), { kind: 'submitted' })
  assert.deepEqual(ballotState({ ...base, setCount: 0 }), { kind: 'empty' })
  // Ended game and open ballot are independent: votes stay open after the
  // game only because the host opened them.
  assert.deepEqual(ballotState({ ...base, votesOpenAt: 2 }), { kind: 'ready' })
  assert.deepEqual(ballotState({ ...base, viewerTeamId: GOLD }), { kind: 'ready' })
})

test('ballotStep: the anchor wins while it exists, then the next open set', () => {
  const sets = setsFor()
  // Nothing touched yet: the first set.
  assert.equal(ballotStep(sets, {}, null), 0)
  // The player is filling the second set and stays there.
  assert.equal(ballotStep(sets, {}, TASK_B), 1)
  // A picked set does not drag the view forward while the anchor holds.
  assert.equal(ballotStep(sets, { [TASK_A]: 'a2' }, TASK_A), 0)
  // Host closes the anchored set (a bonus off, an entry flagged): the ballot
  // falls to the first set still unpicked instead of past the end.
  assert.equal(ballotStep(sets, {}, 'closed-task'), 0)
  assert.equal(ballotStep(sets, { [TASK_A]: 'a2' }, 'closed-task'), 1)
  // Everything picked: the first set, never an index past the end.
  const full = { [TASK_A]: 'a2', [TASK_B]: 'b1' }
  assert.equal(ballotStep(sets, full, TASK_A), 0)
  assert.equal(ballotStep(sets, full, 'closed-task'), 0)
  // No sets at all (the 'empty' phase): index 0, and `current` stays null.
  assert.equal(ballotStep([], {}, TASK_A), 0)
  // A shrunk list can never point past its end, so `ready` always has a set.
  for (const anchor of [null, TASK_A, TASK_B, 'gone']) {
    const index = ballotStep(sets.slice(0, 1), {}, anchor)
    assert.ok(index < 1, `index ${index} out of range for a one-set ballot`)
  }
})

test('ballotClosedSet: only a set that vanished under the player', () => {
  const sets = setsFor()
  assert.equal(ballotClosedSet(sets, null, null), null)
  assert.equal(ballotClosedSet(sets, TASK_A, 'Best decoration'), null)
  assert.equal(ballotClosedSet(sets, 'gone', 'Best decoration'), 'Best decoration')
  // The 'empty' phase speaks for itself — no "that set closed" line.
  assert.equal(ballotClosedSet([], 'gone', 'Best decoration'), null)
})

const windowAt = (over: Partial<BallotWindow> = {}): BallotWindow => ({
  start: Date.parse('2026-12-23T12:00:00Z'),
  hardLimitMinutes: 90,
  endedAt: null,
  testMode: false,
  ...over,
})

test('inBallotWindow: the tally’s rule, entry by entry', () => {
  const w = windowAt()
  const start = w.start as number
  const at = (mins: number) => new Date(start + mins * 60_000).toISOString()
  assert.equal(inBallotWindow(at(1), w), true)
  assert.equal(inBallotWindow(at(89.9), w), true)
  // At the hard limit the tally pays nothing, so the pick is not required.
  assert.equal(inBallotWindow(at(90), w), false)
  assert.equal(inBallotWindow(at(120), w), false)
  // The game end is inclusive, exactly like award_vote_round.
  const ended = windowAt({ endedAt: start + 30 * 60_000 })
  assert.equal(inBallotWindow(at(30), ended), true)
  assert.equal(inBallotWindow(at(31), ended), false)
  // Test mode ignores the hard limit but still honours the end.
  const test = windowAt({ testMode: true, endedAt: start + 200 * 60_000 })
  assert.equal(inBallotWindow(at(150), test), true)
  // No clock, no readable timestamp: nothing can be counted.
  assert.equal(inBallotWindow(at(1), windowAt({ start: null })), false)
  assert.equal(inBallotWindow(null, w), false)
  assert.equal(inBallotWindow('not a timestamp', w), false)
})

test('buildBallotSets: an entry outside the window is never a required set', () => {
  const start = Date.parse('2026-12-23T12:00:00Z')
  const tasks = [task(), task({ id: TASK_B, title: 'Best snowman' })]
  const bonuses = [bonus(), bonus({ id: 'bonus-b', config: { task_id: TASK_B } })]
  const submissions = [
    sub('a2', SNOW, { created_at: new Date(start + 60_000).toISOString() }),
    sub('b1', SNOW, { task_id: TASK_B, created_at: new Date(start + 200 * 60_000).toISOString() }),
  ]
  const w = windowAt({ start })
  // Without the window both tasks are on the ballot (unit fixtures and older
  // bundles): the server still bounds its required-pick check.
  assert.deepEqual(
    buildBallotSets({ tasks, bonuses, submissions, viewerTeamId: RED }).map((s) => s.taskId),
    [TASK_A, TASK_B]
  )
  // With it, the late entry's task drops out — nobody is forced to pick an
  // entry the tally cannot count.
  assert.deepEqual(
    buildBallotSets({ tasks, bonuses, submissions, viewerTeamId: RED, window: w }).map(
      (s) => s.taskId
    ),
    [TASK_A]
  )
  assert.deepEqual(ballotCandidates(submissions, TASK_B, RED, w), [])
  assert.deepEqual(
    ballotCandidates(submissions, TASK_A, RED, w).map((s) => s.id),
    ['a2']
  )
})
