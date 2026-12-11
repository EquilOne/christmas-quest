// Unit tests for src/lib/voteGate.ts (P-1529): the feed's mirror of
// public.vote_is_open(bonus). Branch-for-branch against the SQL gate
// (supabase/migrations/20270110000002_vote_task_gate.sql): an open vote bonus,
// two or more approved entries on its task, and every team entered unless the
// game has ended. The server stays the authority — a drift here can only hide
// a votable stack — so tests/browser/feed-engagement.browser.mjs covers the
// live wiring (stack absent, then appearing on approval, then gone).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  allTeamsEntered,
  approvedEntriesOnTask,
  voteBonusTaskId,
  voteStackForTask,
  voteStackOpen,
  type VoteGateContext,
} from '../src/lib/voteGate'
import type { SubmissionLike, VoteBonusLike } from '../src/lib/engagement'

const RED = '11111111-4321-4321-4321-432143214321'
const SNOW = '22222222-4321-4321-4321-432143214321'
const GOLD = '33333333-4321-4321-4321-432143214321'
const TASK_A = 'aaaaaaaa-0000-4000-8000-000000000001'
const TASK_B = 'bbbbbbbb-0000-4000-8000-000000000002'

const bonus = (over: Partial<VoteBonusLike> = {}): VoteBonusLike => ({
  id: 'bonus-1',
  rule_type: 'vote',
  active: true,
  config: { task_id: TASK_A },
  ...over,
})

const sub = (id: string, teamId: string, over: Partial<SubmissionLike> = {}): SubmissionLike => ({
  id,
  task_id: TASK_A,
  team_id: teamId,
  status: 'approved',
  ...over,
})

const ctx = (over: Partial<VoteGateContext> = {}): VoteGateContext => ({
  votableTaskIds: new Set([TASK_A, TASK_B]),
  submissions: [],
  teams: [{ id: RED }, { id: SNOW }],
  endedAt: null,
  ...over,
})

test('voteBonusTaskId: reads config.task_id, never invents one', () => {
  assert.equal(voteBonusTaskId(bonus()), TASK_A)
  assert.equal(voteBonusTaskId(bonus({ config: { task_id: 7 } })), null)
  assert.equal(voteBonusTaskId(bonus({ config: null })), null)
  assert.equal(voteBonusTaskId(bonus({ config: {} })), null)
})

test('approvedEntriesOnTask: approved rows on the task only', () => {
  const rows = [
    sub('a', RED),
    sub('b', SNOW, { status: 'pending' }),
    sub('c', SNOW, { status: 'flagged' }),
    sub('d', SNOW),
    sub('e', SNOW, { task_id: TASK_B }),
  ]
  assert.deepEqual(
    approvedEntriesOnTask(rows, TASK_A).map((s) => s.id),
    ['a', 'd']
  )
})

test('voteStackOpen: no ballot without two approved entries (0 and 1)', () => {
  assert.equal(voteStackOpen(bonus(), ctx()), false)
  // One entry: every team entered is impossible, but the count alone must
  // still refuse — an ended game lifts the team gate, not the contest.
  const one = [sub('a', RED)]
  assert.equal(voteStackOpen(bonus(), ctx({ submissions: one })), false)
  assert.equal(
    voteStackOpen(bonus(), ctx({ submissions: one, endedAt: '2026-12-23T18:00:00Z' })),
    false
  )
  // Two approved entries on the same task, both teams entered: open.
  const two = [sub('a', RED), sub('b', SNOW)]
  assert.equal(voteStackOpen(bonus(), ctx({ submissions: two })), true)
  // A third entry changes nothing.
  assert.equal(voteStackOpen(bonus(), ctx({ submissions: [...two, sub('c', GOLD)] })), true)
})

test('voteStackOpen: pending/flagged entries do not count toward the two', () => {
  const rows = [
    sub('a', RED),
    sub('b', SNOW, { status: 'pending' }),
    sub('c', SNOW, { status: 'flagged' }),
  ]
  assert.equal(voteStackOpen(bonus(), ctx({ submissions: rows })), false)
})

test('voteStackOpen: a finished contest on a non-votable task still hides the stack', () => {
  const off = ctx({
    votableTaskIds: new Set(),
    submissions: [sub('a', RED), sub('b', SNOW)],
    endedAt: '2026-12-23T18:00:00Z',
  })
  assert.equal(voteStackOpen(bonus(), off), false)
  assert.equal(voteStackForTask([bonus()], TASK_A, off), null)
})

