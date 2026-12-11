<script lang="ts">
  import {
    DEFAULT_LIMITS,
    elapsedMinutes,
    fmtCountdown,
    getGameState,
    subscribeGameState,
    type GameLimits,
  } from './game'
  import type { Supabase } from './supabase'

  let { supabase }: { supabase: Supabase } = $props()

  let gameStart = $state<number | null>(null)
  let endedAt = $state<number | null>(null)
  let limits = $state<GameLimits>(DEFAULT_LIMITS)
  // C21 fail-closed: until a good read lands, and again after any failed one,
  // the pill says "Clock unavailable" instead of inventing a countdown.
  let clockError = $state(true)
  let now = $state(Date.now())
  let pillHeight = $state(0)

  const minutes = $derived(elapsedMinutes(gameStart, now))

  const label = $derived.by(() => {
    if (clockError) return 'Clock unavailable'
    if (endedAt !== null) return 'Game over'
    if (gameStart == null) return "Game hasn't started"
    if (now < gameStart) return 'Starting soon'
    if (minutes >= limits.hard) return "Time's up"
    const left = `${fmtCountdown(minutes, limits.hard)} left`
    return minutes >= limits.soft ? `${left} · points decaying` : left
  })

  async function apply(): Promise<void> {
    const gs = await getGameState(supabase)
    if (gs.status === 'error') {
      clockError = true
      return
    }
    clockError = false
    gameStart = gs.gameStart
    endedAt = gs.endedAt
    limits = gs.limits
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

<p class="pill" role="timer" aria-live="off" bind:offsetHeight={pillHeight}>{label}</p>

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
    /* Chrome only: a tap under the pill still reaches the content it covers. */
    pointer-events: none;
  }
</style>
