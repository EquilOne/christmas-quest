<script lang="ts">
  import { colorName, colorHex, type TaskRow, type TeamInfo } from '../lib/config'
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
  import { pagedAll } from '../lib/paged'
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
  // submission created_at per (task) with approved status — drives the M15
  // "past the limit" marker instead of a blanket Done ✓.
  let approvedAt = $state<Map<string, string>>(new Map())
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

  const minutes = $derived(elapsedMinutes(gameStart, now))
  const notStarted = $derived(gameStart !== null && now < gameStart)
  const gameEnded = $derived(endedAt !== null)
  const inDecay = $derived(
    !gameEnded && gameStart !== null && minutes >= limits.soft && minutes < limits.hard,
  )
  const hardStopped = $derived(
    gameEnded || (gameStart !== null && minutes >= limits.hard),
  )

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000)
    return () => clearInterval(t)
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
      pagedAll<TaskRow>(() =>
        supabase.from('tasks')
          .select('*')
          .order('created_at', { ascending: true })
          .order('id')
      ),
      pagedAll<{ task_id: string; status: string; created_at: string }>(() =>
        supabase.from('submissions')
          .select('task_id, status, created_at')
          .eq('team_id', team.id)
          .order('created_at', { ascending: true })
          .order('id')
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
    const latest = new Map<string, string>()
    for (const s of subsRes.data) {
      if (s.status !== 'approved') continue
      const cur = latest.get(s.task_id)
      if (!cur || s.created_at > cur) latest.set(s.task_id, s.created_at)
    }
    approvedAt = latest
    loading = false
    await applyGameState()
  }

  function taskDone(task: TaskRow): boolean {
    const at = approvedAt.get(task.id)
    if (!at) return false
    if (!gameStart) return true
    // M15: an approved submission at/after the hard limit earns 0 — not Done ✓.
    return new Date(at).getTime() - gameStart < limits.hard * 60000
  }

  function taskPastLimit(task: TaskRow): boolean {
    const at = approvedAt.get(task.id)
    if (!at || !gameStart) return false
    return new Date(at).getTime() - gameStart >= limits.hard * 60000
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
