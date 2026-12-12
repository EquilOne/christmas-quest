<script lang="ts">
  import './host/host.css'
  import { colorName, type CategoryRow, type TeamRow, type TaskRow } from '../lib/config'
  import type { Supabase } from '../lib/supabase'
  import { session } from '../lib/session.svelte'
  import { verifyHostCode, getHostCode, setHostCode, clearHostCode, HostOpError } from '../lib/host'
  import { onDestroy, tick, type Component } from 'svelte'
  import type { SVGAttributes } from 'svelte/elements'
  import { MediaQuery } from 'svelte/reactivity'
  import { DEFAULT_LIMITS, elapsedMinutes, type GameLimits } from '../lib/game'
  import type { BonusRow, ScoreboardData, SubmissionRow } from '../lib/scoring'
  import { startNarratorWatcher } from '../lib/narrator'
  import ClockDarkIcon from '../lib/icons/ClockDarkIcon.svelte'
  import ClockLightIcon from '../lib/icons/ClockLightIcon.svelte'
  import FlaggedIcon from '../lib/icons/FlaggedIcon.svelte'
  import LockDarkIcon from '../lib/icons/LockDarkIcon.svelte'
  import LockLightIcon from '../lib/icons/LockLightIcon.svelte'
  import LockWithKeyDarkIcon from '../lib/icons/LockWithKeyDarkIcon.svelte'
  import LockWithKeyLightIcon from '../lib/icons/LockWithKeyLightIcon.svelte'
  import MedalDarkIcon from '../lib/icons/MedalDarkIcon.svelte'
  import MedalLightIcon from '../lib/icons/MedalLightIcon.svelte'
  import StarDarkIcon from '../lib/icons/StarDarkIcon.svelte'
  import StarLightIcon from '../lib/icons/StarLightIcon.svelte'
  import TasksDarkIcon from '../lib/icons/TasksDarkIcon.svelte'
  import TasksLightIcon from '../lib/icons/TasksLightIcon.svelte'
  import BugReportQueue from './BugReportQueue.svelte'
  import type { HostCtx } from './host/context'
  import SectionShell from './host/SectionShell.svelte'
  import ClockSection from './host/ClockSection.svelte'
  import FlaggedSection from './host/FlaggedSection.svelte'
  import TeamsSection from './host/TeamsSection.svelte'
  import DraftHostCard from './host/DraftHostCard.svelte'
  import FrostbyteCard from './host/FrostbyteCard.svelte'
  import RosterSection from './host/RosterSection.svelte'
  import TasksSection from './host/TasksSection.svelte'
  import BonusesSection from './host/BonusesSection.svelte'
  import CaptainSection from './host/CaptainSection.svelte'
  import OnboardingSection from './host/OnboardingSection.svelte'

  let {
    supabase,
    scoreboard,
    teams,
    people,
    submissions,
    tasks,
    bonuses,
    gameStart,
    clockError,
    ended,
    limits,
    onChanged,
    onreset = null,
  }: {
    supabase: Supabase
    scoreboard: ScoreboardData | null
    teams: TeamRow[]
    people: { id: string; name: string; team_id: string | null }[]
    submissions: SubmissionRow[]
    tasks: TaskRow[]
    bonuses: BonusRow[]
    gameStart: number | null
    clockError: boolean
    ended: boolean
    limits: GameLimits | null
    onChanged: () => void | Promise<void>
    onreset?: ((message: string) => void) | null
  } = $props()

  // -------------------------------------------------------------------------
  // Host gate — code verified against the Edge Function, persisted for an hour
  // of inactivity (host.ts) so reloads and back-navigation stay unlocked.
  // -------------------------------------------------------------------------
  let unlocked = $state(getHostCode() !== null)
  let codeInput = $state('')
  let showCode = $state(false)
  let gateError = $state<string | null>(null)
  let checking = $state(false)
  let mounted = true
  onDestroy(() => {
    mounted = false
  })

  async function unlock() {
    if (!codeInput.trim() || checking) return
    const candidate = codeInput.trim()
    checking = true
    gateError = null
    try {
      await verifyHostCode(supabase, candidate)
      if (!mounted) return
      setHostCode(candidate)
      codeInput = ''
      unlocked = true
      // #40: host push follows the live code; a re-login arms it again.
      syncPushHostState(true)
    } catch (e) {
      gateError =
        e instanceof HostOpError || e instanceof Error
          ? e.message
          : "Couldn't unlock host controls."
    } finally {
      checking = false
    }
  }

  // #40: Lock is confirmed-first — the code survives until the server
  // confirms the demotion, so a failed or offline Lock keeps the panel
  // unlocked with an actionable retry instead of logging the host out while
  // the device may still receive host alerts.
  let locking = $state(false)

  async function lock() {
    if (locking) return
    locking = true
    try {
      const personId = session.personId
      if (!supabase || !personId) {
        // No session: no push lifecycle to confirm — clear and lock.
        clearHostCode()
        showCode = false
        unlocked = false
        return
      }
      const confirmed = await import('../lib/web-push').then(({ confirmHostLogout }) =>
        confirmHostLogout(supabase, personId)
      )
      if (!confirmed) {
        fail(
          'Could not end host alerts on this device. Check the connection and lock again; the panel stays unlocked until they are off.'
        )
        return
      }
      showCode = false
      unlocked = false
    } finally {
      locking = false
    }
  }

  // A host op answered 401 (host.ts already dropped the stale code): re-gate
  // instead of leaving a panel whose every action fails.
  function regate(): void {
    if (!unlocked) return
    showCode = false
    codeInput = ''
    gateError = 'Host session expired. Enter the host code again.'
    unlocked = false
    // #40: the code is server-invalid, so ending host push through the
    // player path is the best available confirmation; offline it fails and
    // the server-side deadline expires within the hour (the aligned TTL
    // enforcement) — that residual is unavoidable without a live code.
    void syncPushHostState(false).then((confirmed) => {
      if (!confirmed)
        fail(
          'Could not end host alerts on this device. Check the connection and try again; delivery also stops within an hour.'
        )
    })
  }

  // Host push delivery follows the live host code (#40): imported on demand
  // so the alert module stays out of the entry bundle. No session means the
  // lifecycle has nothing to flip yet.
  function syncPushHostState(host: boolean): Promise<boolean> {
    const personId = session.personId
    if (!supabase || !personId) return Promise.resolve(true)
    return import('../lib/web-push').then(({ syncHostPush }) =>
      syncHostPush(supabase, personId, host)
    )
  }

  $effect(() => {
    if (!unlocked) return
    return startNarratorWatcher(supabase, () => ({
      gameStart: clockError ? null : gameStart,
      ended,
    })).stop
  })

  // -------------------------------------------------------------------------
  // Shared action state (one toast area at the top of the panel) + ctx for
  // the section components.
  // -------------------------------------------------------------------------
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
        // #40: a successful host op slides the server-side host-push
        // deadline with the code. Silent on failure — the deadline simply
        // expires within the hour, which is the fail-closed behavior.
        const personId = session.personId
        if (supabase && personId)
          void import('../lib/web-push')
            .then(({ touchHostPush }) => touchHostPush(supabase, personId))
            .catch(() => {})
      } catch (e) {
        if (e instanceof HostOpError && e.status === 401) regate()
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

  const minutes = $derived(elapsedMinutes(gameStart, now))
  const activeLimits = $derived(limits ?? DEFAULT_LIMITS)
  const teamById = $derived(new Map(teams.map((t) => [t.id, t])))
  const taskById = $derived(new Map(tasks.map((t) => [t.id, t])))
  function teamLabel(teamId: string): string {
    const t = teamById.get(teamId)
    return t ? colorName(t) : 'Unknown team'
  }
  function taskTitle(taskId: string): string {
    return taskById.get(taskId)?.title ?? taskId
  }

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
      return minutes
    },
    get activeLimits() {
      return activeLimits
    },
    teamLabel,
    taskTitle,
  }

  // -------------------------------------------------------------------------
  // Setup (P-1452) data that several sections share: categories.
  // Teams/people/tasks flow in via props and refresh through onChanged().
  // -------------------------------------------------------------------------
  let categories = $state<CategoryRow[]>([])

  async function loadSetup() {
    const catsRes = await supabase.from('categories').select('*').order('display_order')
    categories = (catsRes.data ?? []) as CategoryRow[]
  }

  $effect(() => {
    loadSetup()
  })

  // Captain tools are captain-gated, not host-gated (#44): they render as
  // their own card outside the host gate and host menu, and a captain who
  // hasn't unlocked the host code never sees host chrome at all.
  const captainTeam = $derived.by(() => {
    if (!session.teamId || !session.personId) return null
    const me = people.find((p) => p.id === session.personId && p.team_id === session.teamId)
    if (!me) return null
    const team = teams.find((t) => t.id === session.teamId)
    return team?.captain_person_id === me.id ? team : null
  })

  const flaggedCount = $derived(submissions.filter((s) => s.status === 'flagged').length)

  // -------------------------------------------------------------------------
  // Nested menu (issue #7): the panel is a list of sections; each drills into
  // a focused sub-screen with its own header and back control.
  // -------------------------------------------------------------------------
  type SectionId = 'gameplay' | 'flagged' | 'teams' | 'tasks' | 'bonuses' | 'bugs'

  interface MenuEntry {
    id: SectionId
    icon: string | Component<SVGAttributes<SVGSVGElement>>
    title: string
    blurb: string
    chip?: string
  }

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const ClockIcon = $derived(darkScheme.current ? ClockDarkIcon : ClockLightIcon)
  const LockIcon = $derived(darkScheme.current ? LockDarkIcon : LockLightIcon)
  const LockWithKeyIcon = $derived(darkScheme.current ? LockWithKeyDarkIcon : LockWithKeyLightIcon)
  const MedalIcon = $derived(darkScheme.current ? MedalDarkIcon : MedalLightIcon)
  const StarIcon = $derived(darkScheme.current ? StarDarkIcon : StarLightIcon)

  const clockChip = $derived(
    clockError ? 'Clock error' : ended ? 'Ended' : gameStart == null ? 'Not started' : 'Running'
  )

  const menuEntries = $derived.by(() => {
    const entries: MenuEntry[] = [
      {
        id: 'gameplay',
        icon: ClockIcon,
        title: 'Gameplay',
        blurb: 'Game clock, scoring settings, trivia, and draft',
        chip: clockChip,
      },
      {
        id: 'flagged',
        icon: FlaggedIcon,
        title: 'Flagged for review',
        blurb: 'Approve or reject flagged submissions',
        ...(flaggedCount > 0 ? { chip: `${flaggedCount} flagged` } : {}),
      },
      {
        id: 'teams',
        icon: MedalIcon,
        title: 'Teams & Rosters',
        blurb: 'Team setup, captains, and player names',
      },
      {
        id: 'tasks',
        icon: darkScheme.current ? TasksDarkIcon : TasksLightIcon,
        title: 'Tasks & categories',
        blurb: 'Task list, points, and categories',
      },
      {
        id: 'bonuses',
        icon: StarIcon,
        title: 'Bonuses & awards',
        blurb: 'Add bonuses, voting, and awards',
      },
      { id: 'bugs', icon: '🐞', title: 'Bug reports', blurb: 'Player-submitted bug reports' },
    ]
    return entries
  })

  let section = $state<SectionId | null>(null)
  let rootEl = $state<HTMLElement | null>(null)
  let menuTitleEl = $state<HTMLHeadingElement | null>(null)

  // The back label names the view behind the section: sections only render
  // unlocked, so it is always the host menu (#44 moved the captain drill-in
  // out of the host flow).
  const backLabel = 'Host menu'

  async function openSection(id: SectionId) {
    section = id
    await tick()
    rootEl?.scrollIntoView({ block: 'start', behavior: 'auto' })
  }

  async function goBack() {
    section = null
    await tick()
    menuTitleEl?.focus({ preventScroll: true })
    rootEl?.scrollIntoView({ block: 'start', behavior: 'auto' })
  }

  const hostProps = $derived({ onChanged, ctx, wrap, fail, done })
  const sectionProps = $derived({ ...hostProps, backLabel, onback: goBack })
