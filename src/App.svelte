<script lang="ts">
  import { tick } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { supabase, ENV_MISSING } from './lib/supabase'
  import { draftScreen, seatReady, watchDraft, type DraftStore } from './lib/draft.svelte'
  import { session, setSession, clearSession } from './lib/session.svelte'
  import { clearHostCode } from './lib/host'
  import { fetchTeam } from './lib/join'
  import { getOnboardingState, type OnboardingOffer, type OnboardingState } from './lib/trivia'
  import { serializeRefresh } from './lib/refresh'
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
  import RosterDarkIcon from './lib/icons/RosterDarkIcon.svelte'
  import RosterLightIcon from './lib/icons/RosterLightIcon.svelte'
  import TasksDarkIcon from './lib/icons/TasksDarkIcon.svelte'
  import TasksLightIcon from './lib/icons/TasksLightIcon.svelte'
  import TrophyDarkIcon from './lib/icons/TrophyDarkIcon.svelte'
  import TrophyLightIcon from './lib/icons/TrophyLightIcon.svelte'
  import WarningDarkIcon from './lib/icons/WarningDarkIcon.svelte'
  import WarningLightIcon from './lib/icons/WarningLightIcon.svelte'
  import Join from './screens/Join.svelte'
  import Trivia from './screens/Trivia.svelte'
  import CaptainOffer from './screens/CaptainOffer.svelte'
  import TaskList from './screens/TaskList.svelte'
  import TaskDetail from './screens/TaskDetail.svelte'
  import Feed from './screens/Feed.svelte'
  import Scoreboard from './screens/Scoreboard.svelte'
  import BugReportDialog from './screens/BugReportDialog.svelte'
  import Draft from './screens/Draft.svelte'
  import TeamCard from './screens/TeamCard.svelte'

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const TasksIcon = $derived(darkScheme.current ? TasksDarkIcon : TasksLightIcon)
  const FeedIcon = $derived(darkScheme.current ? FeedDarkIcon : FeedLightIcon)
  const MapIcon = $derived(darkScheme.current ? MapDarkIcon : MapLightIcon)
  const TrophyIcon = $derived(darkScheme.current ? TrophyDarkIcon : TrophyLightIcon)
  const CaptainBadgeIcon = $derived(darkScheme.current ? CaptainBadgeDarkIcon : CaptainBadgeLightIcon)
  const GearIcon = $derived(darkScheme.current ? GearDarkIcon : GearLightIcon)
  const HourglassIcon = $derived(darkScheme.current ? HourglassDarkIcon : HourglassLightIcon)
  const WarningIcon = $derived(darkScheme.current ? WarningDarkIcon : WarningLightIcon)
  const RosterIcon = $derived(darkScheme.current ? RosterDarkIcon : RosterLightIcon)

  let screen = $state<'list' | 'detail' | 'feed' | 'scoreboard' | 'map' | 'team'>('list')
  let currentTask = $state<TaskRow | null>(null)
  // Issue #4: where the task list was scrolled (and which card was tapped)
  // when a task was opened, restored on back; null when entering from the map.
  let savedListScroll = $state<number | null>(null)
  let savedListTaskId = $state<string | null>(null)
  let team = $state<TeamInfo | null>(null)
  let teamLoadFailed = $state(false)
  let reportDialog = $state<ReturnType<typeof BugReportDialog>>()
  // Shown on the welcome screen after a server-side removal/reset signs the
  // player out locally (roster DELETE event or a vanished person row).
  let leftNotice = $state<string | null>(null)
  let poolHeading = $state<HTMLHeadingElement>()

  // The pool card's heading takes focus when it appears (joining, or a team
  // unseat) so the view change never strands the focus on <body>.
  $effect(() => {
    poolHeading?.focus()
  })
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
  let draft = $state<DraftStore>()
  const draftMode = $derived(draftScreen(draft, session.personId, session.teamId))
  const draftSeatReady = $derived(seatReady(draft?.view, session.personId, session.teamId))
  const showShell = $derived(joined && team !== null && screen !== 'detail' && !draftMode)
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
    if (ENV_MISSING || !supabase) return
    if (!session.teamId || team || teamLoadFailed) return
    const teamId = session.teamId
    fetchTeam(teamId).then((r) => {
      if (session.teamId !== teamId) return
      if (r.status === 'ok') team = r.team
      else if (r.status === 'missing') clearSession()
      else teamLoadFailed = true
    })
  })

  $effect(() => {
    const teamId = session.teamId
    if (ENV_MISSING || !supabase || !teamId) return
    const refresh = () => {
      void fetchTeam(teamId).then((r) => {
        if (session.teamId === teamId && r.status === 'ok') team = r.team
      })
    }
    const channel = supabase
      .channel(`own-team:${teamId}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'teams', filter: `id=eq.${teamId}` }, refresh)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') refresh()
      })
    return () => {
      void supabase!.removeChannel(channel)
    }
  })

  // ---------------------------------------------------------------------------
  // People sync — ONE state machine for the session, the realtime feed, and
  // snapshot reconciliation. people carries no version column (the trivia
  // lane's draft_state.version is the future upgrade path), so ordering is
  // enforced here:
  //
  //   sessionEpoch   bumped on EVERY session change (join/leave/switch); the
  //                  buffer and any pending snapshot are cleared on the spot
  //                  and events/stale snapshots from another epoch are dropped
  //                  — nothing can cross sessions (the Pat/Chase leak).
  //   fields         {name, team_id} as last applied, with per-field
  //   fieldVersion   monotonic counters: every event application bumps them.
  //   pendingSnapshot {epoch, startedAt} while a reconciliation fetch runs;
  //                  on arrival it may write ONLY fields whose version has
  //                  not advanced since startedAt — a stale snapshot can never
  //                  overwrite a newer event.
  //   buffer         events that arrived while a snapshot was in flight. The
  //                  handler applies every event IMMEDIATELY; the buffer is a
  //                  safety net replayed after a snapshot lands (events can be
  //                  delivered before the handler attaches), never a data
  //                  source of its own.
  //
  // The subscription starts FIRST; the handler feeds both the live path and
  // the buffer. Snapshot fetch: 1 + 2 retries with a small backoff; a person
  // that is still missing after a recheck signs out with a notice (never
  // silent); final failure surfaces a retryable error state and keeps the
  // buffer for the next reconcile.
  // ---------------------------------------------------------------------------
  let personLoadFailed = $state(false)
  const machine = {
    epoch: 0,
    personId: null as string | null,
    fields: { name: '', team_id: null as string | null },
    fieldVersion: { name: 0, team_id: 0 },
    pendingSnapshot: null as { epoch: number; startedAt: { name: number; team_id: number } } | null,
    buffer: [] as { name: string; team_id: string | null }[],
  }

  function bumpSessionEpoch() {
    machine.epoch++
    machine.buffer = []
    machine.pendingSnapshot = null
  }

  function syncPerson(personName: string, teamId: string | null) {
    const teamChanged = teamId !== session.teamId
    setSession({ personName, teamId })
    if (teamChanged) {
      // A team change re-enters the team fetch path — a failed earlier fetch
      // must not stick once the person is (re)seated.
      team = null
      teamLoadFailed = false
      currentTask = null
      if (teamId === null) screen = 'list'
    }
  }

  function applyEvent(e: { name: string; team_id: string | null }) {
    machine.fields.name = e.name
    machine.fieldVersion.name++
    machine.fields.team_id = e.team_id
    machine.fieldVersion.team_id++
    syncPerson(e.name, e.team_id)
  }

  function applySnapshot(
    person: { name: string; team_id: string | null },
    startedAt: { name: number; team_id: number },
  ) {
    let applied = false
    if (machine.fieldVersion.name === startedAt.name) {
      machine.fields.name = person.name
      machine.fieldVersion.name++
      applied = true
    }
    if (machine.fieldVersion.team_id === startedAt.team_id) {
      machine.fields.team_id = person.team_id
      machine.fieldVersion.team_id++
      applied = true
    }
    if (applied) syncPerson(machine.fields.name, machine.fields.team_id)
  }

  const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

  function signOutWithNotice(message: string) {
    bumpSessionEpoch()
    clearSession()
    team = null
    teamLoadFailed = false
    currentTask = null
    screen = 'list'
    // Lock the host panel with the session: a removed host must re-enter the
    // host code, not act through a panel whose code just evaporated.
    hostSetup = false
    leftNotice = message
  }

  async function reconcilePerson(pid: string) {
    if (machine.pendingSnapshot || machine.personId !== pid) return
    const epoch = machine.epoch
    const startedAt = { ...machine.fieldVersion }
    machine.pendingSnapshot = { epoch, startedAt }
    let person: { name: string; team_id: string | null } | null = null
    let failed = false
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await delay(300 * attempt)
      if (machine.epoch !== epoch) return
      const { data, error } = await supabase!
        .from('people')
        .select('name, team_id')
        .eq('id', pid)
        .maybeSingle()
      if (machine.epoch !== epoch) return
      if (error) {
        failed = true
        continue
      }
      failed = false
      person = data
      break
    }
    machine.pendingSnapshot = null
    if (machine.epoch !== epoch) return
    if (failed) {
      // Surface a retryable error; events keep flowing and the buffer is
      // kept for the next reconcile (its replay is idempotent).
      personLoadFailed = true
      return
    }
    personLoadFailed = false
    if (!person) {
      // A missing row can be a read racing a reset — recheck once before
      // signing out, and never do it silently.
      await delay(400)
      if (machine.epoch !== epoch) return
      const recheck = await supabase!.from('people').select('name, team_id').eq('id', pid).maybeSingle()
      if (machine.epoch !== epoch) return
      if (recheck.error || !recheck.data) {
        signOutWithNotice('Your person is no longer in the game — join again with your name to wait in the pool.')
        return
      }
      person = recheck.data
    }
    applySnapshot(person, startedAt)
    // Safety-net replay: events may be delivered before the handler attaches.
    // Every one of them was already applied live; replay is idempotent.
    const pending = machine.buffer
    machine.buffer = []
    for (const e of pending) applyEvent(e)
  }

  function retryPerson() {
    personLoadFailed = false
    const pid = session.personId
    if (pid) void reconcilePerson(pid)
  }

  $effect(() => {
    const pid = session.personId
    if (!pid || ENV_MISSING || !supabase) return
    if (machine.personId !== pid) {
      // New session context: bump the epoch and drop everything in flight —
      // no buffer, snapshot, or straggler event can cross sessions.
      bumpSessionEpoch()
      machine.personId = pid
      machine.fields = { name: session.personName ?? '', team_id: session.teamId }
      machine.fieldVersion = { name: 1, team_id: 1 }
    }
    const myEpoch = machine.epoch
    const channel = supabase!
      .channel(`pool:${pid}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'people', filter: `id=eq.${pid}` },
        (payload) => {
          // One handler for every event: drop stale epochs/sessions first.
          if (machine.epoch !== myEpoch || session.personId !== pid) return
          if (payload.eventType === 'DELETE') {
            // A reset/delete wiped the roster — the stored session points at
            // a person who no longer exists.
            signOutWithNotice('Your person was removed from the game — join again with your name to wait in the pool.')
            return
          }
          const p = payload.new as { name?: unknown; team_id?: unknown } | null
          if (!p || typeof p.name !== 'string') return
          const e = { name: p.name, team_id: typeof p.team_id === 'string' ? p.team_id : null }
          applyEvent(e)
          // Buffered AND applied: the buffer only guards events that could
          // land before the handler attached / between snapshot and replay.
          if (machine.pendingSnapshot) machine.buffer.push(e)
        },
      )
      .subscribe((status) => {
        if (status !== 'SUBSCRIBED' || machine.epoch !== myEpoch) return
        // An ack while a snapshot is in flight is NOT a discard: the in-flight
        // snapshot completes behind the version guard; only reconcile when
        // none is running. Reconnects re-ack and refetch through this path.
        void reconcilePerson(pid)
      })
    // A fetch also runs unconditionally so a stored session resyncs even when
    // realtime never connects.
    void reconcilePerson(pid)
    const onVisible = () => {
      if (document.visibilityState === 'visible' && machine.epoch === myEpoch) void reconcilePerson(pid)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      void supabase!.removeChannel(channel)
    }
  })

  const WITHDRAWN_NOTICE_MS = 4500

  let onboarding = $state<OnboardingState | null>(null)
  let withdrawnOffer = $state<OnboardingOffer | null>(null)
  let triviaRound = $state(0)
  let onTriviaSubmitted: () => void = () => {}

  $effect(() => {
    const pid = session.personId
    if (!pid || session.teamId || ENV_MISSING || !supabase) return
    onboarding = null
    withdrawnOffer = null
    const epoch = machine.epoch
    let stopped = false
    let issued = 0
    let applied = 0
    let submittedSince: number | null = null
    let previous: OnboardingState | null = null
    let withdrawnTimer: ReturnType<typeof setTimeout> | undefined
    const refresh = serializeRefresh(async () => {
      if (stopped) return
      const id = ++issued
      const state = await getOnboardingState(supabase!, pid)
      if (stopped || id < applied || machine.epoch !== epoch || session.personId !== pid || session.teamId) return
      applied = id
      if (!state) return
      const roundChanged =
        previous?.phase === 'idle' &&
        state.phase === 'idle' &&
        previous.attempt != null &&
        (state.attempt == null || previous.cycle !== state.cycle || previous.attempt.startedAt !== state.attempt.startedAt)
      const lostSubmission =
        submittedSince !== null && id > submittedSince && state.phase === 'idle' && !state.attempt?.submittedAt
      if (submittedSince !== null && id > submittedSince) submittedSince = null
      if (roundChanged || lostSubmission) triviaRound += 1
      if (state.offer) {
        clearTimeout(withdrawnTimer)
        withdrawnOffer = null
      } else if (previous?.offer && !withdrawnOffer) {
        withdrawnOffer = previous.offer
        withdrawnTimer = setTimeout(() => (withdrawnOffer = null), WITHDRAWN_NOTICE_MS)
      }
      previous = state
      onboarding = state
      if (state.offer?.status === 'accepted') void reconcilePerson(pid)
    })
    const channel = supabase!
      .channel(`onboarding:${pid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'draft_state' }, () => void refresh())
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'captain_offers', filter: `person_id=eq.${pid}` },
        () => void refresh(),
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') void refresh()
      })
    const timer = setInterval(() => void refresh(), 3000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    onTriviaSubmitted = () => {
      submittedSince = issued
      void refresh()
    }
    void refresh()
    return () => {
      stopped = true
      clearInterval(timer)
      clearTimeout(withdrawnTimer)
      document.removeEventListener('visibilitychange', onVisible)
      void supabase!.removeChannel(channel)
    }
  })

  const offerToShow = $derived(onboarding?.offer ?? withdrawnOffer)
  const pendingOffer = $derived(!session.teamId && onboarding?.offer?.status === 'pending')

  const waitingCopy = $derived.by(() => {
    switch (onboarding?.phase) {
      case 'offers':
        return 'Captains are being chosen right now. This screen updates on its own.'
      case 'draft':
        return "The host is drafting teams. You'll see your team the moment you're picked."
      case 'complete':
        return 'Teams are set. Still waiting? The host can seat you from the pool.'
      default:
        return 'The host drafts teams once everyone has joined. This screen updates on its own when you are picked.'
    }
  })

  function handleJoined(person: { personId: string; personName: string; teamId: string | null }) {
    leftNotice = null
    // Invalidate everything from the previous session before the person (and
    // the effect re-run) changes — straggler events drop on the epoch.
    bumpSessionEpoch()
    setSession({
      teamCode: null,
      teamId: person.teamId,
      personId: person.personId,
      personName: person.personName,
    })
  }

  $effect(() => {
    const personId = session.personId
    if (!personId || !supabase) return
    const epoch = machine.epoch
    const watcher = watchDraft(supabase, personId, () => machine.epoch === epoch && session.personId === personId)
    draft = watcher
    return () => watcher.stop()
  })

  $effect(() => {
    const personId = session.personId
    if (!personId || draftSeatReady || (draftMode !== 'complete' && draftMode !== 'syncing')) return
    void reconcilePerson(personId)
    const timer = setInterval(() => void reconcilePerson(personId), 3_000)
    return () => clearInterval(timer)
  })

  async function finishDraft() {
    draft?.acknowledgeCompletion()
    toTasks()
    await tick()
    const heading = document.querySelector<HTMLHeadingElement>('main.screen-body h1')
    if (heading) {
      heading.tabIndex = -1
      heading.focus()
    }
  }

  // Leaving signs out LOCALLY: the person row stays — pool players remain
  // draftable and teamed players keep their seat; signing back in with the
  // same name resumes it.
  function leaveGame() {
    if (!confirm('Leave the game on this device? Your person stays in the game — sign back in with your name to resume.')) {
      return
    }
    bumpSessionEpoch()
    clearSession()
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

  function toTeam() {
    screen = 'team'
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
      <button class="top-action" type="button" aria-label="My team" title="My team" onclick={toTeam}>
        <RosterIcon />
      </button>
      <button class="top-action host-action" type="button" aria-label="Host setup" title="Host setup"
        bind:this={hostSetupButton} onclick={openHostSetup}>
        <CaptainBadgeIcon />
      </button>
      <button class="top-action" type="button" onclick={leaveGame}>Leave game</button>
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
  <Join onjoined={handleJoined} notice={leftNotice} />
  <button class="btn btn-secondary" type="button" bind:this={hostSetupButton} onclick={openHostSetup}>Host setup</button>
  <div class="report-footer">{@render reportButton('join')}</div>
{:else if draftMode && draft && !pendingOffer}
  {#key draft}
    <Draft supabase={supabase!} store={draft} personId={session.personId!} seatReady={draftSeatReady}
      oncontinue={finishDraft} onleave={leaveGame} onhostsetup={openHostSetup} />
  {/key}
{:else if !session.teamId}
  {#if offerToShow || onboarding?.phase === 'idle'}
    <div class="setup-bar onboarding-actions">
      <button class="top-action" type="button" onclick={leaveGame}>Leave game</button>
      {@render reportButton('join')}
    </div>
  {/if}
  {#if offerToShow}
    {#key offerToShow.offeredAt}
      <CaptainOffer
        supabase={supabase!}
        personId={session.personId!}
        offer={offerToShow}
        rank={onboarding?.attempt?.rank}
        serverTime={onboarding?.serverTime ?? ''}
        withdrawn={onboarding?.offer == null}
      />
    {/key}
  {:else if onboarding?.phase === 'idle' && session.personId}
    {#key triviaRound}
      <Trivia
        supabase={supabase!}
        personId={session.personId}
        personName={session.personName}
        submitted={onboarding.attempt?.submittedAt != null}
        onsubmitted={() => onTriviaSubmitted()}
      />
    {/key}
  {:else}
    <main class="screen">
      <div class="card center">
        <h1 bind:this={poolHeading} tabindex="-1"><HourglassIcon /> You're in the pool, {session.personName}!</h1>
        <p class="muted">{waitingCopy}</p>
        {#if personLoadFailed}
          <p class="error-box" role="alert">Can't reach the game. Showing the last known state.</p>
          <button class="btn btn-secondary" type="button" onclick={retryPerson}>Retry</button>
        {/if}
        <button class="btn btn-secondary" type="button" onclick={leaveGame}>Leave game</button>
        {@render reportButton('join')}
      </div>
    </main>
  {/if}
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
      {:else if personLoadFailed}
        <h1><WarningIcon /> Connection trouble</h1>
        <p class="muted">Couldn't load your seat. Check your connection and try again.</p>
        <button class="btn btn-secondary" type="button" onclick={retryPerson}>Retry</button>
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
{:else if screen === 'team' && session.teamId}
  <main class="screen-body">
    <TeamCard supabase={supabase!} personId={session.personId!} teamId={session.teamId} onstandings={toScoreboard} />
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
      onsignout={leaveGame}
    />
  </main>
{/if}

{#if joined && team && !hostSetup && screen !== 'detail' && !draftMode}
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

  .onboarding-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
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
