import { supabase } from './supabase'
import { colorName, type TeamInfo } from './config'

export type JoinResult = { ok: false; message: string } | { ok: true; team: TeamInfo }

export async function joinTeam(code: string, personName: string): Promise<JoinResult> {
  const joinCode = code.trim().toUpperCase()
  const [teamsRes, peopleRes, pairsRes] = await Promise.all([
    supabase!.from('teams').select('id, join_code, color, name'),
    supabase!.from('people').select('id, name, team_id'),
    supabase!.from('player_pairs').select('person_a, person_b, label'),
  ])

  if (teamsRes.error || peopleRes.error || pairsRes.error) {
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

  // Player pairs (DB-managed; the kid-mom rows are a labeled instance). Paired
  // people must share a team — enforced here for a friendly message and by the
  // DB trigger (which also auto-seats the partner).
  const nameById = new Map(people.map((p) => [p.id, p.name]))
  const teamById = new Map(teams.map((t) => [t.id, t]))
  const partnerOf = (name: string): { name: string; teamId: string | null } | null => {
    for (const pair of pairsRes.data) {
      const a = nameById.get(pair.person_a)
      const b = nameById.get(pair.person_b)
      if (a === name && b) return { name: b, teamId: people.find((p) => p.name === b)?.team_id ?? null }
      if (b === name && a) return { name: a, teamId: people.find((p) => p.name === a)?.team_id ?? null }
    }
    return null
  }

  const partner = partnerOf(personName)
  if (partner?.teamId && partner.teamId !== team.id) {
    const partnerTeam = teamById.get(partner.teamId)
    return {
      ok: false,
      message: `${personName} can't join ${colorName(team)} — ${partner.name} is on ${
        partnerTeam ? colorName(partnerTeam) : 'another team'
      }, and they're paired (${pairsRes.data.find(
        (p) => nameById.get(p.person_a) === personName || nameById.get(p.person_b) === personName,
      )?.label ?? 'paired'}). They stay together!`,
    }
  }

  const me = people.find((p) => p.name === personName)
  if (me?.team_id && me.team_id !== team.id) {
    const other = teamById.get(me.team_id)
    return {
      ok: false,
      message: `${personName} is already on ${
        other ? colorName(other) : 'another team'
      }. Enter that team's code to resume.`,
    }
  }

  if (!me) {
    return { ok: false, message: "That name isn't on the roster — double-check and pick again." }
  }

  if (!me.team_id) {
    // Guarded on team_id IS NULL: two devices picking the same name at once
    // can't silently overwrite each other. Re-join-resume (same person, same
    // team) never reaches this branch — it returns early above. The DB
    // trigger seats any paired partner onto the same team automatically.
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
