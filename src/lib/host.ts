import type { Supabase } from './supabase'

// Host ops all go through the `host-op` Edge Function, which holds the
// service-role key. The client authenticates with a shared host code sent in a
// header — the code lives in sessionStorage (per-tab, never persisted to disk
// beyond the tab) so the secret doesn't outlive the browsing session.

const HOST_CODE_KEY = 'csh-host-code'

// m11: sessionStorage can throw (Safari private mode / security settings) —
// fall back to an in-memory value so the unlocked panel survives within the
// tab instead of silently forgetting the code.
let memoryHostCode: string | null = null

export function getHostCode(): string | null {
  try {
    return sessionStorage.getItem(HOST_CODE_KEY) ?? memoryHostCode
  } catch {
    return memoryHostCode
  }
}

export function setHostCode(code: string): void {
  memoryHostCode = code
  try {
    sessionStorage.setItem(HOST_CODE_KEY, code)
  } catch {
    // Memory-only fallback already applied above.
  }
}

export function clearHostCode(): void {
  memoryHostCode = null
  try {
    sessionStorage.removeItem(HOST_CODE_KEY)
  } catch {
    // noop
  }
}

export interface HostOpResponse {
  ok: boolean
  error?: string
  [k: string]: unknown
}

export class HostOpError extends Error {}

async function callFn(
  supabase: Supabase,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<HostOpResponse> {
  const { data, error } = await supabase.functions.invoke('host-op', { headers, body })
  if (error) {
    // FunctionsHttpError carries the function's JSON error body in `context`.
    const ctx = (error as { context?: { json?: () => Promise<HostOpResponse> } }).context
    if (ctx?.json) {
      const body = await ctx.json().catch(() => null)
      if (body?.error) throw new HostOpError(String(body.error))
    }
    throw new HostOpError(error.message || 'Host op failed')
  }
  if (!data?.ok) throw new HostOpError(data?.error ?? 'Host op failed')
  return data
}

async function invoke(supabase: Supabase, action: string, payload: Record<string, unknown>): Promise<HostOpResponse> {
  const code = getHostCode()
  if (!code) throw new HostOpError('Host code missing — unlock the host panel first.')
  return callFn(supabase, { action, ...payload }, { 'x-host-code': code })
}

// Player action (feed "flag for review") — routes through the Edge Function
// because RLS blocks anon `submissions.status` updates. No host code needed.
export async function flagSubmission(supabase: Supabase, submissionId: string): Promise<void> {
  await callFn(supabase, { action: 'flag', submissionId })
}

// Player action (M7): voting goes through the `cast-vote` host-op action —
// anon INSERT/UPDATE on bonus_votes is removed, and the action validates the
// bonus is open, rejects own-team votes, and upserts so a voter can change
// their vote until the bonus closes. No host code needed. Server contract:
// host-op action `cast-vote { bonusId, submissionId, voterKey }`.
export async function castVote(
  supabase: Supabase,
  vote: { bonusId: string; submissionId: string; voterKey: string },
): Promise<void> {
  await callFn(supabase, { action: 'cast-vote', ...vote })
}

// Player action: joining claims a roster person onto a team through the
// `claim-player` action — anon UPDATE(team_id) on people is revoked. Server
// contract: 409 when the person is already on another team; re-claiming the
// same person for the same team (resume) succeeds; auto-seating a kid's mom
// uses the same action.
export async function claimPlayer(
  supabase: Supabase,
  personId: string,
  teamId: string,
): Promise<{ ok: boolean; conflict: boolean }> {
  try {
    await callFn(supabase, { action: 'claim-player', personId, teamId })
    return { ok: true, conflict: false }
  } catch (e) {
    const message = e instanceof Error ? e.message : ''
    if (/409|conflict|already/i.test(message)) return { ok: false, conflict: true }
    return { ok: false, conflict: false }
  }
}

// Host action backing the per-task editor (m10/C15). No anon UPDATE on tasks
// exists, so this needs a host-op `update-task { taskId, patch }` action —
// SERVER CONTRACT: the server lane must add it (validates patch keys to
// title/description/category/difficulty/points).
export async function updateTask(
  supabase: Supabase,
  taskId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await invoke(supabase, 'update-task', { taskId, patch })
}

// Verify a candidate code without storing it. Caller decides whether to persist.
export async function verifyHostCode(supabase: Supabase, candidate: string): Promise<boolean> {
  try {
    const { error } = await supabase.functions.invoke('host-op', {
      headers: { 'x-host-code': candidate },
      body: { action: 'ping' },
    })
    return !error
  } catch {
    return false
  }
}

export async function rejectSubmission(supabase: Supabase, submissionId: string): Promise<void> {
  await invoke(supabase, 'reject-submission', { submissionId, status: 'rejected' })
}

export async function approveSubmission(supabase: Supabase, submissionId: string): Promise<void> {
  await invoke(supabase, 'reject-submission', { submissionId, status: 'approved' })
}

export async function setCaptain(
  supabase: Supabase,
  teamId: string,
  personId: string | null,
): Promise<void> {
  await invoke(supabase, 'set-captain', { teamId, personId })
}

export async function renameTeam(supabase: Supabase, teamId: string, name: string): Promise<void> {
  await invoke(supabase, 'rename-team', { teamId, name })
}

export async function startGameClock(supabase: Supabase, force = false): Promise<void> {
  await invoke(supabase, 'clock-start', { force })
}

export async function stopGameClock(supabase: Supabase): Promise<void> {
  await invoke(supabase, 'clock-stop', {})
}

export interface GameLimits {
  soft: number
  hard: number
}

// Host-configurable time limits. Changing them mid-game applies to all
// scoring immediately (scores are computed live).
export async function setLimits(supabase: Supabase, soft: number, hard: number): Promise<void> {
  await invoke(supabase, 'set-limits', { softLimitMinutes: soft, hardLimitMinutes: hard })
}

export interface InsertBonusInput {
  name: string
  description?: string
  points: number
  ruleType: 'sweep_category' | 'first_team' | 'manual' | 'vote'
  config?: Record<string, unknown>
  active?: boolean
}

export async function insertBonus(supabase: Supabase, input: InsertBonusInput): Promise<string> {
  const res = await invoke(supabase, 'insert-bonus', { ...input })
  return String(res.bonusId)
}

export async function awardBonus(
  supabase: Supabase,
  award: { bonusId: string; teamId: string; submissionId?: string | null },
): Promise<void> {
  await invoke(supabase, 'award-bonus', {
    bonusId: award.bonusId,
    teamId: award.teamId,
    submissionId: award.submissionId ?? null,
  })
}

export async function updateBonus(
  supabase: Supabase,
  bonusId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await invoke(supabase, 'update-bonus', { bonusId, patch })
}

export interface ComputedAward {
  bonusId: string
  teamId: string
  submissionId?: string
}

// Backfill client-computed first_team winners into bonus_awards. The function
// validates the payload (bonus exists, rule_type is first_team) server-side.
export async function awardComputed(
  supabase: Supabase,
  awards: ComputedAward[],
): Promise<{ inserted: number; skipped: number }> {
  const res = await invoke(supabase, 'award-computed', { awards })
  return { inserted: Number(res.inserted ?? 0), skipped: Number(res.skipped ?? 0) }
}
