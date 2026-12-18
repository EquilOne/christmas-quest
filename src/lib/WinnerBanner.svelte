<script lang="ts">
  import { untrack } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { isTeamMascot, type TeamMascot } from '../../supabase/functions/_shared/team-identity.ts'
  import { colorHex, teamDisplayName, teamInk } from './config'
  import type { GameState } from './game'
  import TrophyDarkIcon from './icons/TrophyDarkIcon.svelte'
  import TrophyLightIcon from './icons/TrophyLightIcon.svelte'
  import { mascotLoader } from './mascots'
  import { serializeRefresh } from './refresh'
  import type { Supabase } from './supabase'
  import { fetchTeamStandingInputs, teamStandingsFor } from './teamStanding'

  let {
    supabase,
    clock,
    onstandings,
  }: { supabase: Supabase; clock: GameState; onstandings: () => void } = $props()

  const id = $props.id()
  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const TrophyIcon = $derived(darkScheme.current ? TrophyDarkIcon : TrophyLightIcon)
  let result = $state<{
    label: 'Winner' | 'Tie'
    names: string
    points: number
    color: string | null
    mascot: TeamMascot | null
  } | null>(null)
  const loadMascot = $derived(
    result?.mascot ? mascotLoader(result.mascot, darkScheme.current) : null
  )

  $effect(() => {
    const client = supabase
    const finalClock = untrack(() => clock)
    if (finalClock.endedAt === null) return
    const endedAt = finalClock.endedAt
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = serializeRefresh(async () => {
      if (!active) return
      const inputs = await fetchTeamStandingInputs(client, finalClock)
      if (!active || !inputs) return
      const { ranked } = teamStandingsFor(inputs, null, endedAt)
      const leader = ranked[0]
      if (!leader) {
        result = null
        return
      }
      const winners = ranked.filter((score) => score.total === leader.total)
      const teams = new Map(inputs.teams.map((team) => [team.id, team]))
      const team = winners.length === 1 ? teams.get(leader.teamId) : undefined
      result = {
        label: winners.length > 1 ? 'Tie' : 'Winner',
        names: winners.map((score) => teamDisplayName(teams.get(score.teamId))).join(' & '),
        points: leader.total,
        color: team ? colorHex(team) : null,
        mascot: isTeamMascot(team?.mascot_key) ? team.mascot_key : null,
      }
    })
    const scheduleLoad = () => {
      if (!active || timer) return
      timer = setTimeout(() => {
        timer = undefined
        void load()
      }, 400)
    }
    const channel = client.channel(`winner-banner:${id}`)
    for (const table of ['teams', 'tasks', 'submissions', 'bonuses', 'bonus_awards']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, scheduleLoad)
    }
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') scheduleLoad()
    })
    scheduleLoad()
    return () => {
      active = false
      clearTimeout(timer)
      void client.removeChannel(channel)
    }
  })
</script>

<div role="status" aria-atomic="true">
  {#if result}
    <button
      type="button"
      aria-label={`${result.label} · ${result.names} — ${result.points} pts. View scoreboard`}
      style:--team-color={result.color}
      style:--team-ink={result.color ? teamInk(result.color) : null}
      onclick={onstandings}
    >
      <span class="crest" aria-hidden="true">
        {#if loadMascot}
          {#await loadMascot()}
            <TrophyIcon />
          {:then icon}
            {@const Mascot = icon.default}
            <Mascot />
          {:catch}
            <TrophyIcon />
          {/await}
        {:else}
          <TrophyIcon />
        {/if}
      </span>
      <span class="details">
        <span class="kicker muted">
          {#if loadMascot}<TrophyIcon />{/if}
          {result.label}
        </span>
        <span class="team-name">{result.names}</span>
        <span class="badge points">{result.points} pts</span>
      </span>
      <span class="chevron" aria-hidden="true">›</span>
    </button>
  {/if}
</div>

<style>
  button {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.75rem;
    inline-size: 100%;
    min-block-size: var(--target-size);
    padding: 0.5rem calc(12px + var(--inset-right)) 0.5rem calc(12px + var(--inset-left));
    border: 0;
    border-inline-start: 4px solid var(--team-color, var(--gold));
    border-block-end: 1px solid var(--border);
    background: var(--card);
    color: var(--text);
    text-align: start;
  }

  .crest {
    display: grid;
    place-items: center;
    inline-size: 3rem;
    block-size: 3rem;
    border-radius: var(--radius-sm);
    background: var(--gold-soft);
    font-size: 2.6rem;
  }

  .details {
    display: grid;
    justify-items: start;
    gap: 0.25rem;
  }

  .kicker {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.78rem;
    font-weight: 700;
    line-height: 1.2;
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }

  .team-name {
    font-size: clamp(1.125rem, 1rem + 1vw, 1.375rem);
    font-weight: 750;
    line-height: 1.15;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
    text-wrap: balance;
  }

  .points {
    background: var(--team-color, var(--gold-soft));
    color: var(--team-ink, var(--gold));
    font-variant-numeric: tabular-nums;
  }

  .chevron {
    color: var(--gold);
    font-size: 1.375rem;
    line-height: 1;
  }

  button:hover .team-name {
    text-decoration: underline;
  }

  button:focus-visible {
    outline-offset: -4px;
  }
</style>
