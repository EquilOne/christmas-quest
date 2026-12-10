<script lang="ts">
  import { untrack } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../../lib/supabase'
  import type { Database } from '../../lib/database.types'
  import {
    joinPerson,
    renamePerson,
    deletePerson,
    createPair,
    deletePair,
  } from '../../lib/host'
  import CloseDarkIcon from '../../lib/icons/CloseDarkIcon.svelte'
  import CloseLightIcon from '../../lib/icons/CloseLightIcon.svelte'
  import RosterDarkIcon from '../../lib/icons/RosterDarkIcon.svelte'
  import RosterLightIcon from '../../lib/icons/RosterLightIcon.svelte'
  import type { HostCtx, HostOps } from './context'
  import SectionShell from './SectionShell.svelte'

  let {
    supabase,
    people,
    pairs,
    reloadSetup,
    onChanged,
    ctx,
    wrap,
    fail,
    done,
    backLabel,
    onback,
  }: {
    supabase: Supabase
    people: { id: string; name: string; team_id: string | null }[]
    pairs: Database['public']['Tables']['player_pairs']['Row'][]
    reloadSetup: () => Promise<void>
    onChanged: () => void | Promise<void>
    ctx: HostCtx
    wrap: HostOps['wrap']
    fail: HostOps['fail']
    done: HostOps['done']
    backLabel: string
    onback: () => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const CloseIcon = $derived(darkScheme.current ? CloseDarkIcon : CloseLightIcon)
  const RosterIcon = $derived(darkScheme.current ? RosterDarkIcon : RosterLightIcon)

  function wrapOp(fn: () => Promise<void>): () => void {
    // Read the wrap prop at call time, not at component init.
    return () => {
      void wrap(fn)()
    }
  }

  function pairNames(pair: { person_a: string; person_b: string }): [string, string] {
    const nameById = new Map(people.map((p) => [p.id, p.name]))
    return [nameById.get(pair.person_a) ?? '?', nameById.get(pair.person_b) ?? '?']
  }

  // --- Roster ---
  let newPersonName = $state('')
  let personEdits = $state<Record<string, string>>({})

  $effect.pre(() => {
    const current = untrack(() => personEdits)
    const next: Record<string, string> = {}
    for (const p of people) {
      next[p.id] = current[p.id] ?? p.name
    }
    personEdits = next
  })

  const doCreatePerson = wrapOp(async () => {
    const name = newPersonName.trim()
    if (!name) return
    const joined = await joinPerson(supabase, name)
    newPersonName = ''
    onChanged()
    done(joined.created ? `${joined.name} added to the roster.` : `${joined.name} already exists — resumed.`)
  })

  const doSavePerson = (personId: string) =>
    wrap(async () => {
      const name = (personEdits[personId] ?? '').trim()
      if (!name) return
      // Pre-game only (P-1517): identity is immutable once the game starts.
      await renamePerson(supabase, personId, name)
      onChanged()
      done('Name updated.')
    })

  const doDeletePerson = (personId: string) =>
    wrap(async () => {
      const person = people.find((p) => p.id === personId)
      if (
        !confirm(
          `Remove ${person?.name ?? 'them'} from the roster? People with submissions can't be removed.`,
        )
      ) {
        return
      }
      await deletePerson(supabase, personId)
      onChanged()
      done('Person removed.')
    })

  // --- Pairs ---
  let pairAId = $state('')
  let pairBId = $state('')
  let pairLabelInput = $state('')

  const doCreatePair = wrapOp(async () => {
    if (!pairAId || !pairBId || pairAId === pairBId) {
      fail('Pick two different people.')
      return
    }
    await createPair(supabase, pairAId, pairBId, pairLabelInput.trim() || null)
    pairAId = ''
    pairBId = ''
    pairLabelInput = ''
    await reloadSetup()
    done('Pair created — they now share a team everywhere.')
  })

  const doDeletePair = (id: string) =>
    wrap(async () => {
      if (!confirm('Unpair these players? Existing teams stay as-is.')) return
      await deletePair(supabase, id)
      await reloadSetup()
      done('Pair removed.')
    })
</script>

<SectionShell title="Roster & pairs" {backLabel} {onback}>
  {#snippet icon()}
    <RosterIcon />
  {/snippet}
  <div class="card">
    <h3 class="sub">Join names</h3>
    <p class="muted tiny">Players type their name when joining — the roster is who has joined so far. Renames are pre-game only.</p>
    {#each people as p (p.id)}
      <div class="setup-row">
        <input type="text" maxlength="40" bind:value={personEdits[p.id]} aria-label="Person name" />
        <span class="muted tiny">{p.team_id ? ctx.teamLabel(p.team_id) : 'unassigned'}</span>
        <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy} onclick={doSavePerson(p.id)}>Save</button>
        <button class="btn btn-sm btn-danger" type="button" disabled={ctx.busy} aria-label={`Delete ${p.name}`} onclick={doDeletePerson(p.id)}><CloseIcon /></button>
      </div>
    {/each}
    <div class="setup-row">
      <input type="text" placeholder="New person's name" maxlength="40" bind:value={newPersonName} />
      <button
        class="btn btn-sm btn-secondary"
        type="button"
        disabled={ctx.busy || !newPersonName.trim()}
        onclick={doCreatePerson}
      >
        Add person
      </button>
    </div>

    <h3 class="sub">Player pairs (mom/kid)</h3>
    <p class="muted tiny">Paired players always share a team — assigning one seats the other, and they leave together.</p>
    {#each pairs as pair (pair.id)}
      {@const [nameA, nameB] = pairNames(pair)}
      <div class="setup-row">
        <span>{nameA} ↔ {nameB}{pair.label ? ` (${pair.label})` : ''}</span>
        <button class="btn btn-sm btn-danger" type="button" disabled={ctx.busy} onclick={doDeletePair(pair.id)}>Unpair</button>
      </div>
    {/each}
    {#if pairs.length === 0}
      <p class="muted tiny">No pairs yet.</p>
    {/if}
    <div class="setup-row">
      <label class="select-field">
        <span>First person in pair</span>
        <select bind:value={pairAId}>
          <option value="">Person A…</option>
          {#each people as p (p.id)}
            <option value={p.id}>{p.name}</option>
          {/each}
        </select>
      </label>
      <label class="select-field">
        <span>Second person in pair</span>
        <select bind:value={pairBId}>
          <option value="">Person B…</option>
          {#each people as p (p.id)}
            <option value={p.id}>{p.name}</option>
          {/each}
        </select>
      </label>
      <input type="text" placeholder="Label (optional)" maxlength="40" bind:value={pairLabelInput} />
      <button
        class="btn btn-sm btn-secondary"
        type="button"
        disabled={ctx.busy || !pairAId || !pairBId}
        onclick={doCreatePair}
      >
        Pair
      </button>
    </div>
  </div>
</SectionShell>
