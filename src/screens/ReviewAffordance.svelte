<script lang="ts">
  import type { Component } from 'svelte'
  import { triviaReviewKey, type OnboardingAttempt } from '../lib/trivia'
  import type { TriviaReview } from '../lib/triviaReview'
  import type { Supabase } from '../lib/supabase'

  // P-1571: once the host closes the round the quiz screen unmounts, so the
  // pool card and the draft screen keep the submitted review one tap away. The
  // list, the parser and the fetch are all lazy chunks — nothing loads until
  // the button is pressed. The cache is keyed by person plus submission
  // identity (the cycle survives a restart), so a new round or another player
  // on the device can never show a stale review.
  let {
    supabase,
    personId,
    attempt,
  }: {
    supabase: Supabase | null
    personId: string | null
    attempt: OnboardingAttempt | null
  } = $props()

  const reviewKey = $derived(triviaReviewKey(personId, attempt))
  let reviewCache = $state<{
    key: string
    view: Component<{ review: TriviaReview }>
    review: TriviaReview
  } | null>(null)
  let reviewOpenKey = $state<string | null>(null)
  let reviewError = $state<{ key: string; message: string } | null>(null)
  const reviewShown = $derived(reviewCache?.key === reviewKey ? reviewCache : null)
  const reviewOpen = $derived(reviewKey !== null && reviewOpenKey === reviewKey)
  const reviewFailure = $derived(reviewError?.key === reviewKey ? reviewError.message : null)

  // The component and the fetch module are dynamic imports, so the entry chunk
  // is unchanged; a failed chunk or RPC leaves a message and the button can be
  // pressed again.
  async function openReview() {
    const key = reviewKey
    if (!key || !personId) return
    reviewOpenKey = key
    reviewError = null
    if (reviewShown) return
    try {
      if (!supabase) return
      const [{ default: ReviewView }, { fetchTriviaReview }] = await Promise.all([
        import('./TriviaReview.svelte'),
        import('../lib/triviaReview'),
      ])
      const review = await fetchTriviaReview(supabase, personId)
      // The session or the round may have moved on while the request ran.
      if (reviewKey !== key) return
      reviewCache = { key, view: ReviewView, review }
    } catch {
      if (reviewKey === key) reviewError = { key, message: "Couldn't load your answers." }
    }
  }
</script>

{#if reviewKey}
  <button class="text-link-button" type="button" onclick={openReview}> Review your answers </button>
  {#if reviewOpen}
    {#if reviewFailure}
      <p class="error-box" role="alert">{reviewFailure}</p>
      <button class="btn btn-secondary" type="button" onclick={openReview}>Try again</button>
    {:else if reviewShown}
      {@const Review = reviewShown.view}
      <Review review={reviewShown.review} />
    {:else}
      <p class="muted tiny" role="status">Loading your answers…</p>
    {/if}
  {/if}
{/if}
