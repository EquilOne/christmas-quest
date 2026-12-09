<script lang="ts">
  import type { TeamInfo } from '../lib/config'
  import { joinTeam, validateTeamCode } from '../lib/join'
  import { createFreePerson } from '../lib/host'
  import { pagedAll, tableOrder } from '../lib/paged'
  import type { Supabase } from '../lib/supabase'

  let { supabase, onjoined }: { supabase: Supabase; onjoined: (team: TeamInfo, personName: string) => void } = $props()

  let step = $state<'code' | 'name'>('code')
  let code = $state('')
  let name = $state('')
  let busy = $state(false)
  let error = $state<string | null>(null)

  let rosterNames = $state<string[]>([])
  let allowFreeNames = $state(false)
  let partnerByPerson = $state<Map<string, string>>(new Map())
  let rosterLoaded = $state(false)
  let rosterLoading = $state(false)
  let rosterError = $state(false)
  let newFreeName = $state('')
  let addingName = $state(false)

  const partnerNote = $derived((name && partnerByPerson.get(name)) || null)

  $effect(() => {
    if (step !== 'name' || rosterLoaded || rosterLoading || rosterError) return
    loadRoster()
  })

  async function loadRoster() {
    rosterLoading = true
    rosterError = false
    const [peopleRes, pairsRes, gsRes] = await Promise.all([
      pagedAll<{ id: string; name: string }>(
        () => supabase.from('people').select('id, name'),
        tableOrder('people'),
      ),
      pagedAll<{ person_a: string; person_b: string }>(
        () => supabase.from('player_pairs').select('person_a, person_b, created_at, id'),
        tableOrder('player_pairs'),
      ),
      supabase.from('game_state').select('allow_free_names').limit(1).maybeSingle(),
    ])
    if (peopleRes.error || pairsRes.error || gsRes.error) {
      rosterError = true
      rosterLoading = false
      return
    }
    const people = peopleRes.data
    rosterNames = people.map((p) => p.name)
    const nameById = new Map(people.map((p) => [p.id, p.name]))
    const partner = new Map<string, string>()
    for (const pair of pairsRes.data) {
      const a = nameById.get(pair.person_a)
      const b = nameById.get(pair.person_b)
      if (a && b) {
        partner.set(a, b)
        partner.set(b, a)
      }
    }
    partnerByPerson = partner
    allowFreeNames = Boolean(gsRes.data?.allow_free_names)
    rosterLoaded = true
    rosterLoading = false
  }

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
    rosterLoaded = false
    rosterError = false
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

  async function addFreeName() {
    const n = newFreeName.trim()
    if (!n || addingName || busy) return
    addingName = true
    error = null
    try {
      await createFreePerson(supabase, n, code)
      newFreeName = ''
      rosterLoaded = false
      await loadRoster()
      await pickName(n)
    } catch (e) {
      error = e instanceof Error ? e.message : "Couldn't add that name. Try again."
    }
    addingName = false
  }

  function back() {
    error = null
    step = 'code'
  }
</script>

