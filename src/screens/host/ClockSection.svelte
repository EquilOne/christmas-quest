<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../../lib/supabase'
  import {
    startGameClockWithMarker,
    stopGameClock,
    setScoringSettings,
    resetGame,
    exportResults,
    acknowledgeResultsExport,
    HostOpError,
  } from '../../lib/host'
  import { captureStartPosition } from '../../lib/media'
  import { DEFAULT_LIMITS } from '../../lib/game'
  import { downloadResults } from '../../lib/results'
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
  import SectionShell from './SectionShell.svelte'

  let {
    supabase,
    gameStart,
    clockError,
    ended,
    limits,
    onChanged,
    ctx,
    wrap,
    fail,
    done,
    backLabel,
    onback,
  }: {
    supabase: Supabase
    gameStart: number | null
    clockError: boolean
    ended: boolean
    limits: { soft: number; hard: number; maxPenalty: number } | null
    onChanged: () => void | Promise<void>
    ctx: HostCtx
    wrap: HostOps['wrap']
    fail: HostOps['fail']
    done: HostOps['done']
    backLabel: string
    onback: () => void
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

  // -------------------------------------------------------------------------
  // Game clock.
  // -------------------------------------------------------------------------
  const doStartClock = wrapOp(async () => {
    if (clockError) return
    const restart = ended
    // Restart-carries-limits (P-1503): the optional fields below are
    // prefilled with the current values; sending them only when changed.
    // Empty/unchanged keeps the current values; the server stays
    // authoritative. maxPenalty follows the same one-shot rule.
    // P-1527: the start marker is load-bearing (the return task validates
    // against it) — it is captured below and blocks the start on failure.
    let limits: { soft: number; hard: number } | undefined
    let maxPenalty: number | undefined
    if (restart) {
      const softEmpty = restartLimitEmpty(restartSoft)
      const hardEmpty = restartLimitEmpty(restartHard)
      const penaltyEmpty = restartLimitEmpty(restartMaxPenalty)
      if ((!softEmpty && hardEmpty) || (softEmpty && !hardEmpty)) {
        fail('Set both limits, or clear both to keep the current values.')
        return
      }
      if (!softEmpty && !hardEmpty) {
        const soft = Number(restartSoft)
        const hard = Number(restartHard)
        if (soft !== activeLimits.soft || hard !== activeLimits.hard) {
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
          limits = { soft, hard }
        }
      }
      if (!penaltyEmpty) {
        const pen = Number(restartMaxPenalty)
        if (pen !== activeLimits.maxPenalty) {
          if (!Number.isInteger(pen) || pen < 0 || pen > 1000) {
            fail('Max penalty must be a whole number between 0 and 1000.')
            return
          }
          maxPenalty = pen
        }
      }
    }
    if (
      !confirm(
        restart
          ? `Restart the game as a NEW game? This WIPES the previous game's submissions, votes, bonuses, and penalties, sets fresh ${restartPreview.soft}/${restartPreview.hard}-minute timers, and captures this phone's location as the start marker. The previous records are gone unless you downloaded the results.`
          : `Start the game clock now? This sets fresh ${restartPreview.soft}/${restartPreview.hard}-minute timers and captures this phone's location as the start marker.`,
      )
    ) {
      return
    }
    coarseStartLocation = false
    let marker: { lat: number; lng: number; accuracy: number | null }
    try {
      marker = await captureStartPosition()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Location capture failed — enable location and try again.')
      return
    }
    coarseStartLocation = marker.accuracy != null && marker.accuracy > 150
    const start = (bypass: boolean) =>
      startGameClockWithMarker(supabase, {
        force: restart,
        bypassExportGuard: bypass,
        limits,
        maxPenalty,
        marker,
      })
    try {
      await start(false)
    } catch (e) {
      // P-1526 guard: an ended game that was never exported (or changed
      // since the export) refuses the restart. Offer the explicit bypass
      // only after naming what is lost — never bypass silently.
      if (!restart || !(e instanceof HostOpError) || e.code !== 'results_not_exported') throw e
      if (
        !confirm(
          "This game's results have not been exported since it ended. Restarting now DISCARDS them permanently. Restart anyway?",
        )
      ) {
        fail(e.message)
        return
      }
      await start(true)
    }
    await onChanged()
    done(
      restart
        ? 'New game started — the previous records were cleared.'
        : 'Game on! Clock started.',
    )
  })

  const doStopClock = wrapOp(async () => {
    if (clockError) return
    if (!confirm('End the game? This stops the clock for everyone.')) return
    await stopGameClock(supabase)
    onChanged()
    done('Game ended.')
  })

  // Time limits + max penalty — inputs seeded from the live row; typing
  // takes precedence so frequent realtime refreshes don't wipe edits.
  let limitsSoft = $state<number | ''>('')
  let limitsHard = $state<number | ''>('')
  let limitsPenalty = $state<number | ''>('')
  let limitsDirty = false
  $effect(() => {
    if (!limitsDirty && limits) {
      limitsSoft = limits.soft
      limitsHard = limits.hard
      limitsPenalty = limits.maxPenalty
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
      !confirm(
        `Set scoring settings to soft ${soft} min / hard ${hard} min / max penalty ${maxPenalty}?\nThis locks once the game clock starts.`,
      )
    ) {
      return
    }
    await setScoringSettings(supabase, { soft, hard, maxPenalty })
    limitsDirty = false
    await onChanged()
    done(`Scoring settings updated: ${soft}/${hard} min, max penalty ${maxPenalty}.`)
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
    }
  })

  // Restart-carries-limits: restart-only fields, seeded from the effective
  // values while the game shows as ended; reseeding stops once the host edits.
  // Svelte binds cleared number inputs as null, so empty means '' or null.
  let restartSoft = $state<number | ''>('')
  let restartHard = $state<number | ''>('')
  let restartMaxPenalty = $state<number | ''>('')
  let restartLimitsTouched = false
  const restartLimitEmpty = (v: number | '' | null | undefined): boolean => v === '' || v == null
  const restartPreview = $derived(
    restartLimitEmpty(restartSoft) || restartLimitEmpty(restartHard)
      ? activeLimits
      : { soft: Number(restartSoft), hard: Number(restartHard), maxPenalty: activeLimits.maxPenalty },
  )
  $effect(() => {
    if (!ended) {
      restartLimitsTouched = false
      return
    }
    if (!restartLimitsTouched) {
      restartSoft = activeLimits.soft
      restartHard = activeLimits.hard
      restartMaxPenalty = activeLimits.maxPenalty
    }
  })

  // P-1503: limits lock once the clock starts; editable again while
  // game_start is null (fresh/new game).
  const limitsLocked = $derived(gameStart != null)

  // -------------------------------------------------------------------------
  // New game / reset (issue #6): clear the clock back to "not started" so a
  // fresh game can be timed and the time limits unlock again. Optionally wipe
  // per-game scoring data for a clean board. Confirmed through a modal
  // <dialog> — destructive actions get an explicit, cancelable step.
  // -------------------------------------------------------------------------
  let resetDialog = $state<HTMLDialogElement | null>(null)
  let resetWipe = $state(false)
  let resetGuarded = $state(false)
  let resetGuardMessage = $state<string | null>(null)
  let dialogExportError = $state<string | null>(null)
  let dialogExportNotice = $state<string | null>(null)

  function openReset() {
    resetWipe = false
    resetGuarded = false
    resetGuardMessage = null
    dialogExportError = null
    dialogExportNotice = null
    resetDialog?.showModal()
  }

  function onResetClose() {
    // Esc / back gesture / cancel — no reset ran; clear the guard state so
    // the next open starts clean.
    resetWipe = false
    resetGuarded = false
    resetGuardMessage = null
    dialogExportError = null
    dialogExportNotice = null
  }

  async function exportAndDownload(): Promise<string> {
    const doc = await exportResults(supabase)
    const name = downloadResults(doc)
    await acknowledgeResultsExport(supabase, doc.fingerprint)
    resetGuarded = false
    resetGuardMessage = null
    return doc.scoreboard
      ? `Results saved to ${name}. A reset is allowed now.`
      : `Results saved to ${name}, but the standings could not be computed.`
  }

  const doExport = wrapOp(async () => {
    done(await exportAndDownload())
  })

  function exportFromDialog() {
    dialogExportError = null
    dialogExportNotice = null
    void wrap(async () => {
      try {
        dialogExportNotice = await exportAndDownload()
      } catch (e) {
        dialogExportError = e instanceof Error ? e.message : 'Export failed.'
      }
    })()
  }

  function runReset(force: boolean) {
    const wipe = resetWipe
    void wrap(async () => {
      try {
        await resetGame(supabase, wipe, force)
      } catch (e) {
        // P-1526 guard: results_not_exported keeps the dialog open for export or force.
        if (e instanceof HostOpError && e.status === 409 && e.code === 'results_not_exported') {
          resetGuarded = true
          resetGuardMessage = e.message
          return
        }
        throw e
      }
      coarseStartLocation = false
      resetDialog?.close()
      await onChanged()
      done(
        wipe
          ? 'New game ready — clock cleared and scores wiped.'
          : 'New game ready — clock cleared. Old scores are still on the board.',
      )
    })()
  }
