<script lang="ts">
  import { untrack } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../../lib/supabase'
  import { joinPerson, renamePerson, deletePerson } from '../../lib/host'
  import CloseDarkIcon from '../../lib/icons/CloseDarkIcon.svelte'
  import CloseLightIcon from '../../lib/icons/CloseLightIcon.svelte'
  import RosterDarkIcon from '../../lib/icons/RosterDarkIcon.svelte'
  import RosterLightIcon from '../../lib/icons/RosterLightIcon.svelte'
  import type { HostCtx, HostOps } from './context'
  import SectionShell from './SectionShell.svelte'

  let {
    supabase,
    people,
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
    done(
      joined.created
        ? `${joined.name} added to the roster.`
        : `${joined.name} already exists — resumed.`
    )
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
          `Remove ${person?.name ?? 'them'} from the roster? People with submissions can't be removed.`
        )
      ) {
        return
      }
      await deletePerson(supabase, personId)
      onChanged()
      done('Person removed.')
    })
</script>

<SectionShell title="Roster" {backLabel} {onback}>
  {#snippet icon()}
    <RosterIcon />
  {/snippet}
  <div class="card">
    <h3 class="sub">Join names</h3>
    <p class="muted tiny">Rename players before the game starts.</p>
    {#each people as p (p.id)}
      <div class="setup-row">
        <input type="text" maxlength="40" bind:value={personEdits[p.id]} aria-label="Person name" />
        <span class="muted tiny">{p.team_id ? ctx.teamLabel(p.team_id) : 'unassigned'}</span>
        <button
          class="btn btn-sm btn-secondary"
          type="button"
          disabled={ctx.busy}
          onclick={doSavePerson(p.id)}
        >
          Save
        </button>
        <button
          class="btn btn-sm btn-danger"
          type="button"
          disabled={ctx.busy}
          aria-label={`Delete ${p.name}`}
          onclick={doDeletePerson(p.id)}
        >
          <CloseIcon />
        </button>
      </div>
    {/each}
    <div class="setup-row">
      <input
        type="text"
        placeholder="New person's name"
        maxlength="40"
        bind:value={newPersonName}
      />
      <button
        class="btn btn-sm btn-secondary"
        type="button"
        disabled={ctx.busy || !newPersonName.trim()}
        onclick={doCreatePerson}
      >
        Add person
      </button>
    </div>
  </div>
</SectionShell>
