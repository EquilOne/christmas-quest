<script lang="ts">
  import type { Supabase } from '../../lib/supabase'
  import { colorHex, teamDisplayName, type RosterPerson, type TeamRow } from '../../lib/config'
  import { TEAM_COLORS, type TeamColor } from '../../../supabase/functions/_shared/team-identity.ts'
  import ColorSwatches from '../ColorSwatches.svelte'
  import { getOnboardingState } from '../../lib/trivia'
  import { assignFreeAgentAsHost } from '../../lib/teamIdentity'
  import { hasSeatFor } from '../../lib/teamCapacity'
  import TeamIdentityForm from '../TeamIdentityForm.svelte'
  import { createTeam, deleteTeam, setTeamCount } from '../../lib/host'
  import type { HostCtx, HostOps } from './context'

  let {
    supabase,
    teams,
    people,
    onChanged,
    ctx,
    wrap,
    fail,
    done,
  }: {
    supabase: Supabase
    teams: TeamRow[]
    people: RosterPerson[]
    onChanged: () => void | Promise<void>
    ctx: HostCtx
    wrap: HostOps['wrap']
    fail: HostOps['fail']
    done: HostOps['done']
  } = $props()

  function wrapOp(fn: () => Promise<void>): () => void {
    // Read the wrap prop at call time, not at component init.
    return () => {
      void wrap(fn)()
    }
  }

  // -------------------------------------------------------------------------
  // Teams.
  // -------------------------------------------------------------------------
  let newTeamColor = $state<TeamColor>(TEAM_COLORS[0])
  let newTeamName = $state('')

  // Team count bounds mirror the set-team-count validation in host-op.
  const MIN_TEAMS = 1
  const MAX_TEAMS = 8

  const doCreateTeam = wrapOp(async () => {
    await createTeam(supabase, { color: newTeamColor, name: newTeamName.trim() || null })
    newTeamName = ''
    onChanged()
    done('Team added.')
  })

  const doDeleteTeam = (teamId: string) =>
    wrap(async () => {
      if (
        !confirm(
          `Delete ${ctx.teamLabel(teamId)}? Teams with members or submissions can't be deleted.`
        )
      )
        return
      await deleteTeam(supabase, teamId)
      onChanged()
      done('Team deleted.')
    })

  // Free agents (P-1523)
  let phase = $state<string | null>(null)
  let freeAgentTeam = $state<Record<string, string>>({})
  const freeAgents = $derived(
    people.filter((p) => !p.team_id).sort((a, b) => a.name.localeCompare(b.name))
  )

  $effect(() => {
    void teams
    void people
    void getOnboardingState(supabase).then((state) => {
      phase = state?.phase ?? null
    })
  })

  function canSeat(teamId: string, agent: RosterPerson): boolean {
    return (
      teams.some(({ id }) => id === teamId) &&
      hasSeatFor(
        people.filter(({ team_id }) => team_id === teamId),
        agent.small_team
      )
    )
  }

  const doAssignFreeAgent = (agent: RosterPerson) =>
    wrap(async () => {
      const personId = agent.id
      const teamId = freeAgentTeam[personId]
      if (!canSeat(teamId, agent)) return
      await assignFreeAgentAsHost(supabase, personId, teamId)
      freeAgentTeam = { ...freeAgentTeam, [personId]: '' }
      onChanged()
      done(`Free agent assigned to ${ctx.teamLabel(teamId)}.`)
    })

  const doGrowTeams = wrapOp(async () => {
    await setTeamCount(supabase, teams.length + 1)
    onChanged()
    done('Team added.')
  })

  const doShrinkTeams = wrapOp(async () => {
    const target = teams.length - 1
    if (
      !confirm(
        `Shrink to ${target} team${target === 1 ? '' : 's'}? The newest team is removed: teams with members, submissions, or awards block the change.`
      )
    ) {
      return
    }
    await setTeamCount(supabase, target)
    onChanged()
    done('Team removed.')
  })
</script>

<div class="card">
  <h3 class="sub">Number of teams</h3>
  <div class="setup-row">
    <button
      class="btn btn-sm btn-secondary"
      type="button"
      disabled={ctx.busy || teams.length <= MIN_TEAMS}
      aria-label="Remove a team"
      onclick={doShrinkTeams}
    >
      −
    </button>
    <span class="muted tiny team-count">{teams.length}</span>
    <button
      class="btn btn-sm btn-secondary"
      type="button"
      disabled={ctx.busy || teams.length >= MAX_TEAMS}
      aria-label="Add a team"
      onclick={doGrowTeams}
    >
      +
    </button>
  </div>

  <h3 class="sub">Teams</h3>
  {#each teams as team (team.id)}
    <section class="team-identity" aria-labelledby={`team-identity-${team.id}`}>
      <h4 class="team-heading" id={`team-identity-${team.id}`}>
        <span class="dot" style="background: {colorHex(team)}"></span>
        <span class="team-name">{teamDisplayName(team)}</span>
      </h4>
      <TeamIdentityForm {supabase} {team} onsaved={() => onChanged()} />
      <button
        class="btn btn-sm btn-danger delete-team"
        type="button"
        disabled={ctx.busy}
        aria-label={`Delete team ${teamDisplayName(team)}`}
        onclick={doDeleteTeam(team.id)}
      >
        Delete team
      </button>
    </section>
  {/each}
  <div class="team-edit">
    <ColorSwatches
      value={newTeamColor}
      label="New team color"
      onpick={(hex) => (newTeamColor = hex)}
    />
    <div class="setup-row">
      <input
        type="text"
        placeholder="New team name (optional)"
        maxlength="40"
        bind:value={newTeamName}
      />
      <button
        class="btn btn-sm btn-secondary"
        type="button"
        disabled={ctx.busy}
        onclick={doCreateTeam}
      >
        Add team
      </button>
    </div>
  </div>

  {#if phase === 'complete' && freeAgents.length > 0}
    <h3 class="sub">Free agents</h3>
    {#each freeAgents as agent (agent.id)}
      <div class="setup-row">
        <span class="team-name">{agent.name}{agent.small_team ? ' (Small-team)' : ''}</span>
        <label class="select-field">
          <span>Team for {agent.name}</span>
          <select bind:value={freeAgentTeam[agent.id]}>
            <option value="">Pick team…</option>
            {#each teams as t (t.id)}
              <option value={t.id} disabled={!canSeat(t.id, agent)}>{teamDisplayName(t)}</option>
            {/each}
          </select>
        </label>
        <button
          class="btn btn-sm btn-secondary"
          type="button"
          disabled={ctx.busy || !canSeat(freeAgentTeam[agent.id], agent)}
          onclick={doAssignFreeAgent(agent)}
        >
          Assign
        </button>
      </div>
    {/each}
  {/if}
</div>

<style>
  .team-edit {
    display: grid;
    gap: 6px;
    padding: 6px 0;
  }

  .team-identity {
    display: grid;
    gap: 0.75rem;
    padding: 0.75rem 0;
    border-block-end: 1px solid var(--border);
  }

  .team-heading {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
  }

  .delete-team {
    justify-self: end;
  }
</style>
