<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../../lib/supabase'
  import {
    startGameClockWithoutMarker,
    startGameClockWithMarker,
    stopGameClock,
    setScoringSettings,
    resetStoredGame,
    HostOpError,
  } from '../../lib/host'
  import { captureStartPosition, type StartPosition } from '../../lib/media'
  import {
    DEFAULT_FROSTBYTE_INTERVAL_MIN,
    DEFAULT_LIMITS,
    MAX_FROSTBYTE_INTERVAL_MIN,
    MIN_FROSTBYTE_INTERVAL_MIN,
    type GameLimits,
  } from '../../lib/game'
  import type { MediaArchiveResult } from '../../lib/mediaArchive'
  import ExportControls from './ExportControls.svelte'
  import ClockDarkIcon from '../../lib/icons/ClockDarkIcon.svelte'
  import ClockLightIcon from '../../lib/icons/ClockLightIcon.svelte'
  import FinishFlagDarkIcon from '../../lib/icons/FinishFlagDarkIcon.svelte'
  import FinishFlagLightIcon from '../../lib/icons/FinishFlagLightIcon.svelte'
  import LockDarkIcon from '../../lib/icons/LockDarkIcon.svelte'
  import LockLightIcon from '../../lib/icons/LockLightIcon.svelte'
  import ResetDarkIcon from '../../lib/icons/ResetDarkIcon.svelte'
  import ResetLightIcon from '../../lib/icons/ResetLightIcon.svelte'
  import StopDarkIcon from '../../lib/icons/StopDarkIcon.svelte'
  import StopLightIcon from '../../lib/icons/StopLightIcon.svelte'
  import type { HostCtx, HostOps } from './context'

  let {
    supabase,
    gameStart,
    clockError,
    ended,
    finalised,
    votesOpenAt,
    onvoting,
    limits,
    frostbyteInterval,
    onChanged,
    ctx,
    wrap,
    fail,
    done,
    onreset,
  }: {
    supabase: Supabase
    gameStart: number | null
    clockError: boolean
    ended: boolean
    finalised: boolean
    votesOpenAt: number | null
    onvoting: () => void
    limits: GameLimits | null
    frostbyteInterval: number | null
    onChanged: () => void | Promise<void>
    ctx: HostCtx
    wrap: HostOps['wrap']
    fail: HostOps['fail']
    done: HostOps['done']
    onreset?: ((message: string) => void) | null
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const ClockIcon = $derived(darkScheme.current ? ClockDarkIcon : ClockLightIcon)
  const FinishFlagIcon = $derived(darkScheme.current ? FinishFlagDarkIcon : FinishFlagLightIcon)
  const LockIcon = $derived(darkScheme.current ? LockDarkIcon : LockLightIcon)
  const ResetIcon = $derived(darkScheme.current ? ResetDarkIcon : ResetLightIcon)
  const StopIcon = $derived(darkScheme.current ? StopDarkIcon : StopLightIcon)

  function wrapOp(fn: () => Promise<void>): () => void {
    // Read the wrap prop at call time, not at component init.
    return () => {
      void wrap(fn)()
    }
  }

  const minutes = $derived(ctx.minutes)
  const activeLimits = $derived(limits ?? DEFAULT_LIMITS)
  let coarseStartLocation = $state(false)
  let locating = $state(false)
  let locationError = $state<string | null>(null)

  // -------------------------------------------------------------------------
  // Game clock.
  // -------------------------------------------------------------------------
  const doStartClock = wrapOp(async () => {
    if (clockError) return
    const testMode = limitsTestMode
    if (
      !confirm(
        testMode
          ? "Start in test mode? There is no time limit. This captures this phone's location as the start marker."
          : `Start the game clock now? This sets fresh ${activeLimits.soft}/${activeLimits.hard}-minute timers and captures this phone's location as the start marker.`
      )
    ) {
      return
    }
    coarseStartLocation = false
    locationError = null
    locating = true
    let marker: StartPosition
    try {
      marker = await captureStartPosition()
    } catch (e) {
      locationError =
        e instanceof Error ? e.message : 'Location capture failed — enable location and try again.'
      return
    } finally {
      locating = false
    }
    await startGameClockWithMarker(supabase, { marker, testMode })
    coarseStartLocation = marker.accuracy != null && marker.accuracy > 150
    await onChanged()
    done('Game on!')
  })

  const doStartWithoutMarker = wrapOp(async () => {
    if (clockError || gameStart != null || !locationError) return
    if (
      !confirm(
        'Start without a marker? The return task’s location cannot be verified. Return submissions will need host review.'
      )
    ) {
      return
    }
    await startGameClockWithoutMarker(supabase, limitsTestMode)
    locationError = null
    await onChanged()
    done('Game on! Return submissions will need host review.')
  })

  const doStopClock = wrapOp(async () => {
    if (clockError) return
    if (
      !confirm(
        'Stop the clock and close submissions now? Voting opens if any votable task has at least two eligible entries. Otherwise, results are finalised immediately.'
      )
    )
      return
    await stopGameClock(supabase)
    await onChanged()
    done(votesOpenAt !== null ? 'Clock stopped. Voting is open.' : 'Clock stopped.')
  })

  // Time limits + max penalty + Frostbyte cadence — inputs seeded from the
  // live row; typing takes precedence so frequent realtime refreshes don't
  // wipe edits.
  let limitsSoft = $state<number | ''>('')
  let limitsHard = $state<number | ''>('')
  let limitsPenalty = $state<number | ''>('')
  let limitsFrostbyte = $state<number | ''>('')
  let limitsTestMode = $state(false)
  let limitsDirty = false
  const activeFrostbyteInterval = $derived(frostbyteInterval ?? DEFAULT_FROSTBYTE_INTERVAL_MIN)
  $effect(() => {
    if (!limitsDirty && limits) {
      limitsSoft = limits.soft
      limitsHard = limits.hard
      limitsPenalty = limits.maxPenalty
      limitsFrostbyte = activeFrostbyteInterval
      limitsTestMode = limits.testMode === true
    }
  })

  const doSetLimits = wrapOp(async () => {
    if (gameStart != null) {
      fail('Scoring settings are locked once the game starts.')
      return
    }
    const soft = Number(limitsSoft)
    const hard = Number(limitsHard)
    const maxPenalty = Number(limitsPenalty)
    const frostbyte = Number(limitsFrostbyte)
    const testMode = limitsTestMode
    if (!Number.isInteger(soft) || soft < 1 || !Number.isInteger(hard) || hard < 1) {
      fail('Limits must be whole minutes, at least 1.')
      return
    }
    if (hard > 600) {
      fail('Hard limit capped at 600 minutes.')
      return
    }
    if (soft >= hard) {
      fail('Soft limit must be less than the hard limit.')
      return
    }
    if (!Number.isInteger(maxPenalty) || maxPenalty < 0 || maxPenalty > 1000) {
      fail('Max penalty must be a whole number between 0 and 1000.')
      return
    }
    if (
      !Number.isInteger(frostbyte) ||
      frostbyte < MIN_FROSTBYTE_INTERVAL_MIN ||
      frostbyte > MAX_FROSTBYTE_INTERVAL_MIN
    ) {
      fail('Frostbyte interval must be a whole number from 1 to 60 minutes.')
      return
    }
    if (
      !confirm(
        `Set scoring settings to soft ${soft} min / hard ${hard} min / max penalty ${maxPenalty} / Frostbyte every ${frostbyte} min / test mode ${testMode ? 'on' : 'off'}?\nThis locks once the game clock starts.`
      )
    ) {
      return
    }
    await setScoringSettings(supabase, {
      soft,
      hard,
      maxPenalty,
      testMode,
      frostbyteIntervalMinutes: frostbyte,
    })
    limitsDirty = false
    await onChanged()
    done(
      `Scoring settings updated: ${soft}/${hard} min, max penalty ${maxPenalty}, Frostbyte every ${frostbyte} min, test mode ${testMode ? 'on' : 'off'}.`
    )
  })

  // F4: if the clock starts while unsaved limit edits exist, drop them and
  // reseed from the server values — disabled inputs must never show numbers
  // the server would reject.
  $effect(() => {
    if (gameStart == null || !limitsDirty) return
    limitsDirty = false
    if (limits) {
      limitsSoft = limits.soft
      limitsHard = limits.hard
      limitsPenalty = limits.maxPenalty
      limitsFrostbyte = activeFrostbyteInterval
      limitsTestMode = limits.testMode === true
    }
  })

  // P-1503: limits lock once the clock starts; editable again while
  // game_start is null (fresh/new game).
  const limitsLocked = $derived(gameStart != null)

  // -------------------------------------------------------------------------
  // Full game reset (owner decision): the stored seed setup is the source of
  // truth. One confirmed action returns the game to its start — clock and
  // start marker cleared, teams/categories/tasks/bonuses rebuilt from the
  // saved config (names, mascots, and colors back to their seeded values),
  // seats/offers/picks and every score gone, trivia reopened. The guard keeps
  // an unexported archive from being discarded silently. Confirmed through a
  // modal <dialog> — destructive actions get an explicit, cancelable step.
  // -------------------------------------------------------------------------
  let resetDialog = $state<HTMLDialogElement | null>(null)
  let resetGuarded = $state(false)
  let resetGuardMessage = $state<string | null>(null)

  function openReset() {
    resetGuarded = false
    resetGuardMessage = null
    resetDialog?.showModal()
  }

  function onResetClose() {
    // Esc / back gesture / cancel — no reset ran; clear the guard state so
    // the next open starts clean.
    resetGuarded = false
    resetGuardMessage = null
  }

  // P-1526: an acknowledged results download satisfies the reset guard, so
  // the dialog drops straight to the plain reset button.
  function onResultsExported() {
    resetGuarded = false
    resetGuardMessage = null
  }

  function runReset(force: boolean) {
    void wrap(async () => {
      let media: MediaArchiveResult | null = null
      try {
        media = await resetStoredGame(supabase, force)
      } catch (e) {
        if (
          e instanceof HostOpError &&
          e.status === 409 &&
          (e.code === 'results_not_exported' || e.code === 'results_not_finalised')
        ) {
          resetGuarded = e.code === 'results_not_exported'
          resetGuardMessage = e.message
          return
        }
        throw e
      }
      coarseStartLocation = false
      resetDialog?.close()
      // The people rows no longer exist: sign this device out and land on the
      // join screen (the host code survives, #16). Without the callback the
      // panel just refreshes in place.
      const archived = media?.moved
        ? ` ${media.moved} media file(s) archived to ${media.folder}.`
        : ''
      const message = `Game reset — everyone rejoins at the start.${archived}`
      if (onreset) onreset(message)
      else {
        await onChanged()
        done(message)
      }
    })()
  }

  // The guard's bypass is the only path that discards an unexported archive:
  // it names the loss in a second confirm, never a silent force.
  function confirmForcedReset() {
    if (
      !confirm('Results were not exported — resetting discards them permanently. Reset anyway?')
    ) {
      return
    }
    runReset(true)
  }
</script>

<div class="card">
  <h3 class="sub">Game clock</h3>
  {#if clockError}
    <p class="error-box">Clock unavailable — clock controls and evidence uploads are paused.</p>
  {:else if finalised}
    <p class="muted"><FinishFlagIcon /> Results finalised.</p>
    <!-- P-1527 H1 (owner decision): a restart is a NEW game and wipes the
           previous one; the export archive is the only record. -->
    <p class="error-box">
      A restart is a new game: submissions, votes, bonuses, and penalties from the previous game are
      WIPED. Reset only after exporting the results.
    </p>
  {:else if ended}
    <p class="muted"><FinishFlagIcon /> Submissions closed.</p>
    {#if votesOpenAt !== null}
      <p>Voting is open. The game ends when everyone votes or you close voting.</p>
      <button class="btn btn-sm btn-secondary" type="button" onclick={onvoting}>
        Manage voting
      </button>
    {/if}
  {:else if gameStart == null}
    <p class="muted">Game hasn't started.</p>
    <p class="muted tiny">Starting captures this phone's location as the start marker.</p>
    <button class="btn btn-sm btn-primary" type="button" disabled={ctx.busy} onclick={doStartClock}>
      ▶ Start game
    </button>
    {#if locating}
      <p class="muted" role="status">Finding this phone’s location…</p>
    {:else if locationError}
      <p class="error-box" role="alert">
        {locationError} You can also start without a marker, but return submissions will need host review.
      </p>
      <button
        class="btn btn-sm btn-secondary"
        type="button"
        disabled={ctx.busy}
        onclick={doStartWithoutMarker}
      >
        Start without a marker
      </button>
    {/if}
  {:else if !activeLimits.testMode && minutes >= activeLimits.hard}
    <p class="muted"><ClockIcon /> Time’s up. Voting will open if there are competing entries.</p>
    <button
      class="btn btn-sm btn-secondary"
      type="button"
      disabled={ctx.busy}
      onclick={doStopClock}
    >
      End game
    </button>
  {:else}
    <p class="muted">{Math.floor(minutes)} min elapsed</p>
    <button class="btn btn-sm btn-danger" type="button" disabled={ctx.busy} onclick={doStopClock}>
      <StopIcon /> End game
    </button>
  {/if}
  {#if coarseStartLocation}
    <p class="muted tiny" role="status">Location is coarse — the start marker may be off</p>
  {/if}

  <!-- Time limits + max penalty: host-configurable until the clock starts;
         locked for the rest of the game (P-1503, P-1527). -->
  <h4 class="sub">Scoring settings (minutes)</h4>
  {#if limitsLocked}
    <p class="muted tiny"><LockIcon /> Scoring settings locked.</p>
  {/if}
  <label class="test-mode">
    <input
      type="checkbox"
      bind:checked={limitsTestMode}
      onchange={() => (limitsDirty = true)}
      disabled={limitsLocked}
    />
    Test mode
  </label>
  <p class="muted tiny">No time limit; runs until you end it. Decay and late penalty are off.</p>
  <div class="two-col">
    <label class="limit-field">
      <span class="muted tiny">Soft (deadline)</span>
      <input
        type="number"
        min="1"
        max="599"
        bind:value={limitsSoft}
        oninput={() => (limitsDirty = true)}
        disabled={limitsLocked}
      />
    </label>
    <label class="limit-field">
      <span class="muted tiny">Hard (submissions close)</span>
      <input
        type="number"
        min="2"
        max="600"
        bind:value={limitsHard}
        oninput={() => (limitsDirty = true)}
        disabled={limitsLocked}
      />
    </label>
  </div>
  <div class="two-col">
    <label class="limit-field">
      <span class="muted tiny">Max late-return penalty</span>
      <input
        type="number"
        min="0"
        max="1000"
        bind:value={limitsPenalty}
        oninput={() => (limitsDirty = true)}
        disabled={limitsLocked}
      />
    </label>
    <label class="limit-field">
      <span class="muted tiny">Frostbyte every (min)</span>
      <input
        type="number"
        min={MIN_FROSTBYTE_INTERVAL_MIN}
        max={MAX_FROSTBYTE_INTERVAL_MIN}
        bind:value={limitsFrostbyte}
        oninput={() => (limitsDirty = true)}
        disabled={limitsLocked}
      />
    </label>
  </div>
  <p class="muted tiny">
    Frostbyte posts at this interval from the clock start. The wrap-up follows final results.
  </p>
  <button
    class="btn btn-sm btn-secondary form-action"
    type="button"
    disabled={ctx.busy || limitsLocked}
    onclick={doSetLimits}
  >
    Save settings
  </button>
</div>

{#if !clockError && gameStart != null}
  <div class="card">
    <h3 class="sub">Results</h3>
    {#if finalised}<p class="muted tiny">Export JSON before resetting.</p>{/if}
    <ExportControls {supabase} {ctx} {wrap} {finalised} onexported={onResultsExported} />
  </div>
  <div class="card reset-card">
    <h3 class="sub">New game</h3>
    <button class="btn btn-sm btn-danger" type="button" disabled={ctx.busy} onclick={openReset}>
      <ResetIcon /> Reset game…
    </button>
  </div>
{/if}

<dialog bind:this={resetDialog} aria-labelledby="reset-title" onclose={onResetClose}>
  <h3 id="reset-title">Reset for a new game?</h3>
  <p>
    The game returns to its saved start: the clock clears to “not started”, and a fresh
    <strong>Start game</strong> begins the new game.
  </p>
  <p>
    Teams, categories, tasks, and bonuses are rebuilt from the saved config — team names, mascots,
    and colors go back to their seeded values. Trivia reopens, and every score, seat, captain offer,
    and pick is cleared.
  </p>
  <p class="muted tiny">
    Everyone rejoins by name at the start. Export final results before resetting. This cannot be
    undone.
  </p>
  {#if resetGuardMessage}
    <p class="error-box" role="alert">{resetGuardMessage}</p>
  {/if}
  <ExportControls {supabase} {ctx} {wrap} {finalised} onexported={onResultsExported} />
  <div class="dialog-actions">
    <!-- svelte-ignore a11y_autofocus -->
    <button
      class="btn btn-sm btn-secondary"
      type="button"
      autofocus
      onclick={() => resetDialog?.close()}
    >
      Cancel
    </button>
    {#if resetGuarded}
      <button
        class="btn btn-sm btn-danger"
        type="button"
        disabled={ctx.busy}
        onclick={confirmForcedReset}
      >
        Reset anyway
      </button>
    {:else}
      <button
        class="btn btn-sm btn-danger"
        type="button"
        disabled={ctx.busy}
        onclick={() => runReset(false)}
      >
        Reset game
      </button>
    {/if}
  </div>
</dialog>

<style>
  .test-mode {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 44px;
  }

  .test-mode input {
    width: 1em;
    height: 1em;
    min-height: 0;
    padding: 0;
  }
</style>
