<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'
  import {
    colorName,
    colorHex,
    type SubmissionRow,
    type TaskRow,
    type TeamInfo,
  } from '../lib/config'
  import { categoryLabel, earliestApproved } from '../lib/bonuses'
  import { firstMoverPoints } from '../lib/scoring'
  import { categoryIcon } from '../lib/category-icons'
  import ApprovedIcon from '../lib/icons/ApprovedIcon.svelte'
  import {
    getGameState,
    subscribeGameState,
    elapsedMinutes,
    decayedPoints,
    DEFAULT_LIMITS,
    type GameLimits,
    type GameState,
  } from '../lib/game'
  import { pagedAll, tableOrder } from '../lib/paged'
  import type { Supabase } from '../lib/supabase'

  let {
    supabase,
    team,
    savedScroll,
    savedTaskId,
    onrestored,
    onopen,
  }: {
    supabase: Supabase
    team: TeamInfo
    savedScroll?: number | null
    savedTaskId?: string | null
    onrestored?: () => void
    onopen: (task: TaskRow) => void
  } = $props()

  type Category = string

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')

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
  let headerHeight = $state(0)
  // Stuck, the pill floats this far below the shell bars (see
  // .tasks-pill) so it never sits attached to the app header.
  const PILL_GAP = 10

  // The tasks pill sticks PILL_GAP under the shell bars (and grows when
  // the accordion expands): publish its height plus that gap so
  // scroll-padding-top (app.css) keeps focused elements clear of it.
  $effect(() => {
    const root = document.documentElement.style
    root.setProperty('--screen-header-height', `${headerHeight + PILL_GAP}px`)
    return () => root.removeProperty('--screen-header-height')
  })

  const minutes = $derived(elapsedMinutes(gameStart, now))
  const inDecay = $derived(
    !limits.testMode &&
      endedAt === null &&
      gameStart !== null &&
      minutes >= limits.soft &&
      minutes < limits.hard
  )
  const hardStopped = $derived(
    endedAt !== null || (!limits.testMode && gameStart !== null && minutes >= limits.hard)
  )
  const approvedTasks = $derived(
    new Set(submissions.filter((s) => s.status === 'approved').map((s) => s.task_id))
  )
  const eligibleTasks = $derived(
    new Set(earliestApproved(submissions, gameStart, limits, endedAt).map((s) => s.taskId))
  )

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
      ? listEl?.querySelector<HTMLButtonElement>(
          `[data-task-id="${CSS.escape(savedTaskId)}"] .task-open`
        )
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
      pagedAll<SubmissionRow>(
        () => supabase.from('submissions').select('*').eq('team_id', team.id),
        tableOrder('submissions')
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
    return (
      !limits.testMode && !clockError && approvedTasks.has(task.id) && !eligibleTasks.has(task.id)
    )
  }

  function taskApproved(task: TaskRow): boolean {
    return !clockError && approvedTasks.has(task.id)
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

  // The sticky pill summarizes the same data the list renders — no new
  // fetches: collapsed it counts the team's completed tasks, expanded it
  // breaks the count down per category with the list's own labels.
  const pillStats = $derived.by(() => {
    return {
      done: tasks.filter((t) => taskDone(t)).length,
      total: tasks.length,
      byCategory: grouped.map((g) => ({
        label: g.label,
        done: g.tasks.filter((t) => taskDone(t)).length,
        total: g.tasks.length,
      })),
    }
  })

  let pillOpen = $state(false)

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
    <h1 tabindex="-1">Tasks</h1>
  </div>
</header>

<div class="tasks-pill" bind:offsetHeight={headerHeight}>
  {#if loading}
    <p class="pill-line muted">Loading tasks…</p>
  {:else if tasks.length === 0}
    <p class="pill-line muted">No tasks yet.</p>
  {:else}
    <button
      class="pill-toggle"
      type="button"
      aria-expanded={pillOpen}
      aria-controls="tasks-pill-body"
      onclick={() => (pillOpen = !pillOpen)}
    >
      <span class="pill-line">
        {colorName(team)}: {pillStats.done} of {pillStats.total} tasks done
      </span>
      <span class="chevron" class:open={pillOpen} aria-hidden="true"></span>
    </button>
    <p class="pill-breakdown" id="tasks-pill-body" hidden={!pillOpen}>
      {#each pillStats.byCategory as part, i (part.label)}
        {#if i > 0}<span class="sep" aria-hidden="true">·</span>{/if}
        <span class="part">{part.label} {part.done}/{part.total}</span>
      {/each}
    </p>
  {/if}
</div>

<div class="list" bind:this={listEl}>
  {#if loading}
    <p class="muted" style="text-align:center">Loading tasks…</p>
  {:else if loadError}
    <p class="error-box">{loadError}</p>
    <button class="btn btn-secondary" type="button" onclick={load}>Retry</button>
  {:else}
    {#each grouped as group (group.category)}
      {@const Icon = categoryIcon(group.category, darkScheme.current)}
      <h2 class="cat-label"><Icon /> {group.label}</h2>
      {#each group.tasks as task (task.id)}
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
        </article>
      {/each}
    {/each}
    {#if tasks.length === 0}
      <p class="muted" style="text-align:center">No tasks yet.</p>
    {/if}
  {/if}
</div>

<style>
  .header {
    background: var(--bar-bg);
    color: var(--text);
    /* The shell bar already consumed the notch inset: subtract its published
       height (never below the 12px floor) instead of adding the inset twice.
       The inset flows through the :root --inset-top token, which the browser
       tests override to fake a notch. When the bar is NOT pinned (200% text)
       --top-bar-height is unset, so the notch is counted here at scroll 0 as
       well as on the bar. The header spans the full shell width like the app
       header chrome and scrolls away with the page. */
    padding: 12px 16px 14px;
    padding-block-start: max(
      12px,
      var(--inset-top, env(safe-area-inset-top, 0px)) - var(--top-bar-height, 0px)
    );
    padding-left: calc(16px + env(safe-area-inset-left, 0px));
    padding-right: calc(16px + env(safe-area-inset-right, 0px));
    border-bottom: 1px solid var(--border);
  }

  /* tabindex="-1" marks the title a programmatic focus target only: it is
     never in the tab order, so the global gold focus ring is not needed on
     it. Buttons and links keep the global ring. */
  .header h1 {
    outline: none;
  }

  /* The team header above scrolls away; the progress summary rides a floating
     pill that sticks under the shell bars. P-1562: stuck, it floats
     PILL_GAP below the bars instead of sitting attached to the app header,
     and that gap counts toward the published height (see the $effect) so
     scroll-padding-top still clears the pill. It expands in place and never
     grows past the space under the bars: past that it scrolls inside itself
     (200% text). */
  .tasks-pill {
    position: sticky;
    top: calc(var(--top-bar-height, 0px) + var(--setup-bar-height, 0px) + 10px);
    z-index: 5;
    margin-block-start: 10px;
    margin-inline: 16px;
    padding: 6px 12px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 999px;
    box-shadow: var(--shadow-md);
    max-block-size: calc(100dvh - var(--top-bar-height, 0px) - var(--setup-bar-height, 0px) - 10px);
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  /* Collapsed the pill hugs the progress row; expanded it holds the category
     breakdown, so it takes the card radius instead of a capsule (P-1555,
     matching the standings pill in Feed.svelte). */
  .tasks-pill:has(> .pill-toggle[aria-expanded='true']) {
    border-radius: var(--radius);
  }

  .pill-line {
    flex: 1;
    min-width: 0;
  }

  .pill-toggle {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    min-height: var(--target-size);
    padding: 0;
    background: none;
    border: none;
    color: inherit;
    font: inherit;
    text-align: left;
  }

  .chevron {
    flex-shrink: 0;
    width: 0.4rem;
    height: 0.4rem;
    border: solid var(--muted);
    border-width: 0 2px 2px 0;
    transform: translateY(-2px) rotate(45deg);
  }

  .chevron.open {
    transform: translateY(2px) rotate(225deg);
  }

  .pill-breakdown {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    margin: 0;
    padding-block: 2px 4px;
    color: var(--muted);
    border-top: 1px solid var(--border);
  }

  /* display: flex outranks the UA [hidden] rule, so collapsed details need
     this attribute-scoped override to stay hidden (P-1558). */
  .pill-breakdown[hidden] {
    display: none;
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

  .link {
    background: none;
    border: none;
    color: var(--green-text);
    text-decoration: underline;
    text-underline-offset: 2px;
    padding: 6px 4px;
    min-height: var(--target-size);
    font-weight: 600;
    border-radius: 8px;
  }

  .list {
    flex: 1;
    padding: 16px;
    /* Clear the floating countdown pill when the list is scrolled to the end. */
    padding-bottom: calc(24px + var(--countdown-pill-height, 0px) + 12px);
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

  .decay-note {
    color: var(--danger-text);
    font-size: 0.85rem;
    font-weight: 700;
  }
</style>
