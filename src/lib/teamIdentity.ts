import type { Supabase } from './supabase'
import { callFn, invoke } from './host'
import type { TeamIdentity } from '../../supabase/functions/_shared/team-identity.ts'

export type { TeamIdentity }

export async function saveTeamIdentity(
  supabase: Supabase,
  teamId: string,
  identity: TeamIdentity,
  captainPersonId?: string
): Promise<void> {
  const payload = {
    teamId,
    name: identity.name,
    mascotKey: identity.mascotKey,
    color: identity.color,
  }
  if (captainPersonId) {
    await callFn(supabase, {
      action: 'update-team-identity',
      personId: captainPersonId,
      ...payload,
    })
  } else {
    await invoke(supabase, 'update-team-identity', payload)
  }
}

export async function addFreeAgentAsCaptain(
  supabase: Supabase,
  captainPersonId: string,
  personId: string
): Promise<void> {
  await callFn(supabase, { action: 'pickup-free-agent', captainPersonId, personId })
}

export async function assignFreeAgentAsHost(
  supabase: Supabase,
  personId: string,
  teamId: string
): Promise<void> {
  await invoke(supabase, 'pickup-free-agent', { personId, teamId })
}

const PICKUP_MESSAGES: Record<string, string> = {
  wrong_phase: 'Free agents can be added once the draft is complete.',
  full: 'Your team is full.',
  already_seated: 'That person already has a team.',
  in_draft_pool: 'That person is still part of the draft pool.',
}

export function describeTeamError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string' && PICKUP_MESSAGES[code]) return PICKUP_MESSAGES[code]
  const message = error instanceof Error ? error.message : ''
  return (
    message.replace(/^[a-z_]+:\s*/, '') || "Couldn't save. Check your connection and try again."
  )
}
