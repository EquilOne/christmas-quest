<script lang="ts">
  import './host/host.css'
  import { colorName, type CategoryRow, type TeamRow, type TaskRow } from '../lib/config'
  import type { Supabase } from '../lib/supabase'
  import type { Database } from '../lib/database.types'
  import { session } from '../lib/session.svelte'
  import {
    verifyHostCode,
    getHostCode,
    setHostCode,
    clearHostCode,
    HostOpError,
  } from '../lib/host'
  import { onDestroy, tick } from 'svelte'
  import { DEFAULT_LIMITS, elapsedMinutes } from '../lib/game'
  import type { BonusRow, ScoreboardData, SubmissionRow } from '../lib/scoring'
  import { startNarratorWatcher } from '../lib/narrator'
  import BugReportQueue from './BugReportQueue.svelte'
  import type { HostCtx } from './host/context'
  import SectionShell from './host/SectionShell.svelte'
  import ClockSection from './host/ClockSection.svelte'
  import FlaggedSection from './host/FlaggedSection.svelte'
  import TeamsSection from './host/TeamsSection.svelte'
  import RosterSection from './host/RosterSection.svelte'
  import TasksSection from './host/TasksSection.svelte'
  import BonusesSection from './host/BonusesSection.svelte'
  import CaptainSection from './host/CaptainSection.svelte'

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
    limits: { soft: number; hard: number } | null
    onChanged: () => void | Promise<void>
  } = $props()

  // -------------------------------------------------------------------------
  // Host gate — code verified against the Edge Function, kept in sessionStorage.
  // -------------------------------------------------------------------------
  let unlocked = $state(getHostCode() !== null)
  let codeInput = $state('')
  let gateError = $state<string | null>(null)
  let checking = $state(false)
  let mounted = true
  onDestroy(() => { mounted = false })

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
      gateError = e instanceof HostOpError || e instanceof Error ? e.message : "Couldn't unlock host controls."
    } finally {
      checking = false
    }
  }

  function lock() {
    clearHostCode()
    unlocked = false
  }

  $effect(() => {
    if (!unlocked) return
    return startNarratorWatcher(supabase, () => ({ gameStart: clockError ? null : gameStart, ended })).stop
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
  // Setup (P-1452) data that several sections share: categories, pairs, the
  // free-name setting. Teams/people/tasks flow in via props and refresh
  // through onChanged().
  // -------------------------------------------------------------------------
  let categories = $state<CategoryRow[]>([])
  let pairs = $state<Database['public']['Tables']['player_pairs']['Row'][]>([])
  let allowFreeNames = $state(false)

  async function loadSetup() {
    const [catsRes, pairsRes, gsRes] = await Promise.all([
      supabase.from('categories').select('*').order('display_order'),
      supabase.from('player_pairs').select('*').order('created_at'),
      supabase.from('game_state').select('allow_free_names').limit(1).maybeSingle(),
    ])
    categories = (catsRes.data ?? []) as CategoryRow[]
    pairs = pairsRes.data ?? []
    allowFreeNames = Boolean(gsRes.data?.allow_free_names)
  }

  $effect(() => {
    loadSetup()
  })

  // Captain tools section is captain-gated, not host-gated: a captain who
  // isn't the host still reaches their card.
  const captainTeam = $derived.by(() => {
    if (!session.teamId || !session.personName) return null
    const me = people.find((p) => p.name === session.personName && p.team_id === session.teamId)
    if (!me) return null
    const team = teams.find((t) => t.id === session.teamId)
    return team?.captain_person_id === me.id ? team : null
  })

  const flaggedCount = $derived(submissions.filter((s) => s.status === 'flagged').length)

  // -------------------------------------------------------------------------
  // Nested menu (issue #7): the panel is a list of sections; each drills into
  // a focused sub-screen with its own header and back control.
  // -------------------------------------------------------------------------
  type SectionId = 'clock' | 'flagged' | 'teams' | 'roster' | 'tasks' | 'bonuses' | 'bugs' | 'captain'

  interface MenuEntry {
    id: SectionId
    icon: string
    title: string
    blurb: string
    chip?: string
  }

  const clockChip = $derived(
    clockError ? 'Clock error' : ended ? 'Ended' : gameStart == null ? 'Not started' : 'Running',
  )

  const menuEntries = $derived.by(() => {
    const entries: MenuEntry[] = [
      { id: 'clock', icon: '⏱', title: 'Game clock', blurb: 'Start & stop, time limits, new game', chip: clockChip },
      { id: 'flagged', icon: '🚩', title: 'Flagged for review', blurb: 'Approve or reject flagged submissions', ...(flaggedCount > 0 ? { chip: `${flaggedCount} flagged` } : {}) },
      { id: 'teams', icon: '🎖', title: 'Teams & captains', blurb: 'Teams, join codes, and captains' },
      { id: 'roster', icon: '🙋', title: 'Roster & pairs', blurb: 'Join names, mom/kid pairs, free names' },
      { id: 'tasks', icon: '📝', title: 'Tasks & categories', blurb: 'Task list, points, and categories' },
      { id: 'bonuses', icon: '⭐', title: 'Bonuses & awards', blurb: 'Add bonuses, voting, and awards' },
      { id: 'bugs', icon: '🐞', title: 'Bug reports', blurb: 'Player-submitted bug reports' },
    ]
    if (captainTeam) {
      entries.push({
        id: 'captain',
        icon: '🧑‍✈️',
        title: 'Captain tools',
        blurb: 'Rename team, assign, submit for teammates',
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
      <h2>🔐 Host panel</h2>
      <p class="muted">Enter the host code to unlock game controls.</p>
      {#if gateError}<p class="error-box">{gateError}</p>{/if}
      <div class="gate-row">
        <input
          type="password"
          inputmode="text"
          autocomplete="off"
          placeholder="Host code"
          aria-label="Host code"
          minlength="12"
          disabled={checking}
          bind:value={codeInput}
          onkeydown={(e) => e.key === 'Enter' && unlock()}
        />
        <button class="btn btn-sm btn-primary" type="button" disabled={checking || !codeInput.trim()} onclick={unlock}>
          {checking ? 'Checking…' : 'Unlock'}
        </button>
      </div>
    </div>
    {#if captainTeam}
      {#if section === 'captain'}
        <CaptainSection
          {supabase}
          {teams}
          {people}
          {tasks}
          {pairs}
          {gameStart}
          {clockError}
          {ended}
          {...sectionProps}
        />
      {:else}
        <ul class="menu">
          <li>
            <button class="menu-row" type="button" onclick={() => void openSection('captain')}>
              <span class="menu-icon">🧑‍✈️</span>
              <span class="menu-text">
                <span class="menu-title">Captain tools</span>
                <span class="menu-blurb">Rename team, assign, submit for teammates</span>
              </span>
              <span class="menu-chevron" aria-hidden="true">›</span>
            </button>
          </li>
        </ul>
      {/if}
    {/if}
  {:else if section === null}
    <h2 class="hp-menu-title" tabindex="-1" bind:this={menuTitleEl}>Host controls</h2>
    <ul class="menu">
      {#each menuEntries as entry (entry.id)}
        <li>
          <button class="menu-row" type="button" onclick={() => void openSection(entry.id)}>
            <span class="menu-icon">{entry.icon}</span>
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
    <button class="btn btn-sm btn-secondary lock" type="button" onclick={lock}>🔒 Lock host panel</button>
  {:else if section === 'clock'}
    <ClockSection {supabase} {gameStart} {clockError} {ended} {limits} {...sectionProps} />
  {:else if section === 'flagged'}
    <FlaggedSection {supabase} {submissions} {...sectionProps} />
  {:else if section === 'teams'}
    <TeamsSection {supabase} {teams} {people} {...sectionProps} />
  {:else if section === 'roster'}
    <RosterSection {supabase} {people} {pairs} {allowFreeNames} reloadSetup={loadSetup} {...sectionProps} />
  {:else if section === 'tasks'}
    <TasksSection {supabase} {tasks} {categories} reloadSetup={loadSetup} {...sectionProps} />
  {:else if section === 'bonuses'}
    <BonusesSection {supabase} {teams} {people} {submissions} {tasks} {bonuses} {scoreboard} {clockError} {...sectionProps} />
  {:else if section === 'bugs'}
    <SectionShell title="🐞 Bug reports" {backLabel} onback={goBack}>
      <BugReportQueue {supabase} teamLabel={(id) => teamLabel(id)} taskLabel={(id) => taskTitle(id)} />
    </SectionShell>
  {:else if section === 'captain' && captainTeam}
    <CaptainSection
      {supabase}
      {teams}
      {people}
      {tasks}
      {pairs}
      {gameStart}
      {clockError}
      {ended}
      {...sectionProps}
    />
  {/if}
</section>
<<<<<<< HEAD
=======

<style>
  .host-panel {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
    padding-bottom: max(24px, env(safe-area-inset-bottom));
    container: host / inline-size;
  }

  /* Wide container: host cards flow into 2 columns on desktop. */
  @container host (min-width: 44rem) {
    .host-panel {
      display: grid;
      grid-template-columns: 1fr 1fr;
      align-content: start;
    }
  }

  .host-panel h2 {
    margin-bottom: 8px;
  }

  .sub {
    font-size: 0.8rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 14px 0 6px;
    font-weight: 800;
  }

  .gate input,
  .host-panel input,
  .host-panel select,
  .host-panel textarea {
    width: 100%;
    min-height: 48px;
    padding: 0 14px;
    border: 2px solid var(--border);
    border-radius: 12px;
    background: var(--card);
    color: var(--text);
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }

  .host-panel textarea {
    padding: 10px 12px;
    min-height: 88px;
  }

  .gate input:focus,
  .host-panel input:focus,
  .host-panel select:focus,
  .host-panel textarea:focus {
    border-color: var(--green);
    outline: none;
    box-shadow: 0 0 0 3px light-dark(rgb(20 83 45 / 0.15), rgb(34 197 94 / 0.25));
  }

  .gate-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .gate-row input {
    flex: 1;
    min-width: 0;
  }

  .gate-row .btn {
    width: auto;
    min-width: 110px;
  }

  .notice {
    background: var(--success-bg);
    color: var(--success-text);
    border: 1px solid var(--success-text);
    border-radius: 12px;
    padding: 12px 16px;
    font-weight: 600;
    margin: 0;
    text-wrap: pretty;
  }

  .flagged-row,
  .bonus-row,
  .captain-row,
  .assign-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 0;
    border-bottom: 1px dashed var(--border);
    flex-wrap: wrap;
  }

  .flagged-row:last-child,
  .bonus-row:last-child,
  .captain-row:last-child,
  .assign-row:last-child {
    border-bottom: none;
  }

  .flagged-info,
  .bonus-info {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 140px;
  }

  .thumb {
    width: 72px;
    height: 72px;
    object-fit: cover;
    border-radius: 10px;
    background: #000;
    aspect-ratio: 1;
    max-inline-size: 100%;
    block-size: auto;
  }

  .flagged-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .flagged-actions .btn {
    width: auto;
    min-height: 48px;
    padding: 0 16px;
    font-size: 0.95rem;
  }

  .captain-row select {
    flex: 1;
    min-width: 0;
  }

  .captain-row .btn {
    width: auto;
    min-height: 48px;
    padding: 0 16px;
  }

  .dot {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .team-name {
    font-weight: 700;
    flex: 1;
    min-width: 0;
    overflow-wrap: break-word;
  }

  .tiny {
    font-size: 0.8rem;
    text-wrap: pretty;
  }

  .center {
    text-align: center;
  }

  .two-col {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .two-col > * {
    flex: 1 1 8rem;
    min-width: 0;
  }

  .select-field {
    display: grid;
    min-width: 0;
    gap: 4px;
    font-size: 0.9rem;
    font-weight: 600;
  }

  .limit-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .pending {
    margin: 4px 0 10px;
    padding-left: 20px;
    font-size: 0.9rem;
    text-wrap: pretty;
  }

  .task-edit {
    border-bottom: 1px dashed var(--border);
    padding: 8px 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .task-edit:last-child {
    border-bottom: none;
  }

  .task-edit-toggle {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    background: none;
    border: none;
    color: var(--text);
    padding: 6px 4px;
    min-height: var(--target-size);
    font-weight: 600;
    text-align: left;
    border-radius: 8px;
  }

  .custom-points {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 48px;
    flex-wrap: wrap;
  }

  .custom-points input {
    width: auto;
    min-height: auto;
  }

  .preview img,
  .preview video {
    width: 100%;
    max-height: 30dvh;
    object-fit: contain;
    border-radius: 12px;
    background: #000;
    aspect-ratio: 4 / 3;
    max-inline-size: 100%;
    block-size: auto;
  }

  .lock {
    margin-top: 4px;
  }

  .setup-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 0;
    flex-wrap: wrap;
  }

  .setup-row > span:first-child {
    flex: 1;
    min-width: 0;
    overflow-wrap: break-word;
  }

  .setup-row input[type='text'],
  .setup-row input[type='number'],
  .setup-row select,
  .setup-row textarea {
    min-height: var(--target-size);
    padding: 0 10px;
    border: 2px solid var(--border);
    border-radius: 10px;
    background: var(--card);
    color: var(--text);
    flex: 1;
    min-width: 0;
  }

  .setup-row textarea {
    padding: 8px 10px;
    font-family: ui-monospace, monospace;
    font-size: 0.8rem;
    width: 100%;
    flex: 1 1 100%;
  }

  .setup-row button {
    flex-shrink: 0;
    min-height: var(--target-size);
    min-width: var(--target-size);
  }

  .color-input {
    width: 44px;
    height: 44px;
    padding: 2px;
    border: 2px solid var(--border);
    border-radius: 10px;
    background: var(--card);
    flex-shrink: 0;
  }

  .order-input {
    max-width: 84px;
  }

  .code-chip {
    font-weight: 700;
    letter-spacing: 0.1em;
    font-variant-numeric: tabular-nums;
  }

  .team-count {
    min-width: 1.5em;
    text-align: center;
  }

  .task-line {
    flex: 1;
    min-width: 140px;
  }
</style>
>>>>>>> 34d8a00 (feat(ui): refresh mobile-first design system with dark mode)
