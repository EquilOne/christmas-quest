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
    onresponse,
  }: {
    supabase: Supabase
    personId: string
    offer: OnboardingOffer | null
    rank?: number | null
    onresponse: () => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const CaptainBadgeIcon = $derived(
    darkScheme.current ? CaptainBadgeDarkIcon : CaptainBadgeLightIcon
  )

  type View = 'offer' | 'sending' | 'failed' | 'captain' | 'passed' | 'full' | 'withdrawn'

  let view = $state<View>('offer')
  let sawOffer = $state(false)
  let decision = $state<boolean | null>(null)
  let actionError = $state<string | null>(null)
  let offeredAt = $state<string | null>(null)

  const current = $derived<View>(
    offer?.status === 'accepted'
      ? 'captain'
      : sawOffer && !offer && (view === 'offer' || view === 'failed')
        ? 'withdrawn'
        : view
  )

  const terminalCopy: Partial<Record<View, [string, string]>> = {
    captain: ["You're the captain!", 'Waiting for the other captains.'],
    passed: ['Maybe next time', 'Waiting for captain selection to finish.'],
    full: ['All teams are set', "You're in the pool."],
    withdrawn: ['Offer withdrawn', "You're still in the draft pool."],
  }
  const terminal = $derived(terminalCopy[current])

  $effect(() => {
    if (offer?.status !== 'pending') return
    sawOffer = true
    // A new offeredAt is a new offer: the next loop re-opens the choice
    // after a pass, instead of leaving a stale terminal screen up.
    if (offeredAt === offer.offeredAt) return
    offeredAt = offer.offeredAt
    view = 'offer'
    decision = null
    actionError = null
  })

  async function respond(accept: boolean) {
    if (offer?.status !== 'pending' || (current !== 'offer' && current !== 'failed')) return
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
              : 'withdrawn'
      onresponse()
    } catch (e) {
      actionError = e instanceof Error ? e.message : "Couldn't send your answer."
      view = 'failed'
    }
  }

  function retry() {
    if (decision !== null) void respond(decision)
  }
</script>

{#if offer || terminal || current === 'sending'}
  <div class="card">
    <h3>
      <CaptainBadgeIcon />
      {terminal?.[0] ?? (rank ? `You scored #${rank}: be a captain?` : 'Be a captain?')}
    </h3>
    {#if terminal}
      <p class="muted" role="status">{terminal[1]}</p>
    {:else}
      <p class="muted" role="alert">
        You have a captain offer. Accept to pick teammates in stage 2.
      </p>
    {/if}
    {#if !terminal}
      {#if current === 'sending'}
        <p class="muted tiny">Sending your answer…</p>
      {:else if view === 'failed'}
        <p class="error-box" role="alert">{actionError}</p>
        <button class="btn btn-primary" type="button" onclick={retry}>Try again</button>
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
    {/if}
  </div>
{:else}
  <p class="muted" role="status">Waiting for captains to accept.</p>
{/if}

<style>
  .card {
    overflow-wrap: anywhere;
  }

  .tiny {
    font-size: 0.8rem;
  }

  .offer-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
