<script lang="ts">
  import type { TriviaReview } from '../lib/triviaReview'

  // P-1571: the submitted review. Loaded lazily by Trivia.svelte (the quiz
  // screen) and, after the round closes, by the pool branch of App.svelte; a
  // player only reaches it after a submission, so it never weighs on first
  // paint.
  let { review }: { review: TriviaReview } = $props()
</script>

<h2 class="review-title">Your answers</h2>
<ol class="answer-list">
  {#each review.questions as q (q.id)}
    <li class="answer-row" class:correct={q.isCorrect}>
      <span class="answer-prompt">{q.prompt}</span>
      <span class="answer-pick">
        {q.picked === null ? 'No answer given' : `Your answer: ${q.picked}`}
      </span>
      <span class="answer-verdict">
        {#if q.isCorrect}
          <span aria-hidden="true">✓</span> Correct
        {:else}
          <span aria-hidden="true">✗</span> Wrong
        {/if}
      </span>
      {#if !q.isCorrect}
        <span class="answer-correct">Answer: {q.correct}</span>
      {/if}
    </li>
  {/each}
</ol>

<style>
  .review-title {
    margin: 12px 0 8px;
    font-size: 1rem;
  }

  .answer-list {
    list-style: none;
    margin: 0 0 12px;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    text-align: start;
  }

  /* Every verdict carries its text (Correct / Wrong) so the state never rides
     on color alone; a missed question adds the correct option in gold. */
  .answer-row {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px 12px;
    border: 2px solid var(--danger-text);
    border-radius: 12px;
    background: var(--danger-bg);
    overflow-wrap: anywhere;
  }

  .answer-row.correct {
    border-color: var(--success-text);
    background: var(--success-bg);
  }

  .answer-prompt {
    font-weight: 600;
  }

  .answer-pick,
  .answer-correct {
    font-size: 0.9rem;
  }

  .answer-verdict {
    font-size: 0.85rem;
    font-weight: 700;
    color: var(--danger-text);
  }

  .answer-row.correct .answer-verdict {
    color: var(--success-text);
  }

  .answer-correct {
    font-weight: 700;
    color: var(--gold);
  }
</style>
