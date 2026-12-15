<script lang="ts">
  import type { Component } from 'svelte'
  import type { Supabase } from '../lib/supabase'
  import type { TriviaReview } from '../lib/triviaReview'

  // P-1571: the post-submit review, fetched and rendered inside its own lazy
  // chunk so the quiz screen's first paint carries none of it. Mounting is the
  // fetch: the caller renders this only once the attempt is final.
  let { supabase, personId }: { supabase: Supabase; personId: string } = $props()

  let review = $state<TriviaReview | null>(null)
  let error = $state<string | null>(null)
  let loading = $state(false)
  let ReviewView = $state<Component<{ review: TriviaReview }> | null>(null)
  let started = false

  $effect(() => {
    if (started) return
    started = true
    void load()
  })

  async function load() {
    if (loading) return
    loading = true
    error = null
    try {
      const [{ default: View }, { fetchTriviaReview }] = await Promise.all([
        import('./TriviaReview.svelte'),
        import('../lib/triviaReview'),
      ])
      ReviewView = View
      review = await fetchTriviaReview(supabase, personId)
    } catch (e) {
      error = e instanceof Error ? e.message : "Couldn't load your answers."
    } finally {
      loading = false
    }
  }
</script>

{#if error}
  <p class="error-box" role="alert">{error}</p>
  <button class="btn btn-secondary" type="button" onclick={load}>Try again</button>
{:else if review == null || ReviewView == null}
  <p class="muted tiny" role="status">Loading your answers…</p>
{:else}
  <ReviewView {review} />
{/if}