</script>

<SectionShell title="Game clock" {backLabel} {onback}>
  {#snippet icon()}
    <ClockIcon />
  {/snippet}
  <div class="card">
    {#if clockError}
      <p class="error-box">Clock unavailable — clock controls and evidence uploads are paused.</p>
    {:else if ended}
      <p class="muted"><FinishFlagIcon /> Ended.</p>
      <!-- P-1527 H1 (owner decision): a restart is a NEW game and wipes the
           previous one; the export archive is the only record. -->
      <p class="error-box">
        A restart is a new game: submissions, votes, bonuses, and penalties from the
        previous game are WIPED. Download the results first if you want to keep them.
      </p>
      <!-- Restart-carries-limits (P-1503): optional new limits applied
           atomically with the fresh game_start; as-is keeps current. -->
      <p class="muted tiny">
        New limits for the new game (optional — leave as-is to keep
        {activeLimits.soft}/{activeLimits.hard}, max penalty {activeLimits.maxPenalty}):
      </p>
      <div class="two-col">
        <label class="limit-field">
          <span class="muted tiny">Soft (decay starts)</span>
          <input type="number" min="1" max="599" bind:value={restartSoft} oninput={() => (restartLimitsTouched = true)} disabled={ctx.busy} />
        </label>
        <label class="limit-field">
          <span class="muted tiny">Hard (submissions close)</span>
          <input type="number" min="2" max="600" bind:value={restartHard} oninput={() => (restartLimitsTouched = true)} disabled={ctx.busy} />
        </label>
      </div>
      <div class="two-col">
        <label class="limit-field">
          <span class="muted tiny">Max late penalty</span>
          <input type="number" min="0" max="1000" bind:value={restartMaxPenalty} oninput={() => (restartLimitsTouched = true)} disabled={ctx.busy} />
        </label>
      </div>
      <button class="btn btn-sm btn-danger" type="button" disabled={ctx.busy} onclick={doStartClock}>
        Restart as a new game (wipe + fresh {restartPreview.soft}/{restartPreview.hard})
      </button>
    {:else if gameStart == null}
      <p class="muted">Not started. Full points until the clock runs.</p>
      <p class="muted tiny">Starting captures this phone's location as the start marker.</p>
      <button class="btn btn-sm btn-primary" type="button" disabled={ctx.busy} onclick={doStartClock}>
        ▶ Start game
      </button>
    {:else if minutes >= activeLimits.hard}
      <p class="muted"><ClockIcon /> Time's up — submissions closed.</p>
      <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy} onclick={doStopClock}>
        End game
      </button>
    {:else}
      <p class="muted">
        Running — {Math.floor(minutes)} min elapsed · decay starts at {activeLimits.soft}, hard
        stop at {activeLimits.hard}.
      </p>
      <button class="btn btn-sm btn-danger" type="button" disabled={ctx.busy} onclick={doStopClock}>
        <StopIcon /> End game
      </button>
    {/if}
    {#if coarseStartLocation}
      <p class="muted tiny" role="status">Location is coarse — the start marker may be off</p>
    {/if}

    <!-- Time limits + max penalty: host-configurable until the clock starts;
         locked for the rest of the game (P-1503, P-1527). -->
    <h3 class="sub">Scoring settings (minutes)</h3>
    {#if limitsLocked}
      <p class="muted tiny"><LockIcon /> Locked — scoring settings can't change once the game starts.</p>
    {/if}
    <div class="two-col">
      <label class="limit-field">
        <span class="muted tiny">Soft (deadline)</span>
        <input type="number" min="1" max="599" bind:value={limitsSoft} oninput={() => (limitsDirty = true)} disabled={limitsLocked} />
      </label>
      <label class="limit-field">
        <span class="muted tiny">Hard (submissions close)</span>
        <input type="number" min="2" max="600" bind:value={limitsHard} oninput={() => (limitsDirty = true)} disabled={limitsLocked} />
      </label>
    </div>
    <div class="two-col">
      <label class="limit-field">
        <span class="muted tiny">Max late-return penalty</span>
        <input type="number" min="0" max="1000" bind:value={limitsPenalty} oninput={() => (limitsDirty = true)} disabled={limitsLocked} />
      </label>
    </div>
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
      <p class="muted tiny">Download the full game as JSON. An ended game must be exported before it can be reset.</p>
      <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy} onclick={doExport}>
        Export results
      </button>
    </div>
    <div class="card reset-card">
      <h3 class="sub">New game</h3>
      <p class="muted tiny">
        Starting over? Reset the clock to “not started” — time limits unlock for the fresh game.
      </p>
      <button class="btn btn-sm btn-danger" type="button" disabled={ctx.busy} onclick={openReset}>
        <ResetIcon /> Reset for a new game…
      </button>
    </div>
  {/if}
</SectionShell>

<dialog bind:this={resetDialog} aria-labelledby="reset-title" onclose={onResetClose}>
  <h3 id="reset-title">Reset for a new game?</h3>
  <p>
    The game clock clears to “not started”, and time limits become editable again. A fresh
    <strong>Start game</strong> begins the new game.
  </p>
  <label class="dialog-wipe">
    <input type="checkbox" bind:checked={resetWipe} />
    <span>
      Also wipe all scores — deletes every submission, vote, and bonus award so the new game starts
      at zero. <strong>This cannot be undone.</strong> Without it, old points stay on the board.
    </span>
  </label>
  {#if resetGuarded}
    <p class="error-box">{resetGuardMessage ?? 'Results were not exported after the game ended.'}</p>
  {/if}
  {#if dialogExportNotice}<p class="notice" role="status">{dialogExportNotice}</p>{/if}
  {#if dialogExportError}<p class="error-box">{dialogExportError}</p>{/if}
  <div class="dialog-actions">
    <!-- svelte-ignore a11y_autofocus -->
    <button class="btn btn-sm btn-secondary" type="button" autofocus onclick={() => resetDialog?.close()}>
      Cancel
    </button>
    {#if resetGuarded}
      <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy} onclick={exportFromDialog}>
        Export results
      </button>
      <button class="btn btn-sm btn-danger" type="button" disabled={ctx.busy} onclick={() => runReset(true)}>
        Reset anyway (force)
      </button>
    {:else}
      <button class="btn btn-sm btn-danger" type="button" disabled={ctx.busy} onclick={() => runReset(false)}>
        Reset game
      </button>
    {/if}
  </div>
</dialog>
