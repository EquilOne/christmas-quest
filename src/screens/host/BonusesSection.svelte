<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../../lib/supabase'
  import { teamDisplayName, type TeamRow, type TaskRow } from '../../lib/config'
  import type { BonusRow, SubmissionRow } from '../../lib/scoring'
  import { awardBonus, closeVotes, insertBonus, openVotes } from '../../lib/host'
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
    bonuses,
    ended,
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
    bonuses: BonusRow[]
    ended: boolean
    /** game_state.votes_open_at (ms epoch) — the host's quiz-ballot switch. */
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
    return Boolean((b.config as { judged?: unknown } | null)?.judged)
  }

  function voteTaskId(b: BonusRow): string | undefined {
    return (b.config as { task_id?: string } | null)?.task_id
  }

  // m9: a renamed/deleted task category leaves sweep bonuses pointing at a
  // category no task uses — surface it instead of silently zeroing sweeps.
  function sweepMissingCategory(b: BonusRow): string | null {
    if (b.rule_type !== 'sweep_category') return null
    const category = (b.config as { category?: unknown } | null)?.category
    if (typeof category !== 'string') return null
    return tasks.some((t) => t.category === category) ? null : category
  }

  const sweepConfigWarnings = $derived(
    bonuses
      .map((b) => ({ bonus: b, missing: sweepMissingCategory(b) }))
      .filter((w) => w.missing !== null)
  )

  // -------------------------------------------------------------------------
  // Bonuses: add rows, open/close voting, award manual/judged/vote winners.
  // -------------------------------------------------------------------------
  let newBonusName = $state('')
  let newBonusPoints = $state(25)
  let newBonusRule = $state<'manual' | 'vote' | 'sweep_category'>('manual')
  let newBonusDesc = $state('')
  let newBonusConfig = $state('')

  const doInsertBonus = wrapOp(async () => {
    if (!newBonusName.trim()) {
      fail('Give the bonus a name.')
      return
    }
    let config: Record<string, unknown> | undefined
    if (newBonusConfig.trim()) {
      try {
        const parsed: unknown = JSON.parse(newBonusConfig)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new Error('not an object')
        }
        config = parsed as Record<string, unknown>
      } catch {
        fail('Config must be a JSON object, e.g. {"task_id": "…"}')
        return
      }
    }
    await insertBonus(supabase, {
      name: newBonusName.trim(),
      description: newBonusDesc.trim(),
      points: Number(newBonusPoints) || 0,
      ruleType: newBonusRule,
      config,
    })
    const name = newBonusName.trim()
    newBonusName = ''
    newBonusDesc = ''
    newBonusConfig = ''
    onChanged()
    done(`Bonus “${name}” added.`)
  })

  const voteBonuses = $derived(bonuses.filter((b) => b.rule_type === 'vote'))
  const awardableBonuses = $derived(
    bonuses.filter(
      (b) => b.active && (b.rule_type === 'manual' || (b.rule_type === 'vote' && isJudged(b)))
    )
  )

  // P-1529: one ballot across every votable task. The host opens it once and
  // closes it once; closing awards every round in a single transaction.
  const votableVoteBonuses = $derived(voteBonuses.filter((b) => !isJudged(b) && votingEnabled(b)))
  let votesOpen = $derived(votesOpenAt !== null)

  const doOpenVotes = wrapOp(async () => {
    if (
      !confirm(
        `Open voting on ${votableVoteBonuses.length} vote task(s)? Players fill one ballot, one set per task.`
      )
    )
      return
    const result = await openVotes(supabase)
    votesOpen = result.votesOpenAt !== null
    onChanged()
    done(
      result.opened > 0
        ? `Voting open on ${result.opened} task${result.opened === 1 ? '' : 's'}.`
        : 'Voting was already open.'
    )
  })

  const doCloseVotes = wrapOp(async () => {
    if (!confirm('Close voting and award every vote task? Ballots close for everyone.')) return
    const result = await closeVotes(supabase)
    votesOpen = false
    onChanged()
    const winners = result.results.filter((r) => r.awarded).length
    done(
      `Voting closed — ${result.ballots} ballot${result.ballots === 1 ? '' : 's'}, ${winners} of ${result.closed} task${result.closed === 1 ? '' : 's'} awarded.`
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
    <h3 class="sub">Add bonus</h3>
    <input type="text" placeholder="Name (e.g. Best Spirit)" bind:value={newBonusName} />
    <div class="two-col">
      <input type="number" min="0" bind:value={newBonusPoints} />
      <label class="select-field">
        <span>Bonus rule</span>
        <select bind:value={newBonusRule}>
          <option value="manual">manual</option>
          <option value="vote">vote</option>
          <option value="sweep_category">sweep_category</option>
        </select>
      </label>
    </div>
    <input type="text" placeholder="Description (optional)" bind:value={newBonusDesc} />
    <input
      type="text"
      placeholder={'Config JSON (optional, e.g. {"category":"fetch"})'}
      bind:value={newBonusConfig}
    />
    <button
      class="btn btn-sm btn-secondary"
      type="button"
      disabled={ctx.busy || !newBonusName.trim()}
      onclick={doInsertBonus}
    >
      Add bonus
    </button>
  </div>

  <div class="card form-stack">
    <h3 class="sub">Player voting</h3>
    {#if votableVoteBonuses.length === 0}
      <p class="muted">No votable tasks yet — turn Votable on for a task first.</p>
    {:else}
      <p class="muted tiny">
        One ballot, one set per votable task. Players pick their favorite entry per task and submit
        once — final. A task with a single entry is auto-awarded on close.
      </p>
      <ul class="ballot-tasks">
        {#each votableVoteBonuses as b (b.id)}
          <li>{voteBonusTaskTitle(b)}</li>
        {/each}
      </ul>
    {/if}
    {#if votesOpen || votableVoteBonuses.length > 0}
      {#if votesOpen}
        <button
          class="btn btn-sm btn-primary"
          type="button"
          disabled={ctx.busy}
          onclick={doCloseVotes}
        >
          Close votes &amp; award
        </button>
      {:else}
        <button
          class="btn btn-sm btn-secondary"
          type="button"
          disabled={ctx.busy || !ended}
          onclick={doOpenVotes}
        >
          Open votes
        </button>
      {/if}
      <p class="muted tiny">
        {votesOpen
          ? 'Ballots are open now.'
          : ended
            ? 'Voting is closed.'
            : 'Available after the game ends'}
      </p>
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
