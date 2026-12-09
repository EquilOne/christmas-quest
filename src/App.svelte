<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'
  import { supabase, ENV_MISSING } from './lib/supabase'
  import { session, setSession, clearSession } from './lib/session.svelte'
  import { clearHostCode } from './lib/host'
  import { fetchTeam } from './lib/join'
  import type { BugReportScreen } from './lib/bugReports'
  import type { TaskRow, TeamInfo } from './lib/config'
  import FeedDarkIcon from './lib/icons/FeedDarkIcon.svelte'
  import FeedLightIcon from './lib/icons/FeedLightIcon.svelte'
  import GearDarkIcon from './lib/icons/GearDarkIcon.svelte'
  import GearLightIcon from './lib/icons/GearLightIcon.svelte'
  import HourglassDarkIcon from './lib/icons/HourglassDarkIcon.svelte'
  import HourglassLightIcon from './lib/icons/HourglassLightIcon.svelte'
  import MapDarkIcon from './lib/icons/MapDarkIcon.svelte'
  import MapLightIcon from './lib/icons/MapLightIcon.svelte'
  import TasksDarkIcon from './lib/icons/TasksDarkIcon.svelte'
  import TasksLightIcon from './lib/icons/TasksLightIcon.svelte'
  import TrophyDarkIcon from './lib/icons/TrophyDarkIcon.svelte'
  import TrophyLightIcon from './lib/icons/TrophyLightIcon.svelte'
  import WarningDarkIcon from './lib/icons/WarningDarkIcon.svelte'
  import WarningLightIcon from './lib/icons/WarningLightIcon.svelte'
  import Join from './screens/Join.svelte'
  import TaskList from './screens/TaskList.svelte'
  import TaskDetail from './screens/TaskDetail.svelte'
  import Feed from './screens/Feed.svelte'
  import Scoreboard from './screens/Scoreboard.svelte'
  import BugReportDialog from './screens/BugReportDialog.svelte'

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const TasksIcon = $derived(darkScheme.current ? TasksDarkIcon : TasksLightIcon)
  const FeedIcon = $derived(darkScheme.current ? FeedDarkIcon : FeedLightIcon)
  const MapIcon = $derived(darkScheme.current ? MapDarkIcon : MapLightIcon)
  const TrophyIcon = $derived(darkScheme.current ? TrophyDarkIcon : TrophyLightIcon)
  const GearIcon = $derived(darkScheme.current ? GearDarkIcon : GearLightIcon)
  const HourglassIcon = $derived(darkScheme.current ? HourglassDarkIcon : HourglassLightIcon)
  const WarningIcon = $derived(darkScheme.current ? WarningDarkIcon : WarningLightIcon)

  let screen = $state<'list' | 'detail' | 'feed' | 'scoreboard' | 'map'>('list')
  let currentTask = $state<TaskRow | null>(null)
  // Issue #4: where the task list was scrolled (and which card was tapped)
  // when a task was opened, restored on back; null when entering from the map.
  let savedListScroll = $state<number | null>(null)
  let savedListTaskId = $state<string | null>(null)
  let team = $state<TeamInfo | null>(null)
  let teamLoadFailed = $state(false)
  let reportDialog = $state<ReturnType<typeof BugReportDialog>>()

  let hostSetup = $state(false)

  const joined = $derived(Boolean(session.teamId && session.personName))

  $effect(() => {
    if (!session.teamId || team || teamLoadFailed) return
    const teamId = session.teamId
    fetchTeam(teamId).then((r) => {
      if (session.teamId !== teamId) return
      if (r.status === 'ok') team = r.team
      else if (r.status === 'missing') clearSession()
      else teamLoadFailed = true
    })
  })

  function handleJoined(t: TeamInfo, personName: string) {
    team = t
    setSession({
      teamCode: t.join_code,
      teamId: t.id,
      personName,
    })
  }

  function signOut() {
    clearSession()
    team = null
    teamLoadFailed = false
    currentTask = null
    screen = 'list'
  }

  function exitHostSetup() {
    clearHostCode()
    hostSetup = false
  }

  function openTask(task: TaskRow) {
    if (screen === 'list') {
      savedListScroll = window.scrollY
      savedListTaskId = task.id
    } else {
      // Opened from the map: there is no list position to come back to.
      savedListScroll = null
      savedListTaskId = null
    }
    currentTask = task
    screen = 'detail'
    // A pushed screen starts at the top, like a native drill-down.
    window.scrollTo(0, 0)
  }

  function closeTask() {
    // The list remounts while loading; start at the top, then TaskList's
    // restore effect jumps to the saved position once content lands.
    window.scrollTo(0, 0)
    screen = 'list'
    currentTask = null
  }

  function toFeed() {
    screen = 'feed'
    currentTask = null
  }

  function toScoreboard() {
    screen = 'scoreboard'
    currentTask = null
  }

  function toMap() {
    screen = 'map'
    currentTask = null
  }

  function restoreDone() {
    savedListScroll = null
    savedListTaskId = null
  }

  function toTasks() {
    restoreDone()
    screen = 'list'
    currentTask = null
  }

  function reportBug(reportScreen: BugReportScreen, trigger: HTMLElement) {
    const task = reportScreen === 'task_detail' ? currentTask : null
    void reportDialog?.open({
      screen: reportScreen,
      taskId: task?.id ?? null,
      taskTitle: task?.title,
      teamId: joined ? session.teamId : null,
      reporterName: joined ? session.personName : null,
    }, trigger)
  }
</script>

