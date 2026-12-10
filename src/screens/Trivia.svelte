<script lang="ts">
  import type { Supabase } from '../lib/supabase'
  import {
    fetchTriviaQuestions,
    submitTriviaAnswers,
    type TriviaQuestion,
  } from '../lib/trivia'
  import ElfDarkIcon from '../lib/icons/ElfDarkIcon.svelte'
  import ElfLightIcon from '../lib/icons/ElfLightIcon.svelte'
  import ApprovedIcon from '../lib/icons/ApprovedIcon.svelte'
  import { MediaQuery } from 'svelte/reactivity'

  let {
    supabase,
    personId,
    personName,
    submitted = false,
  }: {
    supabase: Supabase
    personId: string
    personName: string | null
    submitted?: boolean
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const ElfIcon = $derived(darkScheme.current ? ElfDarkIcon : ElfLightIcon)

  type View = 'loading' | 'quiz' | 'review' | 'submitting' | 'waiting' | 'retry' | 'closed'

  let view = $state<View>('loading')
  let bootstrapped = $state(false)
  let loadError = $state<string | null>(null)
  let questions = $state<TriviaQuestion[]>([])
  let cycle = $state(1)
  let step = $state(0)
  // Accumulate locally, submit the whole payload once on the final screen.
  let answers = $state<Record<string, string | number>>({})
  let submitError = $state<string | null>(null)

  const question = $derived(questions[step] ?? null)
  const total = $derived(questions.length)

  $effect(() => {
    if (view === 'quiz' || view === 'review') {
      const h = document.getElementById('trivia-heading')
      h?.focus({ preventScroll: true })
    }
  })

  function isClosedError(message: string): boolean {
    return /closed|already submitted|has not started/i.test(message)
  }

  // Mount bootstrap: a known-submitted attempt skips the fetch entirely;
  // otherwise the questions load once. A later poll learning submitted=true
  // (the attempt exists server-side) flips to the waiting screen.
  $effect(() => {
    if (submitted) {
      view = 'waiting'
      return
    }
    if (!bootstrapped) {
      bootstrapped = true
      void load()
    }
  })

  async function load() {
    view = 'loading'
    loadError = null
    try {
      const round = await fetchTriviaQuestions(supabase, personId)
      questions = round.questions
      cycle = round.cycle
      if (questions.length === 0) {
        loadError = 'No trivia questions are seeded — ask the host to reset trivia.'
        view = 'retry'
        return
      }
      step = 0
      view = 'quiz'
    } catch (e) {
      const message = e instanceof Error ? e.message : "Couldn't load trivia."
      if (isClosedError(message)) {
        view = 'closed'
        return
      }
      loadError = message
      view = 'retry'
    }
  }

  function pick(value: string | number) {
    if (!question) return
    answers = { ...answers, [question.id]: value }
    if (step + 1 < total) {
      step += 1
    } else {
      view = 'review'
    }
  }

  function back() {
    if (view === 'review') {
      view = 'quiz'
      step = total - 1
      return
    }
    if (step > 0) step -= 1
  }

  function label(value: string | number): string {
    return String(value)
  }

  const answerCount = $derived(Object.keys(answers).length)

  async function submit() {
    if (view === 'submitting' || view === 'waiting') return
    submitError = null
    view = 'submitting'
    try {
      await submitTriviaAnswers(supabase, personId, answers)
      view = 'waiting'
    } catch (e) {
      const message = e instanceof Error ? e.message : "Couldn't submit."
      if (isClosedError(message)) {
        // A lost response or a round closed mid-submit: the attempt exists
        // (or the round is over) — either way there is nothing left to send.
        view = 'closed'
        return
      }
      submitError = message
      view = 'review'
    }
  }
</script>

<main class="stage">
  {#if view === 'loading'}
    <div class="card center">
      <h1><ElfIcon /> Trivia time!</h1>
      <p class="muted">Loading your questions…</p>
    </div>
  {:else if view === 'retry'}
    <div class="card center">
      <h1><ElfIcon /> Trivia time!</h1>
      <p class="error-box" role="alert">{loadError ?? "Couldn't reach the game. Check your connection."}</p>
      <button class="btn btn-primary" type="button" onclick={load}>Try again</button>
    </div>
  {:else if view === 'closed'}
    <div class="card center">
      <h1><ElfIcon /> Trivia is closed</h1>
      <p class="muted">The round is over or you're already in — wait for the host to move on.</p>
    </div>
  {:else if view === 'waiting'}
    <div class="card center">
      <h1><ApprovedIcon /> Answers in!</h1>
      <p class="muted">
        Nice work{personName ? `, ${personName}` : ''} — waiting for the other players to finish.
      </p>
      <p class="muted tiny">Scores stay secret until the host closes the round.</p>
    </div>
  {:else if view === 'quiz' && question}
    <div class="card">
      <div class="progress-row">
        <span class="muted tiny">Question {step + 1} / {total}</span>
        <div class="dots" aria-hidden="true">
          {#each questions as q, i (q.id)}
            <span class="dot" class:done={i < step} class:current={i === step}></span>
          {/each}
        </div>
      </div>
      <h1 id="trivia-heading" tabindex="-1">{question.prompt}</h1>
      <div class="options">
        {#each question.options as opt (String(opt))}
          <button
            class="option"
            type="button"
            aria-pressed={answers[question.id] === opt}
            onclick={() => pick(opt)}
          >
            {label(opt)}
          </button>
        {/each}
      </div>
      {#if step > 0}
        <button class="btn btn-secondary back" type="button" onclick={back}>‹ Back</button>
      {/if}
    </div>
  {:else if view === 'review' || view === 'submitting'}
    <div class="card">
      <h1 id="trivia-heading" tabindex="-1">Ready to send?</h1>
      <p class="muted tiny">{answerCount} of {total} answered — tap a line to change it.</p>
      <ol class="review">
        {#each questions as q, i (q.id)}
          <li>
            <button class="review-row" type="button" disabled={answers[q.id] === undefined} onclick={() => { step = i; view = 'quiz' }}>
              <span class="review-prompt">{q.prompt}</span>
              <span class="review-answer">{answers[q.id] !== undefined ? label(answers[q.id]) : '—'}</span>
            </button>
          </li>
        {/each}
      </ol>
      {#if submitError}
        <p class="error-box" role="alert">{submitError}</p>
        <button class="btn btn-primary" type="button" onclick={submit}>Try again</button>
      {:else}
        <button class="btn btn-primary submit" type="button" disabled={answerCount === 0 || view === 'submitting'} onclick={submit}>
          {view === 'submitting' ? 'Sending…' : 'Send my answers'}
        </button>
      {/if}
      <button class="btn btn-secondary back" type="button" onclick={back}>‹ Change last answer</button>
    </div>
  {/if}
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
    width: min(100%, 26rem);
    margin-inline: auto;
  }

  .center {
    text-align: center;
  }

  .center h1 {
    margin-bottom: 8px;
  }

  .tiny {
    font-size: 0.8rem;
  }

  .progress-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }

  .dots {
    display: flex;
    gap: 5px;
  }

  .dot {
    inline-size: 9px;
    block-size: 9px;
    border-radius: 50%;
    background: var(--muted);
    opacity: 0.35;
  }

  .dot.done,
  .dot.current {
    opacity: 1;
    background: var(--green);
  }

  h1 {
    margin: 8px 0 16px;
  }

  .options {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .option {
    min-height: 56px;
    padding: 12px 16px;
    font-size: 1.05rem;
    font-weight: 600;
    text-align: start;
    border: 2px solid var(--border);
    border-radius: 14px;
    background: var(--card);
    color: var(--text);
  }

  .option[aria-pressed='true'] {
    border-color: var(--gold);
    background: var(--gold-soft);
  }

  .back {
    margin-top: 14px;
  }

  .review {
    list-style: none;
    margin: 8px 0 12px;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .review-row {
    inline-size: 100%;
    min-height: 48px;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--card);
    color: var(--text);
    text-align: start;
  }

  .review-row:disabled {
    opacity: 0.6;
  }

  .review-prompt {
    font-weight: 600;
  }

  .review-answer {
    color: var(--muted);
    font-size: 0.9rem;
  }

  .submit {
    inline-size: 100%;
    min-height: 52px;
  }
</style>
