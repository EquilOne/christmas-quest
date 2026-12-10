<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../../lib/supabase'
  import { colorName, type TeamRow, type TaskRow } from '../../lib/config'
  import type { BonusRow, ScoreboardData, SubmissionRow } from '../../lib/scoring'
  import {
    awardBonus,
    awardComputed,
    castVote,
    insertBonus,
    closeVote,
    reopenVote,
  } from '../../lib/host'
  import StarDarkIcon from '../../lib/icons/StarDarkIcon.svelte'
  import StarLightIcon from '../../lib/icons/StarLightIcon.svelte'
  import WarningDarkIcon from '../../lib/icons/WarningDarkIcon.svelte'
  import WarningLightIcon from '../../lib/icons/WarningLightIcon.svelte'
  import type { HostCtx, HostOps } from './context'
  import SectionShell from './SectionShell.svelte'

  let {
    supabase,
    teams,
    people,
    submissions,
    tasks,
    bonuses,
    scoreboard,
    clockError,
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
    people: { id: string; name: string; team_id: string | null }[]
    submissions: SubmissionRow[]
    tasks: TaskRow[]
    bonuses: BonusRow[]
    scoreboard: ScoreboardData | null
    clockError: boolean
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
      .filter((w) => w.missing !== null),
  )

  // -------------------------------------------------------------------------
  // Bonuses: add rows, open/close voting, award manual/judged/vote winners.
  // -------------------------------------------------------------------------
  let newBonusName = $state('')
  let newBonusPoints = $state(25)
  let newBonusRule = $state<'manual' | 'vote' | 'first_team' | 'sweep_category'>('manual')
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
  const awardableBonuses = $derived(bonuses.filter((b) => b.active && (b.rule_type === 'manual' || (b.rule_type === 'vote' && isJudged(b)))))

  const doToggleVoting = (b: BonusRow) =>
    wrap(async () => {
      if (b.active) {
        if (!confirm(`Close voting on “${b.name}”? The official result replaces any previous award.`)) return
        const result = await closeVote(supabase, b.id, b.vote_round)
        onChanged()
        done(
          result.awarded
            ? `Voting closed — ${ctx.teamLabel(result.teamId!)} wins “${b.name}” (${result.votes} vote${result.votes === 1 ? '' : 's'}).`
            : result.reason === 'already closed' ? 'Voting was already closed.' : 'Voting closed — no eligible votes, no award.',
        )
      } else {
        if (!confirm(`Open voting on “${b.name}”? The previous award stays until voting closes.`)) return
        await reopenVote(supabase, b.id, b.vote_round)
        onChanged()
        done(`Voting open for “${b.name}”.`)
      }
    })

  // Manual + judged awarding: pick bonus, team, optional submission.
  let awardBonusId = $state('')
  let awardTeamId = $state('')
  let awardSubmissionId = $state('')
  const selectedBonus = $derived(awardableBonuses.find((b) => b.id === awardBonusId))
  const awardCandidates = $derived(submissions.filter((s) => s.status === 'approved' && s.team_id === awardTeamId &&
    (!selectedBonus || selectedBonus.rule_type === 'manual' || s.task_id === voteTaskId(selectedBonus))))
  const awardReady = $derived(!!selectedBonus && !!awardTeamId &&
    (awardSubmissionId ? awardCandidates.some((s) => s.id === awardSubmissionId) : selectedBonus.rule_type === 'manual'))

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
        }?`,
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

  // -------------------------------------------------------------------------
  // Computed-award backfill (first_team): rows win over computed display, so
  // pushing persists what the board already shows. Sweeps stay live-computed
  // by design — persisting them would double-count.
  // -------------------------------------------------------------------------
  const pendingFirstTeam = $derived(
    (clockError ? [] : scoreboard?.firstTeams ?? []).flatMap((ft) =>
      ft.winners.map((w) => ({ bonusId: ft.bonusId, bonusName: ft.name, ...w })),
    ),
  )

  const doBackfill = wrapOp(async () => {
    if (pendingFirstTeam.length === 0) return
    const lines = pendingFirstTeam.map((p) => `${ctx.teamLabel(p.teamId)} → “${p.bonusName}”`)
    if (!confirm(`Record these bonus awards?\n${lines.join('\n')}`)) return
    const { inserted } = await awardComputed(
      supabase,
      pendingFirstTeam.map((p) => ({ bonusId: p.bonusId, teamId: p.teamId, submissionId: p.submissionId })),
    )
    onChanged()
    done(`Recorded ${inserted} bonus award${inserted === 1 ? '' : 's'}.`)
  })

  // -------------------------------------------------------------------------
  // Host proxy vote (backstop for non-app members). The voter is a person
  // id (P-1517) — the name is only a label.
  // -------------------------------------------------------------------------
  let proxyBonusId = $state('')
  let proxyVoterId = $state('')
  let proxySubmissionId = $state('')

  const openVoteBonuses = $derived(voteBonuses.filter((b) => b.active && !isJudged(b)))
  const proxyCandidates = $derived.by(() => {
    const b = bonuses.find((x) => x.id === proxyBonusId)
    const taskId = b ? voteTaskId(b) : undefined
    if (!taskId) return []
    return submissions.filter((s) => s.task_id === taskId && s.status === 'approved')
  })

  const doProxyVote = wrapOp(async () => {
    if (!proxyBonusId || !proxySubmissionId || !proxyVoterId) {
      fail('Pick a vote bonus, a submission, and a voter.')
      return
    }
    const voter = people.find((p) => p.id === proxyVoterId)
    const candidate = proxyCandidates.find((c) => c.id === proxySubmissionId)
    if (candidate && voter?.team_id && voter.team_id === candidate.team_id) {
      fail(`${voter.name} can't vote for their own team's submission.`)
      return
    }
    // Votes bind to the voter's person id; the SQL function re-checks
    // eligibility and upserts (one ballot per person per bonus).
    await castVote(supabase, {
      bonusId: proxyBonusId,
      submissionId: proxySubmissionId,
      personId: proxyVoterId,
    })
    proxyVoterId = ''
    proxySubmissionId = ''
    done(`Vote recorded for ${voter?.name ?? 'voter'}.`)
  })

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
          <WarningIcon /> Sweep “{w.bonus.name}” references category “{w.missing}”, which no task uses
          (renamed or removed?) — it will never complete.
        </p>
      {/each}
    </div>
  {/if}

  <div class="card">
    <h3 class="sub">Add bonus</h3>
    <input type="text" placeholder="Name (e.g. Best Spirit)" bind:value={newBonusName} />
    <div class="two-col">
      <input type="number" min="0" bind:value={newBonusPoints} />
      <label class="select-field">
        <span>Bonus rule</span>
        <select bind:value={newBonusRule}>
          <option value="manual">manual</option>
          <option value="vote">vote</option>
          <option value="first_team">first_team</option>
          <option value="sweep_category">sweep_category</option>
        </select>
      </label>
    </div>
    <input type="text" placeholder="Description (optional)" bind:value={newBonusDesc} />
    <input type="text" placeholder={'Config JSON (optional, e.g. {"category":"fetch"})'} bind:value={newBonusConfig} />
    <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy || !newBonusName.trim()} onclick={doInsertBonus}>
      Add bonus
    </button>
  </div>

  <div class="card">
    <h3 class="sub">Player voting</h3>
    {#if voteBonuses.length === 0}
      <p class="muted">No vote bonuses yet — add one above.</p>
    {:else}
      {#each voteBonuses as b (b.id)}
        <div class="bonus-row">
          <div class="bonus-info">
            <strong>{b.name}</strong>
            <span class="muted tiny">
              {voteBonusTaskTitle(b)}
              {#if isJudged(b)}· judged{:else}· voted{/if}
              · {b.active ? 'OPEN' : 'closed'}
            </span>
          </div>
          {#if !isJudged(b)}
            <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy} onclick={doToggleVoting(b)}>
              {b.active ? 'Close & award' : 'Open voting'}
            </button>
          {/if}
        </div>
      {/each}
    {/if}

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
          <option value={t.id}>{colorName(t)}</option>
        {/each}
      </select>
    </label>
    <label class="select-field">
      <span>Award submission</span>
      <select bind:value={awardSubmissionId}>
        <option value="">{selectedBonus?.rule_type === 'vote' ? 'Pick submission…' : 'No specific submission'}</option>
        {#each awardCandidates as s (s.id)}
          <option value={s.id}>{ctx.teamLabel(s.team_id)} — {taskById.get(s.task_id)?.title ?? 'task'}</option>
        {/each}
      </select>
    </label>
    <button class="btn btn-sm btn-primary" type="button" disabled={ctx.busy || !awardReady} onclick={doAward}>
      Award
    </button>
  </div>

  <div class="card">
    <h3 class="sub">Proxy vote</h3>
    <p class="muted tiny">Cast a vote for someone not using the app.</p>
    <label class="select-field">
      <span>Bonus for proxy vote</span>
      <select bind:value={proxyBonusId}>
        <option value="">Open vote bonus…</option>
        {#each openVoteBonuses as b (b.id)}
          <option value={b.id}>{b.name} — {voteBonusTaskTitle(b)}</option>
        {/each}
      </select>
    </label>
    {#if proxyBonusId}
      <label class="select-field">
        <span>Submission for proxy vote</span>
        <select bind:value={proxySubmissionId}>
          <option value="">Submission…</option>
          {#each proxyCandidates as c (c.id)}
            <option value={c.id}>{ctx.teamLabel(c.team_id)} — {taskById.get(c.task_id)?.title}</option>
          {/each}
        </select>
      </label>
      <label class="select-field">
        <span>Voter</span>
        <select bind:value={proxyVoterId}>
          <option value="">Who's voting?…</option>
          {#each people as p (p.id)}
            <option value={p.id}>{p.name}</option>
          {/each}
        </select>
      </label>
      <button
        class="btn btn-sm btn-primary"
        type="button"
        disabled={ctx.busy || !proxySubmissionId || !proxyVoterId}
        onclick={doProxyVote}
      >
        Vote
      </button>
    {/if}
  </div>

  {#if pendingFirstTeam.length > 0}
    <div class="card">
      <h3 class="sub">Record computed awards</h3>
      <p class="muted tiny">
        First-team bonuses are computed live; record them so they persist. Sweeps stay live and need no row.
      </p>
      <ul class="pending">
        {#each pendingFirstTeam as p, i (i)}
          <li>{ctx.teamLabel(p.teamId)} → {p.bonusName}</li>
        {/each}
      </ul>
      <button class="btn btn-sm btn-primary" type="button" disabled={ctx.busy} onclick={doBackfill}>
        Record {pendingFirstTeam.length} award{pendingFirstTeam.length === 1 ? '' : 's'}
      </button>
    </div>
  {/if}
</SectionShell>
