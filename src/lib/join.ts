import { supabase } from './supabase'
import { colorName, type TeamInfo } from './config'
import { claimPlayer } from './host'
import { pagedAll, tableOrder } from './paged'

export type JoinResult = { ok: false; message: string } | { ok: true; team: TeamInfo }

export async function validateTeamCode(code: string): Promise<JoinResult> {
  const joinCode = code.trim().toUpperCase()
  if (!/^[A-Z]{4}$/.test(joinCode)) return { ok: false, message: 'Team codes are 4 letters.' }
  const { data, error } = await supabase!.from('teams').select('*').eq('join_code', joinCode).maybeSingle()
  if (error) return { ok: false, message: "Can't reach the game right now. Try again." }
  if (!data) return { ok: false, message: `No team with code “${joinCode}”. Double-check the 4 letters.` }
  return { ok: true, team: data }
}

export async function joinTeam(code: string, personName: string): Promise<JoinResult> {
  const joinCode = code.trim().toUpperCase()
  // C20: roster-sized lists page (keyset — see paged.ts). Fresh fetch on
  // every attempt — nothing is cached, so a failed join never persists (M13).
  // Order columns come from tableOrder; people/tasks/bonuses have no
  // created_at column (#16), so cursor columns must stay in the select list.
  const [teamsRes, peopleRes, pairsRes] = await Promise.all([
    pagedAll<{ id: string; join_code: string; color: string; name: string | null }>(() =>
      supabase!.from('teams').select('id, join_code, color, name'),
      tableOrder('teams'),
    ),
    pagedAll<{ id: string; name: string; team_id: string | null }>(() =>
      supabase!.from('people').select('id, name, team_id'),
      tableOrder('people'),
    ),
    pagedAll<{ person_a: string; person_b: string; label: string | null }>(() =>
      supabase!.from('player_pairs').select('person_a, person_b, label, created_at, id'),
      tableOrder('player_pairs'),
    ),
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

  // Claiming (and resume) goes through the `claim-player` host-op action —
  // anon UPDATE(team_id) on people is revoked. 409 = picked on another device.
  const claimed = await claimPlayer(supabase!, me.id, team.id, joinCode)
  if (!claimed.ok) {
    return {
      ok: false,
      message: claimed.conflict
        ? `${personName} looks like they were just picked on another device — try again.`
        : "Couldn't save your spot. Try again.",
    }
  }

  // Pairing: auto-seat an unassigned partner (the kid's mom) on the same team —
  // same action. The DB pairing trigger also fires under the service role, so
  // this is belt-and-braces UX feedback.
  if (partner && !partner.teamId) {
    const partnerPerson = people.find((p) => p.name === partner.name)
    if (partnerPerson) {
      const partnerClaim = await claimPlayer(supabase!, partnerPerson.id, team.id, joinCode)
      if (!partnerClaim.ok) {
        return {
          ok: false,
          message: partnerClaim.conflict
            ? `Couldn't seat ${partner.name} with you — they were just picked on another device.`
            : `Couldn't seat ${partner.name} with you. Try again.`,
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