<main class="screen">
  {#if step === 'code'}
    <form class="card hero" onsubmit={submitCode}>
      <p class="hero-emoji" aria-hidden="true">🎄</p>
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
    <div class="card">
      <button class="back" type="button" disabled={busy || addingName || rosterLoading} onclick={back}>← {code}</button>
      <h1>Who are you?</h1>
      <p class="muted">Tap your name to join this team.</p>
      {#if rosterLoading}
        <p class="muted" style="text-align:center">Loading the roster…</p>
      {:else if rosterError}
        <p class="error-box">Couldn't load the roster. Check your connection and try again.</p>
        <button class="btn btn-secondary" type="button" onclick={() => void loadRoster()}>
          Retry
        </button>
      {:else}
        {#if rosterNames.length === 0}
          <p class="muted">{allowFreeNames ? 'No names have been added yet. Add yours below.' : 'No roster yet. Ask the host to add you, then retry.'}</p>
          {#if !allowFreeNames}
            <button class="btn btn-secondary" type="button" onclick={loadRoster}>Retry</button>
          {/if}
        {/if}
        <div class="name-grid">
          {#each rosterNames as n (n)}
            <button
              class="name-btn"
              type="button"
              disabled={busy || addingName}
              onclick={() => pickName(n)}>{n}</button
            >
          {/each}
        </div>
        {#if allowFreeNames}
          <div class="free-name">
            <p class="muted tiny">Not on the list?</p>
            <div class="free-name-row">
              <label class="visually-hidden" for="free-name-input">Your name</label>
              <input
                id="free-name-input"
                type="text"
                maxlength="60"
                placeholder="Add a name"
                autocomplete="off"
                bind:value={newFreeName}
                onkeydown={(e) => e.key === 'Enter' && addFreeName()}
              />
              <button
                class="btn btn-secondary"
                type="button"
                disabled={addingName || busy || !newFreeName.trim()}
                onclick={addFreeName}
              >
                {addingName ? 'Adding…' : 'Add'}
              </button>
            </div>
          </div>
        {/if}
      {/if}
      {#if busy}
        <p class="muted" style="text-align:center">Joining…</p>
      {/if}
      {#if partnerNote && !busy}
        <p class="kid-note">
          {name} is paired with {partnerNote} — they'll be seated on the same team automatically.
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
    width: 100%;
    max-width: 28rem;
    margin: 0 auto;
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .hero {
    text-align: center;
    box-shadow: var(--shadow-md);
  }

  .hero-emoji {
    margin: 0;
    font-size: clamp(2.5rem, 2rem + 4vw, 3.5rem);
    line-height: 1;
  }

  .card {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 24px 20px;
  }

  .code-label {
    font-weight: 700;
    font-size: 0.9rem;
    text-align: left;
  }

  .code-input {
    width: 100%;
    min-height: 64px;
    padding: 0 16px;
    text-align: center;
    font-size: 2rem;
    font-weight: 800;
    letter-spacing: 0.35em;
    text-indent: 0.35em;
    text-transform: uppercase;
    border: 2px solid var(--border);
    border-radius: 14px;
    outline: none;
    background: var(--bg);
    color: var(--text);
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }

  .code-input::placeholder {
    letter-spacing: 0.1em;
    color: var(--muted);
    font-size: 1.25rem;
    font-weight: 600;
  }

  .code-input:focus {
    border-color: var(--green);
    box-shadow: 0 0 0 3px light-dark(rgb(20 83 45 / 0.15), rgb(34 197 94 / 0.25));
  }

  .back {
    align-self: flex-start;
    background: none;
    border: none;
    color: var(--muted);
    font-weight: 700;
    padding: 4px 8px;
    min-height: 44px;
    border-radius: 8px;
  }

  .name-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(9rem, 100%), 1fr));
    gap: 10px;
  }

  .name-btn {
    min-height: 52px;
    min-block-size: var(--target-size);
    border: 2px solid var(--border);
    border-radius: 14px;
    background: var(--bg);
    color: var(--text);
    font-weight: 600;
    padding: 0.75rem;
    transition: border-color 0.15s ease, background-color 0.15s ease, transform 0.08s ease;
  }

  .name-btn:hover {
    border-color: var(--green);
  }

  .name-btn:active {
    transform: scale(0.98);
    border-color: var(--green);
  }

  .name-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .kid-note {
    margin: 0;
    background: var(--warn-bg);
    color: var(--warn-text);
    border: 1px solid var(--warn-text);
    border-radius: 12px;
    padding: 12px 14px;
    font-size: 0.9rem;
    text-wrap: pretty;
  }

  .free-name {
    border-top: 1px dashed var(--border);
    padding-top: 12px;
  }

  .free-name-row {
    display: flex;
    gap: 8px;
  }

  .free-name-row input {
    flex: 1;
    min-width: 0;
    min-height: 48px;
    padding: 0 14px;
    border: 2px solid var(--border);
    border-radius: 12px;
    background: var(--bg);
    color: var(--text);
  }

  .free-name-row input:focus {
    border-color: var(--green);
    outline: none;
    box-shadow: 0 0 0 3px light-dark(rgb(20 83 45 / 0.15), rgb(34 197 94 / 0.25));
  }

  .free-name-row .btn {
    width: auto;
    min-height: 48px;
    padding: 0 18px;
  }

  .error-box {
    margin: 0;
  }
</style>
