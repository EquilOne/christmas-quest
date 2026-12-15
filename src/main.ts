import * as Sentry from '@sentry/svelte'
import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'

const dsn = import.meta.env.VITE_SENTRY_DSN
if (dsn) {
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    release: import.meta.env.VITE_BUILD_ID || undefined,
    integrations: [Sentry.browserTracingIntegration()],
    tracesSampleRate: import.meta.env.PROD ? 0.1 : 1.0,
  })
}

const app = mount(App, { target: document.getElementById('app')! })

export default app
