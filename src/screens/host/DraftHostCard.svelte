<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import {
    draftFailure,
    hostDraftAction,
    watchDraft,
    type DraftAction,
    type DraftTeam,
  } from '../../lib/draft.svelte'
  import type { Supabase } from '../../lib/supabase'
  import { SMALL_TEAM_SIZE } from '../../lib/teamCapacity'

  let { supabase }: { supabase: Supabase } = $props()

  type HostAction = Exclude<DraftAction, 'draft-pick'>

  let blockedTurn = $state<number>()

  const store = watchDraft(
    untrack(() => supabase),
    'host',
    () => true
  )
  onDestroy(() => store.stop())

  const board = $derived(store.view)
  const turn = $derived(board?.state)
  const started = $derived(Boolean(turn?.started_at))
  const choosingCaptains = $derived(turn?.phase === 'offers')
  const captains = $derived(
    board?.teams.filter(({ captain_person_id }) => captain_person_id).length ?? 0
  )
  const complete = $derived(turn?.phase === 'complete')
  const picking = $derived(board?.teams.find(({ id }) => id === turn?.current_team_id))
  const captain = $derived(board?.people.find(({ id }) => id === picking?.captain_person_id))
  const waiting = $derived.by(() => {
    if (!board) return 0
    if (!started) return board.people.filter(({ team_id }) => !team_id).length
    const inPool = new Set(board.pool.map(({ person_id }) => person_id))
    return board.people.filter(({ id, team_id }) => !team_id && inPool.has(id)).length
  })
  const turnOpen = $derived(
    Boolean(started && !complete && picking && turn && turn.turn_seq !== blockedTurn)
  )
  const summary = $derived.by(() => {
    if (!store.loaded) return 'Loading draft…'
    if (!board || !turn) return 'No draft yet.'
    if (choosingCaptains)
      return `${captains}/${board.teams.length} captains accepted. Manage offers under Trivia & captains.`
    if (!started) return `${waiting} waiting · ${board.teams.length} teams`
    if (complete) return 'Draft complete.'
    if (!picking) return 'Draft paused.'
    const members = board.people.filter(({ team_id }) => team_id === picking.id)
    const cap = members.some(({ small_team }) => small_team)
      ? ` · ${members.length}/${SMALL_TEAM_SIZE} seats`
      : ''
    return `${teamName(picking)}${captain ? ` · ${captain.name}` : ''} · Pick ${turn.current_pick_index + 1}${cap}`
  })

  let busy = $state(false)
  let pending = $state<{ action: HostAction; turnSeq?: number; prompt: string } | null>(null)
  let dialogError = $state('')
  let dialogRetryable = $state(false)
  let inlineError = $state('')
  let trigger: HTMLButtonElement | null = null
  let dialog = $state<HTMLDialogElement>()
  let firstButton = $state<HTMLButtonElement>()
  let heading = $state<HTMLHeadingElement>()
  let live = true
  onDestroy(() => {
    live = false
  })

  function teamName(team: DraftTeam): string {
    return team.name ?? `Team ${team.join_code}`
  }

  function reveal(node: HTMLElement) {
    node.scrollIntoView({ block: 'nearest' })
  }

  async function ask(action: HostAction, button: HTMLButtonElement) {
    if (busy || pending || !turn || !store.isCurrent()) return
    if (action !== 'start-draft' && !turnOpen) return
    const team = picking ? teamName(picking) : 'the current team'
    trigger = button
    inlineError = ''
    pending =
      action === 'start-draft'
        ? { action, prompt: 'Start picks and lock the pool?' }
        : {
            action,
            turnSeq: turn.turn_seq,
            prompt: action === 'draft-skip' ? `Skip ${team}'s pick?` : `Auto-pick for ${team}?`,
          }
    await tick()
    if (!live) return
    dialog?.showModal()
    firstButton?.focus()
  }

  async function close() {
    const target = trigger
    dialog?.close()
    pending = null
    dialogError = ''
    trigger = null
    await tick()
    if (!live) return
    if (target?.isConnected && !target.disabled) target.focus()
    else heading?.focus()
  }

  async function run() {
    const move = pending
    if (!move || busy) return
    busy = true
    dialogError = ''
    try {
      if (move.turnSeq !== undefined && move.turnSeq !== turn?.turn_seq)
        throw new Error('stale_turn: the turn changed')
      await hostDraftAction(supabase, move.action, move.turnSeq)
      if (move.turnSeq !== undefined) blockedTurn = move.turnSeq
      busy = false
      await close()
      void store.refresh()
    } catch (error) {
      const failure = draftFailure(error, move.action)
      if (failure.code === 'stale_turn') {
        if (move.turnSeq !== undefined) blockedTurn = move.turnSeq
        void store.refresh()
      }
      dialogError = failure.message
      dialogRetryable = failure.retryable
      inlineError = failure.message
      busy = false
      await tick()
      firstButton?.focus()
    } finally {
      busy = false
    }
  }
