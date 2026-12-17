<script lang="ts">
  import { onDestroy, tick, type Snippet } from 'svelte'
  import {
    draftFailure,
    draftMove,
    type DraftMode,
    type DraftLogEntry,
    type DraftPerson,
    type DraftStore,
    type DraftTeam,
  } from '../lib/draft.svelte'
  import type { Supabase } from '../lib/supabase'
  import { flagConflicts } from '../lib/teamCapacity'
  import { teamDisplayName } from '../lib/config'
  import type { OnboardingAttempt, OnboardingOffer } from '../lib/trivia'
  import CaptainOffer from './CaptainOffer.svelte'

  let {
    supabase,
    store,
    mode,
    attempt,
    offer,
    oncaptainresponse,
    personId,
    seatReady,
    oncontinue,
    onleave,
    onhostsetup,
    notifications,
    report,
    review,
  }: {
    supabase: Supabase
    store: DraftStore
    mode: NonNullable<DraftMode>
    attempt: OnboardingAttempt | null
    offer: OnboardingOffer | null
    oncaptainresponse: () => void
    personId: string
    seatReady: boolean
    oncontinue: () => void
    onleave: () => void
    onhostsetup: () => void
    notifications: Snippet
    report: Snippet
    review: Snippet
  } = $props()

  let blockedTurn = $state<number>()

  const board = $derived(
    mode === 'captains' && store.view?.state.phase !== 'offers' ? null : store.view
  )
  const turn = $derived(board?.state)
  const complete = $derived(turn?.phase === 'complete')
  const picking = $derived(board?.teams.find(({ id }) => id === turn?.current_team_id))
  const captain = $derived(board?.people.find(({ id }) => id === picking?.captain_person_id))
  const mySeat = $derived(board?.people.find(({ id }) => id === personId)?.team_id)
  const myTeam = $derived(
    board?.teams.find(
      ({ id, captain_person_id }) => id === mySeat || captain_person_id === personId
    )
  )
  const amCaptain = $derived(myTeam?.captain_person_id === personId)
  // The team a seated captain now owns while the draft waits to start. The
  // accepted offer carries the team id before the board refresh that sets
  // captain_person_id, so the waiting card never waits on that round trip.
  const captainTeamId = $derived(
    offer?.status === 'accepted' && offer.teamId
      ? offer.teamId
      : amCaptain && myTeam
        ? myTeam.id
        : null
  )
  const captainTeam = $derived(
    captainTeamId === null ? null : (board?.teams.find(({ id }) => id === captainTeamId) ?? null)
  )
  const poolFlags = $derived(
    new Map(board?.pool.map(({ person_id, small_team }) => [person_id, small_team]))
  )
  const myTeamFlagged = $derived(
    Boolean(
      myTeam && board?.people.some(({ team_id, small_team }) => team_id === myTeam.id && small_team)
    )
  )
  // A captain whose team already holds the flag never sees another flagged
  // player offered; the server still refuses the pick if one slips through.
  const available = $derived(
    board?.people.filter(
      (person) =>
        !person.team_id &&
        poolFlags.has(person.id) &&
        !flagConflicts(myTeamFlagged, poolFlags.get(person.id) === true)
    ) ?? []
  )
  const turnOpen = $derived(
    Boolean(!complete && turn?.started_at && picking && turn.turn_seq !== blockedTurn)
  )
  const canPick = $derived(turnOpen && picking?.captain_person_id === personId)
  const completeCopy = $derived(
    !seatReady
      ? 'Syncing your seat…'
      : amCaptain
        ? 'Your team is set.'
        : myTeam
          ? null
          : "You're in the pool."
  )

  let heading = $state<HTMLHeadingElement>()
  let dialog = $state<HTMLDialogElement>()
  let firstButton = $state<HTMLButtonElement>()
  let opener: HTMLButtonElement | null = null
  let live = true
  onDestroy(() => {
    live = false
  })

  let busy = $state(false)
  let pending = $state<{
    turnSeq: number
    person: DraftPerson
    prompt: string
    announce: string
  } | null>(null)
  let dialogError = $state('')
  let dialogRetryable = $state(false)
  let poolError = $state('')
  let announcement = $state('')
  let arrivals = $state<Set<string>>(new Set())
  let seen: { run: string; drawn: number; spoken: number } | null = null

  const initial = (name: string) => Array.from(name)[0]?.toUpperCase()

  function reveal(node: HTMLElement) {
    node.scrollIntoView({ block: 'nearest' })
  }

  function describe(
    entry: DraftLogEntry,
    names: Map<string, string>,
    teams: DraftTeam[]
  ): string | null {
    const team = teams.find(({ id }) => id === entry.team_id)
    if (!team) return null
    if (entry.action === 'skip') return `The host skipped ${teamDisplayName(team)}'s pick.`
    const player = entry.person_id ? names.get(entry.person_id) : undefined
    if (!player) return null
    if (entry.action === 'pick')
      return `${entry.actor} picked ${player} for ${teamDisplayName(team)}.`
    if (entry.action === 'auto') return `The host picked ${player} for ${teamDisplayName(team)}.`
    return null
  }

  function heard(seq: number | undefined) {
    if (seen && seq !== undefined) seen = { ...seen, spoken: Math.max(seen.spoken, seq) }
  }

  $effect(() => {
    const current = board
    if (!current?.state.started_at) return
    const run = current.state.started_at
    const top = current.log.at(-1)?.seq ?? 0
    const base = seen
    seen = { run, drawn: top, spoken: base?.run === run ? base.spoken : top }
    if (!base || base.run !== run) return
    const names = new Map(current.people.map(({ id, name }) => [id, name]))
    const fresh = current.log.filter(({ seq }) => seq > base.drawn)
    const placed = fresh.flatMap((entry) =>
      entry.person_id && (entry.action === 'pick' || entry.action === 'auto')
        ? [entry.person_id]
        : []
    )
    if (placed.length) arrivals = new Set(placed)
    const lines = current.log
      .filter(({ seq }) => seq > base.spoken)
      .flatMap((entry) => describe(entry, names, current.teams) ?? [])
    if (lines.length) announcement = lines.join(' ')
  })

  $effect(() => {
    void mode
    // Stage 1 belongs to the offer card: its heading takes focus there, and
    // re-focusing the page title would steal it back (P-1594).
    if (mode === 'captains') return
    heading?.focus()
  })

  $effect(() => {
    if (complete && dialog?.open) void dismiss()
  })

  $effect(() => {
    if (!complete || busy || !seatReady || amCaptain) return
    const timer = setTimeout(oncontinue, 1_800)
    return () => clearTimeout(timer)
  })

  function captainResponded() {
    oncaptainresponse()
    // The accepted offer seats the captain in teams, which the draft watcher
    // only re-reads on a draft_state change; refresh so the team name and the
    // identity editor land without waiting for the poll.
    void store.refresh()
  }

  async function ask(person: DraftPerson, trigger: HTMLButtonElement) {
    if (busy || pending || !turn || !canPick || !picking || !captain || !store.isCurrent()) return
    opener = trigger
    poolError = ''
    pending = {
      turnSeq: turn.turn_seq,
      person,
      prompt: `Pick ${person.name} for ${teamDisplayName(picking)}?`,
      announce: `${captain.name} picked ${person.name} for ${teamDisplayName(picking)}.`,
    }
    await tick()
    if (!live) return
    dialog?.showModal()
    firstButton?.focus()
  }

  async function dismiss() {
    const target = opener
    dialog?.close()
    pending = null
    dialogError = ''
    opener = null
    await tick()
    if (!live || !store.isCurrent()) return
    if (target?.isConnected && !target.disabled) target.focus()
    else heading?.focus()
  }

  async function confirmPick() {
    const move = pending
    if (!move || busy) return
    busy = true
    dialogError = ''
    try {
      if (move.turnSeq !== turn?.turn_seq) throw new Error('stale_turn: the turn changed')
      const reply = await draftMove(supabase, personId, move.person.id, move.turnSeq)
      blockedTurn = move.turnSeq
      heard(reply.seq)
      busy = false
      await dismiss()
      announcement = move.announce
      void store.refresh()
    } catch (error) {
      const failure = draftFailure(error, 'draft-pick')
      if (failure.code === 'stale_turn') {
        blockedTurn = move.turnSeq
        void store.refresh()
      }
      dialogError = failure.message
      dialogRetryable = failure.retryable
      poolError = failure.message
      busy = false
      await tick()
      firstButton?.focus()
    } finally {
      busy = false
    }
  }
