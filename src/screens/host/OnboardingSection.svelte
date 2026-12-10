<script lang="ts">
  import type { Supabase } from '../../lib/supabase'
  import { colorName, type TeamRow } from '../../lib/config'
  import { HostOpError, setTeamCount } from '../../lib/host'
  import {
    getOnboardingState,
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

  interface OfferRow {
    id: string
    person_id: string
    rank: number
    status: 'pending' | 'accepted' | 'passed' | 'expired'
    team_id: string | null
    expires_at: string
  }

  let onboarding = $state<OnboardingState | null>(null)
  let roster = $state<{ id: string; name: string; team_id: string | null; small_team: boolean }[]>([])
  let offers = $state<OfferRow[]>([])
  let loadError = $state<string | null>(null)
  let teamCountInput = $state('4')
  let countTouched = $state(false)

  // Server truth for the section display; the poll also advances the lazy
  // offer-expiry chain while the host panel is open (same as the player poll).
  async function refresh(): Promise<void> {
    loadError = null
    const [stateRes, rosterRes, offersRes] = await Promise.all([
      getOnboardingState(supabase, null),
      supabase.from('people').select('id, name, team_id, small_team').order('name'),
      supabase.from('captain_offers').select('id, person_id, rank, status, team_id, expires_at').order('rank'),
    ])
    onboarding = stateRes
    if (rosterRes.error || offersRes.error) {
      loadError = "Couldn't load onboarding data — check the connection."
    } else {
      roster = rosterRes.data ?? []
      offers = (offersRes.data ?? []) as OfferRow[]
    }
    if (!countTouched && onboarding?.teamCount != null) teamCountInput = String(onboarding.teamCount)
  }

  $effect(() => {
    // The roster prop reassigns whenever the scoreboard reloads (our own ops
    // call onChanged) — resync the section's own copies with it.
    void people
    void refresh()
  })

  $effect(() => {
    const t = setInterval(() => void refresh(), 3000)
    return () => clearInterval(t)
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
        return 'Offers out'
      case 'draft':
        return 'Draft running'
      case 'complete':
        return 'Selection done'
      default:
        return 'Not started'
    }
  })

  const pendingOffers = $derived(offers.filter((o) => o.status === 'pending'))
  const acceptedOffers = $derived(offers.filter((o) => o.status === 'accepted'))
  const pool = $derived(roster.filter((p) => !p.team_id))
  const captainless = $derived(teams.filter((t) => !t.captain_person_id).length)
  const liveTeams = $derived(onboarding?.teamCount ?? teams.length)

  const doStart = wrapOp(async () => {
    const r = await startTrivia(supabase)
    await refresh()
    onChanged()
    if (r.status === 'already_started') done(`Trivia is already open (phase: ${r.phase}).`)
    else done(`Trivia is open — ${r.teamCount ?? liveTeams} teams in the round.`)
  })

  const doClose = wrapOp(async () => {
    const r = await closeTrivia(supabase)
    await refresh()
    onChanged()
    done(r.ranked != null ? `Round closed — ${r.ranked} ranked, captain offers going out.` : 'Round closed.')
  })

  const doSkip = wrapOp(async () => {
    const r = await skipCurrentOffer(supabase)
    await refresh()
    onChanged()
    done(r.expired ? `Offer skipped — ${r.offered ?? 0} new offer(s) out.` : 'Nothing to skip — the chain is current.')
  })

  const doRestart = wrapOp(async () => {
    if (
      !confirm(
        'Restart captain selection? Every seat clears — captains, offers, and trivia answers are wiped and trivia reopens. Teams, tasks, and questions stay.',
      )
    ) {
      return
    }
    await restartCaptains(supabase)
    await refresh()
    onChanged()
    done('Trivia reopened — everyone replays the round.')
  })

  const MAX_TEAMS = 8

  const doSetTeamCount = wrapOp(async () => {
    const target = Number(teamCountInput)
    if (!Number.isInteger(target) || target < 1 || target > MAX_TEAMS) {
      fail(`Team count must be an integer between 1 and ${MAX_TEAMS}.`)
      return
    }
    if (target === teams.length) {
      done(`Already at ${target} teams.`)
      return
    }
    try {
      const r = await setTeamCount(supabase, target)
      await refresh()
      onChanged()
      done(
        r.added > 0
          ? `Added ${r.added} team(s) — codes: ${r.joinCodes.join(', ')}.`
          : r.removed > 0
            ? `Removed ${r.removed} team(s).`
            : 'Team count unchanged.',
      )
    } catch (e) {
      if (e instanceof HostOpError && e.status === 409) {
        if (confirm(`${e.message}. Force the change? This stops the clock, clears pending evidence, and clears every seat (captains and teams).`)) {
          const r = await setTeamCount(supabase, target, true)
          await refresh()
          onChanged()
          done(`Forced — ${r.added} added, ${r.removed} removed. Reopen trivia when ready.`)
          return
        }
      }
      throw e
    }
  })

  const doSetSmall = (id: string, name: string, value: boolean) =>
    wrap(async () => {
      await setSmallTeam(supabase, id, value)
      await refresh()
      onChanged()
      done(`${name}: small-team flag ${value ? 'on (4-max)' : 'off (5-max)'}.`)
    })()
