<script module lang="ts">
  import type { GameClockSnapshot } from './countdown'

  // Last successful game_state read, kept for the lifetime of the page: the
  // shell unmounts on a task detail, and a remounted pill must show the last
  // known label instead of flashing a placeholder.
  let lastGood: GameClockSnapshot | null = null
</script>

<script lang="ts">
  import {
    DEFAULT_LIMITS,
    effectiveMinutes,
    getGameState,
    subscribeGameState,
    type GameLimits,
  } from './game'
  import { countdownLabel } from './countdown'
  import type { Supabase } from './supabase'

  let { supabase }: { supabase: Supabase } = $props()

  let gameStart = $state<number | null>(lastGood?.gameStart ?? null)
  let endedAt = $state<number | null>(lastGood?.endedAt ?? null)
  let resultsFinalisedAt = $state<number | null>(lastGood?.resultsFinalisedAt ?? null)
  let votesOpenAt = $state<number | null>(lastGood?.votesOpenAt ?? null)
  let limits = $state<GameLimits>(lastGood?.limits ?? DEFAULT_LIMITS)
  // Nothing renders until a read has resolved, so a remount never shows a
  // placeholder that reads as a real clock state.
  let ready = $state(lastGood !== null)
  // C21 fail-closed: a failed read keeps the last known numbers but flags the
  // clock unavailable instead of inventing a countdown.
  let clockError = $state(false)
  let now = $state(Date.now())
  let pillHeight = $state(0)

  const label = $derived(
    countdownLabel({
      clockError,
      endedAt,
      resultsFinalisedAt,
      votesOpenAt,
      gameStart,
      minutes: effectiveMinutes(gameStart, endedAt, now),
      limits,
      now,
    })
  )

  async function apply(): Promise<void> {
    const gs = await getGameState(supabase)
    if (gs.status === 'error') {
      clockError = true
      ready = true
      return
    }
    clockError = false
    gameStart = gs.gameStart
    endedAt = gs.endedAt
    resultsFinalisedAt = gs.resultsFinalisedAt
    votesOpenAt = gs.votesOpenAt
    limits = gs.limits
    lastGood = gs
    ready = true
  }

  $effect(() => {
    const unsub = subscribeGameState(supabase, () => void apply())
    void apply()
    return unsub
  })

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000)
    return () => clearInterval(t)
  })

  // The pill floats over the end of the page: publish its measured height so
  // the scrolling screens reserve exactly that band and nothing ends up
  // permanently underneath it.
  $effect(() => {
    const root = document.documentElement.style
    if (pillHeight > 0) root.setProperty('--countdown-pill-height', `${pillHeight}px`)
    return () => root.removeProperty('--countdown-pill-height')
  })
</script>

{#if ready}
  <p class="pill" role="timer" aria-live="off" bind:offsetHeight={pillHeight}>{label}</p>
{/if}

<style>
  .pill {
    position: fixed;
    left: 50%;
    translate: -50% 0;
    bottom: calc(var(--bottom-nav-height, 0px) + 12px);
    z-index: 1150;
    /* Shrink-to-fit measures from the 50% left offset, which would cap the
       pill at half the screen; max-content keeps the label on one line and
       max-inline-size still holds it inside the shell and the notches. */
    inline-size: max-content;
    max-inline-size: min(
      36rem,
      calc(
        100% - 24px - var(--inset-left, env(safe-area-inset-left, 0px)) -
          var(--inset-right, env(safe-area-inset-right, 0px))
      )
    );
    margin: 0;
    padding: 6px 14px;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    background: var(--card);
    color: var(--text);
    box-shadow: var(--shadow-md);
    font-size: 0.85rem;
    font-weight: 700;
    line-height: 1.3;
    text-align: center;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
    /* It covers the page, so it must never eat a tap: pointer events fall
       through to whatever sits underneath. */
    pointer-events: none;
  }
</style>
