import type { Supabase } from './supabase'
import type { MediaArchiveResult } from './mediaArchive'
import type { ResultsExport } from './results'

// Host ops all go through the `host-op` Edge Function, which holds the
// service-role key. The client authenticates with a shared host code sent in a
// header.

// #16: the host code persists in localStorage with a 1-hour sliding TTL, so a
// reload, a back-navigation, or a player-session change cannot re-lock the
// panel mid-game — host identity is independent of the player session. Every
// successful host op slides the window. The only clears are the explicit Lock
// button and a host-op 401 (stale or rotated code), which re-gates the panel
// instead of letting every later action fail. Ending the game does NOT clear
// it: the post-game export/reset flow still needs host ops.
const HOST_CODE_KEY = 'csh-host-code'
const HOST_CODE_TTL_MS = 60 * 60 * 1000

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

interface HostCodeRecord {
  code: string
  expiresAt: number
}

interface HostCodeStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

let memoryHostCode: HostCodeRecord | null = null

// Denied storage (Safari private mode) throws on access; Node tests have no
// localStorage at all. The in-memory mirror keeps this tab unlocked either way.
function hostStorage(): HostCodeStorage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function readStoredHostCode(): HostCodeRecord | null {
  const storage = hostStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(HOST_CODE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<HostCodeRecord> | null
    if (!parsed || typeof parsed.code !== 'string' || typeof parsed.expiresAt !== 'number')
      return null
    return { code: parsed.code, expiresAt: parsed.expiresAt }
  } catch {
    return null
  }
}

function writeStoredHostCode(record: HostCodeRecord | null): void {
  const storage = hostStorage()
  if (!storage) return
  try {
    if (record) storage.setItem(HOST_CODE_KEY, JSON.stringify(record))
    else storage.removeItem(HOST_CODE_KEY)
  } catch {
    // noop — the in-memory mirror still holds this tab's code
  }
}

// The live record: memory while unexpired, otherwise storage. An expired entry
// is deleted on sight so a stale code can never come back.
function liveHostCode(now: number): HostCodeRecord | null {
  if (memoryHostCode && memoryHostCode.expiresAt > now) return memoryHostCode
  memoryHostCode = null
  const stored = readStoredHostCode()
  if (!stored) return null
  if (stored.expiresAt <= now) {
    writeStoredHostCode(null)
    return null
  }
  memoryHostCode = stored
  return stored
}

export function getHostCode(now: number = Date.now()): string | null {
  return liveHostCode(now)?.code ?? null
}

// #40: how long the live code still has, for surfaces that must never
// outlast the login. The server caps its host-push deadline at this.
export function hostCodeRemainingMs(now: number = Date.now()): number | null {
  const live = liveHostCode(now)
  return live == null ? null : Math.max(0, live.expiresAt - now)
}

export function setHostCode(code: string, now: number = Date.now()): void {
  const record = { code, expiresAt: now + HOST_CODE_TTL_MS }
  memoryHostCode = record
  writeStoredHostCode(record)
}

// Called after a successful host op: the 1-hour window slides with use.
export function touchHostCode(now: number = Date.now()): void {
  const live = liveHostCode(now)
  if (live) setHostCode(live.code, now)
}

export function clearHostCode(): void {
  memoryHostCode = null
  writeStoredHostCode(null)
}

export interface HostOpResponse {
  ok: boolean
  error?: string
  [k: string]: unknown
}

export class HostOpError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string
  ) {
    super(message)
  }
}

export async function callFn<T extends HostOpResponse = HostOpResponse>(
  supabase: Supabase,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  timeout?: number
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
    const ctx = (error as { context?: { status?: number; json?: () => Promise<HostOpResponse> } })
      .context
    if (ctx?.json) {
      const body = await ctx.json().catch(() => null)
      if (body?.error) {
        throw new HostOpError(
          String(body.error),
          ctx.status,
          typeof body.code === 'string' ? body.code : undefined
        )
      }
    }
    throw new HostOpError(error.message || 'Host op failed', ctx?.status)
  }
  if (!data?.ok) throw new HostOpError(data?.error ?? 'Host op failed')
  return data as T
}

