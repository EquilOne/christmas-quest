<script lang="ts">
  import { ROSTER, KIDS, type TeamInfo } from '../lib/config'
  import { joinTeam } from '../lib/join'
  import { pagedAll } from '../lib/paged'
  import type { Supabase } from '../lib/supabase'

  let { supabase, onjoined }: { supabase: Supabase; onjoined: (team: TeamInfo, personName: string) => void } = $props()

  let step = $state<'code' | 'name'>('code')
  let code = $state('')
  let name = $state('')
  let busy = $state(false)
  let error = $state<string | null>(null)

  // M13: when the repo config carries no roster (empty config bootstrap), the
  // name list comes from the DB. It is fetched fresh on demand — never cached,
  // failures surface a retry instead of persisting.
  let dbRoster = $state<string[]>([])
  let rosterError = $state(false)
  let rosterLoading = $state(false)

  const needDbRoster = $derived(ROSTER.length === 0)

  async function loadDbRoster(): Promise<void> {
    rosterLoading = true
    rosterError = false
    const res = await pagedAll<{ name: string }>(() =>
      supabase
        .from('people')
        .select('name')
        .order('created_at', { ascending: true })
        .order('name'),
    )
    if (res.error) {
      rosterError = true
    } else {
      dbRoster = [...new Set((res.data ?? []).map((p) => p.name))]
      if (dbRoster.length === 0) rosterError = true
    }
    rosterLoading = false
  }

  $effect(() => {
    if (step === 'name' && needDbRoster && !rosterLoading && !rosterError && dbRoster.length === 0) {
      void loadDbRoster()
    }
  })

  const kid = $derived(KIDS.find((k) => k.name === name) ?? null)

  function submitCode(e: SubmitEvent) {
    e.preventDefault()
    const c = code.trim().toUpperCase()
    if (c.length !== 4) {
      error = 'Team codes are 4 letters.'
      return
    }
    error = null
    step = 'name'
  }

  async function pickName(n: string) {
    if (busy) return
    name = n
    busy = true
    error = null
    const result = await joinTeam(code, n)
    busy = false
    if (result.ok) {
      onjoined(result.team, n)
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
    <form class="card" onsubmit={submitCode}>
      <h1>🎄 Scavenger Hunt</h1>
      <p class="muted">Enter your team's 4-letter code to join.</p>
      <input
        class="code-input"
        type="text"
        autocomplete="off"
        autocapitalize="characters"
        maxlength="4"
        placeholder="e.g. XMAS"
        bind:value={code}
        oninput={() => (code = code.toUpperCase())}
      />
      {#if error}<p class="error-box">{error}</p>{/if}
      <button class="btn btn-primary" type="submit">Next</button>
    </form>
  {:else}
    <div class="card">
      <button class="back" type="button" onclick={back}>← {code}</button>
      <h1>Who are you?</h1>
      <p class="muted">Tap your name to join this team.</p>
      {#if rosterLoading}
        <p class="muted" style="text-align:center">Loading the roster…</p>
      {:else if rosterError}
        <p class="error-box">Couldn't load the roster. Check your connection and try again.</p>
        <button class="btn btn-secondary" type="button" onclick={() => void loadDbRoster()}>
          Retry
        </button>
      {:else}
        <div class="name-grid">
          {#each needDbRoster ? dbRoster : ROSTER as n (n)}
            <button
              class="name-btn"
              type="button"
              disabled={busy}
              onclick={() => pickName(n)}>{n}</button
            >
          {/each}
        </div>
      {/if}
      {#if busy}
        <p class="muted" style="text-align:center">Joining…</p>
      {/if}
      {#if kid && !busy}
        <p class="kid-note">
          {kid.name} rides with {kid.mom} — she'll be seated on the same team automatically.
        </p>
      {/if}
      {#if error}<p class="error-box">{error}</p>{/if}
    </div>
  {/if}
</main>

<style>
  .screen {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 24px 16px;
  }

  .card {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 24px 20px;
  }

  h1 {
    font-size: 1.5rem;
  }

  .muted {
    margin: 0;
  }

  .code-input {
    width: 100%;
    min-height: 64px;
    padding: 0 16px;
    text-align: center;
    font-size: 2rem;
    font-weight: 800;
    letter-spacing: 0.4em;
    text-transform: uppercase;
    border: 2px solid var(--border);
    border-radius: 14px;
    outline: none;
  }

  .code-input:focus {
    border-color: var(--green);
  }

  .back {
    align-self: flex-start;
    background: none;
    border: none;
    color: var(--muted);
    font-weight: 700;
    padding: 4px 0;
    min-height: 44px;
  }

  .name-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .name-btn {
    min-height: 56px;
    border: 2px solid var(--border);
    border-radius: 14px;
    background: var(--bg);
    font-weight: 600;
  }

  .name-btn:active {
    border-color: var(--green);
  }

  .name-btn:disabled {
    opacity: 0.5;
  }

  .kid-note {
    margin: 0;
    background: #fef9c3;
    color: #854d0e;
    border-radius: 12px;
    padding: 12px 14px;
    font-size: 0.9rem;
  }

  .error-box {
    margin: 0;
  }
</style>
