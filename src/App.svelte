<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { supabase, ENV_MISSING } from './lib/supabase'
  import { draftScreen, seatReady, watchDraft, type DraftStore } from './lib/draft.svelte'
  import { session, setSession, clearSession } from './lib/session.svelte'
  import { fetchTeam } from './lib/join'
  import { getGameState, subscribeGameState, type GameState } from './lib/game'
  import { clearPushPrompt } from './lib/pushPrompt'
  import { getOnboardingState, type OnboardingState } from './lib/trivia'
  import { serializeRefresh } from './lib/refresh'
  import {
    PHASE_TITLES,
    isTaskId,
    parseHash,
    routeTitle,
    routeToHash,
    type AppRoute,
  } from './lib/routes'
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
  import Trivia from './screens/Trivia.svelte'
  import Tutorial from './screens/Tutorial.svelte'
  import TaskList from './screens/TaskList.svelte'
  import BugReportDialog from './screens/BugReportDialog.svelte'
  // Permanent shell chrome, not a screen: it mounts and unmounts with the
  // bottom nav, so it ships with the shell instead of being lazily imported
  // (a deferred import mounted the bottom band late, after the nav was up).
  import CountdownPill from './lib/CountdownPill.svelte'
  import ToastStack from './lib/ToastStack.svelte'
  import { watchNotifications, type NotificationStore } from './lib/notifications.svelte'
  import { getHostCode } from './lib/host'
  import type { NotificationEvent } from '../supabase/functions/_shared/notifications'

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  // P-1619: the clock beats buzz like the end notice does; ordinary feed and
  // score alerts stay silent unless they are sticky.
  const SIGNAL_KINDS = ['game-clock', 'deadline-warning', 'decay-start', 'hard-warning']
  // P-1613: nothing to opt into without a VAPID key, so the prompt chunk is
  // never even fetched on an unconfigured build.
  const pushConfigured = Boolean(import.meta.env.VITE_VAPID_PUBLIC_KEY?.trim())
  const TasksIcon = $derived(darkScheme.current ? TasksDarkIcon : TasksLightIcon)
  const FeedIcon = $derived(darkScheme.current ? FeedDarkIcon : FeedLightIcon)
  const MapIcon = $derived(darkScheme.current ? MapDarkIcon : MapLightIcon)
  const TrophyIcon = $derived(darkScheme.current ? TrophyDarkIcon : TrophyLightIcon)
  const GearIcon = $derived(darkScheme.current ? GearDarkIcon : GearLightIcon)
  const HourglassIcon = $derived(darkScheme.current ? HourglassDarkIcon : HourglassLightIcon)
  const WarningIcon = $derived(darkScheme.current ? WarningDarkIcon : WarningLightIcon)

  let screen = $state<'list' | 'detail' | 'feed' | 'scoreboard' | 'map' | 'team'>('list')
  let menuScreen = $state<typeof screen | null>(null)
  let menuButton = $state<HTMLButtonElement>()
  let firstMenuAction = $state<HTMLButtonElement>()
  const shellReportScreen = $derived(
    screen === 'list' ? 'tasks' : screen === 'detail' ? 'task_detail' : screen
  )
  let currentTask = $state<TaskRow | null>(null)
  // Issue #4: where the task list was scrolled (and which card was tapped)
  // when a task was opened, restored on back; null when entering from the map.
  let savedListScroll = $state<number | null>(null)
  let savedListTaskId = $state<string | null>(null)
  let team = $state<TeamInfo | null>(null)
  let teamLoadFailed = $state(false)
  // P-1509 hash routing: notice shown on the task list when a deep-linked
  // task id is unknown/deleted; deep-link load state for #/tasks/<id>; and
  // the TaskDetail busy/capturing signal (in-flight upload guard: leaving
  // while either is set warns first — see guardLeaveDetail).
  let detailNotice = $state<string | null>(null)
  let detailError = $state<string | null>(null)
  let detailActive = $state(false)
  let detailTrimming = $state(false)
  let detailSeq = 0
  let prevReady = false
  // True when the current detail entry was pushed from the task list by an
  // in-app tap, so closing it can pop the entry instead of pushing a second
  // list entry (one browser Back must return to the list, not reopen detail).
  let detailPushedFromList = false
  // Set by popstate (Back/Forward) and consumed by the next hashchange so a
  // declined Back can history.forward() instead of replaceState, which would
  // overwrite the list entry and let the next Back leave the document.
  let navWasPop = false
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
  let setupBarHeight = $state(0)

  let hostSetup = $state(false)
  let hostSetupButton = $state<HTMLButtonElement>()
  let exitHostSetupButton = $state<HTMLButtonElement>()

  // P-1518: joining stores {personId, personName} with no team yet — pool
  // players wait on the welcome flow's pool card until the host draft seats
  // them (people.team_id).
  const joined = $derived(Boolean(session.personId))
  let draft = $state<DraftStore>()
  let onboarding = $state<OnboardingState | null>(null)
  const draftMode = $derived(
    onboarding?.phase === 'offers'
      ? 'captains'
      : (draftScreen(draft, session.personId, session.teamId) ??
          // Pre-draft with the board still in flight: hold the draft screen
          // instead of falling through to the app shell (P-1594).
          (onboarding?.phase === 'draft' && session.personId ? 'loading' : null))
  )
  const draftSeatReady = $derived(seatReady(draft?.view, session.personId, session.teamId))
  const draftVisible = $derived(draftMode !== null && draft !== undefined)
  // The phase is unknown until onboarding or the draft watcher answers. A
  // captain's reload must never paint the Tasks shell first, so the shell
  // waits behind a neutral card while that answer is in flight.
  const draftPhasePending = $derived(
    joined && draft !== undefined && !draft.loaded && onboarding === null
  )
  let gameClock = $state.raw<GameState>()
  let clockLoadFailed = $state(false)
  let refreshGameClock: () => void = () => {}
  type TutorialChoice = 'completed' | 'skipped'
  const TUTORIAL_KEY_PREFIX = 'cq:tutorial:'
  let tutorialChoice = $state.raw<{ key: string; value: string }>()
  const tutorialKey = $derived(
    session.personId && session.teamId ? `${TUTORIAL_KEY_PREFIX}${session.personId}` : null
  )
  const tutorialRequired = $derived.by(() => {
    const start = gameClock?.gameStart
    const key = tutorialKey
    if (!key || start == null) return false
    let saved = tutorialChoice?.key === key ? tutorialChoice.value : null
    if (saved === `${start}:completed` || saved === `${start}:skipped`) return false
    try {
      saved = localStorage.getItem(key)
    } catch {}
    return saved !== `${start}:completed` && saved !== `${start}:skipped`
  })
  const checkingTutorial = $derived(tutorialKey !== null && !gameClock)
  const tutorialBlocked = $derived((checkingTutorial && !draftVisible) || tutorialRequired)
  const shellReady = $derived(
    joined && team !== null && !draftMode && !tutorialBlocked && !draftPhasePending
  )
  const showShell = $derived(shellReady && screen !== 'detail')

  function clearOldTutorialChoices(start: number | null) {
    const prefix = start === null ? null : `${start}:`
    if (tutorialChoice && (prefix === null || !tutorialChoice.value.startsWith(prefix))) {
      tutorialChoice = undefined
    }
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i)
        if (!key?.startsWith(TUTORIAL_KEY_PREFIX)) continue
        if (prefix === null || !localStorage.getItem(key)?.startsWith(prefix)) {
          localStorage.removeItem(key)
        }
      }
    } catch {}
  }

  $effect(() => {
    gameClock = undefined
    clockLoadFailed = false
    if (!tutorialKey || !supabase) return
    const client = supabase
    let stopped = false
    const refresh = serializeRefresh(async () => {
      if (stopped) return
      const next = await getGameState(client)
      if (stopped) return
      clockLoadFailed = next.status === 'error'
      if (next.status === 'ok') {
        if (next.gameStart !== gameClock?.gameStart) {
          // P-1613: a reset is a new game, so the notification prompt asks
          // again instead of inheriting the previous game's answer.
          if (gameClock?.gameStart != null && next.gameStart == null && session.personId)
            clearPushPrompt(session.personId)
          clearOldTutorialChoices(next.gameStart)
        }
        gameClock = next
      }
    })
    const unsubscribe = subscribeGameState(client, refresh)
    const timer = setInterval(refresh, 3000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    refreshGameClock = refresh
    void refresh()
    return () => {
      stopped = true
      refreshGameClock = () => {}
      clearInterval(timer)
      unsubscribe()
      document.removeEventListener('visibilitychange', onVisible)
    }
  })

  async function finishTutorial(choice: TutorialChoice) {
    const key = tutorialKey
    const start = gameClock?.gameStart
    if (!key || start == null) return
    const value = `${start}:${choice}`
    tutorialChoice = { key, value }
    try {
      localStorage.setItem(key, value)
    } catch {}
    if (hostSetup) {
      await tick()
      exitHostSetupButton?.focus()
    } else void focusViewHeading()
  }

  let alerts = $state.raw<NotificationStore>()
  let settingsTrigger = $state<HTMLElement>()
  let settingsOpen = $state(false)
  let alertsVisible = $state(true)
  let signalEnabled = $state(false)
  let audio: AudioContext | undefined
  let lastSignal = ''

  $effect(() => {
    if (!tutorialRequired) return
    settingsOpen = false
    detailActive = false
    detailTrimming = false
    detailSeq++
  })

  const recipient = $derived({
    personId: session.personId ?? '',
    teamId: session.teamId,
    isHost: false,
  })
  const feedUnread = $derived(!!alerts?.unread(recipient, 'feed'))
  const scoresUnread = $derived(!!alerts?.unread(recipient, 'scoreboard'))

  $effect(() => {
    const personId = session.personId
    if (!personId || !supabase) {
      alerts = undefined
      settingsOpen = false
      return
    }
    const watcher = watchNotifications(supabase, personId)
    alerts = watcher
    return watcher.stop
  })

  $effect(() => {
    // Host push delivery follows the live host code (#40): the panel's Lock
    // button and the one-hour TTL end it, and a re-login arms it again.
    // Session and visibility changes re-evaluate; the panel's own unlock,
    // lock, and stale-code paths call it directly for those transitions.
    void alertsVisible
    const personId = session.personId
    const client = supabase
    if (!client || !personId) return
    void import('./lib/web-push').then(({ syncHostPush }) =>
      syncHostPush(client, personId, Boolean(getHostCode()))
    )
  })

  $effect(() => {
    const onVisible = () => (alertsVisible = !document.hidden)
    onVisible()
    document.addEventListener('visibilitychange', onVisible)
    try {
      signalEnabled = localStorage.getItem('cq:alert-signal') === 'on'
    } catch {
      signalEnabled = false
    }
    return () => document.removeEventListener('visibilitychange', onVisible)
  })

  $effect(() => {
    if (alertsVisible)
      alerts?.sync(
        { ...recipient, isHost: Boolean(getHostCode()) },
        showShell && !hostSetup ? screen : null
      )
  })

  function unlockSignal() {
    if (!signalEnabled || !('AudioContext' in window)) return
    try {
      audio ??= new AudioContext()
      if (audio.state === 'suspended') void audio.resume().catch(() => {})
    } catch {
      return
    }
  }

  function setSignal(enabled: boolean) {
    signalEnabled = enabled
    unlockSignal()
    try {
      localStorage.setItem('cq:alert-signal', enabled ? 'on' : 'off')
    } catch {
      return
    }
  }

  $effect(() => {
    if (!alertsVisible || !signalEnabled || !alerts || alerts.level === 'muted') return
    const offer = onboarding?.offer
    const next = alerts.toasts
      .filter((event) => event.sticky || SIGNAL_KINDS.includes(event.kind))
      .at(-1)
    const key = offer?.status === 'pending' ? offer.offeredAt : next?.id.toString()
    if (!key || key === lastSignal) return
    lastSignal = key
    navigator.vibrate?.(100)
    if (!audio || audio.state !== 'running') return
    const tone = audio.createOscillator()
    const gain = audio.createGain()
    const now = audio.currentTime
    tone.frequency.value = 660
    gain.gain.setValueAtTime(0.12, now)
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22)
    tone.connect(gain).connect(audio.destination)
    tone.start()
    tone.stop(now + 0.22)
  })

  function openNotificationSettings(trigger: HTMLElement) {
    settingsTrigger = trigger
    settingsOpen = true
  }

  async function closeNotificationSettings() {
    settingsOpen = false
    await tick()
    settingsTrigger?.focus()
  }

  function openAlert(event: NotificationEvent) {
    if (event.audience === 'host') void openHostSetup()
    else {
      const route = parseHash(`#/${event.route}`)
      if (route) {
        // Host setup covers the shell — a routed alert is invisible until the
        // panel closes, so opening the alert leaves host setup as part of it.
        if (hostSetup) void exitHostSetup()
        pushRoute(route)
        if (event.kind === 'vote-open' && screen === 'feed') void focusViewHeading()
      }
    }
    alerts?.dismiss(event.id)
  }

  function stopBackgroundAlerts() {
    const personId = session.personId
    if (!personId || !supabase || !('serviceWorker' in navigator)) return
    void import('./lib/web-push')
      .then(({ removePush }) => removePush(supabase!, personId))
      .catch(() => {})
  }

  const pinNav = $derived(bottomNavHeight > 0 && bottomNavHeight <= viewportHeight * 0.4)
  const pinHeader = $derived(
    topBarHeight > 0 && topBarHeight + bottomNavHeight <= viewportHeight * 0.45
  )

  $effect.pre(() => {
    if (menuScreen !== null && (menuScreen !== screen || !showShell || hostSetup)) menuScreen = null
  })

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
    if (!hostSetup) return
    const root = document.documentElement.style
    root.setProperty('--setup-bar-height', `${setupBarHeight}px`)
    return () => root.removeProperty('--setup-bar-height')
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
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'teams', filter: `id=eq.${teamId}` },
        refresh
      )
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
    startedAt: { name: number; team_id: number }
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
    stopBackgroundAlerts()
    bumpSessionEpoch()
    clearSession()
    team = null
    teamLoadFailed = false
    currentTask = null
    screen = 'list'
    detailSeq++
    detailError = null
    clearDetailNotice()
    detailActive = false
    detailTrimming = false
    replaceRoute({ name: 'tasks' })
    // The panel closes with the session, but the host code survives (#16):
    // host identity is independent of the player session.
    hostSetup = false
    leftNotice = message
  }

  // Full game reset from the host panel: every people row is gone, so this
  // device signs out and lands on the join screen with the notice. The host
  // code survives (#16) — the panel can be reopened and unlocked as before.
  function handleGameReset(message: string) {
    clearOldTutorialChoices(null)
    signOutWithNotice(message)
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
      const recheck = await supabase!
        .from('people')
        .select('name, team_id')
        .eq('id', pid)
        .maybeSingle()
      if (machine.epoch !== epoch) return
      if (recheck.error || !recheck.data) {
        signOutWithNotice(
          'Your person is no longer in the game — join again with your name to wait in the pool.'
        )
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
            signOutWithNotice(
              'Your person was removed from the game — join again with your name to wait in the pool.'
            )
            return
          }
          const p = payload.new as { name?: unknown; team_id?: unknown } | null
          if (!p || typeof p.name !== 'string') return
          const e = { name: p.name, team_id: typeof p.team_id === 'string' ? p.team_id : null }
          applyEvent(e)
          // Buffered AND applied: the buffer only guards events that could
          // land before the handler attached / between snapshot and replay.
          if (machine.pendingSnapshot) machine.buffer.push(e)
        }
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
      if (document.visibilityState === 'visible' && machine.epoch === myEpoch)
        void reconcilePerson(pid)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      void supabase!.removeChannel(channel)
    }
  })

  let triviaRound = $state(0)
  let onTriviaSubmitted: () => void = () => {}
  let refreshOnboarding: () => void = () => {}

  $effect(() => {
    const pid = session.personId
    onboarding = null
    if (!pid || ENV_MISSING || !supabase) return
    const epoch = machine.epoch
    let stopped = false
    let issued = 0
    let applied = 0
    let submittedSince: number | null = null
    let previous: OnboardingState | null = null
    const refresh = serializeRefresh(async () => {
      if (stopped) return
      const id = ++issued
      const state = await getOnboardingState(supabase!, pid)
      if (stopped || id < applied || machine.epoch !== epoch || session.personId !== pid) return
      applied = id
      if (!state) return
      const roundChanged =
        previous?.phase === 'idle' &&
        state.phase === 'idle' &&
        previous.attempt != null &&
        (state.attempt == null ||
          previous.cycle !== state.cycle ||
          previous.attempt.startedAt !== state.attempt.startedAt)
      const lostSubmission =
        submittedSince !== null &&
        id > submittedSince &&
        state.phase === 'idle' &&
        !state.attempt?.submittedAt
      if (submittedSince !== null && id > submittedSince) submittedSince = null
      if (roundChanged || lostSubmission) triviaRound += 1
      previous = state
      onboarding = state
      if (state.offer?.status === 'accepted' && !session.teamId) void reconcilePerson(pid)
    })
    const channel = supabase!
      .channel(`onboarding:${pid}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'draft_state' },
        () => void refresh()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'captain_offers', filter: `person_id=eq.${pid}` },
        () => void refresh()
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
    refreshOnboarding = () => void refresh()
    void refresh()
    return () => {
      stopped = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      void supabase!.removeChannel(channel)
    }
  })

  const waitingCopy = $derived.by(() => {
    switch (onboarding?.phase) {
      case 'draft':
        return 'Drafting teams…'
      case 'complete':
        return 'Ask the host for a seat.'
      default:
        return 'Draft begins soon.'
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
    const watcher = watchDraft(
      supabase,
      personId,
      () => machine.epoch === epoch && session.personId === personId
    )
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
    if (
      !confirm(
        'Leave the game on this device? Your person stays in the game — sign back in with your name to resume.'
      )
    ) {
      return
    }
    stopBackgroundAlerts()
    bumpSessionEpoch()
    clearSession()
    team = null
    teamLoadFailed = false
    currentTask = null
    screen = 'list'
    detailSeq++
    detailError = null
    clearDetailNotice()
    detailActive = false
    detailTrimming = false
    replaceRoute({ name: 'tasks' })
  }

  async function openHostSetup() {
    hostSetup = true
    await tick()
    exitHostSetupButton?.focus()
  }

  async function exitHostSetup() {
    // #16: leaving the panel keeps the host code (1-hour sliding TTL) so a
    // back-navigation does not re-lock it; only the Lock button clears it.
    hostSetup = false
    await tick()
    const trigger = menuButton ?? hostSetupButton
    trigger?.focus()
  }

  function runMenuAction(action?: () => void) {
    menuScreen = null
    menuButton?.focus({ preventScroll: true })
    action?.()
  }

  async function toggleMenu() {
    if (menuScreen !== null) {
      runMenuAction()
      return
    }
    menuScreen = screen
    await tick()
    if (menuScreen !== null) firstMenuAction?.focus({ preventScroll: true })
  }

  function dismissMenuOnEscape(event: KeyboardEvent) {
    if (menuScreen === null || event.key !== 'Escape') return
    event.preventDefault()
    runMenuAction()
  }

  function dismissMenuOutside(event: MouseEvent) {
    if (menuScreen !== null && !menuButton?.parentElement?.contains(event.target as Node)) {
      menuScreen = null
    }
  }

  // ---------------------------------------------------------------------------
  // P-1509 hash routing. Buttons stay <button>s (wiring hash via
  // location.hash keeps the existing nav tests and styling intact) and every
  // nav pushes a history entry — Back/Forward, direct load/reload, and the
  // address bar all restore the view through the hashchange handler below.
  // Phase views (welcome/pool/trivia/draft/host) always win over the
  // route: the route only drives the shell once the session is seated, so a
  // deep link to #/feed while in the pool simply waits for the seat.
  // ---------------------------------------------------------------------------

  function pushRoute(route: AppRoute) {
    const hash = routeToHash(route)
    if (location.hash !== hash) location.hash = hash
    else applyRoute(route) // already on this hash — apply without a new entry
  }

  // replaceState canonicalizes (invalid hash, unknown task id, sign-out)
  // without adding a history entry, so Back never loops onto a bad route.
  function replaceRoute(route: AppRoute) {
    history.replaceState(null, '', routeToHash(route))
  }

  function clearDetailNotice() {
    detailNotice = null
  }

  // In-flight capture/upload policy: TaskDetail's busy (compress/check/
  // upload) and trimming signals arrive via onbusy.
  function guardLeaveDetail(): boolean {
    if (screen !== 'detail' || !detailActive) return true
    const message = detailTrimming
      ? 'Leaving now discards your video trim. Leave this task?'
      : 'A submission is still being prepared or uploaded. A video upload can resume when you return; a photo upload cannot. Leave this task?'
    return confirm(message)
  }

  // Move keyboard/screen-reader focus to the destination heading on a
  // deliberate transition. Skipped when TaskList's own restore effect will
  // focus the tapped card (return from detail); async data loads inside a
  // screen never re-focus, so focus is never stolen mid-load. Lazily
  // imported screens (map/draft/team) briefly show a placeholder, so the
  // lookup retries briefly until that screen's heading lands.
  let focusSeq = 0
  async function focusViewHeading() {
    const seq = ++focusSeq
    for (let attempt = 0; attempt < 20; attempt++) {
      await tick()
      if (seq !== focusSeq || tutorialBlocked) return
      const heading = document.querySelector<HTMLElement>(
        'main h1[tabindex="-1"], main h2[tabindex="-1"], main #check-ins-heading'
      )
      if (heading) {
        window.scrollTo(0, 0)
        heading.focus({ preventScroll: true })
        return
      }
      await new Promise<void>((r) => setTimeout(r, 50))
    }
  }

  function applyRoute(route: AppRoute, wasPop = false) {
    if (route.name === 'draft') {
      // Phase-gated: the live draft renders from the phase branch while a
      // draft runs; otherwise the default view shows and the hash waits.
      return
    }
    if (route.name === 'task-detail') {
      const taskId = route.taskId ?? ''
      if (screen === 'detail' && currentTask?.id === taskId) return
      // Detail -> detail (manual URL edit) must run the same guard; a leave
      // during upload/recording is not silent just because the screen stays
      // detail. Revert the URL on the current entry: popping with
      // history.forward() here would re-enter the other task and re-prompt.
      if (screen === 'detail' && !guardLeaveDetail()) {
        if (currentTask) replaceRoute({ name: 'task-detail', taskId: currentTask.id })
        return
      }
      void loadTaskById(taskId)
      return
    }
    if (screen === 'detail' && !guardLeaveDetail()) {
      // Declined: the screen never left. Restore the detail URL without
      // consuming the entry the Back just landed on. If this was a history
      // traversal, forward() returns to the detail entry; a manual hash edit
      // pushed a new entry, so replace it instead.
      if (currentTask) {
        if (wasPop) history.forward()
        else replaceRoute({ name: 'task-detail', taskId: currentTask.id })
      }
      return
    }
    detailSeq++
    detailError = null
    const next = {
      tasks: 'list',
      feed: 'feed',
      scoreboard: 'scoreboard',
      map: 'map',
      team: 'team',
    }[route.name as 'tasks' | 'feed' | 'scoreboard' | 'map' | 'team']
    const changed = screen !== next || currentTask !== null
    screen = next as typeof screen
    currentTask = null
    if (changed) {
      // Returning to the list with a saved position keeps TaskList's card
      // focus restoration (no heading focus in that case).
      if (!(next === 'list' && savedListTaskId !== null)) void focusViewHeading()
    }
  }

  async function loadTaskById(taskId: string) {
    const seq = ++detailSeq
    detailError = null
    detailPushedFromList = false
    screen = 'detail'
    currentTask = null
    // A malformed id (manual edit, truncated share link) is not a network
    // problem: say not found and return to the list instead of surfacing a
    // 22P02 invalid-uuid as an unwinnable connectivity error.
    if (!isTaskId(taskId)) {
      detailNotice = 'Task not found.'
      replaceRoute({ name: 'tasks' })
      screen = 'list'
      void focusViewHeading()
      return
    }
    if (!supabase) {
      detailError = "Couldn't load the task — the app isn't configured."
      return
    }
    const { data, error } = await supabase.from('tasks').select('*').eq('id', taskId).maybeSingle()
    if (seq !== detailSeq) return // navigated away while loading
    // PGRST116 is PostgREST's no-rows signal surfacing as an error on some
    // clients; 22P02 is an invalid uuid that slipped past the check above.
    // Both mean "unknown id", like the null-data case.
    const code = (error as { code?: string } | null)?.code
    const notFound = !error || code === 'PGRST116' || code === '22P02'
    if (!notFound) {
      detailError =
        "Couldn't reach the game to load that task. Check your connection and try again."
      return
    }
    if (!data) {
      // Unknown/deleted id: land on the task list with an announcement.
      detailNotice = 'That task is no longer available.'
      replaceRoute({ name: 'tasks' })
      screen = 'list'
      void focusViewHeading()
      return
    }
    currentTask = data as TaskRow
    void focusViewHeading()
  }

  $effect(() => {
    // Canonicalize a bad hash immediately (even before a session exists) so
    // it never becomes a history trap; a good hash simply waits for the
    // session/team to load and is applied by the ready effect below.
    if (location.hash && parseHash(location.hash) === null) replaceRoute({ name: 'tasks' })
    const onPop = () => {
      navWasPop = true
    }
    const onHash = () => {
      if (location.hash === '#/scoreboard?host=1') {
        void openHostSetup()
        return
      }
      if (!shellReady) {
        navWasPop = false
        return
      } // waits for the session
      const wasPop = navWasPop
      navWasPop = false
      const route = parseHash(location.hash)
      if (route) applyRoute(route, wasPop)
      else replaceRoute({ name: 'tasks' })
    }
    window.addEventListener('popstate', onPop)
    window.addEventListener('hashchange', onHash)
    const onPushClick = (event: MessageEvent) => {
      const hash = event.data?.hash
      if (event.data?.type !== 'quest-notification' || typeof hash !== 'string' || !parseHash(hash))
        return
      if (hostSetup && hash !== '#/scoreboard?host=1') void exitHostSetup()
      if (location.hash !== hash) location.hash = hash
      else onHash()
    }
    navigator.serviceWorker?.addEventListener('message', onPushClick)
    if (location.hash === '#/scoreboard?host=1') untrack(onHash)
    return () => {
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('hashchange', onHash)
      navigator.serviceWorker?.removeEventListener('message', onPushClick)
    }
  })

  $effect(() => {
    // Session/team/chat arrival (join, seat, stored-session resync) applies
    // the pending hash once. Phase eligibility is re-checked by applyRoute:
    // a #/draft hash only takes effect while a draft is live.
    if (shellReady && !prevReady) {
      const route = parseHash(location.hash)
      if (route) applyRoute(route)
    }
    prevReady = shellReady
  })

  // Best-effort guard for leaving the document (closing the tab, reload,
  // cross-document Back) while a capture/upload is in flight. Browsers only
  // show their generic confirmation, never custom text, and some mobile
  // browsers ignore beforeunload entirely. In-app navigation still uses the
  // explicit confirm in guardLeaveDetail.
  $effect(() => {
    if (!detailActive) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  })

  // Every screen gets a meaningful document.title; phase-driven views map
  // onto PHASE_TITLES while the shell maps onto routeTitle.
  $effect(() => {
    if (ENV_MISSING) document.title = PHASE_TITLES.setup
    else if (tutorialRequired) document.title = PHASE_TITLES.tutorial
    else if (checkingTutorial && !draftVisible) document.title = PHASE_TITLES.loading
    else if (hostSetup) document.title = PHASE_TITLES.hostSetup
    else if (!joined) document.title = PHASE_TITLES.welcome
    else if (draftPhasePending) document.title = PHASE_TITLES.loading
    else if (draftMode && draft) document.title = routeTitle({ name: 'draft' })
    else if (!session.teamId) {
      document.title = onboarding?.phase === 'idle' ? PHASE_TITLES.trivia : PHASE_TITLES.pool
    } else if (!team) document.title = PHASE_TITLES.loading
    else if (screen === 'detail')
      document.title = routeTitle({ name: 'task-detail' }, currentTask?.title)
    else if (screen === 'feed') document.title = routeTitle({ name: 'feed' })
    else if (screen === 'scoreboard') document.title = routeTitle({ name: 'scoreboard' })
    else if (screen === 'map') document.title = routeTitle({ name: 'map' })
    else if (screen === 'team') document.title = routeTitle({ name: 'team' })
    else document.title = routeTitle({ name: 'tasks' })
  })

  function openTask(task: TaskRow) {
    if (screen === 'list') {
      savedListScroll = window.scrollY
      savedListTaskId = task.id
      detailPushedFromList = true
    } else {
      // Opened from the map: there is no list position to come back to.
      savedListScroll = null
      savedListTaskId = null
      detailPushedFromList = false
    }
    clearDetailNotice()
    detailSeq++
    detailError = null
    currentTask = task
    screen = 'detail'
    // A pushed screen starts at the top, like a native drill-down.
    window.scrollTo(0, 0)
    pushRoute({ name: 'task-detail', taskId: task.id })
    void focusViewHeading()
  }

  function closeTask() {
    if (!guardLeaveDetail()) return
    const restoring = savedListTaskId !== null
    const pop = detailPushedFromList
    detailPushedFromList = false
    // The list remounts while loading; start at the top, then TaskList's
    // restore effect jumps to the saved position once content lands.
    window.scrollTo(0, 0)
    screen = 'list'
    currentTask = null
    if (pop) {
      // Pop the detail entry so one browser Back returns to the list instead
      // of reopening the closed task. hashchange applies #/tasks to the
      // freshly revealed list entry.
      history.back()
    } else {
      // Deep-link / reloaded detail: there is no list entry behind us, so
      // canonicalize this entry instead of stacking another one.
      replaceRoute({ name: 'tasks' })
    }
    // On a restore TaskList focuses the tapped card; otherwise the heading.
    if (!restoring) void focusViewHeading()
  }

  function toFeed() {
    clearDetailNotice()
    screen = 'feed'
    currentTask = null
    pushRoute({ name: 'feed' })
    void focusViewHeading()
  }

  function toScoreboard() {
    clearDetailNotice()
    screen = 'scoreboard'
    currentTask = null
    pushRoute({ name: 'scoreboard' })
    void focusViewHeading()
  }

  function toTeam() {
    clearDetailNotice()
    screen = 'team'
    currentTask = null
    pushRoute({ name: 'team' })
    void focusViewHeading()
  }

  function toMap() {
    clearDetailNotice()
    screen = 'map'
    currentTask = null
    pushRoute({ name: 'map' })
    void focusViewHeading()
  }

  function restoreDone() {
    savedListScroll = null
    savedListTaskId = null
  }

  function toTasks() {
    // Closing detail must pop the detail entry, not push a second list entry.
    if (screen === 'detail') {
      closeTask()
      return
    }
    clearDetailNotice()
    restoreDone()
    screen = 'list'
    currentTask = null
    pushRoute({ name: 'tasks' })
    void focusViewHeading()
  }

  function reportBug(reportScreen: BugReportScreen, trigger: HTMLElement) {
    const task = reportScreen === 'task_detail' ? currentTask : null
    void reportDialog?.open(
      {
        screen: reportScreen,
        taskId: task?.id ?? null,
        taskTitle: task?.title,
        teamId: joined ? session.teamId : null,
        reporterName: joined ? session.personName : null,
      },
      trigger
    )
  }
</script>

<svelte:window
  bind:innerHeight={viewportHeight}
  onkeydown={dismissMenuOnEscape}
  onclick={dismissMenuOutside}
  onpointerdown={unlockSignal}
/>

{#snippet notificationButton()}
  <button
    class="text-link-button"
    type="button"
    onclick={(event) => openNotificationSettings(event.currentTarget)}
  >
    Notifications
  </button>
{/snippet}

{#snippet reportButton(reportScreen: BugReportScreen, inline = false)}
  <button
    class="text-link-button"
    class:report-button={inline}
    type="button"
    aria-haspopup="dialog"
    onclick={(event) => reportBug(reportScreen, event.currentTarget)}
  >
    {#if inline}Report<br />a bug{:else}Report a bug{/if}
  </button>
{/snippet}

{#snippet screenLoadFailed(name: string)}
  <div class="card center">
    <p class="error-box" role="alert">
      Couldn't load the {name} screen. Check your connection and try again.
    </p>
    <button class="btn btn-primary" type="button" onclick={() => location.reload()}>Retry</button>
  </div>
{/snippet}

{#snippet reviewAffordance()}
  {#if session.personId && onboarding?.attempt?.submittedAt}
    {#await import('./screens/ReviewAffordance.svelte') then m}
      {@const Affordance = m.default}
      <Affordance {supabase} personId={session.personId} attempt={onboarding?.attempt ?? null} />
    {/await}
  {/if}
{/snippet}

{#if showShell && !hostSetup}
  <div class="shell-header" class:pinned={pinHeader} bind:offsetHeight={topBarHeight}>
    <header class="top-bar">
      <div class="brand">
        <div class="brand-title">
          <img
            class="brand-mark"
            src="{import.meta.env.BASE_URL}cq_logo.webp"
            width="30"
            height="30"
            alt=""
          />
          <span class="brand-name">Christmas Quest</span>
        </div>
      </div>
      <div
        class="top-actions"
        onfocusout={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node))
            menuScreen = null
        }}
      >
        <button
          class="top-action menu-toggle"
          type="button"
          aria-label="Game menu"
          aria-expanded={menuScreen !== null}
          aria-controls="game-menu"
          bind:this={menuButton}
          onclick={toggleMenu}
        >
          <span aria-hidden="true">☰</span>
        </button>
        <div class="top-menu" id="game-menu" hidden={menuScreen === null}>
          <button type="button" bind:this={firstMenuAction} onclick={() => runMenuAction(toTeam)}>
            My team
          </button>
          <button type="button" onclick={() => runMenuAction(openHostSetup)}>Host setup</button>
          <button
            type="button"
            onclick={() => {
              runMenuAction()
              if (menuButton) openNotificationSettings(menuButton)
            }}
          >
            Notifications
          </button>
          <button type="button" onclick={() => runMenuAction(leaveGame)}>Leave game</button>
          <button
            type="button"
            aria-haspopup="dialog"
            onclick={() => {
              runMenuAction()
              if (menuButton) reportBug(shellReportScreen, menuButton)
            }}
          >
            Report a bug
          </button>
        </div>
      </div>
    </header>
    {#if supabase && gameClock?.resultsFinalisedAt != null}
      {#key gameClock.resultsFinalisedAt}
        {#await import('./lib/WinnerBanner.svelte') then { default: WinnerBanner }}
          <WinnerBanner {supabase} clock={gameClock} onstandings={toScoreboard} />
        {/await}
      {/key}
    {/if}
  </div>
{/if}

{#if alerts && !tutorialBlocked}
  <ToastStack events={alerts.toasts} onopen={openAlert} ondismiss={alerts.dismiss} />
{/if}

{#if pushConfigured && joined && alerts && !tutorialBlocked && !settingsOpen}
  {#await import('./lib/NotificationPrompt.svelte') then { default: NotificationPrompt }}
    <NotificationPrompt
      supabase={supabase!}
      personId={session.personId!}
      gameStart={gameClock?.gameStart ?? null}
      level={alerts.level}
      onlevel={alerts.setLevel}
    />
  {/await}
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
{:else if tutorialRequired && gameClock}
  <main class="screen">
    <Tutorial limits={gameClock.limits} onfinish={finishTutorial} />
  </main>
{:else if checkingTutorial && !draftVisible}
  <main class="screen">
    <div class="card center">
      {#if clockLoadFailed}
        <h1><WarningIcon /> Connection trouble</h1>
        <p class="muted">Couldn't check whether the game has started.</p>
        <button class="btn btn-secondary" type="button" onclick={() => refreshGameClock()}>
          Retry
        </button>
      {:else}
        <h1><HourglassIcon /> One moment…</h1>
        <p class="muted" role="status">Checking the game clock…</p>
      {/if}
    </div>
  </main>
{:else if hostSetup}
  <header class="setup-bar" bind:offsetHeight={setupBarHeight}>
    <button
      class="btn btn-secondary"
      type="button"
      bind:this={exitHostSetupButton}
      onclick={exitHostSetup}
    >
      ← {joined ? 'Back to game' : 'Back to join'}
    </button>
  </header>
  <main class="screen-body">
    {#await import('./screens/Scoreboard.svelte')}
      <p class="muted" role="status">Loading host setup…</p>
    {:then { default: ScoreboardScreen }}
      <ScoreboardScreen supabase={supabase!} setup onreset={handleGameReset} />
    {:catch}
      {@render screenLoadFailed('host setup')}
    {/await}
  </main>
  <div class="footer-links report-footer">{@render reportButton('scoreboard')}</div>
{:else if !joined}
  <Join onjoined={handleJoined} notice={leftNotice} />
  <div class="welcome-actions">
    <button
      class="text-link-button"
      type="button"
      bind:this={hostSetupButton}
      onclick={openHostSetup}
    >
      Host setup
    </button>
    <div class="footer-links report-footer">{@render reportButton('join')}</div>
  </div>
{:else if draftMode && draft}
  {#await import('./screens/Draft.svelte')}
    <main class="screen">
      <div class="card center">
        <p class="muted" role="status">Loading draft…</p>
      </div>
    </main>
  {:then { default: DraftScreen }}
    {#key draft}
      <DraftScreen
        supabase={supabase!}
        store={draft}
        mode={draftMode}
        attempt={onboarding?.attempt ?? null}
        offer={onboarding?.offer ?? null}
        oncaptainresponse={() => refreshOnboarding()}
        personId={session.personId!}
        seatReady={draftSeatReady}
        oncontinue={finishDraft}
        onleave={leaveGame}
        onhostsetup={openHostSetup}
        review={reviewAffordance}
      >
        {#snippet report()}{@render reportButton('join')}{/snippet}
        {#snippet notifications()}{@render notificationButton()}{/snippet}
      </DraftScreen>
    {/key}
  {:catch}
    <main class="screen">{@render screenLoadFailed('draft')}</main>
  {/await}
{:else if draftPhasePending}
  <main class="screen">
    <div class="card center">
      <h1><HourglassIcon /> One moment…</h1>
      <p class="muted" role="status">Loading the game…</p>
    </div>
  </main>
{:else if !session.teamId}
  {#if onboarding?.phase === 'idle' && session.personId}
    <div class="setup-bar footer-links">
      <button class="text-link-button" type="button" onclick={leaveGame}>Leave game</button>
      {@render reportButton('join')}
    </div>
    {#key triviaRound}
      <Trivia
        supabase={supabase!}
        personId={session.personId}
        attempt={onboarding.attempt}
        onsubmitted={() => onTriviaSubmitted()}
      />
    {/key}
  {:else}
    <main class="screen">
      <div class="card center">
        <h1 bind:this={poolHeading} tabindex="-1">You're in the pool, {session.personName}!</h1>
        <div class="pool-hourglass">
          <HourglassIcon width="64" height="64" />
        </div>
        <p class="muted">{waitingCopy}</p>
        {#if onboarding?.attempt?.score != null && onboarding.attempt.total != null}
          <p role="status">Trivia score: {onboarding.attempt.score}/{onboarding.attempt.total}</p>
        {/if}
        {@render reviewAffordance()}
        {#if personLoadFailed}
          <p class="error-box" role="alert">Can't reach the game. Showing the last known state.</p>
          <button class="btn btn-secondary" type="button" onclick={retryPerson}>Retry</button>
        {/if}
        <div class="footer-links pool-actions">
          <button class="text-link-button" type="button" onclick={leaveGame}>Leave game</button>
          {@render reportButton('join')}
        </div>
      </div>
    </main>
  {/if}
  <div class="footer-links report-footer">
    {@render notificationButton()}
    <button
      class="text-link-button"
      type="button"
      bind:this={hostSetupButton}
      onclick={openHostSetup}
    >
      Host setup
    </button>
  </div>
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
  {#await import('./screens/TaskDetail.svelte')}
    <main class="screen">
      <div class="card center">
        <p class="muted" role="status">Loading task…</p>
      </div>
    </main>
  {:then { default: TaskDetailScreen }}
    <TaskDetailScreen
      supabase={supabase!}
      team={team!}
      task={currentTask}
      personId={session.personId!}
      onclose={closeTask}
      onreport={(trigger) => reportBug('task_detail', trigger)}
      onbusy={(active, trimming) => {
        detailActive = active
        detailTrimming = trimming
      }}
    />
  {:catch}
    <main class="screen">{@render screenLoadFailed('task')}</main>
  {/await}
{:else if screen === 'detail' && detailError}
  <main class="screen">
    <div class="card center">
      <p class="error-box" role="alert">{detailError}</p>
      <button
        class="btn btn-primary"
        type="button"
        onclick={() => {
          const route = parseHash(location.hash)
          if (route?.name === 'task-detail' && route.taskId) void loadTaskById(route.taskId)
        }}
      >
        Retry
      </button>
      <button class="btn btn-secondary" type="button" onclick={closeTask}>Back to tasks</button>
    </div>
  </main>
{:else if screen === 'detail'}
  <main class="screen">
    <div class="card center">
      <p class="muted" role="status">Loading task…</p>
    </div>
  </main>
{:else if screen === 'feed'}
  <main class="screen-body feed-screen">
    {#await import('./screens/Feed.svelte')}
      <p class="muted" role="status">Loading feed…</p>
    {:then { default: FeedScreen }}
      <FeedScreen supabase={supabase!} onstandings={toScoreboard} />
    {:catch}
      {@render screenLoadFailed('feed')}
    {/await}
  </main>
{:else if screen === 'scoreboard'}
  <main class="screen-body">
    {#await import('./screens/Scoreboard.svelte')}
      <p class="muted" role="status">Loading scoreboard…</p>
    {:then { default: ScoreboardScreen }}
      <ScoreboardScreen supabase={supabase!} triviaAttempt={onboarding?.attempt ?? null} />
    {:catch}
      {@render screenLoadFailed('scoreboard')}
    {/await}
  </main>
{:else if screen === 'team' && session.teamId}
  <main class="screen-body">
    {#await import('./screens/TeamCard.svelte')}
      <p class="muted" role="status">Loading team…</p>
    {:then { default: TeamCardScreen }}
      <TeamCardScreen
        supabase={supabase!}
        personId={session.personId!}
        teamId={session.teamId}
        onstandings={toScoreboard}
      />
    {:catch}
      {@render screenLoadFailed('team')}
    {/await}
  </main>
{:else if screen === 'map'}
  <main class="screen-body map-screen">
    {#await import('./screens/Map.svelte')}
      <p class="muted" role="status">Loading map…</p>
    {:then { default: MapScreen }}
      <MapScreen supabase={supabase!} teamId={session.teamId} />
    {:catch}
      {@render screenLoadFailed('map')}
    {/await}
  </main>
{:else}
  <main class="screen-body">
    {#if detailNotice}
      <p class="route-notice" role="status">{detailNotice}</p>
    {/if}
    <TaskList
      supabase={supabase!}
      team={team!}
      savedScroll={savedListScroll}
      savedTaskId={savedListTaskId}
      onrestored={restoreDone}
      onopen={openTask}
    />
  </main>
{/if}

{#if showShell && !hostSetup}
  {#if pinNav}<div class="nav-spacer" aria-hidden="true"></div>{/if}
  <CountdownPill supabase={supabase!} />
  <footer class="bottom-nav" class:pinned={pinNav} bind:offsetHeight={bottomNavHeight}>
    <nav class="nav-links" aria-label="Main">
      <button
        class="nav-item"
        aria-current={screen === 'list' ? 'page' : undefined}
        type="button"
        onclick={toTasks}
      >
        <TasksIcon class="nav-icon" /><span>Tasks</span>
      </button>
      <button
        class="nav-item"
        aria-current={screen === 'feed' ? 'page' : undefined}
        aria-label={feedUnread ? 'Feed, unread activity' : undefined}
        type="button"
        onclick={toFeed}
      >
        <FeedIcon class="nav-icon" /><span>Feed</span>
        {#if feedUnread}<span class="unread-dot" aria-hidden="true"></span>{/if}
      </button>
      <button
        class="nav-item"
        aria-current={screen === 'map' ? 'page' : undefined}
        type="button"
        onclick={toMap}
      >
        <MapIcon class="nav-icon" /><span>Map</span>
      </button>
      <button
        class="nav-item"
        aria-current={screen === 'scoreboard' ? 'page' : undefined}
        aria-label={scoresUnread ? 'Scores, unread activity' : undefined}
        type="button"
        onclick={toScoreboard}
      >
        <TrophyIcon class="nav-icon" /><span>Scores</span>
        {#if scoresUnread}<span class="unread-dot" aria-hidden="true"></span>{/if}
      </button>
      <div class="nav-report">
        <span aria-hidden="true">|</span>
        {@render reportButton(shellReportScreen, true)}
      </div>
    </nav>
  </footer>
{/if}

{#if supabase && !tutorialBlocked}
  <BugReportDialog {supabase} bind:this={reportDialog} />
{/if}

{#if settingsOpen && alerts && session.personId && supabase && !tutorialBlocked}
  {#await import('./lib/NotificationSettings.svelte') then { default: NotificationSettings }}
    <NotificationSettings
      {supabase}
      personId={session.personId}
      gameStart={gameClock?.gameStart ?? null}
      level={alerts.level}
      signal={signalEnabled}
      onlevel={alerts.setLevel}
      onsignal={setSignal}
      onclose={closeNotificationSettings}
    />
  {:catch}
    <p class="error-box" role="alert">Couldn't open notifications. Close and try again.</p>
    <button class="btn btn-secondary" type="button" onclick={closeNotificationSettings}>
      Close
    </button>
  {/await}
{/if}

<style>
  .nav-item {
    position: relative;
  }

  .unread-dot {
    position: absolute;
    inset-block-start: 5px;
    inset-inline-end: 5px;
    inline-size: 8px;
    block-size: 8px;
    border-radius: 50%;
    background: var(--green-text);
  }

  .screen {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    padding: max(24px, env(safe-area-inset-top, 0px)) max(16px, env(safe-area-inset-right, 0px))
      max(24px, env(safe-area-inset-bottom, 0px)) max(16px, env(safe-area-inset-left, 0px));
  }

  .center {
    text-align: center;
  }

  .center h1 {
    margin-bottom: 8px;
  }

  .pool-hourglass {
    display: grid;
    place-items: center;
  }

  .pool-hourglass + p {
    margin-block-start: 8px;
  }

  .screen-body {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  /* The map route owns the viewport: the page never scrolls the map away;
     only the check-in list scrolls internally. */
  .map-screen {
    /* Definite height between the bars: without it the flex item grows with
       its content and the document itself scrolls the map away. */
    block-size: calc(100dvh - var(--top-bar-height, 0px) - var(--bottom-nav-height, 0px));
    min-block-size: 0;
    overflow: hidden;
  }

  .feed-screen > :global(header .title-row) {
    flex-wrap: wrap;
  }

  .top-actions {
    position: relative;
    flex: none;
  }

  .menu-toggle {
    display: grid;
    place-items: center;
    inline-size: var(--target-size);
    padding: 0;
    font-size: 1.2rem;
    line-height: 1;
  }

  .top-menu {
    position: absolute;
    inset-block-start: calc(100% + 4px);
    inset-inline-end: 0;
    inline-size: max-content;
    max-inline-size: calc(100vw - 32px - var(--inset-left) - var(--inset-right));
    padding: 4px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    box-shadow: var(--shadow-md);
  }

  .top-menu:not([hidden]) {
    display: grid;
  }

  .top-menu button {
    min-block-size: var(--target-size);
    min-inline-size: var(--target-size);
    padding: 4px 12px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--text);
    font-size: 0.875rem;
    text-align: start;
    overflow-wrap: anywhere;
  }

  .top-menu button:hover {
    background: var(--card-soft);
  }

  /* P-1595: the shell's footer row is the shared .footer-links row
     (app.css) plus this shell's centring and safe-area padding. */
  .report-footer {
    justify-content: center;
    /* P-1621: while the notification opt-in card is up, the row steps above
       it (the card publishes the room it needs) instead of being covered. */
    margin-block-end: var(--push-prompt-space, 0px);
    padding: 8px env(safe-area-inset-right, 0px) calc(8px + env(safe-area-inset-bottom, 0px))
      env(safe-area-inset-left, 0px);
  }

  /* #13: the welcome card is 24rem wide (Join.svelte) inside the shell's
     inline gutters; these actions share that column so nothing overlaps the
     card and neither action spans the wider shell. They share ONE row (the
     welcome page must fit the window): the row wraps only when its own two
     cells cannot fit side by side (200% text). */
  .welcome-actions {
    display: flex;
    flex-direction: row;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 8px 24px;
    /* 24rem of card + the same 16px gutters the card sits inside. */
    inline-size: 100%;
    max-inline-size: calc(24rem + 32px);
    margin-inline: auto;
    /* The row owns the safe-area padding; the card above it already spends
       the top gutter. */
    padding: 0 max(16px, var(--inset-right)) max(8px, var(--inset-bottom))
      max(16px, var(--inset-left));
  }

  /* Inside the row the report button is just a cell: the row's own padding
     and gap place it, so it contributes no footer block of its own. */
  .welcome-actions .report-footer {
    padding: 0;
  }

  /* Pool card actions: the same shared row, centred inside the card. */
  .pool-actions {
    justify-content: center;
  }

  /* Same inset treatment as the shell bars — the setup view replaces them.
     Insets flow through the :root tokens (app.css), so fixtures can fake a
     notch by overriding --inset-*. */
  .setup-bar {
    padding: max(12px, var(--inset-top)) max(16px, var(--inset-right)) 12px
      max(16px, var(--inset-left));
  }

  /* Host setup unmounts the shell bars but the page still scrolls: this bar
     pins to the viewport top so "Back to game" never scrolls away. */
  header.setup-bar {
    position: sticky;
    top: 0;
    z-index: 45;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
  }

  .nav-report {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    flex: 1 1 0;
    min-inline-size: 0;
    color: var(--muted);
    font-size: 0.72rem;
  }

  .report-button {
    max-inline-size: 100%;
    padding: 4px 2px;
    font-size: inherit;
    line-height: 1.2;
    overflow-wrap: anywhere;
    border-radius: 12px;
  }

  .report-button:hover {
    color: var(--text);
  }

  .route-notice {
    margin: 12px 16px 0;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--card);
    color: var(--text);
    font-size: 0.95rem;
  }
</style>
