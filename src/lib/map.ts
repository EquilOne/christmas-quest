import type { Supabase } from './supabase'
import type { TaskRow, TeamRow, SubmissionRow } from './config'
import { colorHex, teamDisplayName, teamInk } from './config'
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
  tasks: TaskRow[]
  submissions: SubmissionRow[]
  startMarker: StartMarker | null
}

export async function fetchMapSnapshot(sb: Supabase): Promise<MapSnapshot | null> {
  const [teams, tasks, subs, gs] = await Promise.all([
    pagedTable<TeamRow>(sb, 'teams'),
    pagedTable<TaskRow>(sb, 'tasks'),
    pagedTable<SubmissionRow>(sb, 'submissions'),
    getGameState(sb),
  ])
  if (teams.error || tasks.error || subs.error) return null
  return {
    teams: teams.data ?? [],
    tasks: tasks.data ?? [],
    submissions: subs.data ?? [],
    // A clock read failure hides the star; it must never hide the map.
    startMarker:
      gs.status === 'ok' && gs.startMarker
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
// don't count as check-ins. GPS is display data everywhere except the return
// task, whose status (not its coordinates) is decided server-side.
function isCheckIn(s: SubmissionRow): boolean {
  return s.status === 'approved' || s.status === 'flagged'
}

export function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function teamInitial(team: TeamRow | undefined): string {
  if (!team) return '?'
  const name = team.name?.trim()
  const label = name || teamDisplayName({ color: team.color }).replace(/^Team\s+/, '')
  return label.match(/\p{L}/u)?.[0].toUpperCase() ?? '?'
}

export interface CheckIn {
  id: string
  lat: number
  lng: number
  createdAt: string
  flagged: boolean
  personName: string
  taskTitle: string
  category: string
  teamName: string
  teamHex: string
  teamInitial: string
  // True when the viewer is seated on this check-in's team; a null viewer
  // team matches nothing.
  isOwn: boolean
}

export function buildCheckIns(snap: MapSnapshot, teamId: string | null = null): CheckIn[] {
  const teamById = new Map(snap.teams.map((t) => [t.id, t]))
  const taskById = new Map(snap.tasks.map((t) => [t.id, t]))
  const out: CheckIn[] = []
  for (const s of snap.submissions) {
    if (!isCheckIn(s)) continue
    const lat = asCoord(s.lat)
    const lng = asCoord(s.lng)
    if (lat === null || lng === null) continue
    const team = teamById.get(s.team_id)
    const task = taskById.get(s.task_id)
    out.push({
      id: s.id,
      lat,
      lng,
      createdAt: s.created_at,
      flagged: s.status === 'flagged',
      personName: s.person_name,
      taskTitle: task?.title ?? 'Task',
      category: task?.category ?? '',
      teamName: teamDisplayName(team ?? {}),
      teamHex: colorHex(team ?? {}),
      teamInitial: teamInitial(team),
      isOwn: teamId !== null && s.team_id === teamId,
    })
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

export function pillMarkup(c: CheckIn): string {
  const label = `${c.isOwn ? 'Your team, ' : ''}${c.teamName}: ${c.taskTitle}${c.flagged ? ' (flagged)' : ''}`
  return `<button type="button" class="map-pill${c.flagged ? ' is-flagged' : ''}${c.isOwn ? ' is-own' : ''}" data-check-in="${escapeHtml(c.id)}" aria-expanded="false" aria-label="${escapeHtml(label)}" style="--team:${escapeHtml(c.teamHex)};--team-ink:${teamInk(c.teamHex)}"><span class="map-pill-icon" data-pill-icon aria-hidden="true"></span><span class="map-pill-team" aria-hidden="true">${escapeHtml(c.teamInitial)}</span>${c.isOwn ? '<span class="map-pill-own" aria-hidden="true">You</span>' : ''}</button>`
}

export interface TeamPath {
  team: TeamRow
  label: string
  hex: string
  // All GPS check-in points, ordered by submission created_at.
  points: [number, number][]
  // Newest check-in point: the tiles-failed fallback lists it with a link.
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
      a.created_at.localeCompare(b.created_at)
    )
    const points: [number, number][] = subs.map((s) => [asCoord(s.lat)!, asCoord(s.lng)!])
    const lastSub = subs[subs.length - 1] ?? null
    paths.push({
      team,
      label: teamDisplayName(team),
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
// check-ins missed while offline aren't lost. Teams and tasks label the pills,
// so they resync the map too. Returns an unsubscribe fn.
export function subscribeMap(sb: Supabase, h: MapRealtimeHandlers): () => void {
  let connected = false

  const channel = sb
    .channel('map')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'submissions' }, h.onResync)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'teams' }, h.onResync)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, h.onResync)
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
