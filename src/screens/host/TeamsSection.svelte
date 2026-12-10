<script lang="ts">
  import { untrack } from 'svelte'
  import type { Supabase } from '../../lib/supabase'
  import { colorHex, colorName, type TeamRow } from '../../lib/config'
  import {
    isTeamColor,
    TEAM_COLORS,
    type TeamColor,
  } from '../../../supabase/functions/_shared/team-identity.ts'
  import ColorSwatches from '../ColorSwatches.svelte'
  import { getOnboardingState } from '../../lib/trivia'
  import { assignFreeAgentAsHost } from '../../lib/teamIdentity'
  import TeamIdentityForm from '../TeamIdentityForm.svelte'
  import {
    setCaptain,
    createTeam,
    updateTeam,
    deleteTeam,
    setTeamCount,
  } from '../../lib/host'
  import type { HostCtx, HostOps } from './context'
  import { MediaQuery } from 'svelte/reactivity'
  import CaptainBadgeDarkIcon from '../../lib/icons/CaptainBadgeDarkIcon.svelte'
  import CaptainBadgeLightIcon from '../../lib/icons/CaptainBadgeLightIcon.svelte'
  import CloseDarkIcon from '../../lib/icons/CloseDarkIcon.svelte'
  import CloseLightIcon from '../../lib/icons/CloseLightIcon.svelte'
  import SectionShell from './SectionShell.svelte'

  let {
    supabase,
    teams,
    people,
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
    onChanged: () => void | Promise<void>
    ctx: HostCtx
    wrap: HostOps['wrap']
    fail: HostOps['fail']
    done: HostOps['done']
    backLabel: string
    onback: () => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const CaptainBadgeIcon = $derived(darkScheme.current ? CaptainBadgeDarkIcon : CaptainBadgeLightIcon)
  const CloseIcon = $derived(darkScheme.current ? CloseDarkIcon : CloseLightIcon)

  function wrapOp(fn: () => Promise<void>): () => void {
    // Read the wrap prop at call time, not at component init.
    return () => {
      void wrap(fn)()
    }
  }

  // -------------------------------------------------------------------------
  // Captains.
  // -------------------------------------------------------------------------
  const membersByTeam = $derived.by(() => {
    const map = new Map<string, { id: string; name: string }[]>()
    for (const p of people) {
      if (!p.team_id) continue
      const list = map.get(p.team_id)
      if (list) list.push({ id: p.id, name: p.name })
      else map.set(p.team_id, [{ id: p.id, name: p.name }])
    }
    return map
  })

  let captainPick = $state<Record<string, string>>({})

  const doSetCaptain = (teamId: string) =>
    wrap(async () => {
      const personId = captainPick[teamId] ?? null
      const person = people.find((p) => p.id === personId)
      const current = teamById.get(teamId)?.captain_person_id
      if (personId === current) return
      if (
        current &&
        personId &&
        !confirm(`Make ${person?.name ?? 'this person'} captain? This replaces the current captain.`)
      ) {
        return
      }
      await setCaptain(supabase, teamId, personId)
      captainPick = { ...captainPick, [teamId]: '' }
      onChanged()
      done(`Captain set for ${ctx.teamLabel(teamId)}.`)
    })

  // -------------------------------------------------------------------------
  // Teams.
  // -------------------------------------------------------------------------
  let newTeamColor = $state<TeamColor>(TEAM_COLORS[0])
  let newTeamName = $state('')
  let teamEdits = $state<Record<string, { color: string; name: string }>>({})

  // Team count bounds mirror the set-team-count validation in host-op.
  const MIN_TEAMS = 1
  const MAX_TEAMS = 8

  const teamById = $derived(new Map(teams.map((t) => [t.id, t])))

  $effect.pre(() => {
    // Read the previous edits untracked: this effect syncs the edit map to
    // the team list and must not re-run on its own writes.
    const current = untrack(() => teamEdits)
    const next: Record<string, { color: string; name: string }> = {}
    for (const t of teams) {
      next[t.id] = current[t.id] ?? { color: t.color, name: t.name ?? '' }
    }
    teamEdits = next
  })

  const doCreateTeam = wrapOp(async () => {
    await createTeam(supabase, { color: newTeamColor, name: newTeamName.trim() || null })
    newTeamName = ''
    onChanged()
    done('Team added.')
  })

  const doSaveTeam = (teamId: string) =>
    wrap(async () => {
      const edit = teamEdits[teamId]
      if (!edit) return
      await updateTeam(supabase, teamId, {
        color: edit.color,
        name: edit.name.trim(),
      })
      onChanged()
      done('Team updated.')
    })

  const doDeleteTeam = (teamId: string) =>
    wrap(async () => {
      if (!confirm(`Delete ${ctx.teamLabel(teamId)}? Teams with members or submissions can't be deleted.`)) return
      await deleteTeam(supabase, teamId)
      onChanged()
      done('Team deleted.')
    })

  // Free agents (P-1523)
  let phase = $state<string | null>(null)
  let freeAgentTeam = $state<Record<string, string>>({})
  const freeAgents = $derived(people.filter((p) => !p.team_id).sort((a, b) => a.name.localeCompare(b.name)))

  $effect(() => {
    void teams
    void people
    void getOnboardingState(supabase).then((state) => {
      phase = state?.phase ?? null
    })
  })

  const doAssignFreeAgent = (personId: string) =>
    wrap(async () => {
      const teamId = freeAgentTeam[personId]
      if (!teamId) return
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
        `Shrink to ${target} team${target === 1 ? '' : 's'}? The newest team is removed: teams with members, submissions, or awards block the change.`,
      )
    ) {
      return
    }
    await setTeamCount(supabase, target)
    onChanged()
    done('Team removed.')
  })
