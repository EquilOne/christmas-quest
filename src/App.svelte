<script>
  import { ENV_MISSING, supabase } from './lib/supabase.js'
  import { CONFIG_LOADED } from './lib/config.js'
  import { session, setSession, clearSession } from './lib/session.svelte.js'
  import { fetchTeam } from './lib/join.js'
  import Join from './screens/Join.svelte'
  import TaskList from './screens/TaskList.svelte'
  import TaskDetail from './screens/TaskDetail.svelte'

  let screen = $state('list')
  let currentTask = $state(null)
  let team = $state(null)

  const joined = $derived(Boolean(session.teamId && session.personName))

  $effect(() => {
    if (session.teamId && !team) {
      fetchTeam(session.teamId).then((t) => {
        if (t) team = t
        else clearSession()
      })
    }
  })

  function handleJoined(t) {
    team = t
    setSession({
      teamCode: t.join_code,
      teamId: t.id,
      personName: session.personName,
    })
  }

  function signOut() {
    clearSession()
    team = null
    currentTask = null
    screen = 'list'
  }

  function openTask(task) {
    currentTask = task
    screen = 'detail'
  }

  function closeTask() {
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
{:else if !CONFIG_LOADED}
  <main class="screen">
    <div class="card center">
      <h1>⚙️ Roster missing</h1>
      <p class="muted">
        Team and roster config (<code>config/roster.js</code>, <code>config/teams.js</code>) isn't
        available in this build yet.
      </p>
    </div>
  </main>
{:else if !joined}
  <Join {supabase} onjoined={handleJoined} />
{:else if screen === 'detail' && currentTask}
  <TaskDetail
    {supabase}
    {team}
    task={currentTask}
    personName={session.personName}
    onclose={closeTask}
  />
{:else}
  <TaskList {supabase} {team} personName={session.personName} onopen={openTask} onsignout={signOut} />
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
</style>
