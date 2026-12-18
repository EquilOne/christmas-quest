<script lang="ts">
  import { untrack } from 'svelte'
  import { teamDisplayName } from './config'
  import type { GameState } from './game'
  import { serializeRefresh } from './refresh'
  import type { Supabase } from './supabase'
  import { fetchTeamStandingInputs, teamStandingsFor } from './teamStanding'

  let {
    supabase,
    clock,
    onstandings,
  }: { supabase: Supabase; clock: GameState; onstandings: () => void } = $props()

  const id = $props.id()
  let announcement = $state('')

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
        announcement = ''
        return
      }
      const winners = ranked.filter((score) => score.total === leader.total)
      const teams = new Map(inputs.teams.map((team) => [team.id, team]))
      const names = winners.map((score) => teamDisplayName(teams.get(score.teamId)))
      announcement = `${names.length > 1 ? 'Tie' : 'Winner'} · ${names.join(' & ')} — ${leader.total} pts`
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
  {#if announcement}
    <button type="button" aria-label={`${announcement}. View scoreboard`} onclick={onstandings}>
      {announcement} <span aria-hidden="true">›</span>
    </button>
  {/if}
</div>

<style>
  button {
    display: block;
    inline-size: 100%;
    min-block-size: var(--target-size);
    padding: 6px calc(12px + var(--inset-right)) 6px calc(12px + var(--inset-left));
    border: 0;
    border-block-end: 1px solid var(--border);
    background: var(--warn-bg);
    color: var(--warn-text);
    font-weight: 750;
    line-height: 1.3;
    overflow-wrap: anywhere;
    text-wrap: balance;
  }

  button:hover {
    text-decoration: underline;
  }

  button:focus-visible {
    outline-offset: -4px;
  }
</style>
