<script lang="ts">
  import type { Supabase } from '../../lib/supabase'
  import { teamDisplayName, type TeamRow } from '../../lib/config'
  import { HostOpError, setTeamCount, type SetTeamCountResult } from '../../lib/host'
  import { serializeRefresh } from '../../lib/refresh'
  import { MAX_TEAMS, MIN_TEAMS } from '../../../supabase/functions/_shared/team-identity.ts'
  import { SMALL_TEAM_SIZE, derivedTeamCount, minimumTeams } from '../../lib/teamCapacity'
  import {
    getOnboardingState,
    fetchTriviaScores,
    startTrivia,
    closeTrivia,
    restartCaptains,
    skipCurrentOffer,
    finalizeCaptains,
    setSmallTeam,
    type OnboardingState,
  } from '../../lib/trivia'
  import {
    fetchTriviaProgress,
    nextTriviaProgress,
    sortPlayersByTrivia,
    triviaHostRow,
    triviaProgressSummary,
    type TriviaProgressRow,
  } from '../../lib/triviaProgress'
  import type { HostCtx, HostOps } from './context'

  let {
    supabase,
    teams,
    people,
    ctx,
    wrap,
    fail,
    done,
    onChanged,
  }: {
    supabase: Supabase
    teams: TeamRow[]
    people: { id: string; name: string; team_id: string | null }[]
    ctx: HostCtx
    wrap: HostOps['wrap']
    fail: HostOps['fail']
    done: HostOps['done']
    onChanged: () => void | Promise<void>
  } = $props()

  interface PlayerRow {
    id: string
    name: string
    team_id: string | null
    small_team: boolean
  }

  interface PendingOffer {
    id: string
    person_id: string
    rank: number
  }

  let onboarding = $state<OnboardingState | null>(null)
  let players = $state<PlayerRow[]>([])
  let pendingOffers = $state<PendingOffer[]>([])
  let loadError = $state<string | null>(null)
  let scores = $state<Awaited<ReturnType<typeof fetchTriviaScores>> | null>(null)
  let scoresError = $state<string | null>(null)
  let scoresRetry = $state(0)
  let progress = $state<TriviaProgressRow[] | null>(null)
  let progressError = $state<string | null>(null)
  let teamCountInput = $state<number | null>(null)
  let countTouched = $state(false)

  const refresh = serializeRefresh(async () => {
    const [stateRes, playersRes, offersRes, progressRes] = await Promise.all([
      getOnboardingState(supabase),
      supabase.from('people').select('id, name, team_id, small_team').order('name'),
      supabase
        .from('captain_offers')
        .select('id, person_id, rank')
        .eq('status', 'pending')
        .order('rank'),
      // P-1569/P-1574: per-player completion and score. Polled with the rest
      // of the section, so a player finishing shows up without a reload.
      fetchTriviaProgress(supabase).then(
        (rows) => ({ rows, error: null as string | null }),
        (e: unknown) => ({
          rows: null,
          error: e instanceof Error ? e.message : "Couldn't load trivia completion.",
        })
      ),
    ])
    if (stateRes) {
      onboarding = stateRes
      if (!countTouched)
        teamCountInput =
          recommendationFor(playersRes.data ?? []) ??
          Math.max(MIN_TEAMS, stateRes.teamCount ?? teams.length)
    }
    if (playersRes.data) players = playersRes.data
    if (offersRes.data) pendingOffers = offersRes.data
    progress = nextTriviaProgress(progress, progressRes.rows)
    progressError = progressRes.error
    loadError =
      stateRes && !playersRes.error && !offersRes.error
        ? null
        : "Couldn't load trivia controls. Check the connection."
  })

  $effect(() => {
    void people
    void refresh()
  })

  $effect(() => {
    const t = setInterval(() => void refresh(), 3000)
    return () => clearInterval(t)
  })

  const ranked = $derived(onboarding != null && !['none', 'idle'].includes(onboarding.phase))
  const canEditSmallTeam = $derived(onboarding?.phase === 'none' || onboarding?.phase === 'idle')

  $effect(() => {
    void scoresRetry
    scores = null
    scoresError = null
    if (!ranked) return
    let current = true
    void fetchTriviaScores(supabase).then(
      (rows) => {
        if (current) scores = rows
      },
      (error) => {
        if (current)
          scoresError = error instanceof Error ? error.message : "Couldn't load trivia scores."
      }
    )
    return () => {
      current = false
    }
  })

  function wrapOp(fn: () => Promise<void>): () => void {
    return () => {
      void wrap(fn)()
    }
  }

  const phaseLabel = $derived.by(() => {
    switch (onboarding?.phase) {
      case 'idle':
        return 'Trivia open'
      case 'offers':
        return 'Draft stage 1: Choose captains'
      case 'draft':
        return 'Draft stage 2: Pick teammates'
      case 'complete':
        return 'Selection done'
      default:
        return 'Not started'
    }
  })

  const liveTeams = $derived(onboarding?.teamCount ?? teams.length)
  const captainless = $derived(teams.filter((t) => !t.captain_person_id).length)
  const progressRows = $derived(progress ?? [])
  const progressByPerson = $derived(new Map(progressRows.map((row) => [row.personId, row])))
  // P-1569: Pool and Seats read as ONE ranking (the whole point is seeing who
  // leads before captains are chosen), so both are sorted together by place
  // with unplayed players last rather than each group being sorted on its own.
  const rankedPlayers = $derived(sortPlayersByTrivia(players, progressByPerson))
  const roundOpen = $derived(onboarding?.cycle != null)
  // Nothing has ever loaded: the count and badges would claim everyone is
  // unplayed, so they stay hidden until the first successful read.
  const progressKnown = $derived(progress !== null)
  const doneCount = $derived(triviaProgressSummary(progressRows))

  function recommendationFor(roster: { small_team: boolean }[]): number | null {
    return derivedTeamCount(roster.length, roster.filter((p) => p.small_team).length)
  }

  const flagged = $derived(players.filter((p) => p.small_team).length)
  const recommended = $derived(recommendationFor(players))
  const floor = $derived(minimumTeams(players.length, flagged))
  const overridden = $derived(
    teamCountInput != null && recommended != null && teamCountInput !== recommended
  )
  const infeasible = $derived(teamCountInput != null && teamCountInput < floor)

  function nameOf(personId: string | null): string | null {
    if (!personId) return null
    return players.find((p) => p.id === personId)?.name ?? null
  }

  function teamLabelForPerson(personId: string): string {
    const person = players.find((p) => p.id === personId)
    return person?.team_id ? ctx.teamLabel(person.team_id) : 'In the pool'
  }

  const doStart = wrapOp(async () => {
    const r = await startTrivia(supabase)
    await refresh()
    onChanged()
    done(
      r.status === 'already_started'
        ? `Trivia already open (${r.phase}).`
        : `Trivia open · ${r.teamCount ?? liveTeams} teams`
    )
  })

  const doClose = wrapOp(async () => {
    const r = await closeTrivia(supabase)
    await refresh()
    onChanged()
    done(r.ranked != null ? `Round closed · ${r.ranked} ranked` : 'Round closed.')
  })

  const doRestart = wrapOp(async () => {
    if (
      !confirm(
        'Restart captain selection? Captains, offers, and trivia answers are cleared and trivia reopens. Teams, tasks, and questions stay.'
      )
    ) {
      return
    }
    await restartCaptains(supabase)
    await refresh()
    onChanged()
    done('Trivia reopened.')
  })

  const doSkip = (personId: string, name: string) =>
    wrapOp(async () => {
      try {
        await skipCurrentOffer(supabase, personId)
        done(`Skipped the offer to ${name}.`)
      } finally {
        await refresh()
        onChanged()
      }
    })

  const doFinalize = wrapOp(async () => {
    if (
      !confirm(
        'Assign remaining captains? Players who haven’t answered lose their choice. Captains for the remaining teams will be assigned by trivia rank.'
      )
    ) {
      return
    }
    try {
      const { autoAssigned, captainlessTeams } = await finalizeCaptains(supabase)
      const vacancies = captainlessTeams.map((id) => ctx.teamLabel(id))
      done(
        `${autoAssigned} ${autoAssigned === 1 ? 'captain' : 'captains'} auto-assigned. ${
          vacancies.length > 0
            ? `Still without a captain: ${vacancies.join(', ')}.`
            : 'All teams have captains.'
        }`
      )
    } finally {
      await refresh()
      onChanged()
    }
  })

  const doSetTeamCount = wrapOp(async () => {
    const target = Number(teamCountInput)
    if (!Number.isInteger(target) || target < MIN_TEAMS || target > MAX_TEAMS) {
      fail(`Team count must be a whole number from ${MIN_TEAMS} to ${MAX_TEAMS}.`)
      return
    }
    if (target === liveTeams) {
      done(`Already at ${target} teams.`)
      return
    }
    let result: SetTeamCountResult | null = null
    let forced = false
    try {
      result = await setTeamCount(supabase, target)
    } catch (e) {
      if (!(e instanceof HostOpError) || e.code !== 'team_count_locked') throw e
      if (
        !confirm(
          `${e.message}.\n\nForce the change? This stops the game clock, clears pending evidence, and unseats every player.`
        )
      ) {
        return
      }
      result = await setTeamCount(supabase, target, true)
      forced = true
    }
    if (!result) return
    await refresh()
    onChanged()
    const summary =
      result.added > 0
        ? `Added ${result.added} team(s). Codes: ${result.joinCodes.join(', ')}.`
        : result.removed > 0
          ? `Removed ${result.removed} team(s).`
          : 'Team count unchanged.'
    done(forced ? `${summary} Reopen trivia when ready.` : summary)
  })

  function useRecommended() {
    if (recommended == null) return
    teamCountInput = recommended
    countTouched = false
  }

  function onCountInput() {
    countTouched = teamCountInput !== recommended
  }

  function toggleSmallTeam(person: PlayerRow, input: HTMLInputElement) {
    const before = person.small_team
    const requested = input.checked
    if (!canEditSmallTeam || ctx.busy) {
      input.checked = before
      return
    }
    void wrap(async () => {
      try {
        await setSmallTeam(supabase, person.id, requested)
        done(
          `${person.name}: ${requested ? 'small team, max 4 players' : 'standard team, max 5 players'}.`
        )
      } catch (e) {
        input.checked = before
        throw e
      } finally {
        await refresh()
        onChanged()
      }
    })()
  }