</script>

<section class="card draft-host" aria-labelledby="draft-host-title">
  <h3 id="draft-host-title" tabindex="-1" bind:this={heading}>Draft</h3>
  {#if choosingCaptains}
    <h4>Stage 1: Choose captains</h4>
  {:else if turn?.phase === 'draft'}
    <h4>Stage 2: Pick teammates</h4>
  {/if}
  <p>{summary}</p>
  {#if store.failed}
    <div class="notice-row">
      <p class="error-box" role="alert">Could not refresh the draft.</p>
      <button class="btn btn-secondary btn-sm" type="button" onclick={() => void store.refresh()}>
        Retry refresh
      </button>
    </div>
  {/if}
  {#if board && !complete && !choosingCaptains}
    <div class="actions">
      {#if started}
        <button
          class="btn btn-secondary btn-sm"
          type="button"
          disabled={busy || !turnOpen}
          aria-haspopup="dialog"
          onclick={(event) => ask('draft-skip', event.currentTarget)}
        >
          Skip pick
        </button>
        <button
          class="btn btn-secondary btn-sm"
          type="button"
          disabled={busy || !turnOpen}
          aria-haspopup="dialog"
          onclick={(event) => ask('draft-auto-pick', event.currentTarget)}
        >
          Auto-pick
        </button>
      {:else}
        <button
          class="btn btn-primary btn-sm"
          type="button"
          disabled={busy}
          aria-haspopup="dialog"
          onclick={(event) => ask('start-draft', event.currentTarget)}
        >
          Start picks
        </button>
      {/if}
    </div>
  {/if}
  {#if inlineError && !pending}
    <p class="error-box" role="alert" use:reveal>{inlineError}</p>
  {/if}
  <dialog
    bind:this={dialog}
    aria-labelledby="draft-host-confirm"
    oncancel={(event) => {
      event.preventDefault()
      if (!busy) void close()
    }}
  >
    <h2 id="draft-host-confirm">{pending?.prompt}</h2>
    {#if dialogError}
      <p class="error-box" role="alert">{dialogError}</p>
    {/if}
    <div class="actions">
      <button
        class="btn btn-secondary btn-sm"
        type="button"
        disabled={busy}
        bind:this={firstButton}
        onclick={close}
      >
        {dialogError ? 'Close' : 'Cancel'}
      </button>
      {#if !dialogError || dialogRetryable}
        <button class="btn btn-primary btn-sm" type="button" disabled={busy} onclick={run}>
          {busy ? 'Saving…' : dialogError ? 'Try again' : 'Confirm'}
        </button>
      {/if}
    </div>
  </dialog>
</section>

<style>
  .draft-host {
    display: grid;
    gap: 8px;
    margin-block-end: 12px;
    min-inline-size: 0;
  }
  .draft-host p {
    margin: 0;
    text-wrap: pretty;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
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
</style>
