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

  let {
    supabase,
    people,
    onChanged,
    ctx,
    wrap,
    done,
  }: {
    supabase: Supabase
    people: { id: string; name: string; team_id: string | null }[]
    onChanged: () => void | Promise<void>
    ctx: HostCtx
    wrap: HostOps['wrap']
    done: HostOps['done']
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

<div class="card">
  <h3 class="sub"><RosterIcon /> Join names</h3>
  <p class="muted tiny">Rename players before the game starts.</p>
  {#each people as p (p.id)}
    <div class="setup-row roster-row">
      <input
        type="text"
        maxlength="40"
        bind:value={personEdits[p.id]}
        aria-label={`Name for ${p.name}`}
      />
      <span class="muted tiny">{p.team_id ? ctx.teamLabel(p.team_id) : 'Unassigned'}</span>
      <div class="roster-actions">
        <button
          class="btn btn-sm btn-secondary"
          type="button"
          disabled={ctx.busy}
          aria-label={`Save name for ${p.name}`}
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
</div>

<style>
  .setup-row.roster-row input[type='text'] {
    flex-basis: 100%;
  }

  .roster-row span {
    flex: 1 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .roster-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    max-width: 100%;
    margin-inline-start: auto;
  }
</style>