export async function invoke<T extends HostOpResponse = HostOpResponse>(
  supabase: Supabase,
  action: string,
  payload: object
): Promise<T> {
  const code = getHostCode()
  if (!code) throw new HostOpError('Host code missing — unlock the host panel first.')
  let result: T
  try {
    result = await callFn<T>(supabase, { action, ...payload }, { 'x-host-code': code })
  } catch (e) {
    // 401 means the code is stale or rotated: drop it so the panel re-gates
    // instead of every later action failing against a dead code.
    if (e instanceof HostOpError && e.status === 401) clearHostCode()
    throw e
  }
  touchHostCode()
  return result
}

// Player action (feed "flag for review") — routes through the Edge Function
// because RLS blocks anon `submissions.status` updates. No host code needed.
export async function flagSubmission(supabase: Supabase, submissionId: string): Promise<void> {
  await callFn(supabase, { action: 'flag', submissionId })
}

// Player action (P-1529): the quiz ballot. anon has no write path onto
// bonus_votes or vote_ballots, so the edge validates the session's person id,
// calls public.submit_ballot (which re-checks every pick and refuses a second
// ballot), and returns P17VO ("voting is not open") / P17VB ("ballot
// rejected") as `code` so the screen can say which. Contract:
// `submit-ballot { personId, picks: [{ bonusId, submissionId }] }`.
export async function submitBallot(
  supabase: Supabase,
  ballot: { personId: string; picks: { bonusId: string; submissionId: string }[] }
): Promise<void> {
  await callFn(supabase, { action: 'submit-ballot', ...ballot })
}

export interface OpenVotesResult {
  opened: number
  votesOpenAt: string | null
}

/** Host action (P-1529): open the ballot across every votable task. */
export async function openVotes(supabase: Supabase): Promise<OpenVotesResult> {
  const res = await invoke(supabase, 'open-votes', {})
  return {
    opened: typeof res.opened === 'number' ? res.opened : 0,
    votesOpenAt: typeof res.votesOpenAt === 'string' ? res.votesOpenAt : null,
  }
}

interface VoteRoundResult {
  bonusId: string
  taskId: string
  taskTitle: string
  awarded: boolean
  reason?: string
  submissionId?: string
  teamId?: string
  votes?: number
}

export interface CloseVotesResult {
  closed: number
  ballots: number
  results: VoteRoundResult[]
}

function voteRound(row: unknown): VoteRoundResult {
  const r = (row ?? {}) as Record<string, unknown>
  return {
    bonusId: String(r.bonusId ?? ''),
    taskId: String(r.taskId ?? ''),
    taskTitle: String(r.taskTitle ?? ''),
    awarded: Boolean(r.awarded),
    reason: typeof r.reason === 'string' ? r.reason : undefined,
    submissionId: typeof r.submissionId === 'string' ? r.submissionId : undefined,
    teamId: typeof r.teamId === 'string' ? r.teamId : undefined,
    votes: typeof r.votes === 'number' ? r.votes : undefined,
  }
}

/** Host action (P-1529): close the ballot and award every round. */
export async function closeVotes(supabase: Supabase): Promise<CloseVotesResult> {
  const res = await invoke(supabase, 'close-votes', {})
  const results = Array.isArray(res.results) ? res.results.map(voteRound) : []
  return {
    closed: typeof res.closed === 'number' ? res.closed : results.length,
    ballots: typeof res.ballots === 'number' ? res.ballots : 0,
    results,
  }
}

// Player action (P-1517): joining = resume-or-create on the identity key.
// The edge normalizes the name with the shared module and calls join_person;
// the response carries the person's id and current team (null for a fresh
// join). No roster, no join code, no free-name flag.
export interface JoinPersonResult {
  personId: string
  name: string
  teamId: string | null
  created: boolean
}

