// Base-safe hash routes (P-1509): pure helpers, no router dependency.
//
// Hash routes live after the document URL's path, so they work unchanged
// under any base (GitHub Pages subpath, nested fixture /quest/, file copy):
// `location.href` stays `<base>#/feed` and every relative asset resolved via
// BASE_URL keeps working. Nothing here constructs a path URL — routeToHash
// returns a hash fragment only.
//
//   #/tasks            task list (default view)
//   #/tasks/<id>       task detail (one task)
//   #/feed             feed
//   #/map              map
//   #/scoreboard       scoreboard
//   #/team             team card
//   #/draft            live draft (phase-gated: only while a draft runs;
//                      otherwise the phase-driven view wins and the hash is
//                      reconciled on exit)
//
// Welcome / player pool / trivia / captain offer are phase-driven, not
// routable; they still get a document title (see routeTitleForView).

export type RouteName =
  | 'tasks'
  | 'feed'
  | 'map'
  | 'scoreboard'
  | 'team'
  | 'draft'
  | 'task-detail'

export interface AppRoute {
  name: RouteName
  // Set only for 'task-detail'.
  taskId?: string
}

export const DEFAULT_ROUTE: AppRoute = { name: 'tasks' }

const PLAIN: RouteName[] = ['tasks', 'feed', 'map', 'scoreboard', 'team', 'draft']

// Parse a location.hash value into a route. Returns null for an invalid
// hash (caller falls back to DEFAULT_ROUTE); an empty hash (first visit, no
// route yet) also yields the default view without rewriting the URL.
export function parseHash(hash: string): AppRoute | null {
  let h = hash || ''
  if (h.startsWith('#')) h = h.slice(1)
  // Tolerate a query inside the hash (#/tasks?join=1): routing ignores it.
  const q = h.indexOf('?')
  if (q !== -1) h = h.slice(0, q)
  // Tolerate a single trailing slash (#/tasks/).
  if (h.length > 1 && h.endsWith('/')) h = h.slice(0, -1)
  if (h === '' || h === '/') return { ...DEFAULT_ROUTE }
  if (!h.startsWith('/')) return null
  const segments = h.slice(1).split('/')
  if (segments.length === 1) {
    const name = segments[0] as RouteName
    if ((PLAIN as string[]).includes(name)) return { name }
    return null
  }
  if (segments.length === 2 && segments[0] === 'tasks') {
    const raw = segments[1]
    if (!raw) return null
    let taskId: string
    try {
      taskId = decodeURIComponent(raw)
    } catch {
      return null
    }
    if (!taskId) return null
    return { name: 'task-detail', taskId }
  }
  return null
}

export function routeToHash(route: AppRoute): string {
  if (route.name === 'task-detail') return `#/tasks/${encodeURIComponent(route.taskId ?? '')}`
  return `#/${route.name}`
}

// Task ids are Postgres uuids. A malformed id (manual URL edit, truncated
// share link) would otherwise reach PostgREST and come back as a 22P02
// invalid-uuid error, which reads like a connectivity failure. Reject it
// before the query so the caller can say "not found" and return to the list.
const TASK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isTaskId(value: string): boolean {
  return TASK_ID_RE.test(value)
}

const APP_SUFFIX = ' — Christmas Quest'

// document.title for a routable view. The task-detail title needs the task's
// display title; pass the task title (or omit while the task is loading).
export function routeTitle(route: AppRoute, taskTitle?: string): string {
  switch (route.name) {
    case 'task-detail':
      return `${taskTitle?.trim() ? taskTitle.trim() : 'Task'}${APP_SUFFIX}`
    case 'tasks':
      return `Tasks${APP_SUFFIX}`
    case 'feed':
      return `Feed${APP_SUFFIX}`
    case 'map':
      return `Map${APP_SUFFIX}`
    case 'scoreboard':
      return `Scoreboard${APP_SUFFIX}`
    case 'team':
      return `My team${APP_SUFFIX}`
    case 'draft':
      return `Draft${APP_SUFFIX}`
  }
}

// document.title for a phase-driven view (not routable, still titled).
export const PHASE_TITLES = {
  welcome: `Welcome${APP_SUFFIX}`,
  pool: `Player pool${APP_SUFFIX}`,
  trivia: `Trivia${APP_SUFFIX}`,
  offer: `Captain offer${APP_SUFFIX}`,
  hostSetup: `Host setup${APP_SUFFIX}`,
  loading: `Loading${APP_SUFFIX}`,
  setup: `Setup needed${APP_SUFFIX}`,
} as const
