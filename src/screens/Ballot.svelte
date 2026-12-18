<script lang="ts">
  import { tick } from 'svelte'
  import type { Supabase } from '../lib/supabase'
  import type { MediaRow } from '../lib/feed'
  import type { TeamRow } from '../lib/config'
  import { teamDisplayName } from '../lib/config'
  import { mediaPublicUrl } from '../lib/feed'
  import { submitBallot } from '../lib/host'
  import {
    ballotClosedSet,
    ballotProgress,
    ballotRequestPicks,
    ballotState,
    ballotStep,
    buildBallotSets,
    isSetPicked,
    type BallotBonusLike,
    type BallotPicks,
    type BallotTaskLike,
    type BallotWindow,
  } from '../lib/ballot'

  // P-1529 quiz ballot (owner spec 2026-12-13): one set per votable task, in
  // task order. The player picks one entry per set, then submits the whole
  // ballot once — the server refuses a second ballot and re-checks every pick
  // (approved entry, not the player's own team, no skipping).
  let {
    supabase,
    tasks,
    bonuses,
    submissions,
    teams,
    votesOpenAt,
    voteWindow,
    personId,
    teamId,
    hasBallot,
    onsubmitted = null,
    onclose,
  }: {
    supabase: Supabase
    tasks: BallotTaskLike[]
    bonuses: BallotBonusLike[]
    submissions: {
      id: string
      task_id: string
      team_id: string
      status: string
      person_name: string
      created_at: string
      media: MediaRow[]
    }[]
    teams: TeamRow[]
    votesOpenAt: number | null
    /** The tally's game window; only entries it can count need a pick. */
    voteWindow?: BallotWindow | null
    personId: string
    teamId: string | null
    hasBallot: boolean
    onsubmitted?: (() => void) | null
    onclose: () => void
  } = $props()

  const teamLabelById = $derived(new Map(teams.map((t) => [t.id, teamDisplayName(t)])))

  // Which task the player is filling, by id: the host can close a bonus while
  // the ballot is open, so an index alone would slide onto a different set.
  let anchor = $state<{ taskId: string; title: string } | null>(null)
  let picks = $state<BallotPicks>({})
  let submitting = $state(false)
  let submitted = $state(false)
  let error = $state<string | null>(null)

  const sets = $derived(
    buildBallotSets({
      tasks,
      bonuses,
      submissions,
      viewerTeamId: teamId,
      window: voteWindow,
    })
  )
  const phase = $derived(
    ballotState({ votesOpenAt, viewerTeamId: teamId, hasBallot, setCount: sets.length })
  )
  const progress = $derived(ballotProgress(sets, picks))
  const done = $derived(submitted || phase.kind === 'submitted')

  const step = $derived(ballotStep(sets, picks, anchor?.taskId ?? null))
  const current = $derived(sets[step] ?? null)
  const currentPicked = $derived(current ? isSetPicked(current, picks) : false)
  const lastStep = $derived(step >= sets.length - 1)
  const closedSet = $derived(ballotClosedSet(sets, anchor?.taskId ?? null, anchor?.title ?? null))

  function goTo(index: number): void {
    const set = sets[index]
    if (!set) return
    anchor = { taskId: set.taskId, title: set.taskTitle }
  }

  function pick(submissionId: string): void {
    const set = current
    if (!set) return
    picks = { ...picks, [set.taskId]: submissionId }
    // Pin the set on first touch: the fallback (first unpicked) would move as
    // soon as this one is picked.
    if (anchor?.taskId !== set.taskId) anchor = { taskId: set.taskId, title: set.taskTitle }
  }

  function next(): void {
    if (!currentPicked) return
    if (!lastStep) {
      goTo(step + 1)
      return
    }
    void submit()
  }

  function back(): void {
    if (step > 0) goTo(step - 1)
  }

  async function submit(): Promise<void> {
    if (submitting || done) return
    if (!progress.complete) {
      error = `Pick one entry for: ${progress.missing.join(', ')}`
      return
    }
    if (!confirm('Submit your ballot? It is final — you cannot change it after this.')) return
    submitting = true
    error = null
    try {
      await submitBallot(supabase, { personId, picks: ballotRequestPicks(sets, picks) })
      submitted = true
      onsubmitted?.()
    } catch (e) {
      error = e instanceof Error ? e.message : "Couldn't submit the ballot — check your connection."
    } finally {
      submitting = false
    }
  }

  function mediaFor(sub: { media: MediaRow[] }): MediaRow[] {
    return sub.media.filter((m) => m.type === 'image' || m.type === 'video')
  }

  // One shared native <dialog> for full-size inspection: a photo opens at
  // full size, a video plays with its own controls. Separate from the pick
  // button so inspecting an entry never votes for it.
  let previewEl = $state<HTMLDialogElement | null>(null)
  let preview = $state<{ kind: MediaRow['type']; src: string; alt: string } | null>(null)

  async function openPreview(m: MediaRow, candidateName: string): Promise<void> {
    if (previewEl?.open) return
    preview = {
      kind: m.type,
      src: mediaPublicUrl(supabase, m),
      alt: `Evidence from ${candidateName}`,
    }
    await tick()
    previewEl?.showModal()
  }

  function closePreview(): void {
    previewEl?.close()
  }

  // The ballot itself is a native modal dialog: Escape and focus containment
  // come from the platform, and the page behind stays inert.
  let panelEl = $state<HTMLDialogElement | null>(null)
  $effect(() => {
    if (panelEl && !panelEl.open) panelEl.showModal()
  })

  function dismiss(): void {
    if (panelEl?.open) panelEl.close()
    else onclose()
  }

  // The panel replaces the feed, so move focus to its heading on open (the
  // same convention the app's screens use for deliberate transitions).
  let headingEl: HTMLElement | null = $state(null)
  $effect(() => {
    headingEl?.focus({ preventScroll: true })
  })
