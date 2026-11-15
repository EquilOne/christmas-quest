<script lang="ts">
  import { colorName, colorHex, type TaskRow, type TeamInfo } from '../lib/config'
  import {
    getGameStart,
    getGameLimits,
    elapsedMinutes,
    decayedPoints,
    fmtCountdown,
    DEFAULT_LIMITS,
    type GameLimits,
  } from '../lib/game'
  import type { Supabase } from '../lib/supabase'

  let {
    supabase,
    team,
    personName,
    onopen,
    onsignout,
  }: {
    supabase: Supabase
    team: TeamInfo
    personName: string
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
  let categoryOrder = $state<Category[]>(FALLBACK_ORDER)
  let doneTaskIds = $state<Set<string>>(new Set())
  let loading = $state(true)
  let loadError = $state<string | null>(null)
  let gameStart = $state<number | null>(null)
  let limits = $state<GameLimits>(DEFAULT_LIMITS)
  let now = $state(Date.now())

  const minutes = $derived(elapsedMinutes(gameStart, now))
  const notStarted = $derived(gameStart !== null && now < gameStart)
  const inDecay = $derived(
    gameStart !== null && minutes >= limits.soft && minutes < limits.hard,
  )
  const hardStopped = $derived(gameStart !== null && minutes >= limits.hard)

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000)
    return () => clearInterval(t)
  })

  async function load() {
    loading = true
    loadError = null
    const [tasksRes, subsRes, catsRes] = await Promise.all([
      supabase.from('tasks').select('*').order('created_at'),
      supabase
        .from('submissions')
        .select('task_id, status')
        .eq('team_id', team.id)
        .neq('status', 'rejected'),
      supabase.from('categories').select('*').order('display_order'),
    ])
    if (tasksRes.error || subsRes.error) {
      loadError = "Couldn't load the tasks. Check your connection and try again."
      loading = false
      return
    }
    tasks = tasksRes.data ?? []
    if (!catsRes.error && (catsRes.data ?? []).length > 0) {
      categoryOrder = (catsRes.data ?? []).map((c) => c.name)
    }
    doneTaskIds = new Set((subsRes.data ?? []).filter((s) => s.status === 'approved').map((s) => s.task_id))
    loading = false
    gameStart = await getGameStart(supabase)
    limits = await getGameLimits(supabase)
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
  {#if gameStart}
    <div class="clock" class:decay={inDecay} class:stopped={hardStopped}>
      {#if notStarted}
        ⏱ Starting soon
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

<main class="list">
  {#if loading}
    <p class="muted" style="text-align:center">Loading tasks…</p>
  {:else if loadError}
    <p class="error-box">{loadError}</p>
    <button class="btn btn-secondary" type="button" onclick={load}>Retry</button>
  {:else}
    {#each grouped as group (group.category)}
      <h2 class="cat-label">{group.label}</h2>
      {#each group.tasks as task (task.id)}
        <button class="card task" type="button" onclick={() => onopen(task)}>
          <div class="task-top">
            <span class="title">{task.title}</span>
            {#if doneTaskIds.has(task.id)}
              <span class="badge badge-easy">✓ Done</span>
            {/if}
          </div>
          <div class="task-bottom">
            <span class={badgeClass(task.difficulty)}>{task.points} pts</span>
            {#if !doneTaskIds.has(task.id) && inDecay && currentPoints(task) < task.points}
              <span class="decay-note">now worth {currentPoints(task)} pts</span>
            {/if}
            {#if !doneTaskIds.has(task.id) && hardStopped}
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
    background: var(--green);
    color: #fff;
    padding: calc(20px + env(safe-area-inset-top)) 16px 16px;
    border-radius: 0 0 20px 20px;
  }

  .team-line {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .team-line h1 {
    font-size: 1.35rem;
  }

  .dot {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 2px solid rgba(255, 255, 255, 0.7);
    flex-shrink: 0;
  }

  .muted {
    color: rgba(255, 255, 255, 0.75);
    margin: 4px 0 0;
  }

  .header .muted {
    font-size: 0.9rem;
  }

  .link {
    background: none;
    border: none;
    color: #fff;
    text-decoration: underline;
    padding: 0;
    min-height: 44px;
    font-weight: 600;
  }

  .clock {
    margin-top: 10px;
    background: rgba(255, 255, 255, 0.14);
    border-radius: 12px;
    padding: 10px 14px;
    font-weight: 700;
    text-align: center;
  }

  .clock.decay {
    background: #b45309;
  }

  .clock.stopped {
    background: #7f1d1d;
  }

  .list {
    flex: 1;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .cat-label {
    font-size: 1rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 8px 0 0;
  }

  .task {
    display: block;
    width: 100%;
    text-align: left;
    min-height: 72px;
    gap: 10px;
  }

  .task-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }

  .title {
    font-weight: 600;
    font-size: 1.05rem;
  }

  .task-bottom {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .decay-note {
    color: var(--danger-text);
    font-size: 0.85rem;
    font-weight: 700;
  }
</style>
