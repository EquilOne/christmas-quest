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
  import CaptainBadgeDarkIcon from '../lib/icons/CaptainBadgeDarkIcon.svelte'
  import CaptainBadgeLightIcon from '../lib/icons/CaptainBadgeLightIcon.svelte'
  import ClockDarkIcon from '../lib/icons/ClockDarkIcon.svelte'
  import ClockLightIcon from '../lib/icons/ClockLightIcon.svelte'
  import FlaggedIcon from '../lib/icons/FlaggedIcon.svelte'
  import LockDarkIcon from '../lib/icons/LockDarkIcon.svelte'
  import LockLightIcon from '../lib/icons/LockLightIcon.svelte'
  import LockWithKeyDarkIcon from '../lib/icons/LockWithKeyDarkIcon.svelte'
  import LockWithKeyLightIcon from '../lib/icons/LockWithKeyLightIcon.svelte'
  import MedalDarkIcon from '../lib/icons/MedalDarkIcon.svelte'
  import MedalLightIcon from '../lib/icons/MedalLightIcon.svelte'
  import RosterDarkIcon from '../lib/icons/RosterDarkIcon.svelte'
  import RosterLightIcon from '../lib/icons/RosterLightIcon.svelte'
  import ElfDarkIcon from '../lib/icons/ElfDarkIcon.svelte'
  import ElfLightIcon from '../lib/icons/ElfLightIcon.svelte'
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
    } catch (e) {
      gateError =
        e instanceof HostOpError || e instanceof Error
          ? e.message
          : "Couldn't unlock host controls."
    } finally {
      checking = false
    }
  }

  function lock() {
    clearHostCode()
    showCode = false
    unlocked = false
  }

  // A host op answered 401 (host.ts already dropped the stale code): re-gate
  // instead of leaving a panel whose every action fails.
  function regate(): void {
    if (!unlocked) return
    showCode = false
    codeInput = ''
    gateError = 'Host session expired. Enter the host code again.'
    unlocked = false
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

  // Captain tools section is captain-gated, not host-gated: a captain who
  // isn't the host still reaches their card.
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
  type SectionId =
    | 'clock'
    | 'flagged'
    | 'teams'
    | 'roster'
    | 'onboarding'
    | 'tasks'
    | 'bonuses'
    | 'bugs'
    | 'captain'

  interface MenuEntry {
    id: SectionId
    icon: string | Component<SVGAttributes<SVGSVGElement>>
    title: string
    blurb: string
    chip?: string
  }

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const CaptainBadgeIcon = $derived(
    darkScheme.current ? CaptainBadgeDarkIcon : CaptainBadgeLightIcon
  )
  const ClockIcon = $derived(darkScheme.current ? ClockDarkIcon : ClockLightIcon)
  const LockIcon = $derived(darkScheme.current ? LockDarkIcon : LockLightIcon)
  const LockWithKeyIcon = $derived(darkScheme.current ? LockWithKeyDarkIcon : LockWithKeyLightIcon)
  const MedalIcon = $derived(darkScheme.current ? MedalDarkIcon : MedalLightIcon)
  const RosterIcon = $derived(darkScheme.current ? RosterDarkIcon : RosterLightIcon)
  const ElfIcon = $derived(darkScheme.current ? ElfDarkIcon : ElfLightIcon)
  const StarIcon = $derived(darkScheme.current ? StarDarkIcon : StarLightIcon)

  const clockChip = $derived(
    clockError ? 'Clock error' : ended ? 'Ended' : gameStart == null ? 'Not started' : 'Running'
  )

  const menuEntries = $derived.by(() => {
    const entries: MenuEntry[] = [
      {
        id: 'clock',
        icon: ClockIcon,
        title: 'Game clock',
        blurb: 'Start & stop, time limits, new game',
        chip: clockChip,
      },
      {
        id: 'flagged',
        icon: FlaggedIcon,
        title: 'Flagged for review',
        blurb: 'Approve or reject flagged submissions',
        ...(flaggedCount > 0 ? { chip: `${flaggedCount} flagged` } : {}),
      },
      { id: 'teams', icon: MedalIcon, title: 'Teams & captains', blurb: 'Teams and captains' },
      { id: 'roster', icon: RosterIcon, title: 'Roster', blurb: 'Join names' },
      {
        id: 'onboarding',
        icon: ElfIcon,
        title: 'Trivia & captains',
        blurb: 'Trivia scores, captain selection, pool, small-team flags',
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
    if (captainTeam) {
      entries.push({
        id: 'captain',
        icon: CaptainBadgeIcon,
        title: 'Captain tools',
        blurb: 'Rename team, submit for teammates',
        chip: captainTeam.name || teamLabel(captainTeam.id),
      })
    }
    return entries
  })

  let section = $state<SectionId | null>(null)
  let rootEl = $state<HTMLElement | null>(null)
  let menuTitleEl = $state<HTMLHeadingElement | null>(null)

  // The back label names the view behind the section: the menu, or the gate
  // when a non-host captain drilled in.
  const backLabel = $derived(unlocked ? 'Host menu' : 'Host panel')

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

  const sectionProps = $derived({ onChanged, ctx, wrap, fail, done, backLabel, onback: goBack })
</script>

<section class="host-panel" aria-label="Host panel" bind:this={rootEl}>
  {#if error}<p class="error-box">{error}</p>{/if}
  {#if notice}<p class="notice">{notice}</p>{/if}

  {#if !unlocked}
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
    {#if captainTeam}
      {#if section === 'captain'}
        <CaptainSection
          {supabase}
          {teams}
          {people}
          {tasks}
          {gameStart}
          {clockError}
          {ended}
          {...sectionProps}
        />
      {:else}
        <ul class="menu">
          <li>
            <button class="menu-row" type="button" onclick={() => void openSection('captain')}>
              <CaptainBadgeIcon class="menu-icon" />
              <span class="menu-text">
                <span class="menu-title">Captain tools</span>
                <span class="menu-blurb">Rename team, submit for teammates</span>
              </span>
              <span class="menu-chevron" aria-hidden="true">›</span>
            </button>
          </li>
        </ul>
      {/if}
    {/if}
  {:else if section === null}
    <h2 class="hp-menu-title" tabindex="-1" bind:this={menuTitleEl}>Host controls</h2>
    <DraftHostCard {supabase} />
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
    <button class="btn btn-sm btn-secondary lock" type="button" onclick={lock}>
      <LockIcon /> Lock host panel
    </button>
  {:else if section === 'clock'}
    <ClockSection
      {supabase}
      {gameStart}
      {clockError}
      {ended}
      {limits}
      {onreset}
      {...sectionProps}
    />
  {:else if section === 'flagged'}
    <FlaggedSection {supabase} {submissions} {...sectionProps} />
  {:else if section === 'teams'}
    <TeamsSection {supabase} {teams} {people} {...sectionProps} />
  {:else if section === 'roster'}
    <RosterSection {supabase} {people} reloadSetup={loadSetup} {...sectionProps} />
  {:else if section === 'onboarding'}
    <OnboardingSection {supabase} {teams} {people} {...sectionProps} />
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
  {:else if section === 'captain' && captainTeam}
    <CaptainSection
      {supabase}
      {teams}
      {people}
      {tasks}
      {gameStart}
      {clockError}
      {ended}
      {...sectionProps}
    />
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
