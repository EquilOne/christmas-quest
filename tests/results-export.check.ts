import { computeScoreboard } from '../supabase/functions/_shared/scoring.ts'
import { preciseTimestamp } from '../supabase/functions/_shared/game.ts'
import {
  scoreboardFor,
  toScoreboardView,
  type ResultsDocument,
} from '../supabase/functions/_shared/results.ts'

interface LiveSnapshot {
  game: {
    game_start: string | null
    ended_at: string | null
    soft_limit_minutes: number
    hard_limit_minutes: number
    max_penalty: number | null
  }
  teams: Parameters<typeof computeScoreboard>[0]['teams']
  tasks: Parameters<typeof computeScoreboard>[0]['tasks']
  submissions: Parameters<typeof computeScoreboard>[0]['submissions']
  bonuses: Parameters<typeof computeScoreboard>[0]['bonuses']
  bonus_awards: Parameters<typeof computeScoreboard>[0]['bonusAwards']
}

function fail(message: string): never {
  console.error(`results-export check: ${message}`)
  Deno.exit(1)
}

function assertEqual(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) fail(`${label}\n  actual:   ${a.slice(0, 600)}\n  expected: ${e.slice(0, 600)}`)
}

const [dumpPath, livePath, activeDumpPath] = Deno.args
if (!dumpPath || !livePath || !activeDumpPath)
  fail('usage: <export.json> <live.json> <export-active.json>')

const dump = JSON.parse(await Deno.readTextFile(dumpPath)) as ResultsDocument
const live = JSON.parse(await Deno.readTextFile(livePath)) as LiveSnapshot
const activeDump = JSON.parse(await Deno.readTextFile(activeDumpPath)) as ResultsDocument

const liveBoard = toScoreboardView(
  computeScoreboard({
    teams: live.teams,
    tasks: live.tasks,
    submissions: live.submissions,
    bonuses: live.bonuses,
    bonusAwards: live.bonus_awards,
    gameStart: live.game.game_start ? preciseTimestamp(live.game.game_start) : null,
    endedAt: live.game.ended_at ? preciseTimestamp(live.game.ended_at) : null,
    limits: {
      soft: live.game.soft_limit_minutes,
      hard: live.game.hard_limit_minutes,
      maxPenalty: live.game.max_penalty ?? 50,
    },
  })
)
const dumpBoard = scoreboardFor(dump)
const activeBoard = scoreboardFor(activeDump)

assertEqual(dumpBoard, liveBoard, 'the dump recomputes to the live scoreboard')

const teamId = (name: string): string => {
  const team = dump.teams.find((t) => t.name === name)
  if (!team) fail(`team ${name} missing from the dump`)
  return team.id
}
const red = dumpBoard.teams.find((t) => t.teamId === teamId('Reds'))
const blue = dumpBoard.teams.find((t) => t.teamId === teamId('Blues'))
if (!red || !blue) fail('scored teams missing')
assertEqual(
  dumpBoard.teams.map((t) => t.teamId),
  [red.teamId, blue.teamId],
  'ranking is by total'
)
assertEqual(
  [red.base, red.bonusTotal, red.latePenalty, red.total],
  [81, 0, 50, 31],
  'Reds: neither the inactive sweep nor the stored manual award scores points'
)
assertEqual(
  [blue.base, blue.bonusTotal, blue.latePenalty, blue.total],
  [75, 0, 50, 25],
  'Blues: neither the stored vote award nor the flagged manual award scores points'
)
assertEqual(
  activeBoard.sweeps.map((s) => [s.category, s.teams.map((t) => [t.teamId, t.points])]),
  [['fetch', [[red.teamId, 50]]]],
  'the active fetch sweep produces a 50-point scoreboard line for Reds only'
)
assertEqual(dumpBoard.sweeps, [], 'the inactive sweep produces no scoreboard lines')
assertEqual(
  activeBoard.teams.map((t) => [t.teamId, t.bonusTotal]),
  [
    [red.teamId, 65],
    [blue.teamId, 20],
  ],
  'active sweep, manual and vote bonuses count; the flagged manual award does not'
)
assertEqual(
  dump.bonus_awards,
  activeDump.bonus_awards,
  'all stored award records survive deactivation unchanged in the archive'
)

console.log(
  `results-export check: dump recomputes to the live scoreboard (Reds ${red.total}, Blues ${blue.total})`
)
