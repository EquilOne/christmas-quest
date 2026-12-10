<script lang="ts">
  import type { Supabase } from '../lib/supabase'
  import { respondToCaptainOffer, type OnboardingOffer } from '../lib/trivia'
  import CaptainBadgeDarkIcon from '../lib/icons/CaptainBadgeDarkIcon.svelte'
  import CaptainBadgeLightIcon from '../lib/icons/CaptainBadgeLightIcon.svelte'
  import { MediaQuery } from 'svelte/reactivity'

  let {
    supabase,
    personId,
    cycle,
    offer,
    serverTime,
  }: {
    supabase: Supabase
    personId: string
    cycle: number
    offer: OnboardingOffer
    serverTime: string
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const CaptainBadgeIcon = $derived(darkScheme.current ? CaptainBadgeDarkIcon : CaptainBadgeLightIcon)

  // Server time offset: the countdown is display-only — the server decides
  // expiry (inclusive boundary inside respond_captain_offer); a skewed phone
  // clock must never accept an offer the server has already expired.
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

  const remainingMs = $derived(Date.parse(offer.expiresAt) - (now + offsetMs))
  const remainingSeconds = $derived(Math.max(0, Math.ceil(remainingMs / 1000)))
  const expired = $derived(remainingMs <= 0)

  // Rank surfaces the "top N" line; captain_offers is anon-readable, and a
  // failed read just falls back to the generic invite copy.
  let rank = $state<number | null>(null)
  $effect(() => {
    let current = true
    void (async () => {
      const { data } = await supabase
        .from('captain_offers')
        .select('rank')
        .eq('person_id', personId)
        .eq('cycle', cycle)
        .maybeSingle()
      if (current) rank = typeof data?.rank === 'number' ? data.rank : null
    })()
    return () => {
      current = false
    }
  })

  type View = 'offer' | 'busy' | 'captain' | 'passed' | 'expired' | 'full'

  let view = $state<View>('offer')
  let actionError = $state<string | null>(null)

  async function respond(accept: boolean) {
    if (view === 'busy' || expired) return
    view = 'busy'
    actionError = null
    try {
      const res = await respondToCaptainOffer(supabase, personId, accept)
      if (res.status === 'accepted') view = 'captain'
      else if (res.status === 'passed') view = 'passed'
      else if (res.status === 'full') view = 'full'
      else view = 'expired'
    } catch (e) {
      actionError = e instanceof Error ? e.message : "Couldn't send your answer."
      view = 'offer'
    }
  }
</script>

<main class="stage">
  <div class="card center">
    {#if view === 'captain'}
      <h1 tabindex="-1"><CaptainBadgeIcon /> You're the captain!</h1>
      <p class="muted">Setting up your team — one moment…</p>
    {:else if view === 'passed'}
      <h1 tabindex="-1"><CaptainBadgeIcon /> Maybe next time</h1>
      <p class="muted">You passed — the next ranked player gets the offer. Hang tight.</p>
    {:else if view === 'full'}
      <h1 tabindex="-1"><CaptainBadgeIcon /> All teams are set</h1>
      <p class="muted">Every team got a captain just before you accepted — you're in the pool.</p>
    {:else if view === 'expired' || expired}
      <h1 tabindex="-1"><CaptainBadgeIcon /> Offer expired</h1>
      <p class="muted">The 30-second window closed — the next player gets their turn. This screen updates on its own.</p>
    {:else}
      <h1 tabindex="-1"><CaptainBadgeIcon /> {rank ? `You scored #${rank} — be a captain?` : 'Be a captain?'}</h1>
      <p class="muted">You're one of the top-ranked players. Captains name their team and pick teammates.</p>
      <p class="countdown" role="timer" aria-label="Time left to answer">
        {remainingSeconds}s left
      </p>
      {#if view === 'busy'}
        <p class="muted tiny" role="status">Sending your answer…</p>
      {:else}
        <div class="offer-actions">
          <button class="btn btn-primary accept" type="button" onclick={() => respond(true)}>
            Accept
          </button>
          <button class="btn btn-secondary" type="button" onclick={() => respond(false)}>
            Pass
          </button>
        </div>
      {/if}
      {#if actionError}
        <p class="error-box" role="alert">{actionError}</p>
        <button class="btn btn-secondary" type="button" onclick={() => respond(true)}>Try again</button>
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
