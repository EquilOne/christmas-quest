import type { Database } from './database.types'
import { serializeRefresh } from './refresh'
import type { Supabase } from './supabase'

type Tables = Database['public']['Tables']
type Turn = Pick<Tables['draft_state']['Row'],
  'cycle' | 'phase' | 'started_at' | 'turn_seq' | 'version' | 'current_team_id' | 'current_pick_index'>
export type DraftTeam = Pick<Tables['teams']['Row'], 'id' | 'name' | 'join_code' | 'color' | 'captain_person_id'>
export type DraftPerson = Pick<Tables['people']['Row'], 'id' | 'name' | 'team_id'>

export function watchDraft(supabase: Supabase, personId: string, inSession: () => boolean) {
  const controller = new AbortController()
  const signal = controller.signal
  const isCurrent = () => !signal.aborted && inSession()
  const readTurn = () => supabase.from('draft_state')
    .select('cycle, phase, started_at, turn_seq, version, current_team_id, current_pick_index')
    .order('cycle', { ascending: false }).limit(1).abortSignal(signal).maybeSingle()

  let latest: Turn | null = null
  let phase = $state<string | null>(null)
  let view = $state.raw<Awaited<ReturnType<typeof readBoard>> | null>(null)
  let failed = $state(false)

  async function readBoard(state: Turn) {
    const [order, pool, log, teams, people] = await Promise.all([
      supabase.from('draft_order').select('team_id, ordinal').eq('cycle', state.cycle).order('ordinal').abortSignal(signal),
      supabase.from('draft_pool').select('person_id, small_team').eq('cycle', state.cycle).abortSignal(signal),
      supabase.from('draft_log').select('seq, team_id, person_id, action, actor').eq('cycle', state.cycle).order('seq').abortSignal(signal),
      supabase.from('teams').select('id, name, join_code, color, captain_person_id').order('created_at').abortSignal(signal),
      supabase.from('people').select('id, name, team_id').order('name').abortSignal(signal),
    ])
    if (order.error || pool.error || log.error || teams.error || people.error) throw new Error('Draft board read failed')
    const byId = new Map(teams.data.map((team) => [team.id, team]))
    const orderedTeams = order.data.flatMap(({ team_id }) => {
      const team = byId.get(team_id)
      byId.delete(team_id)
      return team ? [team] : []
    })
    return { state, pool: pool.data, log: log.data, people: people.data, teams: [...orderedTeams, ...byId.values()] }
  }

  const refresh: () => Promise<void> = serializeRefresh(async () => {
    if (!isCurrent()) return
    try {
      const { data: state, error } = await readTurn()
      if (!isCurrent()) return
      if (error) throw error
      if (state && latest && (state.turn_seq < latest.turn_seq ||
        (state.turn_seq === latest.turn_seq && state.version < latest.version))) return
      if (!state || (state.phase !== 'draft' && state.phase !== 'complete')) {
        latest = state ?? latest
        view = null
        phase = state?.phase ?? null
      } else if (state.phase !== 'complete' || view?.state.turn_seq !== state.turn_seq) {
        if (!view) phase = state.phase
        const board = await readBoard(state)
        const { data: end, error: endError } = await readTurn()
        if (!isCurrent()) return
        if (endError) throw endError
        if (!end || end.turn_seq !== state.turn_seq || end.version !== state.version) {
          void refresh()
          return
        }
        latest = state
        view = board
        phase = state.phase
      }
      failed = false
    } catch {
      if (isCurrent()) failed = true
    }
  })

  const channel = supabase.channel(`draft:${personId}`)
  for (const table of ['draft_state', 'draft_log', 'draft_order', 'draft_pool']) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table }, refresh)
  }
  channel.subscribe((status) => {
    if (status === 'SUBSCRIBED') void refresh()
  })
  void refresh()
  const timer = setInterval(refresh, 3_000)

  return {
    personId,
    get phase() { return phase },
    get view() { return view },
    get failed() { return failed },
    refresh,
    isCurrent,
    stop() {
      controller.abort()
      clearInterval(timer)
      void supabase.removeChannel(channel)
    },
  }
}

export type DraftStore = ReturnType<typeof watchDraft>