</script>

{#snippet personChip(person: DraftPerson, team: DraftTeam)}
  {@const label = `${person.name}${person.id === team.captain_person_id ? ' (captain)' : ''}`}
  <li class="chip" class:arrival={arrivals.has(person.id)}>
    <span class="initial" aria-hidden="true">{initial(person.name)}</span>
    <span class="name">{label}</span>
  </li>
{/snippet}

{#snippet roster(team: DraftTeam, own = false)}
  <section
    class="roster"
    class:own
    style:--team-color={team.color}
    aria-label={own ? 'Your team' : teamDisplayName(team)}
  >
    {#if own}
      <p class="eyebrow">Your team</p>
      <h2>{teamDisplayName(team)}</h2>
    {:else}
      <h3>{teamDisplayName(team)}</h3>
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

{#snippet teamEditor(team: DraftTeam)}
  <section class="card team-wait" aria-labelledby="draft-team-heading">
    <h2 id="draft-team-heading">My team: {teamDisplayName(team)}</h2>
    <p class="muted">Rename your team, choose a mascot, or pick a color while you wait.</p>
    {#await import('./TeamIdentityForm.svelte')}
      <p class="muted" role="status">Loading the team editor…</p>
    {:then { default: TeamIdentityForm }}
      <TeamIdentityForm
        {supabase}
        {team}
        captainPersonId={personId}
        onsaved={() => void store.refresh()}
      />
    {:catch}
      <p class="error-box" role="alert">Couldn't load the team editor. Reload and try again.</p>
    {/await}
  </section>
{/snippet}

<main class="draft">
  <h1 bind:this={heading} tabindex="-1">
    {complete ? 'Draft complete' : mode === 'live' ? 'Live draft' : 'Draft'}
  </h1>
  {#if attempt?.score != null && attempt.total != null}
    <p>Trivia score: {attempt.score}/{attempt.total}</p>
  {/if}
  {#if mode === 'captains'}
    <h2>Stage 1: Choose captains</h2>
    <CaptainOffer
      {supabase}
      {personId}
      {offer}
      rank={attempt?.rank}
      teamName={captainTeam ? teamDisplayName(captainTeam) : null}
      onresponse={captainResponded}
    />
    {#if captainTeam}{@render teamEditor(captainTeam)}{/if}
    {@render review()}
  {:else if mode === 'loading'}
    {@render review()}
    <p class="muted" role="status">Loading the draft…</p>
  {:else}
    {@render review()}
    {#if !complete}
      <h2>Stage 2: Pick teammates</h2>
    {/if}
  {/if}
  {#if myTeam && mode !== 'captains'}
    {@render roster(myTeam, true)}
  {/if}
  {#if mode === 'ready'}
    <p class="muted" role="status">
      Captains are set. Waiting for the host to start picks, then each captain picks teammates in
      turn.
    </p>
    {#if captainTeam}{@render teamEditor(captainTeam)}{/if}
  {:else if complete}
    {#if completeCopy}
      <p class="muted">{completeCopy}</p>
    {/if}
    {#if seatReady && amCaptain}
      <button class="btn btn-primary" type="button" onclick={oncontinue}>Continue to game</button>
    {/if}
  {:else if mode === 'live' && board}
    <div class="turn">
      {#if picking}
        <strong>{teamDisplayName(picking)} is picking{captain ? ` — ${captain.name}` : ''}</strong>
        <span class="muted">Pick {(turn?.current_pick_index ?? 0) + 1}</span>
        {#if !canPick}
          <p class="muted" role="status">
            Waiting for {captain?.name ?? 'the captain'} to pick.
          </p>
        {/if}
      {:else}
        <strong>Draft paused.</strong>
      {/if}
    </div>
  {:else if mode !== 'captains' && mode !== 'loading'}
    <p class="muted">Loading draft…</p>
  {/if}

  <p class="announce" role="status">{announcement}</p>
  {#if store.failed}
    <div class="notice-row">
      <p class="error-box" role="alert">
        Could not refresh the draft. Showing the last known board.
      </p>
      <button class="btn btn-secondary btn-sm" type="button" onclick={() => void store.refresh()}>
        Retry refresh
      </button>
    </div>
  {/if}

  {#if board && turn?.started_at && !complete}
    <section class="pool card" aria-labelledby="draft-pool-heading">
      <h2 id="draft-pool-heading">Available players ({available.length})</h2>
      {#if canPick}
        <p>Your turn: pick someone.</p>
      {:else if picking && turnOpen}
        <p role="status">Waiting for {captain?.name ?? 'the captain'} to pick.</p>
      {:else if !turnOpen && picking}
        <p>Updating turn…</p>
      {/if}
      {#if poolError && !pending}
        <p class="error-box" role="alert" use:reveal>{poolError}</p>
      {/if}
      <ul class="pool-grid">
        {#each available as person (person.id)}
          <li>
            <button
              class="player"
              type="button"
              disabled={!canPick || busy}
              aria-haspopup="dialog"
              onclick={(event) => ask(person, event.currentTarget)}
            >
              <span class="initial" aria-hidden="true">{initial(person.name)}</span>
              <span>{person.name}</span>
            </button>
          </li>
        {:else}
          <li class="muted">No players left.</li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if mode !== 'captains' && board && (!complete || !amCaptain)}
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

  <div class="footer-links">
    <button class="text-link-button" type="button" onclick={onhostsetup}>Host setup</button>
    {@render notifications()}
    <button class="text-link-button" type="button" onclick={onleave}>Leave game</button>
    {#if mode === 'captains'}{@render report()}{/if}
  </div>
</main>

<dialog
  bind:this={dialog}
  aria-labelledby="draft-confirm-heading"
  oncancel={(event) => {
    event.preventDefault()
    if (!busy) void dismiss()
  }}
>
  <h2 id="draft-confirm-heading">{pending?.prompt}</h2>
  {#if dialogError}
    <p class="error-box" role="alert">{dialogError}</p>
  {/if}
  <div class="actions">
    <button
      class="btn btn-secondary btn-sm"
      type="button"
      disabled={busy}
      bind:this={firstButton}
      onclick={dismiss}
    >
      {dialogError ? 'Close' : 'Cancel'}
    </button>
    {#if !dialogError || dialogRetryable}
      <button class="btn btn-primary btn-sm" type="button" disabled={busy} onclick={confirmPick}>
        {busy ? 'Saving…' : dialogError ? 'Try again' : 'Confirm'}
      </button>
    {/if}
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
  .roster,
  .turn {
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--card);
  }
  .roster {
    border-inline-start: 6px solid var(--team-color);
  }
  .own {
    padding: 14px;
    border-inline-start-width: 8px;
  }
  .eyebrow {
    margin: 0 0 4px;
    color: var(--muted);
    font-size: 0.82rem;
    font-weight: 700;
  }
  .turn,
  .teams,
  .pool {
    display: grid;
    gap: 8px;
    min-inline-size: 0;
  }
  .announce {
    margin: 0;
  }
  .notice-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .notice-row .error-box {
    flex: 1 1 14rem;
    margin: 0;
  }
  .pool p,
  .muted {
    margin: 0;
  }
  .chips,
  .pool-grid {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .chips,
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  /* P-1595: the review link comes from ReviewAffordance, so it carries no
     Draft scope class: :global keeps the selector matching it. Left
     unstyled it is a stretched grid item and its label centres under the
     left-aligned content. */
  .draft > :global(.text-link-button) {
    justify-self: start;
  }
  /* P-1621: while the notification opt-in card is up, the footer row steps
     above it (the card publishes the room it needs). */
  .draft > .footer-links {
    margin-block-end: var(--push-prompt-space, 0px);
  }
  .chips {
    margin-block-start: 8px;
  }
  .chip,
  .player {
    display: flex;
    align-items: center;
    gap: 8px;
    min-inline-size: 0;
    max-inline-size: 100%;
  }
  .chip {
    flex: none;
    padding: 4px 8px;
    border-radius: var(--radius-sm);
    background: var(--card-soft);
    font-size: 0.82rem;
  }
  .own .chip {
    font-size: 1rem;
  }
  /* Names wrap at word boundaries; a lone chip that fills the row keeps the
     whole name on the chip and only breaks a word when it cannot fit at all. */
  .chip .name {
    min-inline-size: 0;
    max-inline-size: 100%;
    overflow-wrap: break-word;
  }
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
  .pool-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
    gap: 8px;
  }
  .pool-grid li {
    min-inline-size: 0;
  }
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
  .player:not(:disabled):hover {
    background: var(--card-soft);
  }
  .player:disabled {
    background: var(--card-soft);
    border-color: var(--border);
    color: var(--muted);
    cursor: default;
  }
  button {
    max-inline-size: 100%;
    overflow-wrap: anywhere;
  }
  dialog {
    width: min(calc(100% - 24px), 440px);
    max-height: calc(100dvh - 24px);
    padding: 16px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    color: var(--text);
    background: var(--card);
    overflow: auto;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
  }
  dialog h2 {
    margin-block-end: 12px;
  }
  dialog .actions {
    margin-block-start: 16px;
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 55%);
  }
  .arrival {
    animation: draft-arrival 350ms ease-out;
  }
  @keyframes draft-arrival {
    from {
      opacity: 0;
      transform: translateY(12px);
    }
  }
  @keyframes draft-fade {
    from {
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .arrival {
      animation-name: draft-fade;
      animation-duration: 120ms !important;
    }
  }
</style>
