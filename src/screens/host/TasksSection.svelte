<script lang="ts">
  import { untrack } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../../lib/supabase'
  import { DIFFICULTY_POINTS, type CategoryRow, type TaskRow } from '../../lib/config'
  import {
    createTask,
    updateTask,
    deleteTask,
    replaceTasks,
    createCategory,
    updateCategory,
    deleteCategory,
    setTaskFlags,
  } from '../../lib/host'
  import CloseDarkIcon from '../../lib/icons/CloseDarkIcon.svelte'
  import CloseLightIcon from '../../lib/icons/CloseLightIcon.svelte'
  import TasksDarkIcon from '../../lib/icons/TasksDarkIcon.svelte'
  import TasksLightIcon from '../../lib/icons/TasksLightIcon.svelte'
  import type { HostCtx, HostOps } from './context'
  import SectionShell from './SectionShell.svelte'

  let {
    supabase,
    tasks,
    categories,
    reloadSetup,
    onChanged,
    ctx,
    wrap,
    fail,
    done,
    backLabel,
    onback,
  }: {
    supabase: Supabase
    tasks: TaskRow[]
    categories: CategoryRow[]
    reloadSetup: () => Promise<void>
    onChanged: () => void | Promise<void>
    ctx: HostCtx
    wrap: HostOps['wrap']
    fail: HostOps['fail']
    done: HostOps['done']
    backLabel: string
    onback: () => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const TasksIcon = $derived(darkScheme.current ? TasksDarkIcon : TasksLightIcon)
  const CloseIcon = $derived(darkScheme.current ? CloseDarkIcon : CloseLightIcon)

  function wrapOp(fn: () => Promise<void>): () => void {
    // Read the wrap prop at call time, not at component init.
    return () => {
      void wrap(fn)()
    }
  }

  const taskById = $derived(new Map(tasks.map((t) => [t.id, t])))

  // -------------------------------------------------------------------------
  // Task editor (m10) + difficulty/points coupling (C15/#24).
  // Changing difficulty sets the CONFIGURED canonical points (config/game.json
  // via lib/config — never literals) unless the custom-points toggle is on —
  // that decoupling is explicit, so a "hard" task can never silently submit
  // with easy points.
  // Server contract: host-op `update-task { taskId, patch }` (no anon UPDATE
  // on tasks).
  // -------------------------------------------------------------------------
  interface TaskEdit {
    title: string
    category: string
    difficulty: 'easy' | 'medium' | 'hard'
    points: number
    customPoints: boolean
    votable: boolean
    dirty: boolean
  }

  let taskEdits = $state<Record<string, TaskEdit>>({})

  function taskEdit(taskId: string): TaskEdit | null {
    const t = taskById.get(taskId)
    if (!t) return null
    return (
      taskEdits[taskId] ?? {
        title: t.title,
        category: t.category,
        difficulty: t.difficulty,
        points: t.points,
        customPoints: t.points !== DIFFICULTY_POINTS[t.difficulty as TaskEdit['difficulty']],
        votable: t.votable,
        dirty: false,
      }
    )
  }

  function setTaskEdit(taskId: string, patch: Partial<TaskEdit>): void {
    const cur = taskEdit(taskId)
    if (!cur) return
    taskEdits = { ...taskEdits, [taskId]: { ...cur, ...patch, dirty: true } }
  }

  function setTaskDifficulty(taskId: string, difficulty: 'easy' | 'medium' | 'hard'): void {
    const cur = taskEdit(taskId)
    if (!cur) return
    // C15: difficulty drives the points field unless custom points is on.
    setTaskEdit(taskId, {
      difficulty,
      points: cur.customPoints ? cur.points : (DIFFICULTY_POINTS[difficulty] ?? cur.points),
    })
  }

  function setTaskCustomPoints(taskId: string, custom: boolean): void {
    const cur = taskEdit(taskId)
    if (!cur) return
    // Re-coupling snaps points back to the difficulty's canonical value.
    setTaskEdit(taskId, {
      customPoints: custom,
      points: custom ? cur.points : (DIFFICULTY_POINTS[cur.difficulty] ?? cur.points),
    })
  }

  let openTaskEditorId = $state<string | null>(null)

  const doSaveTask = (taskId: string) =>
    wrap(async () => {
      const edit = taskEdit(taskId)
      if (!edit) return
      const title = edit.title.trim()
      if (!title) {
        fail('Task title cannot be empty.')
        return
      }
      const points = Number(edit.points)
      if (!Number.isInteger(points) || points < 0 || points > 1000) {
        fail('Points must be a whole number between 0 and 1000.')
        return
      }
      await updateTask(supabase, taskId, {
        title,
        category: edit.category,
        difficulty: edit.difficulty,
        points,
        votable: edit.votable,
      })
      await onChanged()
      delete taskEdits[taskId]
      done(`Task “${title}” updated.`)
    })

  // --- New task ---
  let taskTitle = $state('')
  let taskDesc = $state('')
  let taskCategory = $state('')
  let taskDifficulty = $state<'easy' | 'medium' | 'hard'>('easy')
  let taskPoints = $state(DIFFICULTY_POINTS.easy)
  let taskCustomPoints = $state(false)
  let taskLat = $state('')
  let taskLng = $state('')
  let taskIsReturn = $state(false)
  let taskFirstTeam = $state(false)
  let taskVotable = $state(false)
  // L8: the roles are mutually exclusive — setting one clears the other.
  function setNewTaskIsReturn(on: boolean): void {
    taskIsReturn = on
    if (on) taskFirstTeam = false
  }
  function setNewTaskFirstTeam(on: boolean): void {
    taskFirstTeam = on
    if (on) taskIsReturn = false
  }
  let tasksJson = $state('')

  // P-1527 per-task flags: is_return marks THE return-to-start task (150 m
  // GPS + team selfie; the only geo-validated task), first_team enables the
  // 20% first-approved-submission award. Both are refused once the task has
  // submissions (frozen), same as any other edit.
  const doToggleTaskFlag = (taskId: string, flags: { isReturn?: boolean; firstTeam?: boolean }) =>
    wrap(async () => {
      await setTaskFlags(supabase, taskId, flags)
      onChanged()
      done('Task flags updated.')
    })

  // #24: difficulty drives the CONFIGURED points unless custom points is on —
  // a "hard" task can never silently submit with easy points.
  function setNewTaskDifficulty(difficulty: 'easy' | 'medium' | 'hard'): void {
    taskDifficulty = difficulty
    if (!taskCustomPoints) taskPoints = DIFFICULTY_POINTS[difficulty]
  }

  function setNewTaskCustomPoints(custom: boolean): void {
    taskCustomPoints = custom
    // Re-coupling snaps points back to the difficulty's configured value.
    if (!custom) taskPoints = DIFFICULTY_POINTS[taskDifficulty]
  }

  const doCreateTask = wrapOp(async () => {
    if (!taskTitle.trim() || !taskCategory) {
      fail('Give the task a title and category.')
      return
    }
    const lat = taskLat.trim() === '' ? null : Number(taskLat)
    const lng = taskLng.trim() === '' ? null : Number(taskLng)
    if ((lat !== null && !Number.isFinite(lat)) || (lng !== null && !Number.isFinite(lng))) {
      fail('Lat/lng must be numbers (or blank).')
      return
    }
    const title = taskTitle.trim()
    const points = Number(taskPoints)
    if (!Number.isInteger(points) || points < 0 || points > 1000) {
      fail('Points must be a whole number between 0 and 1000.')
      return
    }
    // P-1527: the flags ride the create payload (one call, no partial state —
    // a failed flag apply can never leave a created row behind a retry that
    // then trips the unique-title constraint).
    await createTask(supabase, {
      title,
      description: taskDesc.trim(),
      category: taskCategory,
      difficulty: taskDifficulty,
      points,
      lat,
      lng,
      is_return: taskIsReturn,
      first_team: taskFirstTeam,
      votable: taskVotable,
    })
    taskTitle = ''
    taskDesc = ''
    taskLat = ''
    taskLng = ''
    taskIsReturn = false
    taskFirstTeam = false
    taskVotable = false
    taskDifficulty = 'easy'
    taskPoints = DIFFICULTY_POINTS.easy
    taskCustomPoints = false
    onChanged()
    done(`Task “${title}” added.`)
  })

  const doDeleteTask = (taskId: string) =>
    wrap(async () => {
      const task = taskById.get(taskId)
      if (!confirm(`Delete task “${task?.title}”? Tasks with submissions can't be deleted.`)) return
      await deleteTask(supabase, taskId)
      onChanged()
      done('Task deleted.')
    })

  const doReplaceTasks = wrapOp(async () => {
    let parsed: unknown
    try {
      parsed = JSON.parse(tasksJson)
    } catch {
      fail('That isn’t valid JSON.')
      return
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      fail(
        'Paste a JSON array of tasks, e.g. [{"title": "…", "category": "fetch", "difficulty": "easy", "points": 10}]'
      )
      return
    }
    if (
      !confirm(
        `Replace the task list with ${parsed.length} tasks? Existing tasks not in the list are removed unless they already have submissions.`
      )
    ) {
      return
    }
    const { inserted, updated, removed } = await replaceTasks(supabase, parsed as never)
    tasksJson = ''
    onChanged()
    done(`Tasks replaced — ${inserted} added, ${updated} updated, ${removed} removed.`)
  })

  // --- Categories ---
  let newCategoryName = $state('')
  let categoryEdits = $state<Record<string, { name: string; display_order: number }>>({})

  $effect.pre(() => {
    const current = untrack(() => categoryEdits)
    const next: Record<string, { name: string; display_order: number }> = {}
    for (const c of categories) {
      next[c.id] = current[c.id] ?? { name: c.name, display_order: c.display_order }
    }
    categoryEdits = next
  })

  const categoryUseCount = $derived.by(() => {
    const counts = new Map<string, number>()
    for (const t of tasks) counts.set(t.category, (counts.get(t.category) ?? 0) + 1)
    return counts
  })

  const doCreateCategory = wrapOp(async () => {
    const name = newCategoryName.trim()
    if (!name) return
    await createCategory(supabase, { name })
    newCategoryName = ''
    await reloadSetup()
    onChanged()
    done(`Category “${name}” added.`)
  })

  const doSaveCategory = (categoryId: string) =>
    wrap(async () => {
      const edit = categoryEdits[categoryId]
      if (!edit) return
      await updateCategory(supabase, categoryId, {
        name: edit.name.trim(),
        displayOrder: edit.display_order,
      })
      await reloadSetup()
      onChanged()
      done('Category updated.')
    })

  const doDeleteCategory = (categoryId: string) =>
    wrap(async () => {
      const cat = categories.find((c) => c.id === categoryId)
      if (!confirm(`Delete category “${cat?.name}”? Categories used by tasks can't be deleted.`))
        return
      await deleteCategory(supabase, categoryId)
      await reloadSetup()
      onChanged()
      done('Category deleted.')
    })
</script>

<SectionShell title="Tasks & categories" {backLabel} {onback}>
  {#snippet icon()}
    <TasksIcon />
  {/snippet}
  <div class="card">
    <h3 class="sub">Categories</h3>
    {#each categories as c (c.id)}
      <div class="setup-row">
        <input
          type="text"
          maxlength="40"
          bind:value={categoryEdits[c.id].name}
          aria-label="Category name"
        />
        <input
          class="order-input"
          type="number"
          min="0"
          bind:value={categoryEdits[c.id].display_order}
          aria-label="Display order"
        />
        <span class="muted tiny">{categoryUseCount.get(c.name) ?? 0} tasks</span>
        <button
          class="btn btn-sm btn-secondary"
          type="button"
          disabled={ctx.busy}
          onclick={doSaveCategory(c.id)}
        >
          Save
        </button>
        <button
          class="btn btn-sm btn-danger"
          type="button"
          disabled={ctx.busy}
          aria-label={`Delete category ${c.name}`}
          onclick={doDeleteCategory(c.id)}
        >
          <CloseIcon />
        </button>
      </div>
    {/each}
    <div class="setup-row">
      <input
        type="text"
        placeholder="New category name"
        maxlength="40"
        bind:value={newCategoryName}
      />
      <button
        class="btn btn-sm btn-secondary"
        type="button"
        disabled={ctx.busy || !newCategoryName.trim()}
        onclick={doCreateCategory}
      >
        Add category
      </button>
    </div>

    <h3 class="sub">Add a task</h3>
    <div class="setup-row">
      <input type="text" placeholder="Task title" maxlength="80" bind:value={taskTitle} />
    </div>
    <div class="setup-row">
      <input
        type="text"
        placeholder="Description (optional)"
        maxlength="500"
        bind:value={taskDesc}
      />
    </div>
    <div class="setup-row">
      <label class="select-field">
        <span>New task category</span>
        <select bind:value={taskCategory}>
          <option value="">Category…</option>
          {#each categories as c (c.id)}
            <option value={c.name}>{c.name}</option>
          {/each}
        </select>
      </label>
      <label class="select-field">
        <span>New task difficulty</span>
        <select
          value={taskDifficulty}
          onchange={(e) =>
            setNewTaskDifficulty(
              (e.target as HTMLSelectElement).value as 'easy' | 'medium' | 'hard'
            )}
        >
          <option value="easy">easy ({DIFFICULTY_POINTS.easy})</option>
          <option value="medium">medium ({DIFFICULTY_POINTS.medium})</option>
          <option value="hard">hard ({DIFFICULTY_POINTS.hard})</option>
        </select>
      </label>
      <input
        class="order-input"
        type="number"
        min="0"
        max="1000"
        bind:value={taskPoints}
        disabled={!taskCustomPoints}
        aria-label="Points"
      />
      <label class="custom-points">
        <input
          type="checkbox"
          checked={taskCustomPoints}
          onchange={(e) => setNewTaskCustomPoints((e.target as HTMLInputElement).checked)}
        />
        <span class="muted tiny">custom</span>
      </label>
    </div>
    <div class="setup-row">
      <input type="text" inputmode="decimal" placeholder="Lat (optional)" bind:value={taskLat} />
      <input type="text" inputmode="decimal" placeholder="Lng (optional)" bind:value={taskLng} />
      <button
        class="btn btn-sm btn-secondary"
        type="button"
        disabled={ctx.busy || !taskTitle.trim() || !taskCategory}
        onclick={doCreateTask}
      >
        Add task
      </button>
    </div>
    <div class="setup-row">
      <label class="custom-points">
        <input
          type="checkbox"
          checked={taskIsReturn}
          onchange={(e) => setNewTaskIsReturn((e.target as HTMLInputElement).checked)}
        />
        <span class="muted tiny">Return-to-start task (150 m GPS + team selfie)</span>
      </label>
      <label class="custom-points">
        <input
          type="checkbox"
          checked={taskFirstTeam}
          onchange={(e) => setNewTaskFirstTeam((e.target as HTMLInputElement).checked)}
        />
        <span class="muted tiny">First team bonus (+20% of points)</span>
      </label>
      <label class="custom-points">
        <input type="checkbox" bind:checked={taskVotable} />
        <span class="muted tiny">Votable</span>
      </label>
    </div>

    <h3 class="sub">Edit tasks</h3>
    {#each tasks as t (t.id)}
      {@const edit = taskEdit(t.id)}
      {#if edit}
        <div class="task-edit">
          <button
            class="task-edit-toggle"
            type="button"
            onclick={() => (openTaskEditorId = openTaskEditorId === t.id ? null : t.id)}
            aria-expanded={openTaskEditorId === t.id}
          >
            <span>{t.title}</span>
            <span class="muted tiny">
              {t.difficulty} · {t.points} pts{t.votable ? ' · Votable' : ''}
              {edit.dirty ? '·' : ''}
            </span>
          </button>
          {#if openTaskEditorId === t.id}
            <input
              type="text"
              value={edit.title}
              oninput={(e) => setTaskEdit(t.id, { title: (e.target as HTMLInputElement).value })}
            />
            <div class="two-col">
              <label class="select-field">
                <span>Category for {t.title}</span>
                <select
                  value={edit.category}
                  onchange={(e) =>
                    setTaskEdit(t.id, { category: (e.target as HTMLSelectElement).value })}
                >
                  {#each categories as category (category.id)}
                    <option value={category.name}>{category.name}</option>
                  {/each}
                </select>
              </label>
              <label class="select-field">
                <span>Difficulty for {t.title}</span>
                <select
                  value={edit.difficulty}
                  onchange={(e) =>
                    setTaskDifficulty(
                      t.id,
                      (e.target as HTMLSelectElement).value as 'easy' | 'medium' | 'hard'
                    )}
                >
                  <option value="easy">easy ({DIFFICULTY_POINTS.easy})</option>
                  <option value="medium">medium ({DIFFICULTY_POINTS.medium})</option>
                  <option value="hard">hard ({DIFFICULTY_POINTS.hard})</option>
                </select>
              </label>
            </div>
            <div class="two-col">
              <input
                type="number"
                min="0"
                max="1000"
                value={edit.points}
                disabled={!edit.customPoints}
                oninput={(e) =>
                  setTaskEdit(t.id, { points: Number((e.target as HTMLInputElement).value) })}
              />
              <label class="custom-points">
                <input
                  type="checkbox"
                  checked={edit.customPoints}
                  onchange={(e) =>
                    setTaskCustomPoints(t.id, (e.target as HTMLInputElement).checked)}
                />
                <span class="muted tiny">custom points</span>
              </label>
            </div>
            <label class="custom-points">
              <input
                type="checkbox"
                checked={edit.votable}
                onchange={(e) =>
                  setTaskEdit(t.id, { votable: (e.target as HTMLInputElement).checked })}
              />
              <span class="muted tiny">Votable</span>
            </label>
            <button
              class="btn btn-sm btn-primary"
              type="button"
              disabled={ctx.busy || !edit.dirty}
              onclick={doSaveTask(t.id)}
            >
              Save task
            </button>
            <div class="setup-row">
              <label class="custom-points">
                <input
                  type="checkbox"
                  checked={t.is_return}
                  onchange={(e) => {
                    const on = (e.target as HTMLInputElement).checked
                    doToggleTaskFlag(t.id, { isReturn: on, ...(on ? { firstTeam: false } : {}) })
                  }}
                />
                <span class="muted tiny">Return-to-start (150 m GPS)</span>
              </label>
              {#if !t.is_return}
                <label class="custom-points">
                  <input
                    type="checkbox"
                    checked={t.first_team}
                    onchange={(e) =>
                      doToggleTaskFlag(t.id, { firstTeam: (e.target as HTMLInputElement).checked })}
                  />
                  <span class="muted tiny">First team +20%</span>
                </label>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    {/each}
    {#if tasks.length === 0}
      <p class="muted tiny">No tasks yet.</p>
    {/if}

    <h3 class="sub">Replace tasks from JSON</h3>
    <p class="muted tiny">
      Match the task array in <code>config/game.json</code>.
    </p>
    <div class="setup-row">
      <textarea
        rows="5"
        spellcheck="false"
        placeholder={'[{"title": "Big tree", "category": "sightings", "difficulty": "easy", "points": 10, "lat": 32.78, "lng": -96.8}]'}
        bind:value={tasksJson}></textarea>
    </div>
    <button
      class="btn btn-sm btn-primary"
      type="button"
      disabled={ctx.busy || !tasksJson.trim()}
      onclick={doReplaceTasks}
    >
      Replace tasks
    </button>
  </div>
</SectionShell>