</script>

<section class="host-panel" aria-label="Host panel" bind:this={rootEl}>
  {#if error}<p class="error-box">{error}</p>{/if}
  {#if notice}<p class="notice">{notice}</p>{/if}

  {#if !unlocked && !captainTeam}
    <div class="card gate">
      <h2><LockWithKeyIcon /> Host panel</h2>
      <p class="muted">Enter the host code to unlock game controls.</p>
      {#if gateError}<p class="error-box">{gateError}</p>{/if}
      <div class="gate-code">
        <input
          type={showCode ? 'text' : 'password'}
          inputmode="text"
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          placeholder="Host code"
          aria-label="Host code"
          minlength="12"
          disabled={checking}
          bind:value={codeInput}
          onkeydown={(e) => e.key === 'Enter' && unlock()}
        />
        <button
          class="text-link-button"
          type="button"
          aria-pressed={showCode}
          aria-label={showCode ? 'Hide host code' : 'Show host code'}
          disabled={checking}
          onclick={() => (showCode = !showCode)}
        >
          {showCode ? 'Hide' : 'Show'}
        </button>
      </div>
      <button
        class="btn btn-primary"
        type="button"
        disabled={checking || !codeInput.trim()}
        onclick={unlock}
      >
        {checking ? 'Checking…' : 'Unlock'}
      </button>
    </div>
  {:else if !unlocked && captainTeam}
    <!-- #44: a captain who is not the host gets their card alone — no gate,
         no host menu. -->
    <CaptainSection
      {supabase}
      {teams}
      {people}
      {tasks}
      {gameStart}
      {clockError}
      {ended}
      {...hostProps}
    />
  {:else if section === null}
    <h2 class="hp-menu-title" tabindex="-1" bind:this={menuTitleEl}>Host controls</h2>
    <ul class="menu">
      {#each menuEntries as entry (entry.id)}
        <li>
          <button class="menu-row" type="button" onclick={() => void openSection(entry.id)}>
            {#if typeof entry.icon === 'string'}
              <span class="menu-icon">{entry.icon}</span>
            {:else}
              <entry.icon class="menu-icon" />
            {/if}
            <span class="menu-text">
              <span class="menu-title">{entry.title}</span>
              <span class="menu-blurb">{entry.blurb}</span>
            </span>
            {#if entry.chip}<span class="menu-chip">{entry.chip}</span>{/if}
            <span class="menu-chevron" aria-hidden="true">›</span>
          </button>
        </li>
      {/each}
    </ul>
    <button class="btn btn-sm btn-secondary lock" type="button" disabled={locking} onclick={lock}>
      {locking ? 'Locking…' : 'Lock host panel'}
    </button>
    {#if captainTeam}
      <!-- #44: the host menu no longer contains captain tools; the captain
           card renders beside it, only for captains. -->
      <CaptainSection
        {supabase}
        {teams}
        {people}
        {tasks}
        {gameStart}
        {clockError}
        {ended}
        {...hostProps}
      />
    {/if}
  {:else if section === 'gameplay'}
    <SectionShell title="Gameplay" {backLabel} onback={goBack}>
      {#snippet icon()}
        <ClockIcon />
      {/snippet}
      <ClockSection {supabase} {gameStart} {clockError} {ended} {limits} {onreset} {...hostProps} />
      <FrostbyteCard {supabase} {gameStart} {...hostProps} />
      <DraftHostCard {supabase} />
      <OnboardingSection {supabase} {teams} {people} {...hostProps} />
    </SectionShell>
  {:else if section === 'flagged'}
    <FlaggedSection {supabase} {submissions} {...sectionProps} />
  {:else if section === 'teams'}
    <SectionShell title="Teams & Rosters" {backLabel} onback={goBack}>
      {#snippet icon()}
        <MedalIcon />
      {/snippet}
      <TeamsSection {supabase} {teams} {people} {...hostProps} />
      <RosterSection {supabase} {people} {...hostProps} />
    </SectionShell>
  {:else if section === 'tasks'}
    <TasksSection {supabase} {tasks} {categories} reloadSetup={loadSetup} {...sectionProps} />
  {:else if section === 'bonuses'}
    <BonusesSection {supabase} {teams} {people} {submissions} {tasks} {bonuses} {...sectionProps} />
  {:else if section === 'bugs'}
    <SectionShell title="🐞 Bug reports" {backLabel} onback={goBack}>
      <BugReportQueue
        {supabase}
        teamLabel={(id) => teamLabel(id)}
        taskLabel={(id) => taskTitle(id)}
      />
    </SectionShell>
  {/if}
</section>

<style>
  .gate-code {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 0.75rem;
  }

  .gate-code input {
    flex: 1;
    min-width: 0;
  }
</style>
