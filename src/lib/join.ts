import { supabase } from './supabase'
import { colorName, type TeamInfo } from './config'
import { claimPlayer, joinPerson } from './host'
import { normalizePersonName } from '../../supabase/functions/_shared/person-name.ts'
import { pagedAll, tableOrder } from './paged'

export type JoinResult =
  | { ok: false; message: string }
  | { ok: true; team: TeamInfo; personId: string; personName: string }

export type CodeCheck =
  | { ok: false; message: string }
  | { ok: true; team: TeamInfo }

export async function validateTeamCode(code: string): Promise<CodeCheck> {
  const joinCode = code.trim().toUpperCase()
  if (!/^[A-Z]{4}$/.test(joinCode)) return { ok: false, message: 'Team codes are 4 letters.' }
  const { data, error } = await supabase!.from('teams').select('*').eq('join_code', joinCode).maybeSingle()
  if (error) return { ok: false, message: "Can't reach the game right now. Try again." }
  if (!data) return { ok: false, message: `No team with code “${joinCode}”. Double-check the 4 letters.` }
  return { ok: true, team: data }
}

export async function joinTeam(code: string, rawName: string): Promise<JoinResult> {
  // Same normalization the edge applies — a local rejection saves the round
  // trip and speaks the exact same rule (one shared module).
  const name = normalizePersonName(rawName)
  if (!name) {
    return { ok: false, message: "Names are 1–40 letters, numbers, spaces, or ' . - — nothing else." }
  }

  const joinCode = code.trim().toUpperCase()
  const codeCheck = await validateTeamCode(joinCode)
  if (!codeCheck.ok) return codeCheck
  const team = codeCheck.team

  // Resume-or-create on the identity key (P-1517): concurrent joins converge
  // on one person row; the response carries the authoritative id and team.
  const joined = await joinPerson(supabase!, name)
  if (joined.teamId === team.id) {
    return { ok: true, team, personId: joined.personId, personName: joined.name }
  }
  if (joined.teamId) {
    const { data: other } = await supabase!.from('teams').select('*').eq('id', joined.teamId).maybeSingle()
    return {
      ok: false,
      message: `${joined.name} is already on ${
        other ? colorName(other) : 'another team'
      }. Enter that team's code to resume.`,
    }
  }

  // Fresh (or teamless) person: claim the seat — claim-player stays the
  // seating path until P-1518. 409 = picked on another device.
  const claimed = await claimPlayer(supabase!, joined.personId, team.id, joinCode)
  if (!claimed.ok) {
    return {
      ok: false,
      message: claimed.conflict
        ? `${joined.name} looks like they were just picked on another device — try again.`
        : "Couldn't save your spot. Try again.",
    }
  }

  // Pairing: auto-seat an unassigned partner (the kid's mom) on the same
  // team — the DB pairing trigger also fires under the service role, so
  // this is belt-and-braces UX feedback.
  const pairsRes = await pagedAll<{ person_a: string; person_b: string }>(
    () => supabase!.from('player_pairs').select('person_a, person_b, created_at, id'),
    tableOrder('player_pairs'),
  )
  const pair = pairsRes.data?.find((p) => p.person_a === joined.personId || p.person_b === joined.personId)
  const partnerId = pair ? (pair.person_a === joined.personId ? pair.person_b : pair.person_a) : null
  if (partnerId && !pairsRes.error) {
    const partnerClaim = await claimPlayer(supabase!, partnerId, team.id, joinCode)
    if (!partnerClaim.ok) {
      return {
        ok: false,
        message: partnerClaim.conflict
          ? 'Your paired partner was just picked on another device — try again.'
          : "Couldn't seat your paired partner. Try again.",
      }
    }
  }

  return { ok: true, team, personId: joined.personId, personName: joined.name }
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
