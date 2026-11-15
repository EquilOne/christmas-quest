import type { Supabase } from './supabase'
import type { TaskRow, TeamRow, SubmissionRow } from './config'
import { colorHex, colorName } from './config'

export interface MapSnapshot {
  tasks: TaskRow[]
  teams: TeamRow[]
  submissions: SubmissionRow[]
}

export async function fetchMapSnapshot(sb: Supabase): Promise<MapSnapshot | null> {
  const [tasks, teams, subs] = await Promise.all([
    sb.from('tasks').select('*'),
    sb.from('teams').select('*'),
    sb.from('submissions').select('*').order('created_at'),
  ])
  if (tasks.error || teams.error || subs.error) return null
  return {
    tasks: tasks.data ?? [],
    teams: teams.data ?? [],
    submissions: subs.data ?? [],
  }
}

// Postgres numeric columns arrive as strings through PostgREST; normalize.
export function asCoord(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export interface CategoryStyle {
  icon: string
  color: string
  label: string
}

export const CATEGORY_STYLE: Record<string, CategoryStyle> = {
  fetch: { icon: '🎁', color: '#b45309', label: 'Fetch' },
  landmark: { icon: '📍', color: '#0e7490', label: 'Landmark' },
  action: { icon: '🎬', color: '#7c3aed', label: 'Action' },
}

export function categoryStyle(category: string): CategoryStyle {
  return CATEGORY_STYLE[category] ?? { icon: '📌', color: '#374151', label: 'Task' }
}

// Tasks with pins only (lat/lng nullable per data model).
export interface TaskPin {
  task: TaskRow
  lat: number
  lng: number
}

export function buildPins(tasks: TaskRow[]): TaskPin[] {
  const pins: TaskPin[] = []
  for (const task of tasks) {
    const lat = asCoord(task.lat)
    const lng = asCoord(task.lng)
    if (lat !== null && lng !== null) pins.push({ task, lat, lng })
  }
  return pins
}

// Check-ins = submissions with GPS, in created_at order. Rejected submissions
// don't count as check-ins (status stays display-only — still no geo-fence).
function isCheckIn(s: SubmissionRow): boolean {
  return s.status === 'approved' || s.status === 'flagged'
}

export interface TeamPath {
  team: TeamRow
  label: string
  hex: string
  // All GPS check-in points, ordered by submission created_at.
  points: [number, number][]
  // Last check-in (drives the team marker).
  last: [number, number] | null
  lastSubmission: SubmissionRow | null
}

export function buildTeamPaths(snap: MapSnapshot): TeamPath[] {
  const byTeam = new Map<string, SubmissionRow[]>()
  for (const s of snap.submissions) {
    if (!isCheckIn(s)) continue
    if (asCoord(s.lat) === null || asCoord(s.lng) === null) continue
    const list = byTeam.get(s.team_id)
    if (list) list.push(s)
    else byTeam.set(s.team_id, [s])
  }
  const teamsById = new Map(snap.teams.map((t) => [t.id, t]))
  const paths: TeamPath[] = []
  for (const team of snap.teams) {
    const subs = (byTeam.get(team.id) ?? []).sort((a, b) =>
      a.created_at.localeCompare(b.created_at),
    )
    const points: [number, number][] = subs.map((s) => [asCoord(s.lat)!, asCoord(s.lng)!])
    const lastSub = subs[subs.length - 1] ?? null
    paths.push({
      team,
      label: colorName(team),
      hex: colorHex(team),
      points,
      last: points.length ? points[points.length - 1] : null,
      lastSubmission: lastSub,
    })
  }
  return paths
}

export interface MapRealtimeHandlers {
  onSubmissionInsert: (row: SubmissionRow) => void
  onSubmissionUpdate: (row: SubmissionRow) => void
  onResync: () => void
  onConnected: (connected: boolean) => void
}

// Realtime for the map screen — mirrors feed.ts's subscribe approach: single
// channel over the supabase_realtime publication, resync after reconnect so
// check-ins missed while offline aren't lost. Submissions only: tasks and
// teams are static during the game. Returns an unsubscribe fn.
export function subscribeMap(sb: Supabase, h: MapRealtimeHandlers): () => void {
  let everSubscribed = false
  let connected = false

  const channel = sb
    .channel('map')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'submissions' },
      (payload) => {
        const row = payload.new as unknown as SubmissionRow
        if (!row?.id) return
        if (payload.eventType === 'INSERT') h.onSubmissionInsert(row)
        else if (payload.eventType === 'UPDATE') h.onSubmissionUpdate(row)
      },
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        const first = !everSubscribed
        everSubscribed = true
        if (!connected) {
          connected = true
          h.onConnected(true)
        }
        if (!first) h.onResync()
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        if (connected) {
          connected = false
          h.onConnected(false)
        }
      }
    })

  return () => {
    void sb.removeChannel(channel)
  }
}
