import type { RosterPerson } from './config'
import type { Database } from './database.types'
import { callFn, getHostCode, HostOpError, type HostOpResponse } from './host'
import { serializeRefresh } from './refresh'
import type { Supabase } from './supabase'

type Tables = Database['public']['Tables']
type Turn = Pick<
  Tables['draft_state']['Row'],
  | 'cycle'
  | 'phase'
  | 'started_at'
  | 'turn_seq'
  | 'version'
  | 'current_team_id'
  | 'current_pick_index'
>
export type DraftTeam = Pick<
  Tables['teams']['Row'],
  'id' | 'name' | 'join_code' | 'color' | 'mascot_key' | 'captain_person_id'
>
export type DraftPerson = RosterPerson
export type DraftLogEntry = Pick<
  Tables['draft_log']['Row'],
  'seq' | 'team_id' | 'person_id' | 'action' | 'actor'
>
export interface DraftBoard {
  state: Turn
  pool: Pick<Tables['draft_pool']['Row'], 'person_id' | 'small_team'>[]
  log: DraftLogEntry[]
  people: DraftPerson[]
  teams: DraftTeam[]
}
export type DraftAction = 'draft-pick' | 'draft-skip' | 'draft-auto-pick' | 'start-draft'
export interface DraftReply extends HostOpResponse {
  status?: string
  seq?: number
  personId?: string | null
  teamId?: string | null
}

const READ_DEADLINE_MS = 2_000
const POLL_MS = 3_000
const ACTION_TIMEOUT_MS = 10_000
const DRAFT_TABLES = ['draft_state', 'draft_log', 'draft_order', 'draft_pool']
const TURN_COLUMNS =
  'cycle, phase, started_at, turn_seq, version, current_team_id, current_pick_index'
const STALE_TURN = 'The turn changed. Check who is picking before trying again.'
const NETWORK_FAILURE = 'Could not update the draft. Check your connection and try again.'
const PICK_FAILURES: Record<string, string> = {
  full: 'This team has no seat for that player. Try someone else.',
  flagged_spread: 'That player cannot join this team. Try someone else.',
  would_strand: 'That pick would leave someone without a seat. Try someone else.',
  not_in_pool: 'That player is no longer in the pool.',
  already_drafted: 'That player is already on a team.',
  not_turn: 'It is not your team’s turn to pick.',
  wrong_phase: 'The draft is not running right now.',
}
let subscriptions = 0

export function draftFailure(error: unknown, action: DraftAction) {
  const raw = error instanceof HostOpError && error.status !== undefined ? error.message : ''
  const code = /^([a-z_]+):/.exec(raw)?.[1] ?? null
  const message =
    code === 'stale_turn'
      ? STALE_TURN
      : action === 'draft-pick' && code !== null
        ? (PICK_FAILURES[code] ?? raw)
        : raw || NETWORK_FAILURE
  return { code, message, retryable: code === null }
}

export function draftMove(
  supabase: Supabase,
  personId: string,
  pickPersonId: string,
  turnSeq: number
) {
  return callFn<DraftReply>(
    supabase,
    { action: 'draft-pick', personId, pickPersonId, turnSeq },
    {},
    ACTION_TIMEOUT_MS
  )
}

export async function hostDraftAction(
  supabase: Supabase,
  action: Exclude<DraftAction, 'draft-pick'>,
  turnSeq?: number
) {
  const code = getHostCode()
  if (!code) throw new HostOpError('Unlock the host panel first.')
  return callFn<DraftReply>(
    supabase,
    turnSeq === undefined ? { action } : { action, turnSeq },
    { 'x-host-code': code },
    ACTION_TIMEOUT_MS
  )
}

export function seatReady(
  view: DraftBoard | null | undefined,
  personId: string | null,
  teamId: string | null
): boolean {
  if (teamId !== null) return true
  if (!view || !personId) return false
  return (view.people.find(({ id }) => id === personId)?.team_id ?? null) === null
}

export type DraftMode = 'captains' | 'ready' | 'live' | 'complete' | 'syncing' | 'loading'

export function draftScreen(
  store: DraftStore | undefined,
  personId: string | null,
  teamId: string | null
): DraftMode | null {
  const view = store?.view
  if (!store || !personId || store.owner !== personId || !view) return null
  if (view.state.phase === 'offers') return 'captains'
  if (view.state.phase === 'draft') return view.state.started_at ? 'live' : 'ready'
  if (view.state.phase !== 'complete' || !view.state.started_at) return null
  if (store.completionPending) return 'complete'
  return seatReady(view, personId, teamId) ? null : 'syncing'
}

