import type { Supabase } from './supabase'
import type { SubmissionRow, TaskRow, TeamRow } from './config'
import { getGameState, type GameLimits, type GameState } from './game'
import { pagedAll, tableOrder } from './paged'
import { computeScoreboard, rankScores, type BonusAwardRow, type BonusRow } from './scoring'

export interface TeamStanding {
  rank: number
  teamCount: number
  total: number
  approved: number
  /** Accruing return-to-start penalty (P-1527), already subtracted from total. */
  latePenalty: number
}

/** Raw scoreboard inputs so the team card can recompute on its own clock. */
export interface TeamStandingInputs {
  teams: TeamRow[]
  tasks: TaskRow[]
  subs: SubmissionRow[]
  bonuses: BonusRow[]
  awards: BonusAwardRow[]
  gameStart: number | null
  endedAt: number | null
  limits: GameLimits
}

export async function fetchTeamStandingInputs(
  sb: Supabase,
  clock?: GameState
): Promise<TeamStandingInputs | null> {
  const [teams, tasks, subs, bonuses, awards, gs] = await Promise.all([
    pagedAll<TeamRow>(() => sb.from('teams').select('*'), tableOrder('teams')),
    pagedAll<TaskRow>(() => sb.from('tasks').select('*'), tableOrder('tasks')),
    pagedAll<SubmissionRow>(() => sb.from('submissions').select('*'), tableOrder('submissions')),
    pagedAll<BonusRow>(() => sb.from('bonuses').select('*'), tableOrder('bonuses')),
    pagedAll<BonusAwardRow>(() => sb.from('bonus_awards').select('*'), tableOrder('bonus_awards')),
    clock ?? getGameState(sb),
  ])
  if (teams.error || tasks.error || subs.error || bonuses.error || awards.error) return null
  return {
    teams: teams.data,
    tasks: tasks.data,
    subs: subs.data,
    bonuses: bonuses.data,
    awards: awards.data,
    gameStart: gs.gameStart,
    endedAt: gs.endedAt,
    limits: gs.limits,
  }
}

function rankedScoresFor(inputs: TeamStandingInputs, now: number) {
  const board = computeScoreboard({
    teams: inputs.teams,
    tasks: inputs.tasks,
    submissions: inputs.subs,
    bonuses: inputs.bonuses,
    bonusAwards: inputs.awards,
    gameStart: inputs.gameStart,
    endedAt: inputs.endedAt,
    limits: inputs.limits,
    now,
  })
  return rankScores(board.scores)
}

export function teamStandingsFor(
  inputs: TeamStandingInputs,
  teamId: string | null,
  now: number = Date.now()
) {
  const ranked = rankedScoresFor(inputs, now)
  const index = ranked.findIndex((s) => s.teamId === teamId)
  return { ranked, topThree: ranked.slice(0, 3), viewerRank: index === -1 ? null : index + 1 }
}

/** Ranked standing for one team at `now` (the penalty accrues live). */
export function teamStandingFor(
  inputs: TeamStandingInputs,
  teamId: string,
  now: number = Date.now()
): TeamStanding | null {
  const ranked = rankedScoresFor(inputs, now)
  const index = ranked.findIndex((s) => s.teamId === teamId)
  if (index === -1) return null
  return {
    rank: index + 1,
    teamCount: ranked.length,
    total: ranked[index].total,
    approved: inputs.subs.filter((s) => s.team_id === teamId && s.status === 'approved').length,
    latePenalty: ranked[index].latePenalty,
  }
}

/** One-shot read (kept for callers that do not tick). */
export async function fetchTeamStanding(
  sb: Supabase,
  teamId: string
): Promise<TeamStanding | null> {
  const inputs = await fetchTeamStandingInputs(sb)
  return inputs ? teamStandingFor(inputs, teamId) : null
}
