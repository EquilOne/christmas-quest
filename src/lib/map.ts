import type { Supabase } from './supabase'
import type { TeamRow, SubmissionRow } from './config'
import { colorHex, colorName } from './config'
import { pagedTable } from './paged'
import { getGameState } from './game'

// Map shows only where teams checked in (submission GPS). Tasks have no
// predetermined locations on the map. The P-1527 start marker is the host
// phone's position captured at clock start — the return task's anchor,
// shown as a small star (additive; nothing else on the map moved).
export interface StartMarker {
  lat: number
  lng: number
}

export interface MapSnapshot {
  teams: TeamRow[]
  submissions: SubmissionRow[]
  startMarker: StartMarker | null
}

export async function fetchMapSnapshot(sb: Supabase): Promise<MapSnapshot | null> {
  const [teams, subs, gs] = await Promise.all([
    pagedTable<TeamRow>(sb, 'teams'),
    pagedTable<SubmissionRow>(sb, 'submissions'),
    getGameState(sb),
  ])
  if (teams.error || subs.error) return null
  return {
    teams: teams.data ?? [],
    submissions: subs.data ?? [],
    // A clock read failure hides the star; it must never hide the map.
    startMarker: gs.status === 'ok' && gs.startMarker
      ? { lat: gs.startMarker.lat, lng: gs.startMarker.lng }
      : null,
  }
}

// Postgres numeric columns arrive as strings through PostgREST; normalize.
export function asCoord(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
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
  onResync: () => void
  onConnected: (connected: boolean) => void
}

// Realtime for the map screen — mirrors feed.ts's subscribe approach: single
// channel over the supabase_realtime publication, resync after reconnect so
// check-ins missed while offline aren't lost. Submissions only: tasks and
// teams are static during the game. Returns an unsubscribe fn.
export function subscribeMap(sb: Supabase, h: MapRealtimeHandlers): () => void {
  let connected = false

  const channel = sb
    .channel('map')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'submissions' },
      h.onResync,
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        if (!connected) {
          connected = true
          h.onConnected(true)
        }
        h.onResync()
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
