<script lang="ts">
  import './host.css'
  import { teamDisplayName, type TaskRow, type TeamRow } from '../../lib/config'
  import { DEFAULT_LIMITS, elapsedMinutes, type GameLimits } from '../../lib/game'
  import { HostOpError } from '../../lib/host'
  import type { Supabase } from '../../lib/supabase'
  import type { HostCtx } from './context'
  import CaptainSection from './CaptainSection.svelte'

  // Scoreboard-side mount for the captain tools: the card and the op state it
  // needs, with no host gate or host menu around it (P-1556).
  let {
    supabase,
    teams,
    people,
    tasks,
    gameStart,
    clockError,
    ended,
    limits,
    onChanged,
  }: {
    supabase: Supabase
    teams: TeamRow[]
    people: { id: string; name: string; team_id: string | null }[]
    tasks: TaskRow[]
    gameStart: number | null
    clockError: boolean
    ended: boolean
    limits: GameLimits | null
    onChanged: () => void | Promise<void>
  } = $props()

  let busy = $state(false)
  let error = $state<string | null>(null)
  let notice = $state<string | null>(null)

  function fail(msg: string): void {
    error = msg
  }

  function done(msg: string): void {
    notice = msg
  }

  function wrap(fn: () => Promise<void>) {
    return async () => {
      if (busy) return
      busy = true
      error = null
      notice = null
      try {
        await fn()
      } catch (e) {
        error = e instanceof HostOpError || e instanceof Error ? e.message : 'Something went wrong.'
      }
      busy = false
    }
  }

  let now = $state(Date.now())

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30000)
    return () => clearInterval(t)
  })

  const teamById = $derived(new Map(teams.map((t) => [t.id, t])))
  const taskById = $derived(new Map(tasks.map((t) => [t.id, t])))

  const ctx: HostCtx = {
    get busy() {
      return busy
    },
    get error() {
      return error
    },
    get notice() {
      return notice
    },
    get minutes() {
      return elapsedMinutes(gameStart, now)
    },
    get activeLimits() {
      return limits ?? DEFAULT_LIMITS
    },
    teamLabel: (teamId) => {
      const t = teamById.get(teamId)
      return t ? teamDisplayName(t) : 'Unknown team'
    },
    taskTitle: (taskId) => taskById.get(taskId)?.title ?? taskId,
  }
</script>

<div class="host-panel captain-panel">
  {#if error}<p class="error-box">{error}</p>{/if}
  {#if notice}<p class="notice">{notice}</p>{/if}
  <CaptainSection
    {supabase}
    {teams}
    {people}
    {tasks}
    {gameStart}
    {clockError}
    {ended}
    {onChanged}
    {ctx}
    {wrap}
    {fail}
    {done}
  />
</div>

<style>
  .host-panel.captain-panel {
    margin: 16px 16px 0;
    /* The section's own card already carries the surface and padding. */
    padding: 0;
  }
</style>
