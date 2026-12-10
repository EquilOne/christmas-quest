<script lang="ts">
  import type { Supabase } from '../lib/supabase'
  import { respondToCaptainOffer, type OnboardingOffer } from '../lib/trivia'
  import CaptainBadgeDarkIcon from '../lib/icons/CaptainBadgeDarkIcon.svelte'
  import CaptainBadgeLightIcon from '../lib/icons/CaptainBadgeLightIcon.svelte'
  import { MediaQuery } from 'svelte/reactivity'

  let {
    supabase,
    personId,
    offer,
    rank = null,
    serverTime,
    withdrawn,
  }: {
    supabase: Supabase
    personId: string
    offer: OnboardingOffer
    rank?: number | null
    serverTime: string
    withdrawn: boolean
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const CaptainBadgeIcon = $derived(darkScheme.current ? CaptainBadgeDarkIcon : CaptainBadgeLightIcon)

  // Display only. The server decides expiry (inclusive boundary inside
  // respond_captain_offer); this offset just keeps a skewed phone clock from
  // showing the wrong countdown.
  let offsetMs = $state(0)
  $effect(() => {
    const parsed = Date.parse(serverTime)
    if (Number.isFinite(parsed)) offsetMs = parsed - Date.now()
  })

  let now = $state(Date.now())
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000)
    return () => clearInterval(t)
  })

  const remainingSeconds = $derived(
    Math.min(30, Math.max(0, Math.ceil((Date.parse(offer.expiresAt) - (now + offsetMs)) / 1000))),
  )

  type View = 'offer' | 'sending' | 'failed' | 'captain' | 'passed' | 'full' | 'expired'

  let view = $state<View>('offer')
  // The choice the player made. A retry re-sends exactly this value.
  let decision = $state<boolean | null>(null)
  let actionError = $state<string | null>(null)
  let heading = $state<HTMLHeadingElement>()

  const current = $derived<View>(
    offer.status === 'accepted'
      ? 'captain'
      : withdrawn && (view === 'offer' || view === 'failed')
        ? 'expired'
        : view,
  )

  const terminalCopy: Partial<Record<View, [string, string]>> = {
    captain: ["You're the captain!", 'Setting up your team. One moment…'],
    passed: ['Maybe next time', 'You passed. The next ranked player gets the offer.'],
    full: ['All teams are set', "Every team got a captain just before you. You're in the pool."],
    expired: ['Offer expired', 'The next player gets their turn. This screen updates on its own.'],
  }
  const terminal = $derived(terminalCopy[current])

  $effect(() => {
    void current
    heading?.focus({ preventScroll: true })
  })

  async function respond(accept: boolean) {
    if (view !== 'offer' && view !== 'failed') return
    decision = accept
    view = 'sending'
    actionError = null
    try {
      const res = await respondToCaptainOffer(supabase, personId, accept)
      view =
        res.status === 'accepted'
          ? 'captain'
          : res.status === 'passed'
            ? 'passed'
            : res.status === 'full'
              ? 'full'
              : 'expired'
    } catch (e) {
      actionError = e instanceof Error ? e.message : "Couldn't send your answer."
      view = 'failed'
    }
  }

  function retry() {
    if (decision !== null) void respond(decision)
  }
</script>

<main class="stage">
  <div class="card center">
    <h1 tabindex="-1" bind:this={heading}>
      <CaptainBadgeIcon />
      {terminal?.[0] ?? (rank ? `You scored #${rank}: be a captain?` : 'Be a captain?')}
    </h1>
    <p class="muted" role="status">
      {terminal?.[1] ?? 'Captains name their team and pick teammates.'}
    </p>
    {#if !terminal}
      <p class="countdown" role="timer">{remainingSeconds}s left</p>
      {#if current === 'sending'}
        <p class="muted tiny">Sending your answer…</p>
      {:else if view === 'failed'}
        <p class="error-box" role="alert">{actionError}</p>
        <button class="btn btn-primary" type="button" onclick={retry}>Try again</button>
      {:else}
        <div class="offer-actions">
          <button class="btn btn-primary accept" type="button" onclick={() => respond(true)}>Accept</button>
          <button class="btn btn-secondary" type="button" onclick={() => respond(false)}>Pass</button>
        </div>
      {/if}
    {/if}
  </div>
</main>

<style>
  .stage {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: max(24px, env(safe-area-inset-top, 0px)) max(16px, env(safe-area-inset-right, 0px))
      max(24px, env(safe-area-inset-bottom, 0px)) max(16px, env(safe-area-inset-left, 0px));
  }

  .card {
    width: min(100%, 24rem);
    margin-inline: auto;
    overflow-wrap: anywhere;
  }

  .center {
    text-align: center;
  }

  .tiny {
    font-size: 0.8rem;
  }

  .card h1 {
    margin-bottom: 8px;
  }

  .countdown {
    font-size: 2rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--gold);
    margin: 10px 0 16px;
  }

  .offer-actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-inline-size: 320px;
    margin-inline: auto;
  }

  .accept {
    min-height: 52px;
  }
</style>