test('voteStackOpen: a team missing an approved entry keeps the stack hidden', () => {
  const rows = [sub('a', RED), sub('b', RED)]
  assert.equal(voteStackOpen(bonus(), ctx({ submissions: rows })), false)
  // The team set is driven by public.teams, so an added team closes the gate.
  assert.equal(voteStackOpen(bonus(), ctx({ submissions: rows, teams: [{ id: RED }] })), true)
  assert.equal(
    voteStackOpen(bonus(), ctx({ submissions: rows, teams: [{ id: RED }, { id: GOLD }] })),
    false
  )
  // Entries on another task never satisfy the gate.
  assert.equal(
    voteStackOpen(bonus(), ctx({ submissions: [...rows, sub('c', SNOW, { task_id: TASK_B })] })),
    false
  )
  // No teams at all passes the team gate, exactly like the server's not exists.
  assert.equal(voteStackOpen(bonus(), ctx({ submissions: rows, teams: [] })), true)
})

test('voteStackOpen: ended_at lifts the team gate but never the two-entry rule', () => {
  const ended = ctx({
    submissions: [sub('a', RED), sub('b', RED)],
    endedAt: '2026-12-23T18:00:00Z',
  })
  assert.equal(voteStackOpen(bonus(), ended), true)
  assert.equal(voteStackOpen(bonus(), { ...ended, submissions: [sub('a', RED)] }), false)
})

test('voteStackOpen: closed, judged and non-vote bonuses hide the stack', () => {
  const two = [sub('a', RED), sub('b', SNOW)]
  assert.equal(voteStackOpen(bonus({ active: false }), ctx({ submissions: two })), false)
  assert.equal(
    voteStackOpen(bonus({ config: { task_id: TASK_A, judged: true } }), ctx({ submissions: two })),
    false
  )
  // The server judges on the text 'true' — the mirror must too.
  assert.equal(
    voteStackOpen(
      bonus({ config: { task_id: TASK_A, judged: 'true' } }),
      ctx({ submissions: two })
    ),
    false
  )
  assert.equal(
    voteStackOpen(bonus({ config: { task_id: TASK_A, judged: false } }), ctx({ submissions: two })),
    true
  )
  assert.equal(voteStackOpen(bonus({ rule_type: 'manual' }), ctx({ submissions: two })), false)
  assert.equal(
    voteStackOpen(bonus({ rule_type: 'sweep_category' }), ctx({ submissions: two })),
    false
  )
  assert.equal(voteStackOpen(null, ctx({ submissions: two })), false)
  // A bonus with no task id can never open.
  assert.equal(voteStackOpen(bonus({ config: null }), ctx({ submissions: two })), false)
})

test('allTeamsEntered: ended game skips the team check entirely', () => {
  const rows = [sub('a', RED)]
  assert.equal(allTeamsEntered(rows, [{ id: RED }, { id: SNOW }], null), false)
  assert.equal(allTeamsEntered(rows, [{ id: RED }], null), true)
  assert.equal(allTeamsEntered([], [], null), true)
  assert.equal(allTeamsEntered(rows, [{ id: RED }, { id: SNOW }], '2026-12-23T18:00:00Z'), true)
})

test('voteStackForTask: the task-then-gate lookup the feed renders with', () => {
  const two = [sub('a', RED), sub('b', SNOW)]
  const open = bonus({ id: 'open' })
  const other = bonus({ id: 'other', config: { task_id: TASK_B } })
  const closed = bonus({ id: 'closed', active: false })
  assert.equal(voteStackForTask([closed, open], TASK_A, ctx({ submissions: two }))?.id, 'open')
  // No gate → no stack, even with an open bonus on the task.
  assert.equal(
    voteStackForTask([closed, open], TASK_A, ctx({ submissions: two.slice(0, 1) })),
    null
  )
  // Wrong task → nothing.
  assert.equal(voteStackForTask([open], TASK_B, ctx({ submissions: two })), null)
  // Only closed non-vote bonuses → nothing.
  assert.equal(voteStackForTask([closed], TASK_A, ctx({ submissions: two })), null)
  // A second open bonus on the same task still yields a stack.
  assert.equal(
    voteStackForTask([open, { ...open, id: 'open-2' }], TASK_A, ctx({ submissions: two }))?.id,
    'open'
  )
  // An open bonus on another task never leaks into this one.
  assert.equal(voteStackForTask([other, closed], TASK_A, ctx({ submissions: two })), null)
  assert.equal(voteStackForTask([other, open], TASK_A, ctx({ submissions: two }))?.id, open.id)
})
