<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import type { DraftPerson, DraftStore, DraftTeam } from '../lib/draft.svelte'
  import { callFn, clearHostCode, getHostCode, invoke, setHostCode, verifyHostCode } from '../lib/host'
  import type { Supabase } from '../lib/supabase'

  let { supabase, store, personId, seatReady, oncontinue, onleave, onhostsetup }: {
    supabase: Supabase
    store: DraftStore
    personId: string
    seatReady: boolean
    oncontinue: () => void
    onleave: () => void
    onhostsetup: () => void
  } = $props()

  const board = $derived(store.view)
  const turn = $derived(board?.state)
  const complete = $derived(turn?.phase === 'complete')
  const picking = $derived(board?.teams.find(({ id }) => id === turn?.current_team_id))
  const captain = $derived(board?.people.find(({ id }) => id === picking?.captain_person_id))
  const mySeat = $derived(board?.people.find(({ id }) => id === personId)?.team_id)
  const myTeam = $derived(board?.teams.find(({ id, captain_person_id }) => id === mySeat || captain_person_id === personId))
  const amCaptain = $derived(myTeam?.captain_person_id === personId)
  const poolFlags = $derived(new Map(board?.pool.map(({ person_id, small_team }) => [person_id, small_team])))
  const available = $derived(board?.people.filter((person) => !person.team_id && poolFlags.has(person.id)) ?? [])
  const matches = $derived(available.filter(({ name }) => name.toLowerCase().includes(search.trim().toLowerCase())))

  let search = $state('')
  let searchField = $state<HTMLInputElement>()
  let heading: HTMLHeadingElement
  let completion = $state<HTMLHeadingElement>()
  let dialog: HTMLDialogElement
  let cancelButton: HTMLButtonElement
  let opener: HTMLButtonElement | null = null
  let unlocked = $state(getHostCode() !== null)
  let code = $state('')
  let checking = $state(false)
  let busy = $state(false)
  let notice = $state('')
  let reason = $state('')
  let blockedTurn = $state<number>()
  let live = true
  onDestroy(() => { live = false })

  const turnOpen = $derived(Boolean(!complete && turn?.started_at && picking && turn.turn_seq !== blockedTurn))
  const canPick = $derived(turnOpen && picking?.captain_person_id === personId)

  type Move = 'draft-pick' | 'draft-skip' | 'draft-auto-pick' | 'start-draft'
  let pending = $state<{ action: Move; turnSeq: number; prompt: string; pickPersonId?: string }>()

  const teamName = (team: DraftTeam) => team.name ?? `Team ${team.join_code}`
  const initial = (name: string) => Array.from(name)[0]?.toUpperCase()

  let lastLog: { turn: string | null; seq: number } | undefined
  let announcement = $state('')
  let arrivals = $state<Set<string>>(new Set())

  $effect(() => {
    if (!board) return
    const started = board.state.started_at
    const previous = lastLog
    lastLog = { turn: started, seq: board.log.at(-1)?.seq ?? 0 }
    if (!started || !previous || previous.turn !== started) return
    const names = new Map(board.people.map(({ id, name }) => [id, name]))
    const picks = board.log.flatMap((entry) => {
      if (entry.seq <= previous.seq || !entry.person_id || !entry.team_id ||
        !['pick', 'auto'].includes(entry.action)) return []
      const player = names.get(entry.person_id)
      const team = board.teams.find(({ id }) => id === entry.team_id)
      return player && team ? [{ id: entry.person_id, text: `${entry.action === 'auto' ? 'The host' : entry.actor} picked ${player} for ${teamName(team)}.` }] : []
    })
    if (picks.length) {
      announcement = picks.map(({ text }) => text).join(' ')
      arrivals = new Set(picks.map(({ id }) => id))
    }
  })

  $effect(() => {
    if (!complete) heading?.focus()
    else completion?.focus()
  })

  $effect(() => {
    if (!complete || busy) return
    if (dialog.open) dismiss()
    if (!seatReady || amCaptain) return
    const timer = setTimeout(oncontinue, 1_800)
    return () => clearTimeout(timer)
  })

  async function unlock(event: SubmitEvent) {
    event.preventDefault()
    if (checking) return
    const candidate = code.trim()
    checking = true
    reason = ''
    try {
      await verifyHostCode(supabase, candidate)
      if (!live || !store.isCurrent()) return
      setHostCode(candidate)
      code = ''
      unlocked = true
    } catch (error) {
      reason = error instanceof Error ? error.message : 'Could not unlock draft controls.'
    } finally {
      checking = false
    }
  }

  function lock() {
    clearHostCode()
    unlocked = false
  }

  async function ask(action: Move, trigger: HTMLButtonElement, person?: DraftPerson) {
    if (busy || pending || !turn || !store.isCurrent()) return
    if (action === 'draft-pick' ? !canPick : !unlocked || (action !== 'start-draft' && !turnOpen)) return
    if (action !== 'start-draft' && !picking) return
    const team = picking ? teamName(picking) : ''
    const prompt = action === 'draft-pick' ? `Pick ${person?.name} for ${team}?`
      : action === 'draft-auto-pick' ? `Auto-pick for ${team}?`
      : action === 'draft-skip' ? `Skip ${team}'s pick?`
      : 'Start the draft and lock the pool?'
    opener = trigger
    pending = { action, turnSeq: turn.turn_seq, prompt, pickPersonId: person?.id }
    reason = ''
    notice = ''
    await tick()
    if (!live) return
    dialog.showModal()
    cancelButton.focus()
  }

  async function dismiss() {
    const target = opener
    dialog.close()
    pending = undefined
    opener = null
    await tick()
    if (!live || !store.isCurrent() || pending) return
    if (target?.isConnected && !target.disabled) target.focus()
    else (complete ? completion : searchField ?? heading)?.focus()
  }

  async function move() {
    if (!pending || busy || !store.isCurrent()) return
    const { action, turnSeq, pickPersonId } = pending
    busy = true
    try {
      if (turnSeq !== turn?.turn_seq) throw new Error('stale_turn')
      if (action === 'draft-pick') await callFn(supabase, { action, personId, pickPersonId, turnSeq }, {}, 10_000)
      else await invoke(supabase, action, action === 'start-draft' ? {} : { turnSeq })
      blockedTurn = turnSeq
      await store.refresh()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not update the draft.'
      const [code] = message.split(':', 1)
      if (code === 'stale_turn') {
        blockedTurn = turnSeq
        notice = 'The turn changed. Check who is picking before trying again.'
        await store.refresh()
      } else {
        reason = ({
          full: 'This team has no seat for that player. Try someone else.',
          flagged_spread: 'Small-team players must go to different teams first.',
          would_strand: 'That pick would leave someone without a seat.',
        } as Record<string, string>)[code] ?? message
      }
    } finally {
      busy = false
      if (live && store.isCurrent()) void dismiss()
    }
  }
