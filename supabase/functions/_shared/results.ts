// P-1526 results archive: standings recomputed from the raw export document.
import {
  computeScoreboard,
  rankScores,
  type FirstTeamResult,
  type ScoreboardData,
  type SweepResult,
  type TeamScore,
} from './scoring.ts'
import { preciseTimestamp } from './game.ts'
import type { Database } from '../../../src/lib/database.types.ts'

type Row<T extends keyof Database['public']['Tables']> = Database['public']['Tables'][T]['Row']

export interface ResultsDocument {
  schema_version: string
  exported_at: string
  fingerprint: string
  game: {
    game_start: string | null
    ended_at: string | null
    soft_limit_minutes: number
    hard_limit_minutes: number
    /** P-1527; older archives may omit them. */
    max_penalty?: number | null
    start_lat?: number | null
    start_lng?: number | null
    start_accuracy?: number | null
  }
  teams: (Row<'teams'> & { members: { id: string; name: string }[] })[]
  people: Row<'people'>[]
  categories: Row<'categories'>[]
  tasks: Row<'tasks'>[]
  bonuses: Row<'bonuses'>[]
  submissions: (Row<'submissions'> & {
    task_title: string | null
    team_name: string | null
    media: Omit<Row<'media'>, 'submission_id'>[]
  })[]
  bonus_awards: (Row<'bonus_awards'> & { bonus_name: string | null; team_name: string | null })[]
  bonus_votes: Row<'bonus_votes'>[]
  vote_decisions: Row<'vote_decisions'>[]
  narrator_posts: Row<'narrator_posts'>[]
  draft_state: Row<'draft_state'>[]
  draft_order: Row<'draft_order'>[]
  draft_log: Row<'draft_log'>[]
  draft_pool: Row<'draft_pool'>[]
  captain_offers: Row<'captain_offers'>[]
  trivia_questions: Row<'trivia_questions'>[]
  trivia_attempts: Row<'trivia_attempts'>[]
}

export interface ScoreboardView {
  teams: TeamScore[]
  sweeps: SweepResult[]
  firstTeams: FirstTeamResult[]
}

export type ResultsExport = ResultsDocument & {
  scoreboard: ScoreboardView | null
  scoreboard_error?: string
}

export function toScoreboardView(board: ScoreboardData): ScoreboardView {
  return { teams: rankScores(board.scores), sweeps: board.sweeps, firstTeams: board.firstTeams }
}

export function scoreboardFor(doc: ResultsDocument): ScoreboardView {
  const { game } = doc
  return toScoreboardView(computeScoreboard({
    teams: doc.teams,
    tasks: doc.tasks,
    submissions: doc.submissions,
    bonuses: doc.bonuses,
    bonusAwards: doc.bonus_awards,
    gameStart: game.game_start ? preciseTimestamp(game.game_start) : null,
    endedAt: game.ended_at ? preciseTimestamp(game.ended_at) : null,
    limits: {
      soft: game.soft_limit_minutes,
      hard: game.hard_limit_minutes,
      // Pre-P-1527 archives have no penalty cap; 50 is the seeded default.
      maxPenalty: game.max_penalty ?? 50,
    },
  }))
}

export function withScoreboard(doc: ResultsDocument): ResultsExport {
  try {
    return { ...doc, scoreboard: scoreboardFor(doc) }
  } catch (e) {
    return { ...doc, scoreboard: null, scoreboard_error: e instanceof Error ? e.message : String(e) }
  }
}
