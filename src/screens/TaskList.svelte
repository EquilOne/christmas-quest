<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'
  import { colorName, colorHex, type SubmissionRow, type TaskRow, type TeamInfo } from '../lib/config'
  import { categoryLabel, earliestApproved } from '../lib/bonuses'
  import { firstMoverPoints } from '../lib/scoring'
  import { flagSubmission, type FlagResult } from '../lib/feed'
  import ApprovedIcon from '../lib/icons/ApprovedIcon.svelte'
  import BullseyeDarkIcon from '../lib/icons/BullseyeDarkIcon.svelte'
  import BullseyeLightIcon from '../lib/icons/BullseyeLightIcon.svelte'
  import ChallengesIcon from '../lib/icons/ChallengesIcon.svelte'
  import ClockDarkIcon from '../lib/icons/ClockDarkIcon.svelte'
  import ClockLightIcon from '../lib/icons/ClockLightIcon.svelte'
  import FinishFlagDarkIcon from '../lib/icons/FinishFlagDarkIcon.svelte'
  import FinishFlagLightIcon from '../lib/icons/FinishFlagLightIcon.svelte'
  import FlaggedIcon from '../lib/icons/FlaggedIcon.svelte'
  import PushpinDarkIcon from '../lib/icons/PushpinDarkIcon.svelte'
  import PushpinLightIcon from '../lib/icons/PushpinLightIcon.svelte'
  import SightingsIcon from '../lib/icons/SightingsIcon.svelte'
  import WarningDarkIcon from '../lib/icons/WarningDarkIcon.svelte'
  import WarningLightIcon from '../lib/icons/WarningLightIcon.svelte'
  import {
    getGameState,
    subscribeGameState,
    elapsedMinutes,
    decayedPoints,
    fmtCountdown,
    DEFAULT_LIMITS,
    type GameLimits,
    type GameState,
  } from '../lib/game'
  import { pagedAll, tableOrder } from '../lib/paged'
  import type { Supabase } from '../lib/supabase'

  let {
    supabase,
    team,
    personName,
    savedScroll,
    savedTaskId,
    onrestored,
    onopen,
    onsignout,
  }: {
    supabase: Supabase
    team: TeamInfo
    personName: string
    savedScroll?: number | null
    savedTaskId?: string | null
    onrestored?: () => void
    onopen: (task: TaskRow) => void
    onsignout: () => void
  } = $props()

  type Category = string

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const BullseyeIcon = $derived(darkScheme.current ? BullseyeDarkIcon : BullseyeLightIcon)
  const ClockIcon = $derived(darkScheme.current ? ClockDarkIcon : ClockLightIcon)
  const FinishFlagIcon = $derived(darkScheme.current ? FinishFlagDarkIcon : FinishFlagLightIcon)
  const PushpinIcon = $derived(darkScheme.current ? PushpinDarkIcon : PushpinLightIcon)
  const WarningIcon = $derived(darkScheme.current ? WarningDarkIcon : WarningLightIcon)

  const categoryIcons = $derived(new Map([
    ['fetch', BullseyeIcon],
    ['sightings', SightingsIcon],
    ['challenges', ChallengesIcon],
  ]))
  const FALLBACK_ORDER: Category[] = ['fetch', 'sightings', 'challenges']

  let tasks = $state<TaskRow[]>([])
  // submission created_at per (task) with approved status — drives the M15
  // "past the limit" marker instead of a blanket Done ✓.
  let submissions = $state<SubmissionRow[]>([])
  let categoryOrder = $state<Category[]>(FALLBACK_ORDER)
  let loading = $state(true)
  let loadError = $state<string | null>(null)
  let gameStart = $state<number | null>(null)
  let endedAt = $state<number | null>(null)
  let limits = $state<GameLimits>(DEFAULT_LIMITS)
  // C21: a clock query ERROR is not "not started" — keep the last known good
  // state and flag the clock unavailable (submitting disabled fail-closed).
  let clockError = $state(false)
  let now = $state(Date.now())
  let listEl = $state<HTMLElement | null>(null)
  // Dispute (flag for review) state, keyed by submission id — mirrors Feed.
  let flagState = $state<Record<string, 'sending' | FlagResult>>({})

  const minutes = $derived(elapsedMinutes(gameStart, now))
  const notStarted = $derived(gameStart !== null && now < gameStart)
  const gameEnded = $derived(endedAt !== null)
  const inDecay = $derived(
    !gameEnded && gameStart !== null && minutes >= limits.soft && minutes < limits.hard,
  )
  const hardStopped = $derived(
    gameEnded || (gameStart !== null && minutes >= limits.hard),
  )
  const approvedTasks = $derived(new Set(submissions.filter((s) => s.status === 'approved').map((s) => s.task_id)))
  const eligibleTasks = $derived(new Set(earliestApproved(submissions, gameStart, limits, endedAt).map((s) => s.taskId)))

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000)
    return () => clearInterval(t)
  })

  // Back from TaskDetail (issue #4): once loaded content is back on screen,
  // jump to the scroll offset the list had when the task was tapped and
  // re-focus that card so keyboard/screen-reader users resume in place.
  $effect(() => {
    if (loading || loadError || savedScroll == null) return
    window.scrollTo(0, savedScroll)
    const card = savedTaskId
      ? listEl?.querySelector<HTMLButtonElement>(`[data-task-id="${CSS.escape(savedTaskId)}"] .task-open`)
      : null
    card?.focus({ preventScroll: true })
    onrestored?.()
  })

  async function applyGameState(): Promise<void> {
    const gs: GameState = await getGameState(supabase)
    if (gs.status === 'error') {
      // C21: retain last known good state; disable submits via the indicator.
      clockError = true
      return
    }
    clockError = false
    gameStart = gs.gameStart
    endedAt = gs.endedAt
    limits = gs.limits
  }

  // M12: live game clock/limits — host edits reflect without a reload.
  $effect(() => {
    const unsub = subscribeGameState(supabase, () => void applyGameState())
    return unsub
  })

  async function load() {
    loading = true
    loadError = null
    // C20: roster-sized lists page past the PostgREST 1000-row cap.
    const [tasksRes, subsRes, catsRes] = await Promise.all([
      pagedAll<TaskRow>(() => supabase.from('tasks').select('*'), tableOrder('tasks')),
      pagedAll<SubmissionRow>(() =>
        supabase.from('submissions')
          .select('*')
          .eq('team_id', team.id),
        tableOrder('submissions'),
      ),
      supabase.from('categories').select('*').order('display_order'),
    ])
    if (tasksRes.error || subsRes.error) {
      loadError = "Couldn't load the tasks. Check your connection and try again."
      loading = false
      return
    }
    tasks = tasksRes.data
    if (!catsRes.error && (catsRes.data ?? []).length > 0) {
      categoryOrder = (catsRes.data ?? []).map((c) => c.name)
    }
    // M15: Done ✓ means the approved submission still earns points — a
    // submission past the hard limit shows "0 pts (past the limit)" instead.
    submissions = subsRes.data
    loading = false
    await applyGameState()
  }

  function taskDone(task: TaskRow): boolean {
    return !clockError && eligibleTasks.has(task.id)
  }

  function taskPastLimit(task: TaskRow): boolean {
    return !clockError && approvedTasks.has(task.id) && !eligibleTasks.has(task.id)
  }

  function taskApproved(task: TaskRow): boolean {
    return !clockError && approvedTasks.has(task.id)
  }

  // The team's earliest approved submission claiming this task — the claim
  // a dispute flags for review. Null when there's nothing to dispute.
  function claimSubmission(taskId: string): SubmissionRow | null {
    const candidates = submissions
      .filter((s) => s.task_id === taskId && s.status === 'approved')
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
    return candidates[0] ?? null
  }

  async function dispute(taskId: string): Promise<void> {
    const claim = claimSubmission(taskId)
    if (!claim || flagState[claim.id]) return
    flagState = { ...flagState, [claim.id]: 'sending' }
    const result = await flagSubmission(supabase, claim.id)
    if (result === 'flagged') {
      submissions = submissions.map((s) =>
        s.id === claim.id ? { ...s, status: 'flagged' } : s,
      )
      const next = { ...flagState }
      delete next[claim.id]
      flagState = next
    } else {
      flagState = { ...flagState, [claim.id]: result }
    }
  }

  load()

  const grouped = $derived.by(() => {
    // Every category with tasks, in host-defined order; unknown categories
    // (created after load, or a fetch hiccup) append in first-seen order.
    const seen = new Set<string>()
    const order: string[] = []
    for (const cat of [...categoryOrder, ...tasks.map((t) => t.category)]) {
      if (!seen.has(cat)) {
        seen.add(cat)
        order.push(cat)
      }
    }
    return order
      .map((cat) => ({
        category: cat,
        label: categoryLabel(cat),
        tasks: tasks.filter((t) => t.category === cat),
      }))
      .filter((g) => g.tasks.length > 0)
  })

  function currentPoints(task: TaskRow): number {
    return decayedPoints(task.points, minutes, limits)
  }

  function badgeClass(difficulty: string): string {
    return `badge badge-${difficulty}`
  }