</script>

{#snippet personChip(person: DraftPerson, team: DraftTeam)}
  <li class="chip" class:arrival={arrivals.has(person.id)}>
    <span class="initial" aria-hidden="true">{initial(person.name)}</span>
    <span>{person.name}{person.id === team.captain_person_id ? ' (captain)' : ''}</span>
  </li>
{/snippet}

{#snippet roster(team: DraftTeam, own = false)}
  <section class="roster" class:own style:--team-color={team.color} aria-label={own ? 'Your team' : teamName(team)}>
    {#if own}
      <p class="eyebrow">Your team</p>
      <h2>{teamName(team)}</h2>
    {:else}
      <h3>{teamName(team)}</h3>
    {/if}
    <ul class="chips">
      {#each board?.people.filter(({ team_id }) => team_id === team.id) ?? [] as person (person.id)}
        {@render personChip(person, team)}
      {:else}
        <li class="muted">No players yet</li>
      {/each}
    </ul>
  </section>
{/snippet}

<main class="draft">
  <h1 bind:this={heading} tabindex="-1">Live draft</h1>
  {#if complete}
    <h2 bind:this={completion} tabindex="-1">Draft complete — game starting!</h2>
  {/if}
  {#if myTeam}
    {@render roster(myTeam, true)}
  {/if}
  {#if complete}
    {#if !seatReady}
      <p class="muted">Syncing your seat…</p>
    {:else if amCaptain}
      <button class="btn btn-primary" type="button" onclick={oncontinue}>Continue to game</button>
    {/if}
  {:else if board}
    <div class="turn" role="status">
      {#if picking}
        <strong>{teamName(picking)} is picking{captain ? ` — ${captain.name}` : ''}</strong>
        <span class="muted">Pick {(turn?.current_pick_index ?? 0) + 1}</span>
      {:else}
        <strong>Waiting for the host to start the draft.</strong>
      {/if}
    </div>
  {:else if !store.failed}
    <p class="muted">Loading the draft…</p>
  {/if}

  <div class="feedback">
    <p role="status">{announcement}</p>
    <p role="status">{notice}</p>
    <p class:error-box={reason} role="alert">{reason}</p>
    {#if store.failed}
      <p class="error-box" role="alert">Could not refresh the draft.</p>
      <button class="btn btn-secondary btn-sm" type="button" onclick={store.refresh}>Retry</button>
    {/if}
  </div>

  {#if board && turn?.started_at && !complete}
    <section class="pool card" aria-labelledby="draft-pool-heading">
      <h2 id="draft-pool-heading">Available players ({available.length})</h2>
      {#if picking}
        <p>{canPick ? 'Your turn: choose a player.' : turnOpen ? `Waiting for ${teamName(picking)}.` : 'Updating the turn…'}</p>
      {/if}
      <label for="draft-search">Search players</label>
      <input type="search" id="draft-search" autocomplete="off" bind:this={searchField} bind:value={search} />
      <ul class="pool-grid">
        {#each matches as person (person.id)}
          <li>
            <button class="player" type="button" disabled={!canPick || busy} aria-haspopup="dialog"
              onclick={(event) => ask('draft-pick', event.currentTarget, person)}>
              <span class="initial" aria-hidden="true">{initial(person.name)}</span>
              <span>{person.name}{#if poolFlags.get(person.id)} <small>Small-team</small>{/if}</span>
            </button>
          </li>
        {:else}
          <li class="muted">{available.length ? 'No matching players.' : 'No players left in the pool.'}</li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if board && (!complete || !amCaptain)}
    {@const others = board.teams.filter(({ id }) => id !== myTeam?.id)}
    {#if others.length}
      <section class="teams" aria-labelledby="draft-teams-heading">
        <h2 id="draft-teams-heading">{myTeam ? 'Other teams' : 'Draft teams'}</h2>
        {#each others as team (team.id)}
          {@render roster(team)}
        {/each}
      </section>
    {/if}
  {/if}

  {#if board && !complete}
    <section class="card controls" aria-labelledby="draft-host-heading">
      <h2 id="draft-host-heading">Draft host</h2>
      {#if unlocked}
        <div class="actions">
          {#if turn?.started_at}
            <button class="btn btn-secondary btn-sm" type="button" disabled={busy || !turnOpen} aria-haspopup="dialog"
              onclick={(event) => ask('draft-skip', event.currentTarget)}>Skip pick</button>
            <button class="btn btn-secondary btn-sm" type="button" disabled={busy || !turnOpen} aria-haspopup="dialog"
              onclick={(event) => ask('draft-auto-pick', event.currentTarget)}>Auto-pick</button>
          {:else}
            <button class="btn btn-primary btn-sm" type="button" disabled={busy || turn?.turn_seq === blockedTurn}
              aria-haspopup="dialog" onclick={(event) => ask('start-draft', event.currentTarget)}>Start draft</button>
          {/if}
          <button class="btn btn-secondary btn-sm" type="button" onclick={lock}>Lock controls</button>
        </div>
      {:else}
        <form onsubmit={unlock}>
          <label for="draft-host-code">Host code</label>
          <input id="draft-host-code" type="password" autocomplete="off" required minlength="12" bind:value={code} />
          <button class="btn btn-secondary btn-sm" type="submit" disabled={checking}>{checking ? 'Checking…' : 'Unlock draft controls'}</button>
        </form>
      {/if}
    </section>
  {/if}

  <div class="actions">
    <button class="btn btn-secondary btn-sm" type="button" onclick={onhostsetup}>Host setup</button>
    <button class="btn btn-secondary btn-sm" type="button" onclick={onleave}>Leave game</button>
  </div>
</main>

<dialog bind:this={dialog} aria-labelledby="draft-confirm-heading"
  oncancel={(event) => { event.preventDefault(); if (!busy) void dismiss() }}>
  <h2 id="draft-confirm-heading">{pending?.prompt}</h2>
  <div class="actions">
    <button class="btn btn-secondary btn-sm" type="button" disabled={busy} bind:this={cancelButton} onclick={dismiss}>Cancel</button>
    <button class="btn btn-primary btn-sm" type="button" disabled={busy} onclick={move}>{busy ? 'Saving…' : 'Confirm'}</button>
  </div>
</dialog>

<style>
  .draft {
    display: grid;
    align-content: start;
    gap: 12px;
    padding: max(12px, var(--inset-top)) max(12px, var(--inset-right))
      max(16px, var(--inset-bottom)) max(12px, var(--inset-left));
    overflow-wrap: anywhere;
  }
  .roster, .turn {
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--card);
  }
  .roster { border-inline-start: 6px solid var(--team-color); }
  .own { padding: 14px; border-inline-start-width: 8px; }
  .eyebrow { margin: 0 0 4px; color: var(--muted); font-size: 0.82rem; font-weight: 700; }
  .turn, .teams, form, .pool { display: grid; gap: 8px; min-inline-size: 0; }
  .feedback:has(> :not(:empty)) { display: grid; gap: 6px; }
  .feedback:not(:has(> :not(:empty))) { margin-block-end: -12px; }
  .feedback p, .pool p { margin: 0; }
  .chips, .pool-grid {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .chips, .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .chips { margin-block-start: 8px; }
  .chip, .player {
    display: flex;
    align-items: center;
    gap: 8px;
    min-inline-size: 0;
    max-inline-size: 100%;
  }
  .chip {
    padding: 4px 8px;
    border-radius: var(--radius-sm);
    background: var(--card-soft);
    font-size: 0.82rem;
  }
  .own .chip { font-size: 1rem; }
  .initial {
    display: grid;
    place-items: center;
    flex: 0 0 1.6em;
    min-height: 1.6em;
    border-radius: 50%;
    background: var(--card);
    border: 1px solid var(--border);
    font-weight: 750;
  }
  .pool-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: 8px; }
  .pool-grid li { min-inline-size: 0; }
  .player {
    width: 100%;
    min-height: var(--target-size);
    padding: 6px 10px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--card);
    color: var(--text);
    text-align: start;
    overflow-wrap: anywhere;
  }
  .player:not(:disabled):hover { background: var(--card-soft); }
  .player:disabled { background: var(--card-soft); border-color: var(--border); color: var(--muted); cursor: default; }
  .player small { display: block; font-size: 0.75em; color: var(--muted); }
  .controls h2 { margin-block-end: 8px; }
  input {
    width: 100%;
    min-inline-size: 0;
    min-height: var(--target-size);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    padding: 6px 10px;
    background: var(--card);
    color: var(--text);
  }
  button { max-inline-size: 100%; overflow-wrap: anywhere; }
  dialog {
    width: min(calc(100% - 24px), 440px);
    max-height: calc(100dvh - 24px);
    padding: 16px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    color: var(--text);
    background: var(--card);
    overflow: auto;
    overflow-wrap: anywhere;
  }
  dialog .actions { margin-block-start: 16px; }
  dialog::backdrop { background: rgb(0 0 0 / 55%); }
  .arrival { animation: draft-arrival 350ms ease-out; }
  @keyframes draft-arrival {
    from { opacity: 0; transform: translateY(12px); }
  }
  @keyframes draft-fade {
    from { opacity: 0; }
  }
  @media (prefers-reduced-motion: reduce) {
    .arrival { animation-name: draft-fade; animation-duration: 120ms !important; }
  }
</style>
