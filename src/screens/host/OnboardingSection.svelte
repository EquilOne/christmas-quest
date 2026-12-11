<script lang="ts">
  import type { Supabase } from '../../lib/supabase'
  import { colorName, type TeamRow } from '../../lib/config'
  import { HostOpError, setTeamCount, type SetTeamCountResult } from '../../lib/host'
  import { serializeRefresh } from '../../lib/refresh'
  import {
    getOnboardingState,
    fetchTriviaScores,
    startTrivia,
    closeTrivia,
    restartCaptains,
    skipCurrentOffer,
    setSmallTeam,
    type OnboardingState,
  } from '../../lib/trivia'
  import type { HostCtx, HostOps } from './context'
  import { MediaQuery } from 'svelte/reactivity'
  import ElfDarkIcon from '../../lib/icons/ElfDarkIcon.svelte'
  import ElfLightIcon from '../../lib/icons/ElfLightIcon.svelte'
  import SectionShell from './SectionShell.svelte'

  let {
    supabase,
    teams,
    people,
    ctx,
    wrap,
    fail,
    done,
    backLabel,
    onback,
    onChanged,
  }: {
    supabase: Supabase
    teams: TeamRow[]
    people: { id: string; name: string; team_id: string | null }[]
    ctx: HostCtx
    wrap: HostOps['wrap']
    fail: HostOps['fail']
    done: HostOps['done']
    backLabel: string
    onback: () => void
    onChanged: () => void | Promise<void>
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const ElfIcon = $derived(darkScheme.current ? ElfDarkIcon : ElfLightIcon)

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

  const MAX_TEAMS = 8

  let onboarding = $state<OnboardingState | null>(null)
  let players = $state<PlayerRow[]>([])
  let pendingOffers = $state<PendingOffer[]>([])
  let loadError = $state<string | null>(null)
  let scores = $state<Awaited<ReturnType<typeof fetchTriviaScores>> | null>(null)
  let scoresError = $state<string | null>(null)
  let scoresRetry = $state(0)
  let teamCountInput = $state<number | null>(null)
  let countTouched = $state(false)

  const refresh = serializeRefresh(async () => {
    const [stateRes, playersRes, offersRes] = await Promise.all([
      getOnboardingState(supabase),
      supabase.from('people').select('id, name, team_id, small_team').order('name'),
      supabase
        .from('captain_offers')
        .select('id, person_id, rank')
        .eq('status', 'pending')
        .order('rank'),
    ])
    if (stateRes) {
      onboarding = stateRes
      if (!countTouched) teamCountInput = stateRes.teamCount ?? teams.length
    }
    if (playersRes.data) players = playersRes.data
    if (offersRes.data) pendingOffers = offersRes.data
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
  const pool = $derived(players.filter((p) => !p.team_id))
  const seated = $derived(players.filter((p) => p.team_id))

  function nameOf(personId: string | null): string | null {
    if (!personId) return null
    return players.find((p) => p.id === personId)?.name ?? null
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

  const doSetTeamCount = wrapOp(async () => {
    const target = Number(teamCountInput)
    if (!Number.isInteger(target) || target < 1 || target > MAX_TEAMS) {
      fail(`Team count must be a whole number from 1 to ${MAX_TEAMS}.`)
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

  function toggleSmallTeam(person: PlayerRow, input: HTMLInputElement) {
    const before = person.small_team
    const requested = input.checked
    if (ctx.busy) {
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

{#snippet playerRow(person: PlayerRow)}
  <label class="player-row">
    <input
      type="checkbox"
      checked={person.small_team}
      disabled={ctx.busy}
      onchange={(e) => toggleSmallTeam(person, e.currentTarget)}
    />
    <span class="player-text">
      <strong>{person.name}</strong>
      <span class="muted tiny">
        {person.team_id ? ctx.teamLabel(person.team_id) : 'In the pool'} · small team (max 4)
      </span>
    </span>
  </label>
{/snippet}

<SectionShell title="Trivia & captains" {backLabel} {onback}>
  {#snippet icon()}
    <ElfIcon />
  {/snippet}
  <div class="card onboarding-card">
    <h3 class="sub">Status</h3>
    <p class="muted tiny">
      Phase: <strong>{phaseLabel}</strong>
      {#if onboarding?.cycle != null}
        · round {onboarding.cycle}{/if}
      · {liveTeams} team{liveTeams === 1 ? '' : 's'}
      · {captainless} without a captain
    </p>
    {#if onboarding?.candidatesExhausted}
      <p class="warn-box" role="status">
        No eligible ranked candidates remain. Restart captain selection (everyone replays trivia) or
        resize teams with force.
      </p>
    {/if}
    {#if onboarding?.clockRunning}
      <p class="muted tiny">Game clock running.</p>
    {/if}
    {#if loadError}<p class="error-box" role="alert">{loadError}</p>{/if}

    <h3 class="sub">Trivia round</h3>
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
      <h3 class="sub">Top trivia scores</h3>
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
            <li value={row.rank}>{row.name}: {row.score}/{row.total}</li>
          {/each}
        </ol>
      {/if}
    {/if}

    {#if onboarding?.phase === 'offers' && pendingOffers.length > 0}
      <h3 class="sub">Stage 1: Pending captain offers</h3>
      {#each pendingOffers as offer (offer.id)}
        {@const name = nameOf(offer.person_id) ?? 'Player'}
        <div class="setup-row">
          <span class="row-label">{name}, rank {offer.rank}</span>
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

    <h3 class="sub">Team count</h3>
    <div class="setup-row count-row">
      <input
        type="number"
        min="1"
        max={MAX_TEAMS}
        aria-label="Team count"
        bind:value={teamCountInput}
        oninput={() => (countTouched = true)}
      />
      <button
        class="btn btn-sm btn-secondary"
        type="button"
        disabled={ctx.busy}
        onclick={doSetTeamCount}
      >
        Apply
      </button>
      <span class="muted tiny">Live: {liveTeams}</span>
    </div>
    <p class="muted tiny">Force required during offers, draft, or play.</p>

    <h3 class="sub">Captains</h3>
    {#each teams as team (team.id)}
      <div class="setup-row">
        <span class="row-label">{colorName(team)}{team.name ? ` · ${team.name}` : ''}</span>
        <span class="muted tiny">
          {team.captain_person_id
            ? (nameOf(team.captain_person_id) ?? 'Captain set')
            : 'No captain yet'}
        </span>
      </div>
    {/each}

    <h3 class="sub">Pool and seats</h3>
    {#if players.length === 0}
      <p class="muted tiny">No players yet.</p>
    {/if}
    {#each pool as person (person.id)}
      {@render playerRow(person)}
    {/each}
    {#each seated as person (person.id)}
      {@render playerRow(person)}
    {/each}
    <p class="muted tiny">Small-team flags lock when the draft starts.</p>
  </div>
</SectionShell>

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
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
    gap: 10px;
    min-block-size: var(--target-size);
    padding: 4px 0;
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
</style>