</script>

<dialog class="ballot" bind:this={panelEl} aria-labelledby="ballot-title" {onclose}>
  <header class="ballot-bar">
    <h2 id="ballot-title" tabindex="-1" bind:this={headingEl}>Vote for favorites</h2>
    <button class="text-link-button" type="button" onclick={dismiss}>Close</button>
  </header>

  {#if done}
    <div class="card center">
      <p class="ok-line">Your ballot is in. Thanks!</p>
      <p class="muted">Votes are final, so there is nothing else to do here.</p>
      <button class="btn btn-primary" type="button" onclick={dismiss}>Back to the feed</button>
    </div>
  {:else if phase.kind === 'closed'}
    <div class="card center">
      <p class="muted">Voting is closed.</p>
      <button class="btn btn-secondary" type="button" onclick={dismiss}>Back</button>
    </div>
  {:else if phase.kind === 'unseated'}
    <div class="card center">
      <p class="muted">Join a team to vote — ballots are for seated players.</p>
      <button class="btn btn-secondary" type="button" onclick={dismiss}>Back</button>
    </div>
  {:else if phase.kind === 'empty'}
    <div class="card center">
      <p class="muted">There are no other teams’ entries you can vote for.</p>
      {#if error}<p class="error-box" role="alert">{error}</p>{/if}
      <button class="btn btn-primary" type="button" disabled={submitting} onclick={submit}>
        Submit empty ballot
      </button>
    </div>
  {:else if current}
    <p class="muted tiny" role="status">
      Set {step + 1} of {sets.length} · {progress.picked} of {progress.total} picked
    </p>
    <h3 class="task-title">{current.taskTitle}</h3>
    <p class="muted tiny">Pick the entry you like best.</p>

    {#if closedSet}
      <p class="notice-line" role="status">
        {closedSet} is no longer on the ballot. You can still vote on the remaining sets.
      </p>
    {/if}

    <ul class="picks">
      {#each current.candidates as candidate (candidate.id)}
        {@const chosen = picks[current.taskId] === candidate.id}
        <li class="pick-item">
          {#if mediaFor(candidate).length > 0}
            <div class="pick-media">
              {#each mediaFor(candidate) as m (m.id)}
                <button
                  class="media-btn"
                  type="button"
                  onclick={() => openPreview(m, candidate.person_name)}
                  aria-label={`${m.type === 'video' ? 'Play video' : 'View photo'} from ${candidate.person_name}, full size`}
                >
                  {#if m.type === 'video'}
                    <video
                      class="pick-thumb"
                      src={mediaPublicUrl(supabase, m)}
                      muted
                      playsinline
                      preload="metadata"
                    ></video>
                    <span class="media-play" aria-hidden="true">▶</span>
                  {:else}
                    <img
                      class="pick-thumb"
                      loading="lazy"
                      alt=""
                      src={mediaPublicUrl(supabase, m)}
                    />
                  {/if}
                </button>
              {/each}
            </div>
          {/if}
          <button
            class="pick"
            class:chosen
            type="button"
            aria-pressed={chosen}
            onclick={() => pick(candidate.id)}
          >
            <span class="pick-text">
              <span class="pick-name">{candidate.person_name}</span>
              <span class="muted tiny">
                {teamLabelById.get(candidate.team_id) ?? 'Another team'}
              </span>
            </span>
            <span class="pick-mark" aria-hidden="true">{chosen ? '✓' : ''}</span>
          </button>
        </li>
      {/each}
    </ul>

    {#if error}<p class="error-box" role="alert">{error}</p>{/if}

    <div class="ballot-actions">
      <button
        class="btn btn-secondary"
        type="button"
        disabled={step === 0 || submitting}
        onclick={back}
      >
        Back
      </button>
      <button
        class="btn btn-primary"
        type="button"
        disabled={!currentPicked || submitting}
        onclick={next}
      >
        {#if submitting}
          Submitting…
        {:else if lastStep}
          Submit ballot
        {:else}
          Next set
        {/if}
      </button>
    </div>
    {#if !progress.complete}
      <p class="muted tiny">Still to pick: {progress.missing.join(', ')}</p>
    {/if}
  {/if}

  <dialog
    bind:this={previewEl}
    class="preview"
    aria-label={preview?.alt ?? 'Evidence'}
    onclose={() => (preview = null)}
  >
    {#if preview}
      {#if preview.kind === 'video'}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video
          class="preview-media"
          src={preview.src}
          aria-label={preview.alt}
          controls
          playsinline
          preload="metadata"
        ></video>
      {:else}
        <img class="preview-media" src={preview.src} alt={preview.alt} />
      {/if}
    {/if}
    <button class="preview-close" type="button" onclick={closePreview} aria-label="Close preview">
      ✕
    </button>
  </dialog>
</dialog>

<style>
  .ballot:not([open]),
  .preview:not([open]) {
    display: none;
  }

  /* A native modal <dialog>: the platform supplies the top layer, Escape, and
     focus containment, so the element is the full-viewport panel. */
  .ballot {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    max-width: none;
    max-height: none;
    margin: 0;
    border: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0.75rem 0.75rem 6rem;
    background: var(--bg, #fff);
    color: inherit;
  }
  .ballot::backdrop {
    background: var(--bg, #fff);
  }
  .ballot-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
  }
  .ballot-bar h2 {
    margin: 0;
    font-size: 1.1rem;
  }
  .task-title {
    margin: 0;
  }
  .notice-line {
    margin: 0;
    padding: 0.5rem 0.75rem;
    border-radius: 8px;
    background: var(--border, #f3f4f6);
    font-size: 0.85rem;
  }
  .picks {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .pick-item {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }
  .pick {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    min-height: 56px;
    padding: 0.5rem;
    border: 2px solid var(--border, #e5e7eb);
    border-radius: 12px;
    background: var(--card, #fff);
    color: inherit;
    text-align: left;
  }
  .pick.chosen {
    border-color: var(--gold, #b8912f);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold, #b8912f) 35%, transparent);
  }
  /* The thumbnails are their own buttons: inspecting an entry never picks it. */
  .pick-media {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
  }
  .media-btn {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: var(--target-size, 44px);
    min-height: var(--target-size, 44px);
    padding: 0;
    border: 1px solid var(--border, #e5e7eb);
    border-radius: 10px;
    background: var(--border, #f3f4f6);
    color: inherit;
  }
  .pick-thumb {
    display: block;
    width: 72px;
    height: 72px;
    object-fit: cover;
    border-radius: 9px;
    background: var(--border, #f3f4f6);
  }
  .media-play {
    position: absolute;
    inset-block-end: 4px;
    inset-inline-end: 4px;
    padding: 0 4px;
    border-radius: 999px;
    background: rgb(0 0 0 / 0.6);
    color: #fff;
    font-size: 0.7rem;
    line-height: 1.4;
  }
  .pick-text {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    min-width: 0;
  }
  .pick-name {
    font-weight: 600;
  }
  .pick-mark {
    margin-left: auto;
    font-size: 1.2rem;
    color: var(--gold, #b8912f);
  }
  .preview {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    max-width: none;
    max-height: none;
    margin: 0;
    padding: 0;
    border: 0;
    background: rgb(0 0 0 / 0.94);
    overscroll-behavior: contain;
  }
  .preview::backdrop {
    background: rgb(0 0 0 / 0.94);
  }
  .preview-media {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #000;
  }
  .preview-close {
    position: absolute;
    top: max(10px, env(safe-area-inset-top));
    right: max(10px, env(safe-area-inset-right));
    min-width: var(--target-size, 44px);
    min-height: var(--target-size, 44px);
    color: #fff;
    font-size: 1.1rem;
    background: rgb(0 0 0 / 0.5);
    border: 1px solid rgb(255 255 255 / 0.4);
    border-radius: 999px;
  }
  .ballot-actions {
    position: sticky;
    bottom: 0;
    display: flex;
    gap: 0.5rem;
    padding: 0.5rem 0;
    background: var(--bg, #fff);
  }
  .ballot-actions .btn {
    flex: 1;
  }
  .ok-line {
    font-weight: 600;
  }
</style>
