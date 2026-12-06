<script lang="ts">
  import { supabase, ENV_MISSING } from './lib/supabase'
  import { session, setSession, clearSession } from './lib/session.svelte'
  import { clearHostCode } from './lib/host'
  import { fetchTeam } from './lib/join'
  import type { TaskRow, TeamInfo } from './lib/config'
  import Join from './screens/Join.svelte'
  import TaskList from './screens/TaskList.svelte'
  import TaskDetail from './screens/TaskDetail.svelte'
  import Feed from './screens/Feed.svelte'
  import Scoreboard from './screens/Scoreboard.svelte'

  let screen = $state<'list' | 'detail' | 'feed' | 'scoreboard' | 'map'>('list')
  let currentTask = $state<TaskRow | null>(null)
  let team = $state<TeamInfo | null>(null)
  let teamLoadFailed = $state(false)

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
    currentTask = task
    screen = 'detail'
  }

  function closeTask() {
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

  function toTasks() {
    screen = 'list'
    currentTask = null
  }

</script>

{#if ENV_MISSING}
  <main class="screen">
    <div class="card center">
      <h1>⚙️ Setup needed</h1>
      <p class="muted">
        The app isn't configured yet. Add <code>VITE_SUPABASE_URL</code> and
        <code>VITE_SUPABASE_ANON_KEY</code> to a <code>.env</code> file (see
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
{:else if !team}
  <main class="screen">
    <div class="card center">
      {#if teamLoadFailed}
        <h1>⚠️ Connection trouble</h1>
        <p class="muted">Couldn't load your team. Check your connection and try again.</p>
        <button class="btn btn-secondary" type="button" onclick={() => (teamLoadFailed = false)}>
          Retry
        </button>
      {:else}
        <h1>⏳ One moment…</h1>
        <p class="muted">Loading your team…</p>
      {/if}
    </div>
  </main>
{:else if screen === 'detail' && currentTask}
  <TaskDetail
    supabase={supabase!}
    team={team!}
    task={currentTask}
    personName={session.personName!}
    onclose={closeTask}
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
      <MapScreen supabase={supabase!} onOpenTask={openTask} />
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
      onopen={openTask}
      onsignout={signOut}
    />
  </div>
{/if}

{#if joined && team && screen !== 'detail'}
  <nav class="bottom-nav" aria-label="Main">
    <button class="nav-item" class:active={screen === 'list'} type="button" onclick={toTasks}>
      <span class="nav-icon">🎯</span><span>Tasks</span>
    </button>
    <button class="nav-item" class:active={screen === 'feed'} type="button" onclick={toFeed}>
      <span class="nav-icon">📰</span><span>Feed</span>
    </button>
    <button class="nav-item" class:active={screen === 'map'} type="button" onclick={toMap}>
      <span class="nav-icon">🗺️</span><span>Map</span>
    </button>
    <button class="nav-item" class:active={screen === 'scoreboard'} type="button" onclick={toScoreboard}>
      <span class="nav-icon">🏆</span><span>Scoreboard</span>
    </button>
  </nav>
{/if}

<style>
  .screen {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 24px;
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
    padding-bottom: calc(88px + env(safe-area-inset-bottom));
  }
</style>