{#snippet reportButton(reportScreen: BugReportScreen)}
  <button class="report-button" type="button" aria-haspopup="dialog" onclick={(event) => reportBug(reportScreen, event.currentTarget)}>
    Report a bug
  </button>
{/snippet}

{#if joined && team && screen !== 'detail'}
  <div class="top-bar">
    <div class="brand">
      <img class="brand-mark" src="{import.meta.env.BASE_URL}cq_logo.webp" width="30" height="30" alt="" />
      <span class="brand-name">Christmas Quest</span>
      <span class="brand-badge">Dec 23</span>
    </div>
    <span class="spacer"></span>
    <button class="top-action" type="button" onclick={signOut}>Switch team</button>
  </div>
{/if}

{#if ENV_MISSING}
  <main class="screen">
    <div class="card center">
      <h1><GearIcon /> Setup needed</h1>
      <p class="muted">
        The app isn't configured yet. Add <code>VITE_SUPABASE_URL</code> and
        <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> to a <code>.env</code> file (see
        <code>.env.example</code>), then reload.
      </p>
    </div>
  </main>
{:else if !joined}
  {#if hostSetup}
    <button class="btn btn-secondary" type="button" onclick={exitHostSetup}>← Back to join</button>
    <Scoreboard supabase={supabase!} setup />
  {:else}
    <Join supabase={supabase!} onjoined={handleJoined} />
    <button class="btn btn-secondary" type="button" onclick={() => (hostSetup = true)}>Host setup</button>
  {/if}
  <div class="report-footer">{@render reportButton(hostSetup ? 'scoreboard' : 'join')}</div>
{:else if !team}
  <main class="screen">
    <div class="card center">
      {#if teamLoadFailed}
        <h1><WarningIcon /> Connection trouble</h1>
        <p class="muted">Couldn't load your team. Check your connection and try again.</p>
        <button class="btn btn-secondary" type="button" onclick={() => (teamLoadFailed = false)}>
          Retry
        </button>
      {:else}
        <h1><HourglassIcon /> One moment…</h1>
        <p class="muted">Loading your team…</p>
      {/if}
      {@render reportButton('team_load')}
    </div>
  </main>
{:else if screen === 'detail' && currentTask}
  <TaskDetail
    supabase={supabase!}
    team={team!}
    task={currentTask}
    personName={session.personName!}
    onclose={closeTask}
    onreport={(trigger) => reportBug('task_detail', trigger)}
  />
{:else if screen === 'feed'}
  <Feed supabase={supabase!} />
{:else if screen === 'scoreboard'}
  <div class="screen-body">
    <Scoreboard supabase={supabase!} />
  </div>
{:else if screen === 'map'}
  <div class="screen-body">
    {#await import('./screens/Map.svelte')}
      <p class="muted">Loading map…</p>
    {:then { default: MapScreen }}
      <MapScreen supabase={supabase!} />
    {:catch}
      <p class="error-box">Couldn't load the map. Reload and try again.</p>
    {/await}
  </div>
{:else}
  <div class="screen-body">
    <TaskList
      supabase={supabase!}
      team={team!}
      personName={session.personName!}
      savedScroll={savedListScroll}
      savedTaskId={savedListTaskId}
      onrestored={restoreDone}
      onopen={openTask}
      onsignout={signOut}
    />
  </div>
{/if}

{#if joined && team && screen !== 'detail'}
  <div class="bottom-nav">
    <nav class="nav-links" aria-label="Main">
      <button class="nav-item" class:active={screen === 'list'} aria-current={screen === 'list' ? 'page' : undefined} type="button" onclick={toTasks}>
        <TasksIcon class="nav-icon" /><span>Tasks</span>
      </button>
      <button class="nav-item" class:active={screen === 'feed'} aria-current={screen === 'feed' ? 'page' : undefined} type="button" onclick={toFeed}>
        <FeedIcon class="nav-icon" /><span>Feed</span>
      </button>
      <button class="nav-item" class:active={screen === 'map'} aria-current={screen === 'map' ? 'page' : undefined} type="button" onclick={toMap}>
        <MapIcon class="nav-icon" /><span>Map</span>
      </button>
      <button class="nav-item" class:active={screen === 'scoreboard'} aria-current={screen === 'scoreboard' ? 'page' : undefined} type="button" onclick={toScoreboard}>
        <TrophyIcon class="nav-icon" /><span>Scoreboard</span>
      </button>
    </nav>
    {@render reportButton(screen === 'list' ? 'tasks' : screen)}
  </div>
{/if}

{#if supabase}
  <BugReportDialog {supabase} bind:this={reportDialog} />
{/if}

<style>
  .screen {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    padding: 24px 16px;
    padding-top: max(24px, env(safe-area-inset-top));
    padding-bottom: max(24px, env(safe-area-inset-bottom));
  }

  .center {
    text-align: center;
  }

  .center h1 {
    margin-bottom: 8px;
  }

  .screen-body {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding-bottom: calc(84px + env(safe-area-inset-bottom));
  }

  .nav-links {
    flex: 1;
    display: flex;
    min-width: 0;
    gap: 2px;
  }

  .report-footer {
    text-align: center;
    padding: 8px 0 max(8px, env(safe-area-inset-bottom));
  }

  .report-button {
    min-height: 48px;
    min-width: var(--target-size);
    padding: 4px 12px;
    background: transparent;
    color: var(--muted);
    border: 0;
    border-radius: 10px;
    font-size: 0.8rem;
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .bottom-nav .report-button {
    width: auto;
    padding: 6px 8px;
    font-size: 0.72rem;
    align-self: center;
    text-decoration: none;
    border-radius: 12px;
  }

  .bottom-nav .report-button:hover {
    color: var(--text);
  }
</style>
