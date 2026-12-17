// P-1620: crash reporting is deliberately not part of the entry chunk. Sentry
// is ~170 kB of JS that a phone would otherwise download before it can tap
// Join, so the SDK is imported only after the first screen has painted. Errors
// raised before that are held here (a few hundred bytes) and forwarded once it
// is up.
const dsn = import.meta.env.VITE_SENTRY_DSN?.trim()

// A broken screen can throw in a loop; the queue is a courtesy for the first
// moments of a load, not a backlog.
const EARLY_LIMIT = 5
let early: unknown[] = []
let report: ((error: unknown) => void) | null = null

function remember(error: unknown) {
  if (report) report(error)
  else if (early.length < EARLY_LIMIT) early.push(error)
}

function onError(event: ErrorEvent) {
  remember(event.error ?? event.message)
}

function onRejection(event: PromiseRejectionEvent) {
  remember(event.reason)
}

async function init() {
  const { captureException, init: initSdk } = await import('./sentry-sdk')
  initSdk({
    dsn,
    environment: import.meta.env.MODE,
    release: import.meta.env.VITE_BUILD_ID || undefined,
    // Crash reporting only: no tracing and no replay. Nobody reads traces for a
    // game that runs once a year, and every integration is bytes and CPU on a
    // phone in the cold. The default integrations (global handlers, breadcrumbs,
    // dedupe) stay, so uncaught errors and rejections are still captured.
    tracesSampleRate: 0,
  })
  window.removeEventListener('error', onError)
  window.removeEventListener('unhandledrejection', onRejection)
  report = (error) => captureException(error)
  const queued = early
  early = []
  for (const error of queued) report(error)
}

function whenIdle(task: () => void) {
  // iOS Safari has no requestIdleCallback; scheduling without the fallback
  // would drop the init entirely on the phones this app is built for.
  if (typeof window.requestIdleCallback === 'function')
    window.requestIdleCallback(task, { timeout: 3000 })
  else setTimeout(task, 1500)
}

// Called after mount. Two frames put the first paint of the join screen ahead
// of even the request for the SDK.
export function startErrorReporting() {
  if (!dsn) return
  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)
  requestAnimationFrame(() => requestAnimationFrame(() => whenIdle(() => void init())))
}