</script>

{#snippet playerText(person: PlayerRow)}
  {@const standing = triviaHostRow(progressByPerson.get(person.id))}
  <span class="player-text">
    <strong>{person.name}</strong>
    <span class="muted tiny">
      {person.team_id ? ctx.teamLabel(person.team_id) : 'In the pool'}{#if person.small_team}
        {' · small team (max 4)'}{/if}
    </span>
    {#if roundOpen && progressKnown}
      <span class="trivia-standing" class:done={standing.done}>
        {#if standing.done}
          <span class="trivia-place">{standing.rankLabel}</span>
          <span class="trivia-score">— {standing.scoreLabel}</span>
        {/if}
        <span
          class="trivia-badge"
          class:done={standing.done}
          aria-label={standing.done
            ? `${person.name}: trivia done`
            : `${person.name}: trivia not finished`}
        >
          {standing.done ? '✓ Done' : '✗ Not played yet'}
        </span>
      </span>
    {/if}
  </span>
{/snippet}

{#snippet playerRow(person: PlayerRow)}
  {#if canEditSmallTeam}
    <label class="player-row">
      <input
        type="checkbox"
        aria-label={`Small team for ${person.name}`}
        checked={person.small_team}
        disabled={ctx.busy}
        onchange={(e) => toggleSmallTeam(person, e.currentTarget)}
      />
      {@render playerText(person)}
    </label>
  {:else}
    <div class="player-row">
      {@render playerText(person)}
    </div>
  {/if}
{/snippet}

<div class="card onboarding-card">
  <h3 class="sub">Trivia &amp; captains</h3>
  <p class="muted tiny">
    Phase: <strong>{phaseLabel}</strong>
    {#if onboarding?.cycle != null}
      · round {onboarding.cycle}{/if}
    · {liveTeams} team{liveTeams === 1 ? '' : 's'}
    · {captainless} without a captain
  </p>
  {#if onboarding?.autoCaptains && onboarding.autoCaptains.length > 0}
    <p class="muted tiny" role="status">
      Auto-assigned captains:
      {onboarding.autoCaptains.map((c) => nameOf(c.personId) ?? 'Player').join(', ')}.
    </p>
  {/if}
  {#if onboarding?.candidatesExhausted && pendingOffers.length === 0}
    <p class="warn-box" role="status">
      No eligible ranked candidates remain. Restart captain selection (everyone replays trivia) or
      resize teams with force.
    </p>
  {:else if captainless > 0 && (onboarding?.phase === 'draft' || onboarding?.phase === 'complete')}
    <p class="warn-box" role="status">
      There weren't enough ranked players for every team. Teams without a captain sit out the draft.
    </p>
  {/if}
  {#if onboarding?.clockRunning}
    <p class="muted tiny">Game clock running.</p>
  {/if}
  {#if loadError}<p class="error-box" role="alert">{loadError}</p>{/if}

  <h4 class="sub">Trivia round</h4>
  <div class="round-actions">
    <button
      class="btn btn-sm btn-primary"
      type="button"
      disabled={ctx.busy || onboarding?.phase !== 'none'}
      onclick={doStart}
    >
      Open trivia
    </button>
    <button
      class="btn btn-sm btn-secondary"
      type="button"
      disabled={ctx.busy || onboarding?.phase !== 'idle'}
      onclick={doClose}
    >
      Close trivia & choose captains
    </button>
    <button
      class="btn btn-sm btn-danger"
      type="button"
      disabled={ctx.busy ||
        !onboarding ||
        onboarding.phase === 'none' ||
        onboarding.phase === 'idle'}
      onclick={doRestart}
    >
      Restart captains
    </button>
  </div>

  {#if ranked}
    <h4 class="sub">Top trivia scores</h4>
    {#if scoresError}
      <p class="error-box" role="alert">{scoresError}</p>
      <button class="btn btn-sm btn-secondary" type="button" onclick={() => (scoresRetry += 1)}>
        Retry scores
      </button>
    {:else if scores == null}
      <p class="muted tiny" role="status">Loading trivia scores…</p>
    {:else if scores.length === 0}
      <p class="muted tiny">No one submitted trivia.</p>
    {:else}
      <ol class="trivia-scores" aria-label="Top trivia scores">
        {#each scores as row (row.personId)}
          <li value={row.rank}>
            {row.name}: {row.score}/{row.total} · {teamLabelForPerson(row.personId)}
          </li>
        {/each}
      </ol>
    {/if}
  {/if}

  {#if onboarding?.phase === 'offers' && pendingOffers.length > 0}
    <h4 class="sub">Stage 1: Pending captain offers</h4>
    <p class="muted tiny">
      Skip an individual offer or assign the remaining captains to stop waiting for all replies.
      After the offer round, captains are assigned by trivia rank, even if they passed or were
      skipped.
    </p>
    <div class="round-actions">
      <button
        class="btn btn-sm btn-secondary"
        type="button"
        disabled={ctx.busy}
        onclick={doFinalize}
      >
        Assign remaining captains
      </button>
    </div>
    {#each pendingOffers as offer (offer.id)}
      {@const name = nameOf(offer.person_id) ?? 'Player'}
      <div class="setup-row">
        <span class="row-label">
          {name}, rank {offer.rank} · {teamLabelForPerson(offer.person_id)}
        </span>
        <button
          class="btn btn-sm btn-secondary"
          type="button"
          disabled={ctx.busy}
          aria-label={`Skip the offer to ${name}`}
          onclick={doSkip(offer.person_id, name)}
        >
          Skip
        </button>
      </div>
    {/each}
  {/if}

  <h4 class="sub">Team count</h4>
  <p class="muted tiny" aria-live="polite">
    {#if recommended == null}
      No players yet. At least {MIN_TEAMS} teams are required.
    {:else}
      Recommended: ({players.length} players + {flagged} small-team) ÷ {SMALL_TEAM_SIZE}, with a
      separate team for each Small-team player and a minimum of {MIN_TEAMS} teams:
      <strong>{recommended} teams</strong>
      {#if overridden}· overriding with {teamCountInput}{:else}· following the roster{/if}
    {/if}
  </p>
  {#if infeasible}
    <p class="warn-box" role="status">
      {players.length} players need at least {floor} teams — {teamCountInput} is too few.
    </p>
  {/if}
  <div class="setup-row count-row">
    <input
      type="number"
      min={MIN_TEAMS}
      max={MAX_TEAMS}
      aria-label="Team count"
      bind:value={teamCountInput}
      oninput={onCountInput}
    />
    <button
      class="btn btn-sm btn-secondary"
      type="button"
      disabled={ctx.busy}
      onclick={doSetTeamCount}
    >
      Apply
    </button>
    {#if recommended != null && teamCountInput !== recommended}
      <button
        class="btn btn-sm btn-secondary"
        type="button"
        disabled={ctx.busy}
        onclick={useRecommended}
      >
        Use recommended
      </button>
    {/if}
    <span class="muted tiny">Live: {liveTeams}</span>
  </div>
  <p class="muted tiny">
    Applying a lower count is refused when the roster no longer fits. Force required during offers,
    draft, or play.
  </p>

  <h4 class="sub">Captains</h4>
  {#each teams as team (team.id)}
    <div class="setup-row">
      <span class="row-label">{teamDisplayName(team)}</span>
      <span class="muted tiny">
        {team.captain_person_id
          ? (nameOf(team.captain_person_id) ?? 'Captain set')
          : 'No captain yet'}
      </span>
    </div>
  {/each}

  <h4 class="sub">Pool and seats</h4>
  {#if canEditSmallTeam && players.length > 0}
    <p class="muted tiny">Check to mark a Small-team player: one per team, four seats maximum.</p>
  {/if}
  {#if progressError}
    <p class="error-box" role="alert">{progressError}</p>
  {/if}
  {#if players.length === 0}
    <p class="muted tiny">No players yet.</p>
  {:else if roundOpen && progressKnown}
    <p class="muted tiny trivia-done-count" role="status">
      {doneCount.done} of {doneCount.total} players finished trivia · ranked by score, unplayed last
    </p>
  {/if}
  {#each rankedPlayers as person (person.id)}
    {@render playerRow(person)}
  {/each}
</div>

<style>
  .onboarding-card {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .onboarding-card .setup-row {
    flex-wrap: wrap;
  }

  .row-label {
    flex: 1 1 8rem;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .round-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .round-actions .btn {
    max-inline-size: 100%;
    white-space: normal;
  }

  .trivia-scores {
    padding-inline-start: 1.5em;
  }

  .count-row input {
    inline-size: 6rem;
    flex: 0 0 auto;
  }

  .count-row .btn {
    max-inline-size: 100%;
    white-space: normal;
  }

  .warn-box {
    background: var(--warn-bg);
    color: var(--warn-text);
    border: 1px solid var(--warn-text);
    border-radius: var(--radius-sm);
    padding: 0.6rem 0.9rem;
    font-weight: 500;
    overflow-wrap: anywhere;
  }

  .player-row {
    min-block-size: var(--target-size);
    padding: 4px 0;
  }

  label.player-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
    gap: 10px;
  }

  .player-row input {
    inline-size: 22px;
    block-size: 22px;
    margin: 0;
  }

  .player-text {
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  /* P-1569/P-1574: rank + score + completion badge, one wrapping line so a
     320px row never breaks the layout. */
  .trivia-standing {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 6px;
    font-size: 0.8rem;
    color: var(--muted);
  }

  .trivia-place {
    font-weight: 700;
    color: var(--text);
    font-variant-numeric: tabular-nums;
  }

  .trivia-score {
    font-variant-numeric: tabular-nums;
  }

  .trivia-badge {
    padding: 0 6px;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    font-weight: 600;
  }

  .trivia-badge.done {
    border-color: var(--success-text);
    background: var(--success-bg);
    color: var(--success-text);
  }

  .trivia-standing:not(.done) .trivia-badge {
    color: var(--danger-text);
    border-color: var(--danger-text);
    background: var(--danger-bg);
  }
</style>
