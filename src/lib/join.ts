import { supabase } from './supabase'
import { KIDS, colorName, type TeamInfo } from './config'
import { claimPlayer } from './host'
import { pagedAll } from './paged'

export type JoinResult = { ok: false; message: string } | { ok: true; team: TeamInfo }

export async function joinTeam(code: string, personName: string): Promise<JoinResult> {
  const joinCode = code.trim().toUpperCase()
  // C20: roster-sized lists page past the PostgREST 1000-row cap. Fresh fetch
  // on every attempt — nothing is cached, so a failed join never persists (M13).
  const [teamsRes, peopleRes] = await Promise.all([
    pagedAll<{ id: string; join_code: string; color: string; name: string | null }>(() =>
      supabase!.from('teams')
        .select('id, join_code, color, name')
        .order('created_at', { ascending: true })
        .order('id')
    ),
    pagedAll<{ id: string; name: string; team_id: string | null }>(() =>
      supabase!.from('people')
        .select('id, name, team_id')
        .order('created_at', { ascending: true })
        .order('id')
    ),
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

  if (!me) {
    return { ok: false, message: "That name isn't on the roster — double-check and pick again." }
  }

  // Claiming (and resume) goes through the `claim-player` host-op action —
  // anon UPDATE(team_id) on people is revoked. 409 = picked on another device.
  const claimed = await claimPlayer(supabase!, me.id, team.id)
  if (!claimed.ok) {
    return {
      ok: false,
      message: claimed.conflict
        ? `${personName} looks like they were just picked on another device — try again.`
        : "Couldn't save your spot. Try again.",
    }
  }

  // Kid pairing: auto-seat an unassigned mom on the same team (same action).
  if (kid) {
    const mom = people.find((p) => p.name === kid.mom)
    if (mom && !mom.team_id) {
      const momClaim = await claimPlayer(supabase!, mom.id, team.id)
      if (!momClaim.ok) {
        return {
          ok: false,
          message: momClaim.conflict
            ? `Couldn't seat ${kid.mom} with you — she was just picked on another device.`
            : `Couldn't seat ${kid.mom} with you. Try again.`,
        }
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
