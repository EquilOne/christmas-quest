<script lang="ts">
  import type { TeamInfo } from '../lib/config'
  import { joinTeam, validateTeamCode } from '../lib/join'
  import { normalizePersonName } from '../../supabase/functions/_shared/person-name.ts'
  import type { Supabase } from '../lib/supabase'

  let { supabase, onjoined }: { supabase: Supabase; onjoined: (team: TeamInfo, person: { id: string; name: string }) => void } = $props()

  let step = $state<'code' | 'name'>('code')
  let code = $state('')
  let name = $state('')
  let busy = $state(false)
  let error = $state<string | null>(null)

  // Local shape check (same shared rule the edge applies) — fast feedback
  // only; the edge re-normalizes authoritatively.
  const nameProblem = $derived.by(() => {
    if (!name.trim()) return null
    return normalizePersonName(name) ? null : "Names are 1–40 letters, numbers, spaces, or ' . - — nothing else."
  })

  async function submitCode(e: SubmitEvent) {
    e.preventDefault()
    if (busy) return
    error = null
    busy = true
    const result = await validateTeamCode(code)
    busy = false
    if (!result.ok) {
      error = result.message
      return
    }
    code = result.team.join_code
    step = 'name'
  }

  async function submitName(e: SubmitEvent) {
    e.preventDefault()
    if (busy) return
    error = null
    busy = true
    const result = await joinTeam(code, name)
    busy = false
    if (result.ok) {
      onjoined(result.team, { id: result.personId, name: result.personName })
    } else {
      error = result.message
      if (/No team with code/.test(result.message)) step = 'code'
    }
  }

  function back() {
    error = null
    step = 'code'
  }
</script>

<main class="screen">
  {#if step === 'code'}
    <form class="card hero" onsubmit={submitCode}>
      <img class="hero-logo" src="{import.meta.env.BASE_URL}cq_logo.webp" width="96" height="96" alt="" />
      <h1>Christmas Quest</h1>
      <p class="muted">Enter your team's 4-letter code to join.</p>
      <label class="code-label" for="team-code">Team code</label>
      <input
        id="team-code"
        class="code-input"
        type="text"
        autocomplete="off"
        autocapitalize="characters"
        inputmode="text"
        maxlength="4"
        aria-describedby={error ? 'code-error' : undefined}
        disabled={busy}
        placeholder="e.g. XMAS"
        bind:value={code}
        oninput={() => (code = code.toUpperCase())}
      />
      {#if error}<p class="error-box" id="code-error" role="alert">{error}</p>{/if}
      <button class="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Checking…' : 'Next'}</button>
    </form>
  {:else}
    <form class="card" onsubmit={submitName}>
      <button class="back" type="button" disabled={busy} onclick={back}>← {code}</button>
      <h1>Who are you?</h1>
      <p class="muted">Enter your name to join this team.</p>
      <label class="visually-hidden" for="person-name">Your name</label>
      <input
        id="person-name"
        class="code-input"
        type="text"
        maxlength="60"
        autocomplete="off"
        aria-describedby={error ? 'name-error' : undefined}
        disabled={busy}
        placeholder="e.g. Chase K."
        bind:value={name}
      />
      {#if nameProblem}<p class="muted tiny">{nameProblem}</p>{/if}
      {#if error}<p class="error-box" id="name-error" role="alert">{error}</p>{/if}
      <button class="btn btn-primary" type="submit" disabled={busy || !name.trim() || nameProblem !== null}>
        {busy ? 'Joining…' : 'Join'}
      </button>
    </form>
  {/if}
</main>
