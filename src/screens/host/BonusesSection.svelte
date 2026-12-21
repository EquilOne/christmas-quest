<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../../lib/supabase'
  import { teamDisplayName, type CategoryRow, type TeamRow, type TaskRow } from '../../lib/config'
  import type { BonusRow, SubmissionRow } from '../../lib/scoring'
  import { awardBonus, closeVotes, HostOpError, insertBonus, updateBonus } from '../../lib/host'
  import StarDarkIcon from '../../lib/icons/StarDarkIcon.svelte'
  import StarLightIcon from '../../lib/icons/StarLightIcon.svelte'
  import WarningDarkIcon from '../../lib/icons/WarningDarkIcon.svelte'
  import WarningLightIcon from '../../lib/icons/WarningLightIcon.svelte'
  import type { HostCtx, HostOps } from './context'
  import SectionShell from './SectionShell.svelte'

  let {
    supabase,
    teams,
    submissions,
    tasks,
    categories,
    categoryStatus,
    reloadCategories,
    bonuses,
    finalised,
    votesOpenAt,
    onChanged,
    ctx,
    wrap,
    fail,
    done,
    backLabel,
    onback,
  }: {
    supabase: Supabase
    teams: TeamRow[]
    submissions: SubmissionRow[]
    tasks: TaskRow[]
    categories: CategoryRow[]
    categoryStatus: 'loading' | 'ready' | 'error'
    reloadCategories: () => Promise<void>
    bonuses: BonusRow[]
    finalised: boolean
    votesOpenAt: number | null
    onChanged: () => void | Promise<void>
    ctx: HostCtx
    wrap: HostOps['wrap']
    fail: HostOps['fail']
    done: HostOps['done']
    backLabel: string
    onback: () => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const StarIcon = $derived(darkScheme.current ? StarDarkIcon : StarLightIcon)
  const WarningIcon = $derived(darkScheme.current ? WarningDarkIcon : WarningLightIcon)

  function wrapOp(fn: () => Promise<void>): () => void {
    // Read the wrap prop at call time, not at component init.
    return () => {
      void wrap(fn)()
    }
  }

  const taskById = $derived(new Map(tasks.map((t) => [t.id, t])))

  function isJudged(b: BonusRow): boolean {
    const judged = (b.config as { judged?: unknown } | null)?.judged
    return judged === true || judged === 'true'
  }

  function voteTaskId(b: BonusRow): string | undefined {
    return (b.config as { task_id?: string } | null)?.task_id
  }

  function sweepCategory(b: BonusRow): unknown {
    return (b.config as { category?: unknown } | null)?.category
  }

  // m9: a renamed/deleted task category leaves sweep bonuses pointing at a
  // category no task uses — surface it instead of silently zeroing sweeps.
  function sweepMissingCategory(b: BonusRow): string | null {
    if (b.rule_type !== 'sweep_category') return null
    const category = sweepCategory(b)
    if (typeof category !== 'string') return null
    return tasks.some((t) => t.category === category) ? null : category
  }

  const sweepConfigWarnings = $derived(
    bonuses
      .map((b) => ({ bonus: b, missing: sweepMissingCategory(b) }))
      .filter((w) => w.missing !== null)
  )

  let bonusFeedback = $state<
    | { id: string; kind: 'error' | 'saved'; message: string }
    | { id: string; kind: 'refresh'; active: boolean }
    | null
  >(null)

  function bonusTarget(bonus: BonusRow): string {
    if (bonus.rule_type === 'vote') return `Task: ${voteBonusTaskTitle(bonus)}`
    if (bonus.rule_type === 'sweep_category') {
      const category = sweepCategory(bonus)
      return `Category: ${typeof category === 'string' ? category : 'unknown category'}`
    }
    return `Manual: ${bonus.points} pts`
  }

  async function refreshBonus(bonus: BonusRow, active: boolean): Promise<void> {
    let refreshed = false
    try {
      await onChanged()
      refreshed = bonuses.some((row) => row.id === bonus.id && row.active === active)
    } catch {}
    bonusFeedback = refreshed
      ? {
          id: bonus.id,
          kind: 'saved',
          message: `Bonus “${bonus.name}” ${active ? 'reactivated' : 'deactivated'}.`,
        }
      : { id: bonus.id, kind: 'refresh', active }
  }

  function toggleBonus(bonus: BonusRow): void {
    const active = !bonus.active
    const action = active ? 'Reactivate' : 'Deactivate'
    const effect =
      bonus.rule_type === 'sweep_category'
        ? active
          ? 'Any completed sweep can count immediately.'
          : 'This removes its live sweep points from the scoreboard.'
        : active
          ? 'This bonus can be used again, and its eligible awards count again.'
          : 'This bonus cannot be used for new awards or ballots. Existing awards are kept but no longer count.'
    const fallback =
      !active &&
      bonus.rule_type === 'vote' &&
      !bonus.automatic_vote &&
      !isJudged(bonus) &&
      votingEnabled(bonus)
        ? ' If no other custom player vote bonus is active, this task will use the automatic 10-point vote bonus instead.'
        : ''
    if (!confirm(`${action} “${bonus.name}” (${bonusTarget(bonus)})? ${effect}${fallback}`)) return

    void wrap(async () => {
      bonusFeedback = null
      try {
        await updateBonus(supabase, bonus.id, { active })
      } catch (error) {
        bonusFeedback = {
          id: bonus.id,
          kind: 'error',
          message: error instanceof Error ? error.message : 'Something went wrong.',
        }
        if (error instanceof HostOpError && error.status === 401) throw error
        return
      }
      await refreshBonus(bonus, active)
    })()
  }

  // -------------------------------------------------------------------------
  // Bonuses: add rows, open/close voting, award manual/judged/vote winners.
  // -------------------------------------------------------------------------
  let newBonusName = $state('')
  let newBonusPoints = $state(25)
  let newBonusRule = $state<'manual' | 'vote' | 'sweep_category'>('manual')
  let newBonusDesc = $state('')
  let newBonusConfig = $state('')
  let newVoteTaskId = $state('')
  let newVoteJudged = $state(false)
  let newVoteTiebreak = $state<'earliest' | 'latest'>('earliest')
  let voteTaskError = $state('')
  let newSweepCategory = $state('')
  let sweepCategoryError = $state('')
  const voteBonuses = $derived(bonuses.filter((b) => b.rule_type === 'vote'))
  const activeSweeps = $derived(bonuses.filter((b) => b.active && b.rule_type === 'sweep_category'))
  const voteTasks = $derived([...tasks].sort((a, b) => Number(b.votable) - Number(a.votable)))
  const taskCategories = $derived(new Set(tasks.map((t) => t.category)))
  const existingSweep = $derived(activeSweeps.find((b) => sweepCategory(b) === newSweepCategory))
  const sweepName = $derived(newBonusName.trim())
  const replacesSweep = $derived(
    existingSweep && sweepName && sweepName !== existingSweep.name
      ? sweepTakesPrecedence(existingSweep.id, sweepName)
      : null
  )
  const playerVoteBonuses = $derived(
    voteBonuses
      .filter((b) => b.active && !isJudged(b) && votingEnabled(b))
      .sort(
        (a, b) =>
          Number(a.automatic_vote) - Number(b.automatic_vote) || b.creation_order - a.creation_order
      )
  )
  const existingVote = $derived(playerVoteBonuses.find((b) => voteTaskId(b) === newVoteTaskId))

  async function sweepTakesPrecedence(id: string, name: string): Promise<boolean | null> {
    const { data, error } = await supabase
      .from('bonuses')
      .select('id')
      .eq('id', id)
      .gt('name', name)
    return error ? null : !!data?.length
  }

  $effect(() => {
    if (
      categoryStatus === 'ready' &&
      newSweepCategory &&
      !categories.some((c) => c.name === newSweepCategory)
    ) {
      newSweepCategory = ''
      sweepCategoryError = 'That category was removed. Pick another category.'
    }
  })

  function resetBonusConfig() {
    newBonusConfig = ''
    newVoteTaskId = ''
    newVoteJudged = false
    newVoteTiebreak = 'earliest'
    voteTaskError = ''
    newSweepCategory = ''
    sweepCategoryError = ''
  }

  const doInsertBonus = wrapOp(async () => {
    if (!newBonusName.trim()) {
      fail('Give the bonus a name.')
      return
    }
    let config: Record<string, unknown> | undefined
    if (newBonusRule === 'vote') {
      const task = taskById.get(newVoteTaskId)
      if (!task) {
        voteTaskError = 'Pick the task this vote decides.'
        return
      }
      if (!task.votable && !newVoteJudged) {
        voteTaskError =
          'Pick a votable task, or turn on host judging. A non-votable task never reaches the ballot.'
        return
      }
      config = { task_id: newVoteTaskId, judged: newVoteJudged, tiebreak: newVoteTiebreak }
    } else if (newBonusRule === 'sweep_category') {
      if (categoryStatus !== 'ready' || categories.length === 0) return
      if (!categories.some((c) => c.name === newSweepCategory)) {
        sweepCategoryError ||= 'Pick the category this sweep covers.'
        return
      }
      config = { category: newSweepCategory }
    } else if (newBonusConfig.trim()) {
      try {
        const parsed: unknown = JSON.parse(newBonusConfig)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new Error('not an object')
        }
        config = parsed as Record<string, unknown>
      } catch {
        fail('Config must be a JSON object.')
        return
      }
    }
    const ruleType = newBonusRule
    try {
      await insertBonus(supabase, {
        name: newBonusName.trim(),
        description: newBonusDesc.trim(),
        points: ruleType === 'sweep_category' ? 0 : Number(newBonusPoints) || 0,
        ruleType,
        config,
      })
    } catch (error) {
      if (ruleType === 'sweep_category' && error instanceof HostOpError && error.status === 409) {
        await reloadCategories()
      }
      throw error
    }
    const name = newBonusName.trim()
    newBonusName = ''
    newBonusDesc = ''
    resetBonusConfig()
    await onChanged()
    done(`Bonus “${name}” added.`)
  })

  const awardableBonuses = $derived(
    bonuses.filter(
      (b) => b.active && (b.rule_type === 'manual' || (b.rule_type === 'vote' && isJudged(b)))
    )
  )

  const votesOpen = $derived(votesOpenAt !== null)
  const ballotTasks = $derived(
    votesOpen
      ? voteBonuses
          .filter((b) => b.ballot_selected)
          .map((b) => ({ id: b.id, title: voteBonusTaskTitle(b), needsFallback: false }))
      : voteTasks
          .filter((t) => t.votable)
          .map((t) => ({
            id: t.id,
            title: t.title,
            needsFallback: !finalised && !playerVoteBonuses.some((b) => voteTaskId(b) === t.id),
          }))
  )

  const doCloseVotes = wrapOp(async () => {
    if (!confirm('Close voting now and finalise the results? No more ballots will be accepted.'))
      return
    const result = await closeVotes(supabase)
    await onChanged()
    const winners = result.results.filter((r) => r.awarded).length
    done(
      `Results finalised: ${result.ballots} ballot${result.ballots === 1 ? '' : 's'}, ${winners} of ${result.closed} task${result.closed === 1 ? '' : 's'} awarded.`
    )
  })

  // Manual + judged awarding: pick bonus, team, optional submission.
  let awardBonusId = $state('')
  let awardTeamId = $state('')
  let awardSubmissionId = $state('')
  const selectedBonus = $derived(awardableBonuses.find((b) => b.id === awardBonusId))
  const awardCandidates = $derived(
    submissions.filter(
      (s) =>
        s.status === 'approved' &&
        s.team_id === awardTeamId &&
        (!selectedBonus ||
          selectedBonus.rule_type === 'manual' ||
          s.task_id === voteTaskId(selectedBonus))
    )
  )
  const awardReady = $derived(
    !!selectedBonus &&
      !!awardTeamId &&
      (awardSubmissionId
        ? awardCandidates.some((s) => s.id === awardSubmissionId)
        : selectedBonus.rule_type === 'manual')
  )

  const doAward = wrapOp(async () => {
    const bonus = selectedBonus
    if (!bonus || !awardReady) {
      fail('Pick an active bonus, a team, and a submission if required.')
      return
    }
    if (
      !confirm(
        `Award “${bonus.name}” (${bonus.points} pts) to ${ctx.teamLabel(awardTeamId)}${
          awardSubmissionId ? ' for their submission' : ''
        }?`
      )
    ) {
      return
    }
    await awardBonus(supabase, {
      bonusId: awardBonusId,
      teamId: awardTeamId,
      submissionId: awardSubmissionId || null,
    })
    onChanged()
    done(`Awarded “${bonus.name}” to ${ctx.teamLabel(awardTeamId)}.`)
  })

  function votingEnabled(b: BonusRow): boolean {
    const taskId = voteTaskId(b)
    return taskId != null && taskById.get(taskId)?.votable === true
  }

  function voteBonusTaskTitle(b: BonusRow): string {
    return taskById.get(voteTaskId(b) ?? '')?.title ?? 'unknown task'
  }
