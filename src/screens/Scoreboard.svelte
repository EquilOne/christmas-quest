<script lang="ts">
  import { onDestroy } from 'svelte'
  import type { Component } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { teamDisplayName, colorHex, type RosterPerson, type TeamRow } from '../lib/config'
  import GearDarkIcon from '../lib/icons/GearDarkIcon.svelte'
  import GearLightIcon from '../lib/icons/GearLightIcon.svelte'
  import TrophyDarkIcon from '../lib/icons/TrophyDarkIcon.svelte'
  import TrophyLightIcon from '../lib/icons/TrophyLightIcon.svelte'
  import MedalIcon from '../lib/medals/MedalIcon.svelte'
  import {
    computeScoreboard,
    rankScores,
    type BonusAwardRow,
    type BonusRow,
    type ScoreInput,
    type SubmissionRow,
    type TaskRow,
    type TeamScore,
  } from '../lib/scoring'
  import { getGameState, type GameLimits } from '../lib/game'
  import { pagedAll, tableOrder } from '../lib/paged'
  import { serializeRefresh } from '../lib/refresh'
  import { session } from '../lib/session.svelte'
  import type { Supabase } from '../lib/supabase'
  import type { OnboardingAttempt } from '../lib/trivia'
  import { mascotLoader } from '../lib/mascots'
  import {
    TEAM_MASCOTS,
    isTeamMascot,
    type TeamMascot,
  } from '../../supabase/functions/_shared/team-identity.ts'

  // Props contract for integration (App.svelte routing is owned by another lane):
  //   <Scoreboard supabase={supabase} />
  // Fully self-contained — fetches teams, tasks, submissions, bonuses,
  // bonus_awards, people and game_state itself; no session/team required
  // (every visitor sees the same board, which is also the future host panel
  // home, P-1448).
  let {
    supabase,
    setup = false,
    onreset = null,
    triviaAttempt = null,
  }: {
    supabase: Supabase
    setup?: boolean
    onreset?: ((message: string) => void) | null
    triviaAttempt?: OnboardingAttempt | null
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const GearIcon = $derived(darkScheme.current ? GearDarkIcon : GearLightIcon)
  const TrophyIcon = $derived(darkScheme.current ? TrophyDarkIcon : TrophyLightIcon)

  let teams = $state<TeamRow[]>([])
  let tasks = $state<TaskRow[]>([])
  let submissions = $state<SubmissionRow[]>([])
  let bonuses = $state<BonusRow[]>([])
  let bonusAwards = $state<BonusAwardRow[]>([])
  let people = $state<RosterPerson[]>([])
  let gameStart = $state<number | null>(null)
  let endedAt = $state<number | null>(null)
  let resultsFinalisedAt = $state<number | null>(null)
  let votesOpenAt = $state<number | null>(null)
  let limits = $state<GameLimits | null>(null)
  let frostbyteInterval = $state<number | null>(null)
  let clockError = $state(true)
  // Raw inputs, not the computed board: the board is derived with the
  // ticking clock so the return penalty visibly accrues every second
  // (P-1527) while a failed reload keeps the last verified numbers.
  let boardInputs = $state.raw<ScoreInput | null>(null)
  // The host panel mounts only on the host setup route (setup); the player
  // scoreboard carries captain tools alone (P-1556).
  let loading = $state(true)
  let loadError = $state<string | null>(null)
  let expanded = $state<Set<string>>(new Set())
  let now = $state(Date.now())

  const ended = $derived(endedAt !== null)
  const finalised = $derived(resultsFinalisedAt !== null)
  const lastBoard = $derived(boardInputs ? computeScoreboard({ ...boardInputs, now }) : null)
  const ranked = $derived(lastBoard ? rankScores(lastBoard.scores) : [])

  // Mirrors StandingsMini's `id === teamId` guard: a signed-out or pool
  // viewer (teamId null) matches nothing.
  function isOwnTeam(teamId: string): boolean {
    return session.teamId !== null && teamId === session.teamId
  }

  // P-1544 (GH #35): a finished game gets a recap — how long it ran and how
  // much play it produced. Derived from the same board the standings use, so
  // the numbers always agree with the cards below; the champion profile
  // carries the winner, so the summary does not repeat it.
  const finalStats = $derived.by(() => {
    if (!finalised) return null
    return {
      teams: ranked.length,
      tasks: ranked.reduce((n, s) => n + s.taskLines.length, 0),
      bonuses: ranked.reduce((n, s) => n + s.bonusLines.filter((l) => !l.voided).length, 0),
      points: ranked.reduce((n, s) => n + s.total, 0),
    }
  })

  function summaryDuration(start: number, end: number): string {
    const mins = Math.max(0, Math.round((end - start) / 60_000))
    const h = Math.floor(mins / 60)
    return h > 0 ? `${h} h ${mins % 60} min` : `${mins} min`
  }

  const membersByTeam = $derived.by(() => {
    const map = new Map<string, string[]>()
    for (const p of people) {
      if (!p.team_id) continue
      const list = map.get(p.team_id)
      if (list) list.push(p.name)
      else map.set(p.team_id, [p.name])
    }
    return map
  })

  const teamById = $derived(new Map(teams.map((t) => [t.id, t])))

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000)
    return () => clearInterval(t)
  })

  // m7: the debounced refetch timer must not outlive the screen.
  onDestroy(() => {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
  })

  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  function scheduleRefresh() {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      load()
    }, 400)
  }

  // C17: like the feed, the scoreboard resyncs a full snapshot after any
  // reconnect — realtime events missed while offline must not be lost. Events
  // racing the in-flight load self-heal: every event schedules a full refetch.
  $effect(() => {
    const channel = supabase
      .channel('scoreboard-live')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'submissions' },
        scheduleRefresh
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'bonus_awards' },
        scheduleRefresh
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bonuses' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'people' }, scheduleRefresh)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'game_state' },
        scheduleRefresh
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'teams' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, scheduleRefresh)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') scheduleRefresh()
      })
    return () => {
      void supabase.removeChannel(channel)
    }
  })

  const load = serializeRefresh(async () => {
    loadError = null
    // Keyset paging (see lib/paged.ts); order specs come from tableOrder —
    // people/tasks/bonuses have no created_at column (#16).
    const [teamsRes, tasksRes, subsRes, bonusesRes, awardsRes, peopleRes, gs] = await Promise.all([
      pagedAll<TeamRow>(() => supabase.from('teams').select('*'), tableOrder('teams')),
      pagedAll<TaskRow>(() => supabase.from('tasks').select('*'), tableOrder('tasks')),
      pagedAll<SubmissionRow>(
        () => supabase.from('submissions').select('*'),
        tableOrder('submissions')
      ),
      pagedAll<BonusRow>(() => supabase.from('bonuses').select('*'), tableOrder('bonuses')),
      pagedAll<BonusAwardRow>(
        () => supabase.from('bonus_awards').select('*'),
        tableOrder('bonus_awards')
      ),
      pagedAll<RosterPerson>(
        () => supabase.from('people').select('id, name, team_id, small_team'),
        tableOrder('people')
      ),
      getGameState(supabase),
    ])
    const failed = [teamsRes, tasksRes, subsRes, bonusesRes, awardsRes, peopleRes].find(
      (r) => r.error
    )
    if (failed) {
      loadError = "Couldn't load the scoreboard. Check your connection and try again."
    } else {
      teams = teamsRes.data
      tasks = tasksRes.data
      submissions = subsRes.data
      bonuses = bonusesRes.data
      bonusAwards = awardsRes.data
      people = peopleRes.data
    }
    if (gs.status === 'error') {
      // C21: keep the last known good clock state, flag unavailable.
      clockError = true
    } else {
      clockError = false
      gameStart = gs.gameStart
      endedAt = gs.endedAt
      resultsFinalisedAt = gs.resultsFinalisedAt
      votesOpenAt = gs.votesOpenAt
      limits = gs.limits
      frostbyteInterval = gs.frostbyteInterval
      if (!failed) {
        boardInputs = {
          teams,
          tasks,
          submissions,
          bonuses,
          bonusAwards,
          gameStart,
          endedAt,
          limits,
        }
      }
    }
    loading = false
  })

  load()

  function toggle(teamId: string) {
    const next = new Set(expanded)
    if (next.has(teamId)) next.delete(teamId)
    else next.add(teamId)
    expanded = next
  }

  function minutesLabel(m: number | null): string {
    if (m == null) return 'full points'
    if (limits?.testMode) return `${Math.floor(m)} min`
    // M15: a line past the hard limit scores 0 and says so, not "decayed".
    if (limits && m >= limits.hard) return 'past the limit'
    if (limits && m <= limits.soft) return `${Math.floor(m)} min`
    return `${Math.floor(m)} min (decayed)`
  }

  // The team's chosen mascot, else deterministic per team from the icon set.
  // Icons load lazily through lib/mascots.ts so the webp-backed icons stay out of the entry bundle.
  const MASCOT_KEYS = TEAM_MASCOTS

  const mascotByTeam = $derived(
    new Map(
      teams.flatMap((t) => (isTeamMascot(t.mascot_key) ? [[t.id, t.mascot_key] as const] : []))
    )
  )

  function mascotKey(teamId: string): TeamMascot {
    const chosen = mascotByTeam.get(teamId)
    if (chosen) return chosen
    let h = 0
    for (let i = 0; i < teamId.length; i++) h = (Math.imul(h, 31) + teamId.charCodeAt(i)) | 0
    return MASCOT_KEYS[Math.abs(h) % MASCOT_KEYS.length]
  }

  // A total is a host-configured SUM (task points plus extensible bonuses),
  // so it has no hard ceiling — but any real game stays far below six digits
  // (task values top out in the hundreds and there are tens of tasks). Above
  // MAX_DISPLAYED_SCORE the number is shown capped ("999999+"); the layout
  // must still survive any width (see .champ-score/.champ-total).
  const MAX_DISPLAYED_SCORE = 999_999
  function champScoreLabel(total: number): string {
    return total > MAX_DISPLAYED_SCORE ? `${MAX_DISPLAYED_SCORE}+` : `${total}`
  }

  let MascotIcon = $state<Component | null>(null)
  const champTeamId = $derived(ranked[0]?.teamId ?? null)

  // A failed import() (offline, partial deploy) must not leave a stale icon
  // or a silent empty ring: clear the state, then retry on a bounded timer
  // and whenever connectivity recovers. A theme change re-runs the effect
  // with the other pair's key — a fresh import(), not a cached failure.
  const MASCOT_RETRY_MS = 5_000
  const MASCOT_MAX_TIMER_RETRIES = 6
  let mascotFailures = 0
  let mascotRetryToken = $state(0)
  // Which icon is on screen (null = none). A key change (new leader, theme
  // flip) clears the element BEFORE the replacement import resolves — the
  // previous leader's mascot must never represent the new one.
  let shownMascotKey: string | null = null

  $effect(() => {
    const teamId = champTeamId
    const retryToken = mascotRetryToken
    if (!teamId) {
      MascotIcon = null
      shownMascotKey = null
      return
    }
    const name = `${mascotKey(teamId)}${darkScheme.current ? 'Dark' : 'Light'}Icon`
    if (shownMascotKey !== name) {
      MascotIcon = null
      shownMascotKey = null
    }
    const load = mascotLoader(mascotKey(teamId), darkScheme.current)
    if (!load) {
      MascotIcon = null
      shownMascotKey = null
      return
    }
    let stale = false
    let timer: ReturnType<typeof setTimeout> | null = null
    load().then(
      (m) => {
        if (stale) return
        mascotFailures = 0
        MascotIcon = m.default
        shownMascotKey = name
      },
      () => {
        if (stale) return
        MascotIcon = null
        shownMascotKey = null
        mascotFailures++
        if (mascotFailures <= MASCOT_MAX_TIMER_RETRIES) {
          timer = setTimeout(() => mascotRetryToken++, MASCOT_RETRY_MS)
        }
      }
    )
    const retry = () => {
      mascotFailures = 0
      mascotRetryToken++
    }
    window.addEventListener('online', retry)
    return () => {
      stale = true
      if (timer) clearTimeout(timer)
      window.removeEventListener('online', retry)
    }
  })
