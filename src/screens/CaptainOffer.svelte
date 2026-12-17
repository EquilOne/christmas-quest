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
    teamName = null,
    onresponse,
  }: {
    supabase: Supabase
    personId: string
    offer: OnboardingOffer | null
    rank?: number | null
    teamName?: string | null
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
  let heading = $state<HTMLHeadingElement>()
  let focusedOffer = $state<string | null>(null)

  // A settled offer comes back from the server ('passed'), so the decline copy
  // is the same after a reload as it was right after the tap.
  const current = $derived<View>(
    offer?.status === 'accepted'
      ? 'captain'
      : offer?.status === 'passed'
        ? 'passed'
        : sawOffer && !offer && (view === 'offer' || view === 'failed')
          ? 'withdrawn'
          : view
  )

  const copy = $derived.by<{ title: string; body: string } | null>(() => {
    switch (current) {
      case 'captain':
        return {
          title: teamName ? `You're the captain of ${teamName}` : "You're the captain!",
          body: 'Set your team name, mascot, and color in My team below.',
        }
      case 'passed':
        return {
          title: 'You passed on being a captain',
          body: 'The next ranked candidate is being offered the spot. You stay in the draft pool.',
        }
      case 'full':
        return { title: 'All teams are set', body: "You're in the pool." }
      case 'withdrawn':
        return { title: 'Offer withdrawn', body: "You're still in the draft pool." }
      default:
        return null
    }
  })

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

  // The offer heading owns focus when an offer arrives (and on load), so the
  // choice is announced before any other control on the screen.
  $effect(() => {
    const at = offer?.status === 'pending' ? offer.offeredAt : null
    const el = heading
    if (!at || at === focusedOffer || !el) return
    focusedOffer = at
    el.focus()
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

{#if offer || copy || current === 'sending'}
  <div class="card">
    <h3 bind:this={heading} tabindex="-1">
      <CaptainBadgeIcon />
      {copy?.title ?? (rank ? `You scored #${rank}: be a captain?` : 'Be a captain?')}
    </h3>
    {#if copy}
      <p class="muted" role="status">{copy.body}</p>
      {#if current === 'captain'}
        <p class="muted" role="status">Waiting for the other captains.</p>
      {/if}
    {:else}
      <p class="muted" role="alert">
        Accept and you'll captain the next team that needs one. The team is assigned when you
        accept, so you can't choose it, and this offer doesn't expire.
      </p>
    {/if}
    {#if !copy}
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
