import type { Supabase } from './supabase'

// Host ops all go through the `host-op` Edge Function, which holds the
// service-role key. The client authenticates with a shared host code sent in a
// header — the code lives only in memory.

const HOST_CODE_KEY = 'csh-host-code'

// #13: lockout buckets are keyed per browser instance (not globally), so
// anonymous bad host-code attempts from elsewhere can never lock THIS
// instance out. The id is random per tab, lives in sessionStorage like the
// host code, and is untrusted by the server — it only partitions buckets.
const HOST_INSTANCE_KEY = 'csh-host-instance'

let memoryInstanceId: string | null = null

export function hostInstanceId(): string {
  try {
    const existing = sessionStorage.getItem(HOST_INSTANCE_KEY)
    if (existing) return existing
    const fresh = crypto.randomUUID()
    sessionStorage.setItem(HOST_INSTANCE_KEY, fresh)
    return fresh
  } catch {
    if (!memoryInstanceId) memoryInstanceId = crypto.randomUUID()
    return memoryInstanceId
  }
}

let memoryHostCode: string | null = null

export function getHostCode(): string | null {
  return memoryHostCode
}

export function setHostCode(code: string): void {
  memoryHostCode = code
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

export class HostOpError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

export async function callFn<T extends HostOpResponse = HostOpResponse>(
  supabase: Supabase,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  timeout?: number,
): Promise<T> {
  // Every call carries the instance id: the server's host-code lockout is
  // per-instance (#13), so the bucket must exist even for the verify path.
  const { data, error } = await supabase.functions.invoke('host-op', {
    headers: { 'x-host-instance': hostInstanceId(), ...headers },
    body,
    timeout,
  })
  if (error) {
    // FunctionsHttpError carries the function's JSON error body in `context`.
    const ctx = (error as { context?: { status?: number; json?: () => Promise<HostOpResponse> } }).context
    if (ctx?.json) {
      const body = await ctx.json().catch(() => null)
      if (body?.error) throw new HostOpError(String(body.error), ctx.status)
    }
    throw new HostOpError(error.message || 'Host op failed', ctx?.status)
  }
  if (!data?.ok) throw new HostOpError(data?.error ?? 'Host op failed')
  return data as T
}

export async function invoke<T extends HostOpResponse = HostOpResponse>(
  supabase: Supabase,
  action: string,
  payload: object,
): Promise<T> {
  const code = getHostCode()
  if (!code) throw new HostOpError('Host code missing — unlock the host panel first.')
  return callFn<T>(supabase, { action, ...payload }, { 'x-host-code': code })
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

export interface CloseVoteResult {
  awarded: boolean
  reason?: string
  submissionId?: string
  teamId?: string
  votes?: number
}

export async function closeVote(supabase: Supabase, bonusId: string, round: number): Promise<CloseVoteResult> {
  const res = await invoke(supabase, 'close-vote', { bonusId, round })
  return {
    awarded: Boolean(res.awarded),
    reason: typeof res.reason === 'string' ? res.reason : undefined,
    submissionId: typeof res.submissionId === 'string' ? res.submissionId : undefined,
    teamId: typeof res.teamId === 'string' ? res.teamId : undefined,
    votes: typeof res.votes === 'number' ? res.votes : undefined,
  }
}

export async function reopenVote(supabase: Supabase, bonusId: string, round: number): Promise<void> {
  await invoke(supabase, 'reopen-vote', { bonusId, round })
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
  joinCode?: string,
): Promise<{ ok: boolean; conflict: boolean }> {
  try {
    await callFn(supabase, { action: 'claim-player', personId, teamId, joinCode })
    return { ok: true, conflict: false }
  } catch (e) {
    return { ok: false, conflict: e instanceof HostOpError && e.status === 409 }
  }
}

// Host action backing the per-task editor (m10/C15). No anon UPDATE on tasks
// exists, so this goes through the host-op `update-task { taskId, patch }`
// action.

// Verify a candidate code without storing it. Caller decides whether to persist.
export async function verifyHostCode(supabase: Supabase, candidate: string): Promise<void> {
  if (candidate.length < 12) throw new HostOpError('The host code must be at least 12 characters.')
  try {
    await callFn(supabase, { action: 'ping' }, { 'x-host-code': candidate })
  } catch (e) {
    if (e instanceof HostOpError && e.status && e.status < 500) throw e
    throw new HostOpError("Couldn't contact host controls. Check your connection or server configuration.")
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

export async function startGameClock(
  supabase: Supabase,
  force = false,
  limits?: { soft: number; hard: number },
): Promise<void> {
  await invoke(supabase, 'clock-start', {
    force,
    ...(limits ? { softLimitMinutes: limits.soft, hardLimitMinutes: limits.hard } : {}),
  })
}

export async function stopGameClock(supabase: Supabase): Promise<void> {
  await invoke(supabase, 'clock-stop', {})
}

// New game (issue #6): clears the game clock back to "not started" —
// game_start/ended_at null — so time limits unlock and the next clock-start
// begins a fresh game. wipe=true also deletes per-game scoring data
// (submissions, votes, awards, narrator posts) for a clean scoreboard;
// teams/roster/tasks/bonuses are setup data and are never touched.
export async function resetGame(supabase: Supabase, wipe = false): Promise<void> {
  await invoke(supabase, 'clock-reset', { wipe })
}

export interface GameLimits {
  soft: number
  hard: number
}

// Host-configurable time limits. Editable pre-game only (409 once the clock
// starts); to change them mid-cycle, restart via clock-start, which carries
// the new limits atomically with the fresh game_start.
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

// -------------------------------------------------------------------------
// Setup (P-1452): teams, roster, pairs, categories, tasks, free-name setting.
// All go through host-op with the host code, except create-person which is
// also the free-name join path (host-code-free when allow_free_names is on).
// -------------------------------------------------------------------------

export interface CreateTeamInput {
  color: string
  name?: string | null
}

export async function createTeam(supabase: Supabase, input: CreateTeamInput): Promise<string> {
  const res = await invoke(supabase, 'create-team', input)
  return String(res.teamId)
}

export async function updateTeam(
  supabase: Supabase,
  teamId: string,
  patch: { color?: string; name?: string | null; joinCode?: string },
): Promise<void> {
  await invoke(supabase, 'update-team', { teamId, patch })
}

export async function deleteTeam(supabase: Supabase, teamId: string): Promise<void> {
  await invoke(supabase, 'delete-team', { teamId })
}

export interface SetTeamCountResult {
  added: number
  removed: number
  joinCodes: string[]
  removedCodes: string[]
}

// Resize the team roster to a target count (1–8, enforced server-side):
// growing adds teams with fresh 4-letter codes and unused palette colors;
// shrinking removes the newest teams first and is all-or-nothing: a team
// with members, submissions, or bonus awards blocks the whole resize.
export async function setTeamCount(supabase: Supabase, count: number): Promise<SetTeamCountResult> {
  const res = await invoke(supabase, 'set-team-count', { count })
  return {
    added: Number(res.added ?? 0),
    removed: Number(res.removed ?? 0),
    joinCodes: Array.isArray(res.joinCodes) ? (res.joinCodes as string[]) : [],
    removedCodes: Array.isArray(res.removedCodes) ? (res.removedCodes as string[]) : [],
  }
}

// Host-code-free path (free-name join); the function validates against
// game_state.allow_free_names and rate-limits. With a host code it always works.
export async function createPerson(supabase: Supabase, name: string): Promise<string> {
  const res = await invoke(supabase, 'create-person', { name })
  return String(res.personId)
}

export async function createFreePerson(supabase: Supabase, name: string, joinCode: string): Promise<string> {
  const res = await callFn(supabase, { action: 'create-person', name, joinCode })
  return String(res.personId)
}

export async function updatePerson(
  supabase: Supabase,
  personId: string,
  patch: { name?: string },
): Promise<void> {
  await invoke(supabase, 'update-person', { personId, patch })
}

export async function deletePerson(supabase: Supabase, personId: string): Promise<void> {
  await invoke(supabase, 'delete-person', { personId })
}

export async function createPair(
  supabase: Supabase,
  personA: string,
  personB: string,
  label?: string | null,
): Promise<string> {
  const res = await invoke(supabase, 'create-pair', { personA, personB, label })
  return String(res.pairId)
}

export async function deletePair(supabase: Supabase, pairId: string): Promise<void> {
  await invoke(supabase, 'delete-pair', { pairId })
}

export interface CreateCategoryInput {
  name: string
  displayOrder?: number
}

export async function createCategory(supabase: Supabase, input: CreateCategoryInput): Promise<string> {
  const res = await invoke(supabase, 'create-category', input)
  return String(res.categoryId)
}

export async function updateCategory(
  supabase: Supabase,
  categoryId: string,
  patch: { name?: string; displayOrder?: number },
): Promise<void> {
  await invoke(supabase, 'update-category', { categoryId, patch })
}

export async function deleteCategory(supabase: Supabase, categoryId: string): Promise<void> {
  await invoke(supabase, 'delete-category', { categoryId })
}

export interface TaskInput {
  title: string
  description?: string
  category: string
  difficulty: 'easy' | 'medium' | 'hard'
  points: number
  lat?: number | null
  lng?: number | null
}

export async function createTask(supabase: Supabase, input: TaskInput): Promise<string> {
  const res = await invoke(supabase, 'create-task', input)
  return String(res.taskId)
}

export async function updateTask(
  supabase: Supabase,
  taskId: string,
  patch: Partial<TaskInput>,
): Promise<void> {
  await invoke(supabase, 'update-task', { taskId, patch })
}

export async function deleteTask(supabase: Supabase, taskId: string): Promise<void> {
  await invoke(supabase, 'delete-task', { taskId })
}

// Bulk task replacement: upserts by title, removes untitled-in-JSON tasks that
// have no submissions (tasks with submissions are never deleted server-side).
export async function replaceTasks(supabase: Supabase, tasks: TaskInput[]): Promise<{ inserted: number; updated: number; removed: number }> {
  const res = await invoke(supabase, 'replace-tasks', { tasks })
  return {
    inserted: Number(res.inserted ?? 0),
    updated: Number(res.updated ?? 0),
    removed: Number(res.removed ?? 0),
  }
}

export async function setFreeNames(supabase: Supabase, allow: boolean): Promise<void> {
  await invoke(supabase, 'set-free-names', { allowFreeNames: allow })
}
