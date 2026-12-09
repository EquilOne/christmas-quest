<script lang="ts">
  import { colorName, colorHex, type SubmissionRow, type TaskRow, type TeamInfo } from '../lib/config'
  import { earliestApproved } from '../lib/bonuses'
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

  // Legacy labels for the seeded category names; host-defined categories get a
  // generic 📌 label.
  const CATEGORY_META: Record<string, { label: string; emoji: string }> = {
    fetch: { label: '🎯 Fetch Quest', emoji: '🎯' },
    landmark: { label: '📍 Landmarks', emoji: '📍' },
    action: { label: '🎭 Actions', emoji: '🎭' },
  }
  const FALLBACK_ORDER: Category[] = ['fetch', 'landmark', 'action']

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
      ? listEl?.querySelector<HTMLButtonElement>(`[data-task-id="${CSS.escape(savedTaskId)}"]`)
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
        label: CATEGORY_META[cat]?.label ?? `📌 ${cat}`,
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
  <p class="muted">Hi {personName} · <button class="link" type="button" onclick={onsignout}>switch</button></p>
  {#if clockError}
    <div class="clock stopped">⚠️ Clock unavailable — submissions paused</div>
  {:else if gameStart}
    <div class="clock" class:decay={inDecay} class:stopped={hardStopped}>
      {#if notStarted}
        ⏱ Starting soon
      {:else if gameEnded}
        ⏱ Game over — thanks for playing!
      {:else if hardStopped}
        ⏱ Time's up — submissions closed
      {:else if inDecay}
        ⏱ {fmtCountdown(minutes, limits.hard)} left · points are decaying!
      {:else}
        ⏱ {fmtCountdown(minutes, limits.hard)} left
      {/if}
    </div>
  {/if}
</header>

<main class="list" bind:this={listEl}>
  {#if loading}
    <p class="muted" style="text-align:center">Loading tasks…</p>
  {:else if loadError}
    <p class="error-box">{loadError}</p>
    <button class="btn btn-secondary" type="button" onclick={load}>Retry</button>
  {:else}
    {#each grouped as group (group.category)}
      <h2 class="cat-label">{group.label}</h2>
      {#each group.tasks as task (task.id)}
        <button class="card task" type="button" data-task-id={task.id} onclick={() => onopen(task)}>
          <div class="task-top">
            <span class="title">{task.title}</span>
            {#if taskDone(task)}
              <span class="badge badge-easy">✓ Done</span>
            {:else if taskPastLimit(task)}
              <span class="badge badge-hard">0 pts (past the limit)</span>
            {/if}
          </div>
          <div class="task-bottom">
            <span class={badgeClass(task.difficulty)}>{task.points} pts</span>
            {#if !taskDone(task) && !taskPastLimit(task) && inDecay && currentPoints(task) < task.points}
              <span class="decay-note">now worth {currentPoints(task)} pts</span>
            {/if}
            {#if !taskDone(task) && !taskPastLimit(task) && hardStopped}
              <span class="decay-note">closed</span>
            {/if}
          </div>
        </button>
      {/each}
    {/each}
    {#if tasks.length === 0}
      <p class="muted" style="text-align:center">No tasks posted yet — check back soon!</p>
    {/if}
  {/if}
</main>

<style>
  .header {
    background: linear-gradient(135deg, var(--green-dark), var(--green));
    color: var(--green-ink);
    padding: max(20px, env(safe-area-inset-top, 20px)) 16px 18px;
    padding-left: max(16px, env(safe-area-inset-left));
    padding-right: max(16px, env(safe-area-inset-right));
    border-radius: 0 0 24px 24px;
    box-shadow: var(--shadow-md);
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
    border: 2px solid light-dark(rgb(255 255 255 / 0.7), rgb(5 36 15 / 0.7));
    flex-shrink: 0;
  }

  .header .muted {
    color: light-dark(rgb(255 255 255 / 0.9), rgb(5 36 15 / 0.85));
    margin: 4px 0 0;
    font-size: 0.9rem;
  }

  .link {
    background: none;
    border: none;
    color: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
    padding: 6px 4px;
    min-height: var(--target-size);
    font-weight: 600;
    border-radius: 8px;
  }

  .clock {
    margin-top: 12px;
    background: light-dark(rgb(255 255 255 / 0.16), rgb(255 255 255 / 0.2));
    border: 1px solid light-dark(rgb(255 255 255 / 0.25), rgb(5 36 15 / 0.25));
    border-radius: 14px;
    padding: 10px 14px;
    font-weight: 700;
    text-align: center;
    font-variant-numeric: tabular-nums;
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
  }

  .clock.decay {
    background: light-dark(#b45309, #92400e);
    color: #fff;
  }

  .clock.stopped {
    background: light-dark(#7f1d1d, #450a0a);
    color: #fff;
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
    justify-content: space-between;
    width: 100%;
    text-align: left;
    min-height: 72px;
    gap: 10px;
    color: var(--text);
    font: inherit;
    transition: transform 0.08s ease, box-shadow 0.15s ease, border-color 0.15s ease;
  }

  .task:hover {
    border-color: var(--green);
    box-shadow: var(--shadow-md);
  }

  .task:active {
    transform: scale(0.99);
  }

  .task-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    min-width: 0;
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
