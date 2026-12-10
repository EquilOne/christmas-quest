<script lang="ts">
  import { tick } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { supabase, ENV_MISSING } from './lib/supabase'
  import { session, setSession, clearSession } from './lib/session.svelte'
  import { clearHostCode } from './lib/host'
  import { fetchTeam } from './lib/join'
  import type { BugReportScreen } from './lib/bugReports'
  import type { TaskRow, TeamInfo } from './lib/config'
  import CaptainBadgeDarkIcon from './lib/icons/CaptainBadgeDarkIcon.svelte'
  import CaptainBadgeLightIcon from './lib/icons/CaptainBadgeLightIcon.svelte'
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
  const CaptainBadgeIcon = $derived(darkScheme.current ? CaptainBadgeDarkIcon : CaptainBadgeLightIcon)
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
  let viewportHeight = $state(0)
  let topBarHeight = $state(0)
  let bottomNavHeight = $state(0)

  let hostSetup = $state(false)
  let hostSetupButton = $state<HTMLButtonElement>()
  let exitHostSetupButton = $state<HTMLButtonElement>()

  // P-1518: joining stores {personId, personName} with no team yet — pool
  // players wait on the welcome flow's pool card until the host draft seats
  // them (people.team_id).
  const joined = $derived(Boolean(session.personId))
  const showShell = $derived(joined && team !== null && screen !== 'detail')
  const pinNav = $derived(bottomNavHeight > 0 && bottomNavHeight <= viewportHeight * 0.4)
  const pinHeader = $derived(
    topBarHeight > 0 && topBarHeight + bottomNavHeight <= viewportHeight * 0.45,
  )

  $effect(() => {
    // Host setup unmounts both bars — drop their scroll-padding vars so focus
    // scrolling doesn't chase a nav that is no longer on the page.
    if (!showShell || hostSetup) return
    const root = document.documentElement.style
    if (pinHeader) root.setProperty('--top-bar-height', `${topBarHeight}px`)
    if (pinNav) root.setProperty('--bottom-nav-height', `${bottomNavHeight}px`)
    return () => {
      root.removeProperty('--top-bar-height')
      root.removeProperty('--bottom-nav-height')
    }
  })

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

  // Boot resync: the stored person must still exist (a reset wipes people);
  // name and team come back from the server, so a rename or a draft that
  // happened elsewhere lands here too.
  let resyncedFor: string | null = null
  $effect(() => {
    const pid = session.personId
    if (!pid || resyncedFor === pid) return
    resyncedFor = pid
    void (async () => {
      const { data, error } = await supabase!
        .from('people')
        .select('name, team_id')
        .eq('id', pid)
        .maybeSingle()
      if (session.personId !== pid) return
      if (error) return // offline — keep the stored session, retry on reload
      if (!data) {
        clearSession()
        return
      }
      syncPerson(data.name, data.team_id)
    })()
  })

  // Draft/roster changes stream in: a pool player's card moves the moment
  // the host seats them (and renames/unseats land live).
  function syncPerson(personName: string, teamId: string | null) {
    setSession({ personName, teamId })
    if (teamId === null) {
      team = null
      teamLoadFailed = false
      screen = 'list'
      currentTask = null
    } else if (team && team.id !== teamId) {
      team = null
    }
  }

  $effect(() => {
    const pid = session.personId
    if (!pid) return
    const channel = supabase!
      .channel(`pool:${pid}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'people', filter: `id=eq.${pid}` },
        (payload) => {
          const p = payload.new as { name: string; team_id: string | null }
          syncPerson(p.name, p.team_id)
        },
      )
      .subscribe()
    return () => {
      void supabase!.removeChannel(channel)
    }
  })

  function handleJoined(person: { personId: string; personName: string; teamId: string | null }) {
    setSession({
      teamCode: null,
      teamId: person.teamId,
      personId: person.personId,
      personName: person.personName,
    })
  }

  function signOut() {
    clearSession()
    resyncedFor = null
    team = null
    teamLoadFailed = false
    currentTask = null
    screen = 'list'
  }

  async function openHostSetup() {
    hostSetup = true
    await tick()
    exitHostSetupButton?.focus()
  }

  async function exitHostSetup() {
    clearHostCode()
    hostSetup = false
    await tick()
    hostSetupButton?.focus()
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

<svelte:window bind:innerHeight={viewportHeight} />

{#snippet reportButton(reportScreen: BugReportScreen)}
  <button class="report-button" type="button" aria-haspopup="dialog" onclick={(event) => reportBug(reportScreen, event.currentTarget)}>
    Report a bug
  </button>
{/snippet}

{#if showShell && !hostSetup}
  <header class="top-bar" class:pinned={pinHeader} bind:offsetHeight={topBarHeight}>
    <div class="brand">
      <div class="brand-title">
        <img class="brand-mark" src="{import.meta.env.BASE_URL}cq_logo.webp" width="30" height="30" alt="" />
        <span class="brand-name">Christmas Quest</span>
      </div>
      <span class="brand-badge">Dec 23</span>
    </div>
    <div class="top-actions">
      <button class="top-action host-action" type="button" aria-label="Host setup" title="Host setup"
        bind:this={hostSetupButton} onclick={openHostSetup}>
        <CaptainBadgeIcon />
      </button>
      <button class="top-action" type="button" onclick={signOut}>Leave</button>
    </div>
  </header>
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
{:else if hostSetup}
  <header class="setup-bar">
    <button class="btn btn-secondary" type="button" bind:this={exitHostSetupButton} onclick={exitHostSetup}>
      ← {joined ? 'Back to game' : 'Back to join'}
    </button>
  </header>
  <main class="screen-body">
    <Scoreboard supabase={supabase!} setup />
  </main>
  <div class="report-footer">{@render reportButton('scoreboard')}</div>
{:else if !joined}
  <Join onjoined={handleJoined} />
  <button class="btn btn-secondary" type="button" bind:this={hostSetupButton} onclick={openHostSetup}>Host setup</button>
  <div class="report-footer">{@render reportButton('join')}</div>
{:else if !session.teamId}
  <main class="screen">
    <div class="card center">
      <h1><HourglassIcon /> You're in the pool, {session.personName}!</h1>
      <p class="muted">
        The host drafts teams once everyone has joined — this screen updates on its
        own when you're picked.
      </p>
      <button class="btn btn-secondary" type="button" onclick={signOut}>Leave</button>
      {@render reportButton('join')}
    </div>
  </main>
  <button class="btn btn-secondary" type="button" bind:this={hostSetupButton} onclick={openHostSetup}>Host setup</button>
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
    personId={session.personId!}
    onclose={closeTask}
    onreport={(trigger) => reportBug('task_detail', trigger)}
  />
{:else if screen === 'feed'}
  <main class="screen-body feed-screen">
    <Feed supabase={supabase!} />
  </main>
{:else if screen === 'scoreboard'}
  <main class="screen-body">
    <Scoreboard supabase={supabase!} />
  </main>
{:else if screen === 'map'}
  <main class="screen-body">
    {#await import('./screens/Map.svelte')}
      <p class="muted">Loading map…</p>
    {:then { default: MapScreen }}
      <MapScreen supabase={supabase!} />
    {:catch}
      <p class="error-box">Couldn't load the map. Reload and try again.</p>
    {/await}
  </main>
{:else}
  <main class="screen-body">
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
  </main>
{/if}

{#if joined && team && !hostSetup && screen !== 'detail'}
  <footer class="bottom-nav" class:pinned={pinNav} bind:offsetHeight={bottomNavHeight}>
    <nav class="nav-links" aria-label="Main">
      <button class="nav-item" aria-current={screen === 'list' ? 'page' : undefined} type="button" onclick={toTasks}>
        <TasksIcon class="nav-icon" /><span>Tasks</span>
      </button>
      <button class="nav-item" aria-current={screen === 'feed' ? 'page' : undefined} type="button" onclick={toFeed}>
        <FeedIcon class="nav-icon" /><span>Feed</span>
      </button>
      <button class="nav-item" aria-current={screen === 'map' ? 'page' : undefined} type="button" onclick={toMap}>
        <MapIcon class="nav-icon" /><span>Map</span>
      </button>
      <button class="nav-item" aria-current={screen === 'scoreboard' ? 'page' : undefined} type="button" onclick={toScoreboard}>
        <TrophyIcon class="nav-icon" /><span>Scoreboard</span>
      </button>
    </nav>
    {@render reportButton(screen === 'list' ? 'tasks' : screen)}
  </footer>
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
    padding: max(24px, env(safe-area-inset-top, 0px))
      max(16px, env(safe-area-inset-right, 0px))
      max(24px, env(safe-area-inset-bottom, 0px))
      max(16px, env(safe-area-inset-left, 0px));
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
  }

  .feed-screen > :global(header .title-row) {
    flex-wrap: wrap;
  }

  .top-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
    margin-inline-start: auto;
    min-inline-size: 0;
    max-inline-size: 100%;
  }

  .host-action {
    display: grid;
    place-items: center;
    font-size: 1.25rem;
    padding-inline: 6px;
  }

  .report-footer {
    text-align: center;
    padding: 8px env(safe-area-inset-right, 0px) calc(8px + env(safe-area-inset-bottom, 0px))
      env(safe-area-inset-left, 0px);
  }

  /* Same inset treatment as the shell bars — the setup view replaces them.
     Insets flow through the :root tokens (app.css), so fixtures can fake a
     notch by overriding --inset-*. */
  .setup-bar {
    padding: max(12px, var(--inset-top)) max(16px, var(--inset-right)) 12px max(16px, var(--inset-left));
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
    max-inline-size: 100%;
    margin-inline-start: auto;
    padding: 6px 8px;
    font-size: 0.72rem;
    align-self: center;
    border-radius: 12px;
  }

  .bottom-nav .report-button:hover {
    color: var(--text);
  }
</style>
