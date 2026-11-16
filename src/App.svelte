<script lang="ts">
  import { supabase, ENV_MISSING } from './lib/supabase'
  import { CONFIG_LOADED } from './lib/config'
  import { session, setSession, clearSession } from './lib/session.svelte'
  import { fetchTeam } from './lib/join'
  import type { TaskRow, TeamInfo } from './lib/config'
  import Join from './screens/Join.svelte'
  import TaskList from './screens/TaskList.svelte'
  import TaskDetail from './screens/TaskDetail.svelte'
  import Feed from './screens/Feed.svelte'
  import Scoreboard from './screens/Scoreboard.svelte'
  import Map from './screens/Map.svelte'

  let screen = $state<'list' | 'detail' | 'feed' | 'scoreboard' | 'map'>('list')
  let currentTask = $state<TaskRow | null>(null)
  let team = $state<TeamInfo | null>(null)
  let teamLoadFailed = $state(false)

  // M16: config/game.json is a convenience, not a gate. Bootstrap probes BOTH
  // paths — the bundled config and the seeded DB — and proceeds when either
  // yields a usable game. Only a config-less build with a dead or empty DB
  // blocks the app (Join falls back to a DB-sourced roster either way).
  let probed = $state(false)
  let probing = $state(false)
  let dbProbeFailed = $state(false)
  let dbUsable = $state(false)

  async function probeDb(): Promise<void> {
    probing = true
    dbProbeFailed = false
    probed = true
    const { data, error } = await supabase!.from('teams').select('id').limit(1)
    dbProbeFailed = Boolean(error)
    dbUsable = !error && (data?.length ?? 0) > 0
    probing = false
  }

  $effect(() => {
    if (!ENV_MISSING && !CONFIG_LOADED && !probed && !probing) void probeDb()
  })

  const joined = $derived(Boolean(session.teamId && session.personName))

  $effect(() => {
    if (!session.teamId || team || teamLoadFailed) return
    fetchTeam(session.teamId).then((r) => {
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
{:else if !CONFIG_LOADED && !dbUsable}
  {#if probing}
    <main class="screen">
      <div class="card center">
        <h1>⏳ One moment…</h1>
        <p class="muted">Checking the game…</p>
      </div>
    </main>
  {:else if dbProbeFailed}
    <main class="screen">
      <div class="card center">
        <h1>⚠️ Can't reach the game</h1>
        <p class="muted">
          The game database didn't respond. Check your connection and try again.
        </p>
        <button class="btn btn-secondary" type="button" onclick={() => void probeDb()}>Retry</button>
      </div>
    </main>
  {:else}
    <main class="screen">
      <div class="card center">
        <h1>⚙️ Game not set up yet</h1>
        <p class="muted">
          The host hasn't seeded this game yet. Teams and roster land via
          <code>config/game.json</code> + <code>scripts/seed-game.mjs</code> or the host panel.
        </p>
        <button class="btn btn-secondary" type="button" onclick={() => void probeDb()}>Retry</button>
      </div>
    </main>
  {/if}
{:else if !joined}
  <Join supabase={supabase!} onjoined={handleJoined} />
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
    <Map supabase={supabase!} onOpenTask={openTask} />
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
