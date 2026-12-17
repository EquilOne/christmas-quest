<script lang="ts">
  import { onDestroy } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../lib/supabase'
  import { colorHex, colorName, type RosterPerson, type TeamRow } from '../lib/config'
  import { pagedAll, tableOrder } from '../lib/paged'
  import { serializeRefresh } from '../lib/refresh'
  import { getOnboardingState } from '../lib/trivia'
  import StandingsMini from '../lib/StandingsMini.svelte'
  import { addFreeAgentAsCaptain, describeTeamError } from '../lib/teamIdentity'
  import { hasSeatFor } from '../lib/teamCapacity'
  import { isTeamMascot } from '../../supabase/functions/_shared/team-identity.ts'
  import CaptainBadgeDarkIcon from '../lib/icons/CaptainBadgeDarkIcon.svelte'
  import CaptainBadgeLightIcon from '../lib/icons/CaptainBadgeLightIcon.svelte'
  import TeamIdentityForm from './TeamIdentityForm.svelte'
  import TeamMascotIcon from './TeamMascot.svelte'

  let {
    supabase,
    personId,
    teamId,
    onstandings,
  }: {
    supabase: Supabase
    personId: string
    teamId: string
    onstandings: () => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const CaptainBadgeIcon = $derived(
    darkScheme.current ? CaptainBadgeDarkIcon : CaptainBadgeLightIcon
  )

  let team = $state<TeamRow | null>(null)
  let people = $state<RosterPerson[]>([])
  let phase = $state<string | null>(null)
  let loaded = $state(false)
  let loadError = $state<string | null>(null)
  let notice = $state<string | null>(null)
  let actionError = $state<string | null>(null)
  let busyPersonId = $state<string | null>(null)
  let heading = $state<HTMLHeadingElement>()

  const isCaptain = $derived(team !== null && team.captain_person_id === personId)
  const mascot = $derived(team && isTeamMascot(team.mascot_key) ? team.mascot_key : null)
  const members = $derived(
    people
      .filter((p) => p.team_id === teamId)
      .sort(
        (a, b) =>
          Number(b.id === team?.captain_person_id) - Number(a.id === team?.captain_person_id) ||
          a.name.localeCompare(b.name)
      )
  )
  const freeAgents = $derived(
    people.filter((p) => p.team_id === null).sort((a, b) => a.name.localeCompare(b.name))
  )
  const seatCap = $derived(members.some((m) => m.small_team) ? 4 : 5)
  const full = $derived(members.length >= seatCap)
  const draftComplete = $derived(phase === 'complete')

  const load = serializeRefresh(async () => {
    const [teamRes, peopleRes, state] = await Promise.all([
      supabase.from('teams').select('*').eq('id', teamId).maybeSingle(),
      pagedAll<RosterPerson>(
        () => supabase.from('people').select('id, name, team_id, small_team'),
        tableOrder('people')
      ),
      getOnboardingState(supabase),
    ])
    loaded = true
    if (teamRes.error || peopleRes.error) {
      loadError = "Couldn't load your team. Check your connection and try again."
      return
    }
    if (!teamRes.data) {
      loadError = 'This team is no longer in the game.'
      return
    }
    loadError = null
    team = teamRes.data
    people = peopleRes.data
    phase = state?.phase ?? null
  })

  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  function scheduleLoad() {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void load()
    }, 400)
  }

  onDestroy(() => {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
  })

  $effect(() => {
    void load()
    const channel = supabase
      .channel(`team-card:${teamId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'teams' }, scheduleLoad)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'people' }, scheduleLoad)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'game_state' }, scheduleLoad)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'draft_state' }, scheduleLoad)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') scheduleLoad()
      })
    return () => {
      void supabase.removeChannel(channel)
    }
  })

  $effect(() => {
    void loaded
    heading?.focus({ preventScroll: true })
  })

  async function addFreeAgent(agent: RosterPerson) {
    if (busyPersonId) return
    busyPersonId = agent.id
    actionError = null
    notice = null
    try {
      await addFreeAgentAsCaptain(supabase, personId, agent.id)
      notice = `${agent.name} joined your team.`
      await load()
    } catch (e) {
      actionError = describeTeamError(e)
    } finally {
      busyPersonId = null
    }
  }

  function identitySaved() {
    notice = 'New look saved.'
    actionError = null
    void load()
  }
</script>

<section class="team-card" aria-labelledby="team-card-heading">
  {#if !loaded}
    <p class="muted">Loading your team…</p>
  {:else if loadError}
    <div class="card center">
      <p class="error-box" role="alert">{loadError}</p>
    </div>
  {:else if team}
    <header class="team-head">
      {#if mascot}
        <span class="badge-ring" style="border-color: {colorHex(team)}">
          <TeamMascotIcon {mascot} />
        </span>
      {:else}
        <span class="dot" style="background: {colorHex(team)}"></span>
      {/if}
      <div class="head-text">
        <h1 id="team-card-heading" tabindex="-1" bind:this={heading}>{colorName(team)}</h1>
        <p class="muted captain-line">
          {#if isCaptain}
            <CaptainBadgeIcon /> You are the captain
          {:else if team.captain_person_id}
            <CaptainBadgeIcon /> Captain: {people.find((p) => p.id === team?.captain_person_id)
              ?.name ?? 'the captain'}
          {:else}
            No captain yet
          {/if}
        </p>
      </div>
    </header>

    {#if notice}
      <p class="notice" role="status">{notice}</p>
    {/if}
    {#if actionError}
      <p class="error-box" role="alert">{actionError}</p>
    {/if}

    <section class="card" aria-labelledby="standing-heading">
      <h2 id="standing-heading">Standings</h2>
      <StandingsMini {supabase} {teamId} {onstandings} collapsible={false} />
    </section>

    {#if isCaptain}
      <section class="card" aria-labelledby="identity-heading">
        <h2 id="identity-heading">Team identity</h2>
        <TeamIdentityForm {supabase} {team} captainPersonId={personId} onsaved={identitySaved} />
      </section>
    {/if}

    <section class="card" aria-labelledby="roster-heading">
      <h2 id="roster-heading">Roster</h2>
      {#if members.length === 0}
        <p class="muted">No teammates yet.</p>
      {:else}
        <ul class="roster">
          {#each members as member (member.id)}
            <li>
              <span class="member-name">
                {member.name}{member.small_team ? ' (Small-team)' : ''}
              </span>
              {#if member.id === team.captain_person_id}
                <span class="role"><CaptainBadgeIcon /> Captain</span>
              {/if}
              {#if member.id === personId}
                <span class="muted tiny">(you)</span>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
      <p class="muted tiny">{members.length} of {seatCap} seats filled</p>
    </section>

    {#if isCaptain}
      <section class="card" aria-labelledby="agents-heading">
        <h2 id="agents-heading">Free agents</h2>
        {#if !draftComplete}
          <p class="muted">Waiting for the draft.</p>
        {:else if freeAgents.length === 0}
          <p class="muted">No free agents yet.</p>
        {:else}
          <ul class="agents">
            {#each freeAgents as agent (agent.id)}
              <li>
                <span class="member-name">
                  {agent.name}{agent.small_team ? ' (Small-team)' : ''}
                </span>
                <button
                  class="btn btn-sm btn-secondary"
                  type="button"
                  disabled={busyPersonId !== null || !hasSeatFor(members, agent.small_team)}
                  onclick={() => addFreeAgent(agent)}
                >
                  {busyPersonId === agent.id ? 'Adding…' : 'Add to team'}
                </button>
              </li>
            {/each}
          </ul>
          {#if full}
            <p class="muted tiny">Your team is full.</p>
          {/if}
        {/if}
      </section>
    {/if}
  {/if}
</section>

<style>
  .team-card {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.9rem;
    /* Match the standard screen insets (TaskList/Feed): App wraps this route
       in .screen-body, which carries no padding of its own. */
    padding: max(12px, env(safe-area-inset-top)) 16px calc(24px + env(safe-area-inset-bottom));
    padding-left: max(16px, env(safe-area-inset-left));
    padding-right: max(16px, env(safe-area-inset-right));
  }

  .team-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.9rem;
  }

  .head-text {
    display: grid;
    flex: 1 1 12rem;
    gap: 0.25rem;
    min-width: 0;
  }

  .team-card h1 {
    overflow-wrap: anywhere;
  }

  .captain-line {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    margin: 0;
    font-size: 0.95rem;
  }

  .badge-ring {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 3.75rem;
    height: 3.75rem;
    border-radius: 50%;
    border: 3px solid;
    background: var(--card);
    flex-shrink: 0;
  }

  .dot {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .card h2 {
    margin: 0 0 0.5rem;
  }

  .roster,
  .agents {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 0.45rem;
  }

  .roster li,
  .agents li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    min-height: 44px;
  }

  .member-name {
    font-weight: 650;
    overflow-wrap: anywhere;
  }

  .role {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.9rem;
    color: var(--gold);
    font-weight: 650;
  }

  .agents .btn {
    width: auto;
  }

  .notice {
    margin: 0;
    padding: 0.75rem 1rem;
    border-radius: var(--radius-sm);
    background: var(--success-bg);
    color: var(--success-text);
    font-weight: 600;
  }

  .tiny {
    font-size: 0.85rem;
    margin: 0;
  }

  .error-box,
  .muted {
    margin: 0;
  }
</style>