export async function joinPerson(supabase: Supabase, name: string): Promise<JoinPersonResult> {
  const res = await callFn(supabase, { action: 'join-person', name })
  return {
    personId: String(res.personId),
    name: String(res.name),
    teamId: res.teamId == null ? null : String(res.teamId),
    created: res.created === true,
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
    throw new HostOpError(
      "Couldn't contact host controls. Check your connection or server configuration."
    )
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
  personId: string | null
): Promise<void> {
  await invoke(supabase, 'set-captain', { teamId, personId })
}

export async function renameTeam(supabase: Supabase, teamId: string, name: string): Promise<void> {
  await invoke(supabase, 'rename-team', { teamId, name })
}

export async function stopGameClock(supabase: Supabase): Promise<void> {
  await invoke(supabase, 'clock-stop', {})
}

// Full game reset (owner decision): the stored seed snapshot is the source of
// truth. The edge action `reset-game` runs reset_stored_game, which wipes
// people/seats/offers/picks/scoring data, rebuilds teams/categories/tasks/
// bonuses from the saved config (names/mascots/colors return to their seeded
// values), clears the clock and start marker, and reopens trivia — all in one
// transaction behind the P-1526 export guard (409 results_not_exported unless
// force=true). After it the player rows are gone, so the caller signs this
// device out; `clock-reset` survives only for scripted/compat callers.
// The reset also runs the P-1566 media sweep after it commits; its summary
// rides back as `media` (a sweep failure never fails the reset).
export async function resetStoredGame(
  supabase: Supabase,
  force = false
): Promise<MediaArchiveResult | null> {
  const res = await invoke<HostOpResponse & { media?: unknown }>(supabase, 'reset-game', { force })
  const media = res.media as Partial<MediaArchiveResult> | null | undefined
  if (!media || typeof media.moved !== 'number') return null
  return {
    folder: media.folder ?? null,
    moved: media.moved,
    failed: Array.isArray(media.failed) ? media.failed : [],
    files: Array.isArray(media.files) ? media.files : [],
  }
}

export async function exportResults(supabase: Supabase): Promise<ResultsExport> {
  const res = await invoke<HostOpResponse & { results: ResultsExport }>(
    supabase,
    'export-results',
    {}
  )
  return res.results
}

export async function acknowledgeResultsExport(
  supabase: Supabase,
  fingerprint: string
): Promise<void> {
  await invoke(supabase, 'acknowledge-results-export', { fingerprint })
}

// P-1566/P-1567: sweep the evidence buckets into one dated archive folder and
// return that folder's object list for the phone download. The reset runs the
// same sweep itself, so this action is the Download media path and a manual
// top-up; it never touches results, the clock, or the P-1526 guard.
export async function archiveMedia(supabase: Supabase): Promise<MediaArchiveResult> {
  const res = await invoke<HostOpResponse & Partial<MediaArchiveResult>>(
    supabase,
    'archive-media',
    {}
  )
  // A sweep that failed outright carries no summary; surface it instead of
  // silently reporting an empty archive (P-1566 review: the host must see it).
  if (typeof res.error === 'string' && res.error) throw new HostOpError(res.error)
  return {
    folder: res.folder ?? null,
    moved: typeof res.moved === 'number' ? res.moved : 0,
    failed: Array.isArray(res.failed) ? res.failed : [],
    files: Array.isArray(res.files) ? res.files : [],
  }
}

export interface GameLimits {
  soft: number
  hard: number
}

// Host-configurable time limits. Editable pre-game only (409 once the clock
// starts); to change them mid-cycle, restart via scoring-start, which carries
// the new settings atomically with the fresh game_start and wipes the
// previous game's records. P-1586: the Frostbyte cadence rides the same lock.
export async function setLimits(
  supabase: Supabase,
  soft: number,
  hard: number,
  testMode?: boolean,
  frostbyteIntervalMinutes?: number
): Promise<void> {
  await invoke(supabase, 'set-limits', {
    softLimitMinutes: soft,
    hardLimitMinutes: hard,
    testMode,
    ...(frostbyteIntervalMinutes != null ? { frostbyteIntervalMinutes } : {}),
  })
}

export interface InsertBonusInput {
  name: string
  description?: string
  points: number
  ruleType: 'sweep_category' | 'manual' | 'vote'
  config?: Record<string, unknown>
  active?: boolean
}

export async function insertBonus(supabase: Supabase, input: InsertBonusInput): Promise<string> {
  const res = await invoke(supabase, 'insert-bonus', { ...input })
  return String(res.bonusId)
}

export async function awardBonus(
  supabase: Supabase,
  award: { bonusId: string; teamId: string; submissionId?: string | null }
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
  patch: Record<string, unknown>
): Promise<void> {
  await invoke(supabase, 'update-bonus', { bonusId, patch })
}

// -------------------------------------------------------------------------
// Setup (P-1452): teams, roster, pairs, categories, tasks. All go through
// host-op with the host code. Person identity: adding a person is the
// player-side join-person (host.ts joinPerson); renaming is the pre-game
// rename-person gate — identity (name_key) is immutable after game start.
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
  patch: { color?: string; name?: string | null; joinCode?: string }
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
// force=true clears the onboarding chain (P-1519) before the mutation —
// the server refuses team changes while offers/draft run or a live game
// clock runs (409); the force path stops the clock and clears pending
// evidence reservations in the same transaction.
export async function setTeamCount(
  supabase: Supabase,
  count: number,
  force = false
): Promise<SetTeamCountResult> {
  const res = await invoke(supabase, 'set-team-count', { count, ...(force ? { force: true } : {}) })
  return {
    added: Number(res.added ?? 0),
    removed: Number(res.removed ?? 0),
    joinCodes: Array.isArray(res.joinCodes) ? (res.joinCodes as string[]) : [],
    removedCodes: Array.isArray(res.removedCodes) ? (res.removedCodes as string[]) : [],
  }
}

// Pre-game rename (P-1517 owner amendment #1): name and name_key update
// atomically through the shared normalization; a taken key is a 409, and
// the rename hard-blocks once the game starts.
export async function renamePerson(
  supabase: Supabase,
  personId: string,
  name: string
): Promise<void> {
  await invoke(supabase, 'rename-person', { personId, name })
}

export async function deletePerson(supabase: Supabase, personId: string): Promise<void> {
  await invoke(supabase, 'delete-person', { personId })
}

export interface CreateCategoryInput {
  name: string
  displayOrder?: number
}

export async function createCategory(
  supabase: Supabase,
  input: CreateCategoryInput
): Promise<string> {
  const res = await invoke(supabase, 'create-category', input)
  return String(res.categoryId)
}

export async function updateCategory(
  supabase: Supabase,
  categoryId: string,
  patch: { name?: string; displayOrder?: number }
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
  /** P-1527 task roles (snake_case = the server payload shape). */
  is_return?: boolean
  first_team?: boolean
  votable?: boolean
}

export async function createTask(supabase: Supabase, input: TaskInput): Promise<string> {
  const res = await invoke(supabase, 'create-task', input)
  return String(res.taskId)
}

export async function updateTask(
  supabase: Supabase,
  taskId: string,
  patch: Partial<TaskInput>
): Promise<void> {
  await invoke(supabase, 'update-task', { taskId, patch })
}

export async function deleteTask(supabase: Supabase, taskId: string): Promise<void> {
  await invoke(supabase, 'delete-task', { taskId })
}

// Bulk task replacement: upserts by title, removes untitled-in-JSON tasks that
// have no submissions (tasks with submissions are never deleted server-side).
export async function replaceTasks(
  supabase: Supabase,
  tasks: TaskInput[]
): Promise<{ inserted: number; updated: number; removed: number }> {
  const res = await invoke(supabase, 'replace-tasks', { tasks })
  return {
    inserted: Number(res.inserted ?? 0),
    updated: Number(res.updated ?? 0),
    removed: Number(res.removed ?? 0),
  }
}

// -------------------------------------------------------------------------
// P-1527 scoring mechanic. One appended block: the start marker is
// captured at clock start (the host phone's position), scoring settings
// carry maxPenalty alongside the pre-game locked limits, and the
// is_return / first_team task flags ride their own action (create-task
// accepts them in its task shape; update-task keeps its separate patch).
// -------------------------------------------------------------------------

export interface StartMarkerInput {
  lat: number
  lng: number
  accuracy?: number | null
}

// Clock start WITH the start marker (P-1527): the caller captures the
// host phone's lowest-effort position BEFORE calling; a failed capture
// never reaches here (the host UI blocks the start instead). Optional
// limits + maxPenalty apply atomically with the fresh game_start.
//
// A restart (force=true) is a NEW game: the server wipes the previous
// game's records in the same transaction (H1 owner decision). The P-1526
// export guard refuses an ended, unexported game with `results_not_exported`
// unless the host explicitly bypasses it (bypassExportGuard), which the UI
// only offers after showing the loss. Server contract: `scoring-start`.
export async function startGameClockWithMarker(
  supabase: Supabase,
  input: {
    force?: boolean
    bypassExportGuard?: boolean
    limits?: { soft: number; hard: number }
    maxPenalty?: number
    testMode?: boolean
    marker: StartMarkerInput
  }
): Promise<void> {
  await invoke(supabase, 'scoring-start', {
    force: input.force === true,
    ...(input.bypassExportGuard ? { bypassExportGuard: true } : {}),
    ...(input.limits
      ? { softLimitMinutes: input.limits.soft, hardLimitMinutes: input.limits.hard }
      : {}),
    ...(input.maxPenalty != null ? { maxPenalty: input.maxPenalty } : {}),
    testMode: input.testMode,
    startLat: input.marker.lat,
    startLng: input.marker.lng,
    ...(input.marker.accuracy != null ? { startAccuracy: input.marker.accuracy } : {}),
  })
}

// Pre-game scoring settings (P-1527): soft/hard/maxPenalty under the same
// lock as set-limits — editable only before the clock starts. P-1586 adds the
// Frostbyte cadence to the same atomic save.
export async function setScoringSettings(
  supabase: Supabase,
  settings: {
    soft: number
    hard: number
    maxPenalty: number
    testMode: boolean
    frostbyteIntervalMinutes?: number
  }
): Promise<void> {
  await invoke(supabase, 'set-scoring-settings', {
    softLimitMinutes: settings.soft,
    hardLimitMinutes: settings.hard,
    maxPenalty: settings.maxPenalty,
    testMode: settings.testMode,
    ...(settings.frostbyteIntervalMinutes != null
      ? { frostbyteIntervalMinutes: settings.frostbyteIntervalMinutes }
      : {}),
  })
}

// Per-task flags (P-1527): is_return marks the return-to-start task
// (150 m GPS validation, flagged on mismatch) and first_team enables the
// 20% first-approved-submission award. Refused once the task has
// submissions (frozen, same rule as update-task).
export async function setTaskFlags(
  supabase: Supabase,
  taskId: string,
  flags: { isReturn?: boolean; firstTeam?: boolean }
): Promise<void> {
  await invoke(supabase, 'set-task-flags', { taskId, ...flags })
}

// Frostbyte test post (P-1550, GH #41): one narrator post with known-good
// content so the admin panel can check the feed card, the in-app alert, and
// push without an LLM call. Server contract: `frostbyte-test`.
export async function sendFrostbyteTest(supabase: Supabase): Promise<void> {
  await invoke(supabase, 'frostbyte-test', {})
}
