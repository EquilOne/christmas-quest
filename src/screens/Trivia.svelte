<script lang="ts">
  import type { Supabase } from '../lib/supabase'
  import { HostOpError } from '../lib/host'
  import {
    fetchTriviaQuestions,
    submitTriviaAnswers,
    type OnboardingAttempt,
    type TriviaQuestion,
    type TriviaSubmission,
  } from '../lib/trivia'
  import ElfDarkIcon from '../lib/icons/ElfDarkIcon.svelte'
  import ElfLightIcon from '../lib/icons/ElfLightIcon.svelte'
  import ApprovedIcon from '../lib/icons/ApprovedIcon.svelte'
  import { shuffleTriviaOptions } from '../lib/triviaShuffle'
  import { MediaQuery } from 'svelte/reactivity'

  let {
    supabase,
    personId,
    attempt,
    onsubmitted,
  }: {
    supabase: Supabase
    personId: string
    attempt: OnboardingAttempt | null
    onsubmitted: () => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const ElfIcon = $derived(darkScheme.current ? ElfDarkIcon : ElfLightIcon)

  type Answers = Record<string, string | number>
  type View = 'loading' | 'quiz' | 'review' | 'submitting' | 'waiting' | 'retry' | 'closed'
  type DraftMode = 'quiz' | 'review' | 'edit' | 'sent'
  type Draft = { round: string; step: number; answers: Answers; mode: DraftMode }

  let view = $state<View>('loading')
  let loadError = $state<string | null>(null)
  let questions = $state<TriviaQuestion[]>([])
  let step = $state(0)
  let answers = $state<Answers>({})
  // The exact payload the server has been sent. Once set, every edit path is
  // locked and a retry re-sends this same object.
  let sent = $state<Answers | null>(null)
  let submission = $state<TriviaSubmission>()
  let submitError = $state<string | null>(null)
  let editingFromReview = false
  let announcement = $state('')
  let heading = $state<HTMLHeadingElement>()
  let booted = false
  let draftRound: string | null = null

  const draftKey = $derived(`cq:trivia-draft:${personId}`)
  const question = $derived(questions[step] ?? null)
  const orderedOptions = $derived(
    question ? shuffleTriviaOptions(question.options, personId, question.id) : []
  )
  const total = $derived(questions.length)
  const answerCount = $derived(Object.keys(answers).length)
  const submitted = $derived(attempt?.submittedAt != null)
  const score = $derived(submission?.score ?? attempt?.score)
  const scoreTotal = $derived(submission?.total ?? attempt?.total)

  $effect(() => {
    if (submitted) {
      clearDraft()
      view = 'waiting'
      return
    }
    if (!booted) {
      booted = true
      void load()
    }
  })

  $effect(() => {
    void view
    void question
    if (view !== 'loading') heading?.focus({ preventScroll: true })
  })

  function clearDraft() {
    try {
      localStorage.removeItem(draftKey)
    } catch {
      return
    }
  }

  function saveDraft(mode: DraftMode) {
    if (draftRound === null) return
    try {
      localStorage.setItem(draftKey, JSON.stringify({ round: draftRound, step, answers, mode }))
    } catch {
      return
    }
  }

  function readDraft(): Draft | null {
    if (draftRound === null) return null
    try {
      const draft = JSON.parse(localStorage.getItem(draftKey) ?? 'null') as Draft | null
      if (!draft || draft.round !== draftRound) return null
      const { step, answers, mode } = draft
      if (!Number.isInteger(step) || step < 0 || step >= total) return null
      if (mode !== 'quiz' && mode !== 'review' && mode !== 'edit' && mode !== 'sent') return null
      if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return null
      const entries = Object.entries(answers)
      if (
        !entries.every(([id, value]) => questions.find((q) => q.id === id)?.options.includes(value))
      )
        return null
      if (mode !== 'quiz' && entries.length !== total) return null
      if (questions.slice(0, step).some((q) => !Object.hasOwn(answers, q.id))) return null
      return draft
    } catch {
      return null
    }
  }

  function showConflict(error: unknown): boolean {
    if (!(error instanceof HostOpError) || error.status !== 409) return false
    if (/already submitted/i.test(error.message)) {
      clearDraft()
      view = 'waiting'
      return true
    }
    if (/trivia is closed|has not started/i.test(error.message)) {
      clearDraft()
      view = 'closed'
      return true
    }
    return false
  }

  async function load() {
    view = 'loading'
    loadError = null
    try {
      const round = await fetchTriviaQuestions(supabase, personId)
      if (submitted) return
      if (round.questions.length === 0) {
        clearDraft()
        loadError = 'No trivia questions are set up yet. Ask the host to check trivia.'
        view = 'retry'
        return
      }
      questions = round.questions
      draftRound = round.startedAt
        ? JSON.stringify([round.cycle, round.startedAt, round.questions.map((q) => q.id)])
        : null
      const draft = readDraft()
      if (!draft) clearDraft()
      step = draft?.step ?? 0
      answers = draft?.answers ?? {}
      sent = draft?.mode === 'sent' ? draft.answers : null
      editingFromReview = draft?.mode === 'edit'
      view = draft?.mode === 'review' || draft?.mode === 'sent' ? 'review' : 'quiz'
    } catch (e) {
      if (submitted || showConflict(e)) return
      loadError = e instanceof Error ? e.message : "Couldn't load trivia."
      view = 'retry'
    }
  }

  function pick(value: string | number) {
    if (view !== 'quiz' || !question) return
    answers = { ...answers, [question.id]: value }
    announcement = `Answer ${step + 1} saved.`
    if (editingFromReview) {
      editingFromReview = false
      view = 'review'
    } else if (step + 1 < total) {
      step += 1
    } else {
      view = 'review'
    }
    saveDraft(view)
  }

  function back() {
    if (view !== 'quiz' || step === 0) return
    step -= 1
    saveDraft(editingFromReview ? 'edit' : 'quiz')
  }

  function edit(index: number) {
    if (view !== 'review' || sent) return
    step = index
    editingFromReview = true
    view = 'quiz'
    saveDraft('edit')
  }

  async function submit() {
    if (view !== 'review' || answerCount !== total) return
    const payload = sent ?? { ...answers }
    sent = payload
    submitError = null
    view = 'submitting'
    saveDraft('sent')
    try {
      submission = await submitTriviaAnswers(supabase, personId, payload)
      clearDraft()
      view = 'waiting'
      onsubmitted()
    } catch (e) {
      if (submitted) {
        view = 'waiting'
        return
      }
      if (showConflict(e)) return
      submitError = e instanceof Error ? e.message : "Couldn't send your answers."
      view = 'review'
    }
  }
</script>

<main class="stage">
  <p class="sr-only" role="status">{announcement}</p>
  {#if view === 'loading'}
    <div class="card center">
      <h1><ElfIcon /> Trivia time!</h1>
      <p class="muted">Loading your questions…</p>
    </div>
  {:else if view === 'retry'}
    <div class="card center">
      <h1 tabindex="-1" bind:this={heading}><ElfIcon /> Trivia time!</h1>
      <p class="error-box" role="alert">
        {loadError ?? "Couldn't reach the game. Check your connection."}
      </p>
      <button class="btn btn-primary" type="button" onclick={load}>Try again</button>
    </div>
  {:else if view === 'closed'}
    <div class="card center">
      <h1 tabindex="-1" bind:this={heading}><ElfIcon /> Trivia is closed</h1>
      <p class="muted">Waiting for the host.</p>
    </div>
  {:else if view === 'waiting'}
    <div class="card center">
      <h1 tabindex="-1" bind:this={heading}><ApprovedIcon /> Answers in!</h1>
      {#if score != null && scoreTotal != null}
        <p role="status">Score: {score}/{scoreTotal}</p>
      {/if}
      {#await import('./TriviaReviewPanel.svelte') then m}
        {@const Panel = m.default}
        <Panel {supabase} {personId} />
      {:catch}
        <p class="error-box" role="alert">Couldn't load your answers.</p>
      {/await}
      <p class="muted">Waiting for others.</p>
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
      <h1 tabindex="-1" bind:this={heading}>{question.prompt}</h1>
      <div class="options">
        {#each orderedOptions as opt (String(opt))}
          <button
            class="option"
            type="button"
            aria-pressed={answers[question.id] === opt}
            onclick={() => pick(opt)}
          >
            {opt}
          </button>
        {/each}
      </div>
      {#if step > 0}
        <button class="btn btn-secondary back" type="button" onclick={back}>‹ Back</button>
      {/if}
    </div>
  {:else if view === 'review' || view === 'submitting'}
    <div class="card">
      <h1 tabindex="-1" bind:this={heading}>Ready to send?</h1>
      <p class="muted tiny">{answerCount} of {total} answered.</p>
      <ol class="review">
        {#each questions as q, i (q.id)}
          <li>
            <button
              class="review-row"
              type="button"
              disabled={sent !== null}
              onclick={() => edit(i)}
            >
              <span class="review-prompt">{q.prompt}</span>
              <span class="review-answer">{answers[q.id] ?? '—'}</span>
            </button>
          </li>
        {/each}
      </ol>
      {#if submitError}
        <p class="error-box" role="alert">{submitError}</p>
      {/if}
      <button
        class="btn btn-primary submit"
        type="button"
        disabled={view === 'submitting' || answerCount !== total}
        onclick={submit}
      >
        {#if view === 'submitting'}Sending…{:else if submitError}Try again{:else}Send my answers{/if}
      </button>
      <button
        class="btn btn-secondary back"
        type="button"
        disabled={sent !== null}
        onclick={() => edit(total - 1)}
      >
        ‹ Change last answer
      </button>
    </div>
  {/if}
</main>

<style>
  .stage {
    flex: 1 1 auto;
    /* P-1568: Firefox Android recomputes 100dvh as its chrome hides, so the
       document can end up shorter than the quiz. The stage is its own scroller
       with content-independent centering: the card centers only while it fits
       (auto margins collapse to 0 on overflow), so the first option is never
       pushed above the viewport and the last one is always scrollable to. */
    min-block-size: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    padding: max(24px, env(safe-area-inset-top, 0px)) max(16px, env(safe-area-inset-right, 0px))
      max(24px, env(safe-area-inset-bottom, 0px)) max(16px, env(safe-area-inset-left, 0px));
  }

  .card {
    width: min(100%, 26rem);
    margin-inline: auto;
    /* Centers in the leftover stage space, top-aligns when there is none. */
    margin-block: auto;
    overflow-wrap: anywhere;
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

  .sr-only {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .progress-row {
    display: flex;
    flex-wrap: wrap;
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
    overflow-wrap: anywhere;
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
    overflow-wrap: anywhere;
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