</script>

<header class="header">
  <h1 tabindex="-1">
    {#if setup}
      <GearIcon /> Admin panel
    {:else}
      <TrophyIcon /> Scoreboard
    {/if}
  </h1>
</header>

{#if setup}
  <section class="card controls admin">
    <div class="controls-head">
      <h2 class="controls-title">Host &amp; captain controls</h2>
    </div>
    {@render hostControls()}
  </section>
{/if}

{#snippet hostControls()}
  {#await import('./HostPanel.svelte')}
    <p class="muted center-note">Loading controls…</p>
  {:then { default: HostPanel }}
    <HostPanel
      {supabase}
      scoreboard={lastBoard}
      {teams}
      {people}
      {submissions}
      {tasks}
      {bonuses}
      {gameStart}
      {clockError}
      {ended}
      {finalised}
      {limits}
      {frostbyteInterval}
      {votesOpenAt}
      onChanged={load}
      {onreset}
    />
  {:catch}
    <p class="error-box">Couldn't load host controls. Reload and try again.</p>
  {/await}
{/snippet}

{#snippet breakdown(score: TeamScore, team: TeamRow | undefined)}
  <div class="breakdown">
    {#if team}
      {@const members = membersByTeam.get(team.id) ?? []}
      {#if members.length > 0}
        <p class="members muted">{members.join(', ')}</p>
      {/if}
    {/if}

    {#if score.latePenalty > 0}
      <div class="line late-line">
        <span class="line-name">Late return penalty</span>
        <span class="line-pts late">−{score.latePenalty}</span>
        <span class="line-detail muted">Stops at an approved return or when the clock stops.</span>
      </div>
    {/if}

    <h3 class="section-label">Tasks — {score.base} pts</h3>
    {#if score.taskLines.length === 0}
      <p class="muted line-note">No approved tasks yet.</p>
    {:else}
      {#each score.taskLines as line (line.taskId)}
        <div class="line">
          <span class="line-name">{line.title}</span>
          <span class="line-detail muted">{minutesLabel(line.minutes)}</span>
          <span class="line-pts">{line.points}</span>
        </div>
      {/each}
    {/if}

    <h3 class="section-label">Bonuses — {score.bonusTotal} pts</h3>
    {#if score.bonusLines.length === 0}
      <p class="muted line-note">No bonuses yet.</p>
    {:else}
      {#each score.bonusLines as line, bi (bi)}
        <div class="line">
          <span class="line-name">{line.name}</span>
          <span class="line-detail muted">{line.detail}</span>
          <span class="line-pts bonus">+{line.points}</span>
        </div>
      {/each}
    {/if}
  </div>
{/snippet}

{#snippet gameSummary()}
  <section class="card summary" aria-label="Game summary">
    <h2 class="summary-title">Game summary</h2>
    {#if gameStart !== null && endedAt !== null}
      <p class="summary-lede muted">Played {summaryDuration(gameStart, endedAt)}.</p>
    {/if}
    <dl class="summary-stats">
      <div>
        <dt>Teams</dt>
        <dd>{finalStats?.teams ?? 0}</dd>
      </div>
      <div>
        <dt>Tasks approved</dt>
        <dd>{finalStats?.tasks ?? 0}</dd>
      </div>
      <div>
        <dt>Bonuses</dt>
        <dd>{finalStats?.bonuses ?? 0}</dd>
      </div>
      <div>
        <dt>Points</dt>
        <dd>{finalStats?.points ?? 0}</dd>
      </div>
    </dl>
  </section>
{/snippet}

{#snippet lateReturn(penalty: number)}
  {#if penalty > 0}
    <span class="late-badge">−{penalty} late return</span>
  {/if}
{/snippet}

<div class="list" hidden={setup}>
  {#if triviaAttempt?.score != null && triviaAttempt.total != null}
    <p class="card">
      Your trivia score: <strong>{triviaAttempt.score}/{triviaAttempt.total}</strong>
    </p>
  {/if}
  {#if loading}
    <p class="muted center-note">Loading scores…</p>
  {:else if loadError}
    <p class="error-box">{loadError}</p>
    <button class="btn btn-secondary" type="button" onclick={load}>Retry</button>
  {:else if !lastBoard}
    <p class="error-box">Scores aren't available until the game clock can be verified.</p>
    <button class="btn btn-secondary" type="button" onclick={load}>Retry</button>
  {:else if ranked.length === 0}
    <p class="muted center-note">No teams yet.</p>
  {:else}
    {#if finalised}
      {@render gameSummary()}
    {/if}
    {@const champ = ranked[0]}
    {@const champTeam = teamById.get(champ.teamId)}
    {#if !boardInputs?.tasks.some((task) => task.is_return)}
      <p class="muted center-note">No return task is configured. No late return penalty applies.</p>
    {/if}
    <section class="card champ-profile" aria-label="First place">
      <button
        class="champ-row"
        type="button"
        onclick={() => toggle(champ.teamId)}
        aria-expanded={expanded.has(champ.teamId)}
      >
        <MedalIcon place={1} size={52} decorative />
        <span
          class="champ-avatar"
          style="border-color: {champTeam ? colorHex(champTeam) : 'var(--border)'}"
        >
          {#if MascotIcon}
            <MascotIcon />
          {/if}
        </span>
        <span class="champ-meta">
          <span class="champ-kicker">First place</span>
          <span class="champ-name">{champTeam ? teamDisplayName(champTeam) : 'Unknown team'}</span>
          {#if isOwnTeam(champ.teamId)}
            <span class="own-team-tag">Your team</span>
          {/if}
          {#if champTeam}
            {@const members = membersByTeam.get(champTeam.id) ?? []}
            {#if members.length > 0}
              <span class="champ-members muted">{members.join(', ')}</span>
            {/if}
          {/if}
          {@render lateReturn(champ.latePenalty)}
        </span>
        <span class="champ-trailing">
          <span class="champ-score">
            <span class="champ-total">{champScoreLabel(champ.total)}</span>
            <span class="pts">pts</span>
          </span>
          <span class="chev" aria-hidden="true">{expanded.has(champ.teamId) ? '▾' : '▸'}</span>
        </span>
      </button>
      {#if expanded.has(champ.teamId)}
        {@render breakdown(champ, champTeam)}
      {/if}
    </section>
    {#each ranked.slice(1) as score, i (score.teamId)}
      {@const team = teamById.get(score.teamId)}
      {@const loadMascot = mascotLoader(mascotKey(score.teamId), darkScheme.current)}
      <div class="card team-card">
        <button
          class="team-row"
          type="button"
          onclick={() => toggle(score.teamId)}
          aria-expanded={expanded.has(score.teamId)}
        >
          <span class="rank">
            {#if i < 5}
              <MedalIcon place={i + 2} />
            {:else}
              {i + 2}
            {/if}
          </span>
          <span
            class="row-avatar"
            style="border-color: {team ? colorHex(team) : 'var(--border)'}"
            aria-hidden="true"
          >
            {#if loadMascot}
              {#await loadMascot().catch(() => null) then icon}
                {#if icon}
                  <icon.default />
                {/if}
              {/await}
            {/if}
          </span>
          <span class="name">
            {team ? teamDisplayName(team) : 'Unknown team'}
            {#if isOwnTeam(score.teamId)}
              <span class="own-team-tag">Your team</span>
            {/if}
            {@render lateReturn(score.latePenalty)}
          </span>
          <span class="score">
            <span class="total">{score.total}</span>
            <span class="pts">pts</span>
          </span>
          <span class="chev">{expanded.has(score.teamId) ? '▾' : '▸'}</span>
        </button>

        {#if expanded.has(score.teamId)}
          {@render breakdown(score, team)}
        {/if}
      </div>
    {/each}
  {/if}
</div>

<style>
  .header {
    background: var(--bar-bg);
    color: var(--text);
    /* The shell bar already consumed the notch inset: subtract its published
       height (never below the 12px floor) instead of adding the inset twice.
       The inset flows through the :root --inset-top token, which the browser
       tests override to fake a notch. When the bar is NOT pinned (200% text)
       --top-bar-height is unset, so the notch is counted here at scroll 0 as
       well as on the bar. The header spans the full shell width like the app
       header chrome and scrolls away with the page. */
    padding: 12px 16px 14px;
    padding-block-start: max(
      12px,
      var(--inset-top, env(safe-area-inset-top, 0px)) - var(--top-bar-height, 0px)
    );
    padding-left: calc(16px + env(safe-area-inset-left, 0px));
    padding-right: calc(16px + env(safe-area-inset-right, 0px));
    border-bottom: 1px solid var(--border);
  }

  /* tabindex="-1" marks the title a programmatic focus target only: it is
     never in the tab order, so the global gold focus ring is not needed on
     it. Buttons and links keep the global ring. */
  .header h1 {
    outline: none;
  }

  .list {
    flex: 1;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
    /* Clear the floating countdown pill past the last row. */
    padding-bottom: calc(16px + var(--countdown-pill-height, 0px) + 12px);
  }

  .list:not([hidden]) {
    display: flex;
  }

  /* Host setup card: the setup route mounts the host panel as the whole page. */
  .controls {
    flex: none;
    margin: 16px 16px 0;
    padding: 0;
  }

  .controls.admin {
    margin: 0;
    border-width: 0 0 1px;
    border-radius: 0 0 var(--radius) var(--radius);
  }

  .controls-head {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: var(--target-size);
    margin: 0;
    padding: 10px 16px;
    background: none;
    border: 0;
    border-radius: var(--radius);
    color: inherit;
    text-align: left;
  }

  .controls.admin .controls-head {
    border-radius: 0;
  }

  .controls-title {
    flex: 1;
    min-inline-size: 0;
    margin: 0;
    font-size: 0.95rem;
    font-weight: 800;
    overflow-wrap: anywhere;
  }

  .center-note {
    text-align: center;
    padding: 24px 0;
  }

  /* Game summary (P-1544): a finished game gets a compact recap above the
     standings — how long it ran and how much play it produced. The champion
     profile right below carries the winner, so no second podium here. */
  .summary-title {
    margin: 0;
    font-size: 1rem;
    font-weight: 800;
  }

  .summary-lede {
    margin: 4px 0 0;
    font-size: 0.9rem;
  }

  .summary-stats {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 10px 16px;
    margin: 12px 0 0;
  }

  .summary-stats dt {
    font-size: 0.8rem;
    font-weight: 800;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .summary-stats dd {
    margin: 2px 0 0;
    font-size: 1.25rem;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }

  .team-card {
    padding: 0;
    overflow: hidden;
  }

  /* Champion profile — first place shown without expanding anything, but it
     IS the expandable card (P-1544): the standard team-row pattern at the
     larger profile scale, so the leader never appears twice. The section
     wraps: the toggle row and (when expanded) the breakdown share the flex
     context, the breakdown taking a full row. */
  .champ-profile {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 14px;
    padding: 0;
    overflow: hidden;
  }

  .champ-profile .breakdown {
    flex-basis: 100%;
    min-inline-size: 0;
  }

  .champ-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 14px;
    width: 100%;
    min-block-size: var(--target-size);
    /* Same inline padding as .team-row (P-1614), so both carets share one
       right edge instead of the champion's sitting 4px further in. */
    padding: 16px clamp(8px, 3vw, 16px);
    background: none;
    border: none;
    border-radius: var(--radius);
    color: inherit;
    text-align: left;
    transition: background-color 0.15s ease;
  }

  .champ-row:hover {
    background: var(--card-soft);
  }

  .champ-avatar,
  .row-avatar {
    border-radius: 50%;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--card-soft);
    border: 2px solid var(--border);
    line-height: 1;
  }

  .champ-avatar {
    width: 56px;
    height: 56px;
    border-width: 3px;
    font-size: min(2.4rem, 38.4px);
  }

  .row-avatar {
    width: 44px;
    height: 44px;
    font-size: 32px;
  }

  .champ-meta {
    /* Visual order: avatar, score, then the metadata (name + members) —
       reading order in the DOM stays name-first for screen readers. */
    order: 1;
    flex: 1 1 12rem;
    min-inline-size: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .champ-kicker {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 0.8rem;
    font-weight: 800;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--gold);
  }

  .champ-name {
    font-weight: 800;
    font-size: 1.2rem;
    line-height: 1.2;
    overflow-wrap: break-word;
  }

  .champ-members {
    margin: 2px 0 0;
    font-size: 0.85rem;
    text-wrap: pretty;
    overflow-wrap: break-word;
  }

  .champ-score {
    /* Anything wider than the line drops to its own full-width row
       (flex-wrap above); min/max bounds keep pathological widths inside the
       card, and the capped digits may wrap rather than overflow. */
    flex-shrink: 0;
    min-inline-size: 0;
    max-inline-size: 100%;
    display: flex;
    align-items: baseline;
    gap: 4px;
  }

  /* P-1614: the score and its caret are one trailing group, so the caret is
     always the last thing on its line and can never land in the middle of
     the card (the meta block below carries order 1 and used to come after
     it). */
  .champ-trailing {
    order: 2;
    margin-inline-start: auto;
    flex-shrink: 0;
    min-inline-size: 0;
    max-inline-size: 100%;
    display: flex;
    align-items: baseline;
    gap: 8px;
  }

  .champ-total {
    font-size: clamp(1.25rem, 12cqi, 2rem);
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    overflow-wrap: anywhere;
  }

  .champ-score .pts {
    font-size: 0.8rem;
    color: var(--muted);
    font-weight: 600;
  }

  .team-row {
    display: flex;
    align-items: center;
    gap: clamp(4px, 2vw, 10px);
    width: 100%;
    min-height: 60px;
    min-block-size: var(--target-size);
    padding: 8px clamp(8px, 3vw, 16px);
    background: none;
    border: none;
    text-align: left;
    color: inherit;
    border-radius: var(--radius) var(--radius) 0 0;
    transition: background-color 0.15s ease;
  }

  .team-row:hover {
    background: var(--card-soft);
  }

  .rank {
    width: 40px;
    color: var(--muted);
    font-weight: 800;
    font-size: 0.9rem;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }

  .name {
    flex: 1;
    font-weight: 700;
    min-width: 0;
    line-height: 1.2;
    overflow-wrap: anywhere;
  }

  .score {
    display: flex;
    align-items: baseline;
    gap: 4px;
    flex-shrink: 0;
  }

  .total {
    font-size: 1.35rem;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
  }

  .pts {
    font-size: 0.8rem;
    color: var(--muted);
    font-weight: 600;
  }

  .chev {
    color: var(--muted);
    flex-shrink: 0;
  }

  .breakdown {
    border-top: 1px solid var(--border);
    padding: 12px 16px 16px;
  }

  .members {
    font-size: 0.85rem;
    margin: 0 0 10px;
    text-wrap: pretty;
  }

  .section-label {
    font-size: 0.8rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    margin: 10px 0 6px;
    font-weight: 800;
  }

  .line {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 6px 0;
    border-bottom: 1px dashed var(--border);
  }

  .line:last-child {
    border-bottom: none;
  }

  .line-name {
    font-weight: 600;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .line-detail {
    flex: 1;
    font-size: 0.8rem;
    text-align: right;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .late-line {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 2px;
  }

  .late-line :is(.line-name, .line-detail) {
    overflow: visible;
    overflow-wrap: anywhere;
    white-space: normal;
  }

  .late-line .line-detail {
    grid-column: 1 / -1;
    text-align: start;
  }

  .line-pts {
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    min-width: 40px;
    text-align: right;
  }

  .line-pts.bonus {
    color: var(--gold);
  }

  .line-pts.late {
    color: var(--danger, #b3261e);
  }

  .late-badge {
    display: block;
    margin-block-start: 2px;
    font-size: 0.75rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--danger-text);
  }

  /* Visible own-team marker (text, not colour alone); the header row keeps
     it through expand/collapse. */
  .own-team-tag {
    display: inline-block;
    align-self: flex-start;
    margin-inline-start: 6px;
    padding: 1px 8px;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    background: var(--card-soft);
    color: var(--text);
    font-size: 0.75rem;
    font-weight: 700;
    white-space: nowrap;
  }

  .line-note {
    font-size: 0.9rem;
    margin: 2px 0;
    text-wrap: pretty;
  }
</style>
