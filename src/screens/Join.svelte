<script lang="ts">
  import { ROSTER, type TeamInfo } from '../lib/config'
  import { joinTeam } from '../lib/join'
  import { createPerson } from '../lib/host'
  import type { Supabase } from '../lib/supabase'

  let { supabase, onjoined }: { supabase: Supabase; onjoined: (team: TeamInfo, personName: string) => void } = $props()

  let step = $state<'code' | 'name'>('code')
  let code = $state('')
  let name = $state('')
  let busy = $state(false)
  let error = $state<string | null>(null)

  // Runtime source: the people table. config/game.json is only a fallback for
  // a not-yet-seeded database.
  let rosterNames = $state<string[]>([])
  let allowFreeNames = $state(false)
  let partnerByPerson = $state<Map<string, string>>(new Map())
  let rosterLoaded = $state(false)
  let newFreeName = $state('')
  let addingName = $state(false)

  const partnerNote = $derived((name && partnerByPerson.get(name)) || null)

  $effect(() => {
    if (step !== 'name' || rosterLoaded) return
    loadRoster()
  })

  async function loadRoster() {
    const [peopleRes, pairsRes, gsRes] = await Promise.all([
      supabase.from('people').select('id, name'),
      supabase.from('player_pairs').select('person_a, person_b'),
      supabase.from('game_state').select('allow_free_names').limit(1).maybeSingle(),
    ])
    const people = peopleRes.data ?? []
    const names = [...new Set(people.map((p) => p.name))]
    rosterNames = names.length > 0 ? names : ROSTER
    const nameById = new Map(people.map((p) => [p.id, p.name]))
    const partner = new Map<string, string>()
    for (const pair of (pairsRes.data ?? []) as { person_a: string; person_b: string }[]) {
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
  }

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

  async function addFreeName() {
    const n = newFreeName.trim()
    if (!n || addingName || busy) return
    addingName = true
    error = null
    try {
      await createPerson(supabase, n)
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
      <div class="name-grid">
        {#each rosterNames as n (n)}
          <button
            class="name-btn"
            type="button"
            disabled={busy}
            onclick={() => pickName(n)}>{n}</button
          >
        {/each}
      </div>
      {#if allowFreeNames}
        <div class="free-name">
          <p class="muted tiny">Not on the list?</p>
          <div class="free-name-row">
            <input
              type="text"
              maxlength="60"
              placeholder="Add a name"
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
    min-height: 48px;
    padding: 0 14px;
    border: 2px solid var(--border);
    border-radius: 12px;
    background: var(--bg);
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