</script>

<header class="header">
  <div class="team-line">
    <span class="dot" style="background: {colorHex(team)}"></span>
    <h1>{colorName(team)}</h1>
  </div>
  <p class="muted">Hi {personName} · <button class="link" type="button" onclick={onsignout}>leave</button></p>
  {#if clockError}
    <div class="clock stopped"><WarningIcon /> Clock unavailable — submissions paused</div>
  {:else if gameStart}
    <div class="clock" class:decay={inDecay} class:stopped={hardStopped}>
      {#if notStarted}
        <ClockIcon /> Starting soon
      {:else if gameEnded}
        <FinishFlagIcon /> Game over — thanks for playing!
      {:else if hardStopped}
        <ClockIcon /> Time's up — submissions closed
      {:else if inDecay}
        <ClockIcon /> {fmtCountdown(minutes, limits.hard)} left · points are decaying!
      {:else}
        <ClockIcon /> {fmtCountdown(minutes, limits.hard)} left
      {/if}
    </div>
  {/if}
</header>

<div class="list" bind:this={listEl}>
  {#if loading}
    <p class="muted" style="text-align:center">Loading tasks…</p>
  {:else if loadError}
    <p class="error-box">{loadError}</p>
    <button class="btn btn-secondary" type="button" onclick={load}>Retry</button>
  {:else}
    {#each grouped as group (group.category)}
      {@const Icon = categoryIcons.get(group.category) ?? PushpinIcon}
      <h2 class="cat-label"><Icon /> {group.label}</h2>
      {#each group.tasks as task (task.id)}
        {@const claim = claimSubmission(task.id)}
        <article class="card task" data-task-id={task.id}>
          <button class="task-open" type="button" onclick={() => onopen(task)}>
            <span class="task-top">
              <span class="title">{task.title}</span>
              {#if taskDone(task)}
                <span class="check" role="img" aria-label="done"><ApprovedIcon /></span>
              {/if}
            </span>
            <span class="task-bottom">
              <span class={badgeClass(task.difficulty)}>{task.points} pts</span>
              {#if task.first_team}
                <span class="badge badge-first">First team +{firstMoverPoints(task.points)}</span>
              {/if}
              {#if task.is_return}
                <span class="badge badge-return">Return to start</span>
              {/if}
              {#if taskPastLimit(task)}
                <span class="badge badge-hard">0 pts (past the limit)</span>
              {:else if taskApproved(task)}
                <span class="badge badge-easy"><ApprovedIcon /> Approved</span>
              {/if}
              {#if !taskDone(task) && !taskPastLimit(task) && inDecay && currentPoints(task) < task.points}
                <span class="decay-note">now worth {currentPoints(task)} pts</span>
              {/if}
              {#if !taskDone(task) && !taskPastLimit(task) && hardStopped}
                <span class="decay-note">closed</span>
              {/if}
            </span>
          </button>
          {#if claim}
            {@const flagging = flagState[claim.id]}
            {#if flagging === 'sending'}
              <span class="flag-note">sending…</span>
            {:else if flagging === 'host-side'}
              <span class="flag-note">Flagging is host-side for now — tell the host!</span>
            {:else}
              <button
                class="dispute-btn"
                type="button"
                onclick={() => dispute(task.id)}
                aria-label="Flag this task's completion for review"
              ><FlaggedIcon /> Dispute</button>
            {/if}
          {/if}
        </article>
      {/each}
    {/each}
    {#if tasks.length === 0}
      <p class="muted" style="text-align:center">No tasks posted yet — check back soon!</p>
    {/if}
  {/if}
</div>

<style>
  .header {
    background: var(--card);
    color: var(--text);
    padding: max(12px, env(safe-area-inset-top)) 16px 14px;
    padding-left: max(16px, env(safe-area-inset-left));
    padding-right: max(16px, env(safe-area-inset-right));
    border-bottom: 1px solid var(--border);
    position: relative;
    z-index: 1;
  }

  .team-line {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .dot {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .header .muted {
    color: var(--muted);
    margin: 4px 0 0;
    font-size: 0.9rem;
  }

  .link {
    background: none;
    border: none;
    color: var(--green);
    text-decoration: underline;
    text-underline-offset: 2px;
    padding: 6px 4px;
    min-height: var(--target-size);
    font-weight: 600;
    border-radius: 8px;
  }

  .clock {
    margin-top: 12px;
    background: var(--card-soft);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 10px 14px;
    font-weight: 700;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }

  .clock.decay {
    background: var(--warn-bg);
    border-color: var(--warn-text);
    color: var(--warn-text);
  }

  .clock.stopped {
    background: var(--danger-bg);
    border-color: var(--danger-text);
    color: var(--danger-text);
  }

  .list {
    flex: 1;
    padding: 16px;
    padding-bottom: 24px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    /* Container for card-level adaption (children query this width). */
    container: tasks / inline-size;
  }

  /* Wide container: task cards flow into 2 columns; category headings span. */
  @container tasks (min-width: 38rem) {
    .list {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      align-content: start;
      gap: 12px 16px;
    }

    .cat-label {
      grid-column: 1 / -1;
    }
  }

  .cat-label {
    font-size: 0.85rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
    margin: 12px 0 0;
    font-weight: 800;
  }

  .task {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
    text-align: left;
  }

  .task-open {
    display: flex;
    flex-direction: column;
    gap: 10px;
    width: 100%;
    text-align: left;
    background: none;
    border: none;
    color: inherit;
    font: inherit;
    padding: 0;
    min-height: var(--target-size);
    border-radius: 8px;
  }

  .task-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }

  .check {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--success-bg);
    color: var(--success-text);
    border: 1px solid var(--success-text);
    font-weight: 800;
  }

  .title {
    font-weight: 650;
    font-size: 1.05rem;
    line-height: 1.3;
    text-wrap: balance;
    min-width: 0;
  }

  .task-bottom {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .dispute-btn {
    align-self: flex-start;
    background: none;
    border: 1px solid var(--border);
    color: var(--muted);
    font-weight: 700;
    font-size: 0.8rem;
    border-radius: 999px;
    padding: 6px 14px;
    min-height: var(--target-size);
    transition: border-color 0.15s ease, color 0.15s ease;
  }

  .dispute-btn:hover {
    border-color: var(--gold);
    color: var(--gold);
  }

  .flag-note {
    color: var(--muted);
    font-size: 0.82rem;
    font-weight: 600;
    text-wrap: pretty;
  }

  .decay-note {
    color: var(--danger-text);
    font-size: 0.85rem;
    font-weight: 700;
  }
</style>