</script>

<SectionShell title="Trivia & captains" {backLabel} {onback}>
  {#snippet icon()}
    <ElfIcon />
  {/snippet}
  <div class="card">
    <h3 class="sub">Status</h3>
    <p class="muted tiny">
      Phase: <strong>{phaseLabel}</strong>
      {#if onboarding?.cycle != null} · cycle {onboarding.cycle}{/if}
      · {liveTeams} team{liveTeams === 1 ? '' : 's'} · {captainless} captainless
      {#if onboarding?.phase === 'offers'} · {pendingOffers.length} offer{pendingOffers.length === 1 ? '' : 's'} out{/if}
    </p>
    {#if onboarding?.candidatesExhausted}
      <p class="warn-box" role="status">
        Out of ranked candidates — more teams than ranked players. Restart captain selection (everyone replays trivia) or resize teams with force.
      </p>
    {/if}
    {#if onboarding?.clockRunning}
      <p class="muted tiny">Live game clock is running — team changes need force.</p>
    {/if}
    {#if loadError}<p class="error-box">{loadError}</p>{/if}

    <h3 class="sub">Trivia round</h3>
    <div class="setup-row">
      <button
        class="btn btn-sm btn-primary"
        type="button"
        disabled={ctx.busy || (onboarding != null && onboarding.phase !== 'none')}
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
        Close & issue offers
      </button>
      <button
        class="btn btn-sm btn-secondary"
        type="button"
        disabled={ctx.busy || onboarding?.phase !== 'offers' || pendingOffers.length === 0}
        onclick={doSkip}
      >
        Skip current offer
      </button>
      <button
        class="btn btn-sm btn-danger"
        type="button"
        disabled={ctx.busy || onboarding?.phase === 'none' || onboarding?.phase === 'idle'}
        onclick={doRestart}
      >
        Restart captains
      </button>
    </div>
    <p class="muted tiny">Offers expire 30s after they go out; skipping moves to the next ranked player.</p>

    <h3 class="sub">Team count override</h3>
    <div class="setup-row">
      <input
        type="number"
        min="1"
        max={MAX_TEAMS}
        aria-label="Team count"
        bind:value={teamCountInput}
        oninput={() => (countTouched = true)}
      />
      <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy} onclick={doSetTeamCount}>
        Apply
      </button>
      <span class="muted tiny">live: {teams.length}</span>
    </div>
    <p class="muted tiny">Locked while offers, the draft, or a live game run — the app offers the force path.</p>

    <h3 class="sub">Captain list</h3>
    {#if acceptedOffers.length === 0 && captainless === teams.length}
      <p class="muted tiny">No captains yet.</p>
    {/if}
    {#each teams as team (team.id)}
      {@const captain = acceptedOffers.find((o) => o.team_id === team.id)}
      <div class="setup-row">
        <span>{colorName(team)}{team.name ? ` · ${team.name}` : ''}</span>
        <span class="muted tiny">{captain ? (people.find((p) => p.id === captain.person_id)?.name ?? 'captain') : 'no captain'}</span>
      </div>
    {/each}
    {#if pendingOffers.length > 0}
      <p class="muted tiny">
        Offers out: {pendingOffers.map((o) => `${people.find((p) => p.id === o.person_id)?.name ?? '?'} (#${o.rank})`).join(', ')}
      </p>
    {/if}

    <h3 class="sub">Pool — waiting for a team</h3>
    {#if pool.length === 0}
      <p class="muted tiny">Nobody is waiting — every player has a seat.</p>
    {/if}
    {#each pool as p (p.id)}
      <label class="pool-row">
        <input
          type="checkbox"
          checked={p.small_team}
          disabled={ctx.busy}
          onchange={(e) => doSetSmall(p.id, p.name, (e.currentTarget as HTMLInputElement).checked)}
        />
        <span class="pool-name">{p.name}</span>
        <span class="muted tiny">small team (4-max)</span>
      </label>
    {/each}
    <p class="muted tiny">Small-team flags cap a player's draft team at 4 instead of 5.</p>
  </div>
</SectionShell>

<style>
  .warn-box {
    background: var(--warn-bg);
    color: var(--warn-text);
    border: 1px solid var(--warn-text);
    border-radius: var(--radius-sm);
    padding: 0.6rem 0.9rem;
    font-weight: 500;
  }

  .pool-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: var(--target-size);
    padding: 4px 0;
  }

  .pool-row input {
    inline-size: 22px;
    block-size: 22px;
    flex-shrink: 0;
  }

  .pool-name {
    font-weight: 600;
    overflow-wrap: break-word;
  }
</style>
