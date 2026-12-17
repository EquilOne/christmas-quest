<script lang="ts">
  import { untrack } from 'svelte'
  import { colorHex, teamDisplayName } from './config'
  import MedalIcon from './medals/MedalIcon.svelte'
  import { serializeRefresh } from './refresh'
  import type { Supabase } from './supabase'
  import {
    fetchTeamStandingInputs,
    teamStandingsFor,
    type TeamStandingInputs,
  } from './teamStanding'

  let {
    supabase,
    teamId = null,
    onstandings,
    collapsible = false,
    defaultOpen = false,
    // In a page header the accordion must not read as a card inside a card:
    // one separator line, full header width, no nested card edge.
    flat = false,
  }: {
    supabase: Supabase
    teamId?: string | null
    onstandings: () => void
    collapsible?: boolean
    defaultOpen?: boolean
    flat?: boolean
  } = $props()

  const id = $props.id()
  let open = $state(untrack(() => defaultOpen))
  let inputs = $state.raw<TeamStandingInputs | null>(null)
  let loaded = $state(false)
  let now = $state(Date.now())

  const standings = $derived(inputs ? teamStandingsFor(inputs, teamId, now) : null)
  const teams = $derived(new Map(inputs?.teams.map((team) => [team.id, team])))
  const leader = $derived(standings?.topThree[0])

  $effect(() => {
    const client = supabase
    let active = true
    let refreshTimer: ReturnType<typeof setTimeout> | null = null
    const load = serializeRefresh(async () => {
      if (!active) return
      const next = await fetchTeamStandingInputs(client)
      if (!active) return
      if (next) inputs = next
      loaded = true
    })
    const scheduleLoad = () => {
      if (!active || refreshTimer) return
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        void load()
      }, 400)
    }

    void load()
    const channel = client.channel(`standings-mini:${id}`)
    for (const table of ['teams', 'submissions', 'bonus_awards', 'bonuses', 'game_state']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, scheduleLoad)
    }
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') scheduleLoad()
    })
    const clock = setInterval(() => (now = Date.now()), 1000)
    return () => {
      active = false
      if (refreshTimer) clearTimeout(refreshTimer)
      clearInterval(clock)
      void client.removeChannel(channel)
    }
  })
</script>

{#snippet teamName(id: string)}
  {@const team = teams.get(id)}
  {team ? teamDisplayName(team) : 'Unknown team'}
  {#if team && id === teamId}
    <span class="own-team" role="img" aria-label="Your team" style:background-color={colorHex(team)}
    ></span>
  {/if}
{/snippet}

{#snippet points(total: number)}
  <strong>{total}</strong> pts
{/snippet}

{#snippet preview(skipLeader = false)}
  <div class="preview">
    {#if standings && (!skipLeader || standings.ranked.length > 1)}
      <ol class="ranked" role="list">
        {#each skipLeader ? standings.ranked.slice(1) : standings.topThree as score, index (score.teamId)}
          <li>
            {#if skipLeader && index + 2 > 6}
              <span class="place-num">{index + 2}</span>
            {:else}
              <MedalIcon place={index + (skipLeader ? 2 : 1)} size={24} />
            {/if}
            <span class="team-name">{@render teamName(score.teamId)}</span>
            <span class="points">{@render points(score.total)}</span>
          </li>
        {/each}
      </ol>
      {#if standings.viewerRank !== null && standings.viewerRank > standings.topThree.length}
        <p class="muted viewer-rank">You’re #{standings.viewerRank}</p>
      {/if}
    {:else}
      <p class="muted">
        {loaded ? (skipLeader ? 'No other teams yet.' : 'No standings yet.') : 'Loading standings…'}
      </p>
    {/if}
    <button class="text-link-button" type="button" onclick={onstandings}>View all</button>
  </div>
{/snippet}

{#if collapsible}
  <div class="card accordion" class:flat>
    <button
      class="leader"
      type="button"
      aria-expanded={open}
      aria-controls={`${id}-standings`}
      onclick={() => (open = !open)}
    >
      <span class="sr-only">Standings:</span>
      <MedalIcon place={1} size={24} decorative={!leader} />
      {#if leader}
        <span class="leader-name">{@render teamName(leader.teamId)}</span>
        <span class="points">{@render points(leader.total)}</span>
      {:else}
        <span class="leader-name muted">{loaded ? 'No standings yet.' : 'Loading standings…'}</span>
        <span></span>
      {/if}
      <span class="chevron" aria-hidden="true"></span>
    </button>
    <div id={`${id}-standings`} hidden={!open}>
      {#if open}
        <!-- The leader already headlines the accordion trigger: the open
             panel lists every place behind it, never first place twice. -->
        <div class="accordion-preview">{@render preview(true)}</div>
      {/if}
    </div>
  </div>
{:else}
  {@render preview()}
{/if}

<style>
  .preview,
  .ranked {
    display: grid;
    gap: 0.25rem;
  }

  .ranked {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .ranked li,
  .leader {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.5rem;
  }

  .team-name {
    overflow-wrap: anywhere;
  }

  /* Places beyond the six medal artworks fall back to a number. */
  .place-num {
    font-size: 0.8rem;
    font-weight: 700;
    text-align: center;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .own-team {
    display: inline-block;
    width: 0.45rem;
    height: 0.45rem;
    border: 1px solid var(--muted);
    border-radius: 50%;
    vertical-align: middle;
  }

  .points {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  .preview p {
    margin: 0;
  }

  .viewer-rank {
    font-size: 0.85rem;
  }

  .text-link-button {
    justify-self: center;
  }

  .accordion {
    padding: 0;
  }

  .accordion.flat {
    margin-block-start: 10px;
    border: 0;
    border-block-start: 1px solid var(--border);
    border-radius: 0;
    background: transparent;
    box-shadow: none;
  }

  .accordion.flat .leader {
    padding: 0;
    border-radius: 0;
  }

  .accordion.flat .accordion-preview {
    padding-inline: 0;
    /* The accordion lives in a sticky header: a header taller than the
       viewport would pin its own top and hide the rest of its rows, so the
       expanded list scrolls in a capped box instead of growing forever. */
    max-block-size: min(40dvh, 18rem);
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .leader {
    grid-template-columns: 24px minmax(0, 1fr) auto 0.5rem;
    width: 100%;
    min-height: max(44px, 1.8rem);
    padding: 0 0.75rem;
    border: 0;
    border-radius: var(--radius);
    background: transparent;
    color: inherit;
    text-align: left;
  }

  .leader-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 650;
  }

  .chevron {
    width: 0.4rem;
    height: 0.4rem;
    border: solid var(--muted);
    border-width: 0 2px 2px 0;
    transform: translateY(-2px) rotate(45deg);
  }

  .leader[aria-expanded='true'] .chevron {
    transform: translateY(2px) rotate(225deg);
  }

  .accordion-preview {
    padding: 0.5rem 0.75rem 0;
    border-top: 1px solid var(--border);
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
