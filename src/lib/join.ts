import { supabase } from './supabase'
import type { TeamInfo } from './config'

export type FetchTeamResult =
  | { status: 'ok'; team: TeamInfo }
  | { status: 'missing' }
  | { status: 'error' }

export async function fetchTeam(teamId: string): Promise<FetchTeamResult> {
  const { data, error } = await supabase!.from('teams').select('*').eq('id', teamId).maybeSingle()
  if (error) return { status: 'error' }
  if (!data) return { status: 'missing' }
  return { status: 'ok', team: data }
}
