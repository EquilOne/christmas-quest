<script lang="ts">
  import { untrack } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../../lib/supabase'
  import { DIFFICULTY_POINTS, type CategoryRow, type TaskRow } from '../../lib/config'
  import {
    HostOpError,
    createTask,
    updateTask,
    deleteTask,
    replaceTasks,
    createCategory,
    updateCategory,
    deleteCategory,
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
    description: string
    lat: string
    lng: string
    category: string
    difficulty: 'easy' | 'medium' | 'hard'
    points: number
    customPoints: boolean
    votable: boolean
    isReturn: boolean
    firstTeam: boolean
  }

  let taskEdits = $state<Record<string, Partial<TaskEdit>>>({})
  let saveFeedback = $state<{ taskId: string; error: boolean; text: string } | null>(null)

  function taskEdit(taskId: string): (TaskEdit & { dirty: boolean }) | null {
    const t = taskById.get(taskId)
    if (!t) return null
    const draft = taskEdits[taskId]
    const difficulty = t.difficulty as TaskEdit['difficulty']
    return {
      title: t.title,
      description: t.description,
      lat: t.lat?.toString() ?? '',
      lng: t.lng?.toString() ?? '',
      category: t.category,
      difficulty,
      points: t.points,
      customPoints: t.points !== DIFFICULTY_POINTS[difficulty],
      votable: t.votable,
      isReturn: t.is_return,
      firstTeam: t.first_team,
      ...draft,
      dirty: !!draft && Object.keys(draft).length > 0,
    }
  }

  function setTaskEdit(taskId: string, patch: Partial<TaskEdit>): void {
    if (saveFeedback?.taskId === taskId) saveFeedback = null
    taskEdits[taskId] = { ...taskEdits[taskId], ...patch }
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

  function parseCoordinates(
    latitude: string,
    longitude: string
  ): { lat: number | null; lng: number | null } | { error: string } {
    const lat = latitude.trim() === '' ? null : Number(latitude)
    const lng = longitude.trim() === '' ? null : Number(longitude)
    if ((lat !== null && !Number.isFinite(lat)) || (lng !== null && !Number.isFinite(lng))) {
      return { error: 'Lat/lng must be numbers (or blank).' }
    }
    if (lat !== null && Math.abs(lat) > 90) {
      return { error: 'Latitude must be between -90 and 90.' }
    }
    if (lng !== null && Math.abs(lng) > 180) {
      return { error: 'Longitude must be between -180 and 180.' }
    }
    return { lat, lng }
  }

  const doSaveTask = (taskId: string) =>
    wrap(async () => {
      const edit = taskEdit(taskId)
      if (!edit) return
      saveFeedback = null
      const title = edit.title.trim()
      if (!title) {
        saveFeedback = { taskId, error: true, text: 'Task title cannot be empty.' }
        return
      }
      const coordinates = parseCoordinates(edit.lat, edit.lng)
      if ('error' in coordinates) {
        saveFeedback = { taskId, error: true, text: coordinates.error }
        return
      }
      const points = Number(edit.points)
      if (!Number.isInteger(points) || points < 0 || points > 1000) {
        saveFeedback = {
          taskId,
          error: true,
          text: 'Points must be a whole number between 0 and 1000.',
        }
        return
      }
      try {
        await updateTask(supabase, taskId, {
          title,
          description: edit.description.trim(),
          ...coordinates,
          category: edit.category,
          difficulty: edit.difficulty,
          points,
          votable: edit.votable,
          is_return: edit.isReturn,
          first_team: edit.firstTeam,
        })
      } catch (error) {
        delete taskEdits[taskId]?.isReturn
        delete taskEdits[taskId]?.firstTeam
        if (error instanceof HostOpError && error.status === 401) throw error
        saveFeedback = {
          taskId,
          error: true,
          text: error instanceof Error ? error.message : 'Could not save the task.',
        }
        await onChanged()
        return
      }
      await onChanged()
      delete taskEdits[taskId]
      saveFeedback = { taskId, error: false, text: 'Task saved.' }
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
    const coordinates = parseCoordinates(taskLat, taskLng)
    if ('error' in coordinates) {
      fail(coordinates.error)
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
      ...coordinates,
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
              {t.difficulty} · {t.points} pts{t.votable ? ' · Votable' : ''}{t.first_team
                ? ' · First team +20%'
                : ''}{t.is_return ? ' · Return to start' : ''}
              {edit.dirty ? '·' : ''}
            </span>
          </button>
          {#if openTaskEditorId === t.id}
            <input
              type="text"
              value={edit.title}
              disabled={ctx.busy}
              oninput={(e) => setTaskEdit(t.id, { title: (e.target as HTMLInputElement).value })}
            />
            <label class="select-field">
              <span>Description (optional)</span>
              <textarea
                rows="3"
                maxlength="500"
                value={edit.description}
                disabled={ctx.busy}
                oninput={(e) => setTaskEdit(t.id, { description: e.currentTarget.value })}
              ></textarea>
            </label>
            <div class="two-col">
              <label class="select-field">
                <span>Latitude (optional)</span>
                <input
                  type="text"
                  inputmode="decimal"
                  value={edit.lat}
                  disabled={ctx.busy}
                  oninput={(e) => setTaskEdit(t.id, { lat: e.currentTarget.value })}
                />
              </label>
              <label class="select-field">
                <span>Longitude (optional)</span>
                <input
                  type="text"
                  inputmode="decimal"
                  value={edit.lng}
                  disabled={ctx.busy}
                  oninput={(e) => setTaskEdit(t.id, { lng: e.currentTarget.value })}
                />
              </label>
            </div>
            <div class="two-col">
              <label class="select-field">
                <span>Category for {t.title}</span>
                <select
                  value={edit.category}
                  disabled={ctx.busy}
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
                  disabled={ctx.busy}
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
                disabled={ctx.busy || !edit.customPoints}
                oninput={(e) =>
                  setTaskEdit(t.id, { points: Number((e.target as HTMLInputElement).value) })}
              />
              <label class="custom-points">
                <input
                  type="checkbox"
                  checked={edit.customPoints}
                  disabled={ctx.busy}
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
                disabled={ctx.busy}
                onchange={(e) =>
                  setTaskEdit(t.id, { votable: (e.target as HTMLInputElement).checked })}
              />
              <span class="muted tiny">Votable</span>
            </label>
            <div class="setup-row">
              <label class="custom-points">
                <input
                  type="checkbox"
                  checked={edit.isReturn}
                  disabled={ctx.busy}
                  onchange={(e) => {
                    const on = (e.target as HTMLInputElement).checked
                    setTaskEdit(t.id, { isReturn: on, ...(on ? { firstTeam: false } : {}) })
                  }}
                />
                <span class="muted tiny">Return-to-start (150 m GPS)</span>
              </label>
              <label class="custom-points">
                <input
                  type="checkbox"
                  checked={edit.firstTeam}
                  disabled={ctx.busy}
                  onchange={(e) => {
                    const on = (e.target as HTMLInputElement).checked
                    setTaskEdit(t.id, { firstTeam: on, ...(on ? { isReturn: false } : {}) })
                  }}
                />
                <span class="muted tiny">First team +20%</span>
              </label>
            </div>
            <button
              class="btn btn-sm btn-primary"
              type="button"
              disabled={ctx.busy || !edit.dirty}
              onclick={doSaveTask(t.id)}
            >
              Save task
            </button>
            {#if saveFeedback?.taskId === t.id}
              {#if saveFeedback.error}
                <p class="error-box" role="alert">{saveFeedback.text}</p>
              {:else}
                <p class="notice" role="status">{saveFeedback.text}</p>
              {/if}
            {/if}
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