export function watchDraft(supabase: Supabase, owner: string, inSession: () => boolean) {
  const stopped = new AbortController()
  const isCurrent = () => !stopped.signal.aborted && inSession()

  let latest: Turn | null = null
  let phase = $state<string | null>(null)
  let loaded = $state(false)
  let view = $state.raw<DraftBoard | null>(null)
  let failed = $state(false)
  let liveRun: string | null = null
  let completion = $state.raw<{ run: string; done: boolean } | null>(null)

  async function readTurn(signal: AbortSignal): Promise<Turn | null> {
    const { data, error } = await supabase
      .from('draft_state')
      .select(TURN_COLUMNS)
      .order('cycle', { ascending: false })
      .limit(1)
      .abortSignal(signal)
      .maybeSingle()
    if (error) throw error
    return data
  }

  async function readBoard(state: Turn, signal: AbortSignal): Promise<DraftBoard> {
    const [order, pool, log, teams, people] = await Promise.all([
      supabase
        .from('draft_order')
        .select('team_id, ordinal')
        .eq('cycle', state.cycle)
        .order('ordinal')
        .abortSignal(signal),
      supabase
        .from('draft_pool')
        .select('person_id, small_team')
        .eq('cycle', state.cycle)
        .abortSignal(signal),
      supabase
        .from('draft_log')
        .select('seq, team_id, person_id, action, actor')
        .eq('cycle', state.cycle)
        .order('seq')
        .abortSignal(signal),
      supabase
        .from('teams')
        .select('id, name, join_code, color, mascot_key, captain_person_id')
        .order('created_at')
        .abortSignal(signal),
      supabase
        .from('people')
        .select('id, name, team_id, small_team')
        .order('name')
        .abortSignal(signal),
    ])
    if (order.error || pool.error || log.error || teams.error || people.error)
      throw new Error('Draft board read failed')
    const byId = new Map(teams.data.map((team) => [team.id, team]))
    const orderedTeams = order.data.flatMap(({ team_id }) => {
      const team = byId.get(team_id)
      byId.delete(team_id)
      return team ? [team] : []
    })
    return {
      state,
      pool: pool.data,
      log: log.data,
      people: people.data,
      teams: [...orderedTeams, ...byId.values()],
    }
  }

  function accept(state: Turn | null, board: DraftBoard | null) {
    if (state) latest = state
    phase = state?.phase ?? null
    view = board
    loaded = true
    if (state?.phase === 'draft' && state.started_at) liveRun = state.started_at
    if (
      state?.phase === 'complete' &&
      state.started_at &&
      liveRun === state.started_at &&
      completion?.run !== state.started_at
    ) {
      completion = { run: state.started_at, done: false }
    }
  }

  async function load(signal: AbortSignal) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const state = await readTurn(signal)
      if (!state) return accept(null, null)
      if (
        latest &&
        (state.turn_seq < latest.turn_seq ||
          (state.turn_seq === latest.turn_seq && state.version < latest.version))
      )
        return
      if (state.phase !== 'offers' && state.phase !== 'draft' && state.phase !== 'complete')
        return accept(state, null)
      if (state.phase === 'complete' && view?.state.turn_seq === state.turn_seq)
        return accept(state, view)
      const board = await readBoard(state, signal)
      const end = await readTurn(signal)
      if (end?.turn_seq === state.turn_seq && end.version === state.version)
        return accept(state, board)
    }
    throw new Error('Draft changed while reading')
  }

  const refresh = serializeRefresh(async () => {
    if (!isCurrent()) return
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), READ_DEADLINE_MS)
    const cancel = () => deadline.abort()
    stopped.signal.addEventListener('abort', cancel)
    try {
      await load(deadline.signal)
      if (isCurrent()) failed = false
    } catch {
      if (isCurrent()) failed = true
    } finally {
      clearTimeout(timer)
      stopped.signal.removeEventListener('abort', cancel)
    }
  })

  const channel = supabase.channel(`draft:${owner}:${++subscriptions}`)
  for (const table of DRAFT_TABLES) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table }, refresh)
  }
  channel.subscribe((status) => {
    if (status === 'SUBSCRIBED') void refresh()
  })
  void refresh()
  const timer = setInterval(refresh, POLL_MS)

  return {
    owner,
    get phase() {
      return phase
    },
    get loaded() {
      return loaded
    },
    get view() {
      return view
    },
    get failed() {
      return failed
    },
    get completionPending() {
      return completion !== null && !completion.done && view?.state.started_at === completion.run
    },
    isCurrent,
    refresh,
    acknowledgeCompletion() {
      if (completion) completion = { run: completion.run, done: true }
    },
    stop() {
      stopped.abort()
      clearInterval(timer)
      void supabase.removeChannel(channel)
    },
  }
}

export type DraftStore = ReturnType<typeof watchDraft>