</script>

<SectionShell title="Bonuses & awards" {backLabel} {onback}>
  {#snippet icon()}
    <StarIcon />
  {/snippet}
  {#if sweepConfigWarnings.length > 0}
    <div class="card">
      <!-- m9: category renames can orphan sweep configs -->
      {#each sweepConfigWarnings as w (w.bonus.id)}
        <p class="error-box">
          <WarningIcon /> Sweep “{w.bonus.name}” references category “{w.missing}”, which no task
          uses (renamed or removed?) — it will never complete.
        </p>
      {/each}
    </div>
  {/if}

  <div class="card form-stack">
    <h3 class="sub">Manage bonuses</h3>
    {#if bonuses.length === 0}
      <p class="muted">No bonuses yet.</p>
    {:else}
      <ul class="bonus-list" role="list">
        {#each bonuses as bonus (bonus.id)}
          {@const target = bonusTarget(bonus)}
          {@const feedback = bonusFeedback?.id === bonus.id ? bonusFeedback : null}
          <li>
            <div class="setup-row">
              <span>
                <strong>{bonus.name}</strong><br />
                <small class="muted">{target}</small><br />
                <small class:menu-chip={!bonus.active || feedback?.kind === 'refresh'}>
                  {feedback?.kind === 'refresh'
                    ? 'Refresh needed'
                    : bonus.active
                      ? 'Active'
                      : 'Deactivated'}
                </small>
              </span>
              <button
                class="btn btn-sm btn-secondary"
                type="button"
                disabled={ctx.busy || bonusFeedback?.kind === 'refresh'}
                aria-label={`${bonus.active ? 'Deactivate' : 'Reactivate'} ${bonus.name} (${target})`}
                onclick={() => toggleBonus(bonus)}
              >
                {bonus.active ? 'Deactivate' : 'Reactivate'}
              </button>
            </div>
            {#if feedback?.kind === 'refresh'}
              <p class="error-box" role="alert">
                Bonus change saved, but the list couldn't refresh.
              </p>
              <button
                class="btn btn-sm btn-secondary"
                type="button"
                disabled={ctx.busy}
                onclick={wrapOp(() => refreshBonus(bonus, feedback.active))}
              >
                Retry refresh
              </button>
            {:else if feedback?.kind === 'error'}
              <p class="error-box" role="alert">{feedback.message}</p>
            {:else if feedback?.kind === 'saved'}
              <p class="notice" role="status">{feedback.message}</p>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  <div class="card form-stack">
    <h3 class="sub">Add bonus</h3>
    <input type="text" placeholder="Name (e.g. Best Spirit)" bind:value={newBonusName} />
    <div class="two-col">
      {#if newBonusRule === 'sweep_category'}
        <p class="muted tiny">Sweep points are calculated automatically.</p>
      {:else}
        <input type="number" min="0" bind:value={newBonusPoints} />
      {/if}
      <label class="select-field">
        <span>Bonus rule</span>
        <select bind:value={newBonusRule} onchange={resetBonusConfig}>
          <option value="manual">manual</option>
          <option value="vote">vote</option>
          <option value="sweep_category">sweep_category</option>
        </select>
      </label>
    </div>
    <input type="text" placeholder="Description (optional)" bind:value={newBonusDesc} />
    {#if newBonusRule === 'vote'}
      <label class="select-field">
        <span>Vote task</span>
        <select
          bind:value={newVoteTaskId}
          onchange={() => (voteTaskError = '')}
          aria-invalid={!!voteTaskError}
          aria-describedby={voteTaskError ? 'vote-task-error' : undefined}
        >
          <option value="">Pick a task…</option>
          {#each voteTasks as task (task.id)}
            <option value={task.id}>{task.title}{task.votable ? '' : ' (not votable)'}</option>
          {/each}
        </select>
      </label>
      {#if voteTaskError}
        <p class="error-box" id="vote-task-error" role="alert">{voteTaskError}</p>
      {/if}
      <label class="custom-points">
        <input type="checkbox" bind:checked={newVoteJudged} onchange={() => (voteTaskError = '')} />
        <span>Judged by the host</span>
      </label>
      {#if !newVoteJudged}
        <label class="select-field">
          <span>Vote tiebreak</span>
          <select bind:value={newVoteTiebreak}>
            <option value="earliest">Earliest entry</option>
            <option value="latest">Latest entry</option>
          </select>
        </label>
        {#if existingVote}
          <p class="notice">
            This replaces “{existingVote.name}” ({existingVote.points} pts) for this task{votesOpen ||
            finalised
              ? ' in the next ballot'
              : ''}. Only one player-vote award counts.
          </p>
        {/if}
      {/if}
    {:else if newBonusRule === 'sweep_category'}
      {#if categoryStatus === 'loading'}
        <p class="muted" role="status">Loading categories…</p>
      {:else if categoryStatus === 'error'}
        <p class="error-box" role="alert">Could not load categories.</p>
        <button class="btn btn-sm btn-secondary" type="button" onclick={reloadCategories}>
          Retry categories
        </button>
      {:else}
        {#if categories.length === 0}
          <p class="muted">No categories yet — add one in Setup.</p>
        {:else}
          <label class="select-field">
            <span>Sweep category</span>
            <select
              bind:value={newSweepCategory}
              onchange={() => (sweepCategoryError = '')}
              aria-invalid={!!sweepCategoryError}
              aria-describedby={sweepCategoryError ? 'sweep-category-error' : undefined}
            >
              <option value="">Pick a category…</option>
              {#each categories as category (category.name)}
                <option value={category.name}>
                  {category.name}{taskCategories.has(category.name) ? '' : ' (no tasks yet)'}
                </option>
              {/each}
            </select>
          </label>
          {#if sweepCategoryError}
            <p class="error-box" id="sweep-category-error" role="alert">{sweepCategoryError}</p>
          {/if}
          {#if existingSweep}
            <p class="notice">
              {#if sweepName === existingSweep.name}
                “{existingSweep.name}” already covers this category. For identical names, the lower
                bonus ID wins.
              {:else}
                {#await replacesSweep}
                  “{existingSweep.name}” currently covers this category.
                {:then replaces}
                  {#if replaces === true}
                    “{sweepName}” sorts before “{existingSweep.name}” and will take over this
                    category.
                  {:else if replaces === false}
                    “{existingSweep.name}” already covers this category and will keep the award.
                  {:else}
                    “{existingSweep.name}” currently covers this category.
                  {/if}
                {/await}
              {/if}
            </p>
          {/if}
        {/if}
        <button class="btn btn-sm btn-secondary" type="button" onclick={reloadCategories}>
          Refresh categories
        </button>
      {/if}
    {:else}
      <input type="text" placeholder="Config JSON (optional)" bind:value={newBonusConfig} />
    {/if}
    <button
      class="btn btn-sm btn-secondary"
      type="button"
      disabled={ctx.busy ||
        !newBonusName.trim() ||
        (newBonusRule === 'sweep_category' &&
          (categoryStatus !== 'ready' || categories.length === 0))}
      onclick={doInsertBonus}
    >
      Add bonus
    </button>
  </div>

  <div class="card form-stack">
    <h3 class="sub">Player voting</h3>
    {#if votesOpen}
      <p class="muted tiny">Ballots are open. Results finalise when all seated players vote.</p>
      <button
        class="btn btn-sm btn-primary"
        type="button"
        disabled={ctx.busy}
        onclick={doCloseVotes}
      >
        Close votes &amp; finalise
      </button>
    {:else if finalised}
      <p class="muted tiny">Voting is closed. Results are finalised.</p>
    {:else}
      <p class="muted tiny">
        Voting opens automatically at the hard limit or when you end the clock early if a task has
        at least two eligible entries. Otherwise, single entries are awarded and results finalise
        without a vote.
      </p>
    {/if}
    {#if !votesOpen && ballotTasks.length === 0}
      <p class="muted">No votable tasks yet — turn Votable on for a task first.</p>
    {:else if ballotTasks.length > 0}
      <p class="muted tiny">
        One ballot, one set per votable task. Players pick their favorite entry per task and submit
        once — final. A task with a single entry is auto-awarded on close.
      </p>
      <ul class="ballot-tasks">
        {#each ballotTasks as task (task.id)}
          <li>{task.title}</li>
        {/each}
      </ul>
      {#if ballotTasks.some((t) => t.needsFallback)}
        <p class="muted tiny">
          Tasks without an active vote bonus use the automatic 10-point vote bonus.
        </p>
      {/if}
    {/if}
  </div>

  <div class="card form-stack">
    <h3 class="sub">Award a bonus</h3>
    <label class="select-field">
      <span>Bonus to award</span>
      <select bind:value={awardBonusId} onchange={() => (awardSubmissionId = '')}>
        <option value="">Pick bonus…</option>
        {#each awardableBonuses as b (b.id)}
          <option value={b.id}>{b.name} ({b.points} pts)</option>
        {/each}
        {#each activeSweeps as b (b.id)}
          <option value={b.id} disabled>{b.name} (automatic)</option>
        {/each}
      </select>
    </label>
    <label class="select-field">
      <span>Team receiving award</span>
      <select bind:value={awardTeamId} onchange={() => (awardSubmissionId = '')}>
        <option value="">Pick team…</option>
        {#each teams as t (t.id)}
          <option value={t.id}>{teamDisplayName(t)}</option>
        {/each}
      </select>
    </label>
    <label class="select-field">
      <span>Award submission</span>
      <select bind:value={awardSubmissionId}>
        <option value="">
          {selectedBonus?.rule_type === 'vote' ? 'Pick submission…' : 'No specific submission'}
        </option>
        {#each awardCandidates as s (s.id)}
          <option value={s.id}>
            {s.person_name} — {ctx.teamLabel(s.team_id)} — {taskById.get(s.task_id)?.title ??
              'task'}
          </option>
        {/each}
      </select>
    </label>
    <button
      class="btn btn-sm btn-primary"
      type="button"
      disabled={ctx.busy || !awardReady}
      onclick={doAward}
    >
      Award
    </button>
  </div>
</SectionShell>

<style>
  .bonus-list {
    list-style: none;
    padding: 0;
    margin: 0;
  }
</style>
