import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'
import { startErrorReporting } from './lib/errorReporting'

const app = mount(App, { target: document.getElementById('app')! })

// P-1620: after mount, so the join screen paints before Sentry is fetched.
startErrorReporting()

export default app
