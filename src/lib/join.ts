import { supabase } from './supabase'
import { KIDS, colorName, type TeamInfo } from './config'

export type JoinResult = { ok: false; message: string } | { ok: true; team: TeamInfo }

export async function joinTeam(code: string, personName: string): Promise<JoinResult> {
  const joinCode = code.trim().toUpperCase()
  const [teamsRes, peopleRes] = await Promise.all([
    supabase!.from('teams').select('id, join_code, color, name'),
    supabase!.from('people').select('id, name, team_id'),
  ])

  if (teamsRes.error || peopleRes.error) {
    return {
      ok: false,
      message: "Can't reach the game right now. Check your connection and try again.",
    }
  }

  const teams = teamsRes.data
  const people = peopleRes.data
  const team = teams.find((t) => t.join_code === joinCode)
  if (!team) {
    return { ok: false, message: `No team with code “${joinCode}”. Double-check the 4 letters.` }
  }

  const kid = KIDS.find((k) => k.name === personName)
  if (kid) {
    const mom = people.find((p) => p.name === kid.mom)
    if (mom?.team_id && mom.team_id !== team.id) {
      const momTeam = teams.find((t) => t.id === mom.team_id)
      return {
        ok: false,
        message: `${personName} can't join ${colorName(team)} — ${kid.mom} is on ${
          momTeam ? colorName(momTeam) : 'another team'
        }. Kids stay with their mom!`,
      }
    }
  }

  const me = people.find((p) => p.name === personName)
  if (me?.team_id && me.team_id !== team.id) {
    const other = teams.find((t) => t.id === me.team_id)
    return {
      ok: false,
      message: `${personName} is already on ${
        other ? colorName(other) : 'another team'
      }. Enter that team's code to resume.`,
    }
  }

  // Kid pairing: auto-seat an unassigned mom on the same team.
  if (kid) {
    const mom = people.find((p) => p.name === kid.mom)
    if (mom && !mom.team_id) {
      const { error } = await supabase!.from('people').update({ team_id: team.id }).eq('id', mom.id)
      if (error) {
        return { ok: false, message: `Couldn't seat ${kid.mom} with you. Try again.` }
      }
    }
  }

  if (!me) {
    return { ok: false, message: "That name isn't on the roster — double-check and pick again." }
  }

  if (!me.team_id) {
    // Guarded on team_id IS NULL: two devices picking the same name at once
    // can't silently overwrite each other. Re-join-resume (same person, same
    // team) never reaches this branch — it returns early above.
    const { error, count } = await supabase!
      .from('people')
      .update({ team_id: team.id }, { count: 'exact' })
      .eq('id', me.id)
      .is('team_id', null)
    if (error) return { ok: false, message: "Couldn't save your spot. Try again." }
    if ((count ?? 0) === 0) {
      return {
        ok: false,
        message: `${personName} looks like they were just picked on another device — try again.`,
      }
    }
  }

  return { ok: true, team }
}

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
