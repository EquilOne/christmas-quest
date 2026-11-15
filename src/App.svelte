<script lang="ts">
  import { ENV_MISSING, supabase, type Supabase } from './lib/supabase'
  import { CONFIG_LOADED } from './lib/config'
  import { session, setSession, clearSession } from './lib/session.svelte'
  import { fetchTeam } from './lib/join'
  import type { TaskRow, TeamInfo } from './lib/config'
  import Join from './screens/Join.svelte'
  import TaskList from './screens/TaskList.svelte'
  import TaskDetail from './screens/TaskDetail.svelte'

  let screen = $state<'list' | 'detail'>('list')
  let currentTask = $state<TaskRow | null>(null)
  let team = $state<TeamInfo | null>(null)
  let teamLoadFailed = $state(false)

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
{:else}
  <TaskList
    supabase={supabase!}
    team={team!}
    personName={session.personName!}
    onopen={openTask}
    onsignout={signOut}
  />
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
