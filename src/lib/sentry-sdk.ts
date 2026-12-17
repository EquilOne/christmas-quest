// P-1620: the only module that statically imports the Sentry SDK. It exists so
// the SDK graph is tree-shaken the way a static import would be (a bare
// `await import('@sentry/svelte')` keeps replay, feedback and web-vitals in the
// chunk), while the dynamic edge from errorReporting.ts keeps the whole thing
// out of the entry chunk. Re-export exactly what the loader uses.
export { captureException, init } from '@sentry/svelte'
