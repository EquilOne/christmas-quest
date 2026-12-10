import type { Supabase } from './supabase'
import type { SubmissionRow, TaskRow, TeamRow } from './config'
import { getGameState } from './game'
import { pagedAll, tableOrder } from './paged'
import {
  computeScoreboard,
  rankScores,
  type BonusAwardRow,
  type BonusRow,
} from './scoring'

export interface TeamStanding {
  rank: number
  teamCount: number
  total: number
  approved: number
  /** Accruing return-to-start penalty (P-1527), already subtracted from total. */
  latePenalty: number
}

export async function fetchTeamStanding(sb: Supabase, teamId: string): Promise<TeamStanding | null> {
  const [teams, tasks, subs, bonuses, awards, gs] = await Promise.all([
    pagedAll<TeamRow>(() => sb.from('teams').select('*'), tableOrder('teams')),
    pagedAll<TaskRow>(() => sb.from('tasks').select('*'), tableOrder('tasks')),
    pagedAll<SubmissionRow>(() => sb.from('submissions').select('*'), tableOrder('submissions')),
    pagedAll<BonusRow>(() => sb.from('bonuses').select('*'), tableOrder('bonuses')),
    pagedAll<BonusAwardRow>(() => sb.from('bonus_awards').select('*'), tableOrder('bonus_awards')),
    getGameState(sb),
  ])
  if (teams.error || tasks.error || subs.error || bonuses.error || awards.error) return null
  const board = computeScoreboard({
    teams: teams.data,
    tasks: tasks.data,
    submissions: subs.data,
    bonuses: bonuses.data,
    bonusAwards: awards.data,
    gameStart: gs.gameStart,
    endedAt: gs.endedAt,
    limits: gs.limits,
  })
  const ranked = rankScores(board.scores)
  const index = ranked.findIndex((s) => s.teamId === teamId)
  if (index === -1) return null
  return {
    rank: index + 1,
    teamCount: ranked.length,
    total: ranked[index].total,
    approved: subs.data.filter((s) => s.team_id === teamId && s.status === 'approved').length,
    latePenalty: ranked[index].latePenalty,
  }
}