</script>
<SectionShell title="Teams & captains" {backLabel} {onback}>
  {#snippet icon()}
    <CaptainBadgeIcon />
  {/snippet}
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
      <div class="team-edit">
        <ColorSwatches
          value={isTeamColor(teamEdits[team.id]?.color) ? teamEdits[team.id].color : null}
          label="Color for {colorName(team)}"
          onpick={(hex) => (teamEdits[team.id].color = hex)}
        />
        <div class="setup-row">
          <input type="text" placeholder="Team name" maxlength="40" bind:value={teamEdits[team.id].name} />
          <span class="muted tiny">{colorName(team)}{team.name ? ` · ${team.name}` : ''}</span>
          <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy || !isTeamColor(teamEdits[team.id]?.color)} onclick={doSaveTeam(team.id)}>Save</button>
          <button class="btn btn-sm btn-danger" type="button" disabled={ctx.busy} aria-label={`Delete team ${colorName(team)}`} onclick={doDeleteTeam(team.id)}><CloseIcon /></button>
        </div>
      </div>
      <details class="team-identity">
        <summary>Identity: {colorName(team)}</summary>
        <TeamIdentityForm {supabase} {team} onsaved={() => onChanged()} />
      </details>
    {/each}
    <div class="team-edit">
      <ColorSwatches value={newTeamColor} label="New team color" onpick={(hex) => (newTeamColor = hex)} />
      <div class="setup-row">
        <input type="text" placeholder="New team name (optional)" maxlength="40" bind:value={newTeamName} />
        <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy} onclick={doCreateTeam}>Add team</button>
      </div>
    </div>

    <h3 class="sub">Captains</h3>
    {#each teams as team (team.id)}
      {@const members = membersByTeam.get(team.id) ?? []}
      <div class="captain-row">
        <span class="dot" style="background: {colorHex(team)}"></span>
        <span class="team-name">{colorName(team)}</span>
        {#if members.length === 0}
          <span class="muted tiny">no members yet</span>
        {:else}
          <label class="select-field">
            <span>Captain for {colorName(team)}</span>
            <select bind:value={captainPick[team.id]}>
              <option value="">
                {team.captain_person_id
                  ? (people.find((p) => p.id === team.captain_person_id)?.name ?? 'Current captain')
                  : 'Pick captain…'}
              </option>
              {#each members as m (m.id)}
                <option value={m.id}>{m.name}</option>
              {/each}
            </select>
          </label>
          <button
            class="btn btn-sm btn-secondary"
            type="button"
            disabled={ctx.busy || !captainPick[team.id]}
            onclick={doSetCaptain(team.id)}
          >
            Set
          </button>
        {/if}
      </div>
    {/each}
    {#if phase === 'complete' && freeAgents.length > 0}
      <h3 class="sub">Free agents</h3>
      {#each freeAgents as agent (agent.id)}
        <div class="setup-row">
          <span class="team-name">{agent.name}</span>
          <label class="select-field">
            <span>Team for {agent.name}</span>
            <select bind:value={freeAgentTeam[agent.id]}>
              <option value="">Pick team…</option>
              {#each teams as t (t.id)}
                <option value={t.id}>{colorName(t)}</option>
              {/each}
            </select>
          </label>
          <button
            class="btn btn-sm btn-secondary"
            type="button"
            disabled={ctx.busy || !freeAgentTeam[agent.id]}
            onclick={doAssignFreeAgent(agent.id)}
          >
            Assign
          </button>
        </div>
      {/each}
    {/if}
  </div>
</SectionShell>

<style>
  .team-edit {
    display: grid;
    gap: 6px;
    padding: 6px 0;
  }

  .team-identity {
    margin: 0 0 0.75rem;
  }

  .team-identity summary {
    display: flex;
    align-items: center;
    min-height: 44px;
    font-weight: 650;
    cursor: pointer;
  }
</style>
