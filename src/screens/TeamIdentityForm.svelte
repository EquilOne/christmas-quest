<script lang="ts">
  import { untrack } from 'svelte'
  import type { Supabase } from '../lib/supabase'
  import type { TeamRow } from '../lib/config'
  import { describeTeamError, saveTeamIdentity } from '../lib/teamIdentity'
  import {
    TEAM_MASCOT_LABELS,
    TEAM_MASCOTS,
    TEAM_NAME_MAX,
    isTeamColor,
    isTeamMascot,
    normalizeTeamName,
    type TeamColor,
    type TeamMascot,
  } from '../../supabase/functions/_shared/team-identity.ts'
  import ColorSwatches from './ColorSwatches.svelte'
  import TeamMascotIcon from './TeamMascot.svelte'

  let {
    supabase,
    team,
    captainPersonId,
    onsaved,
  }: {
    supabase: Supabase
    team: Pick<TeamRow, 'id' | 'name' | 'color' | 'mascot_key'>
    captainPersonId?: string
    onsaved?: () => void
  } = $props()

  let name = $state('')
  let mascot = $state<TeamMascot | null>(null)
  let color = $state<TeamColor | null>(null)
  let dirty = $state(false)
  let saving = $state(false)
  let saved = $state(false)
  let error = $state<string | null>(null)

  const cleanName = $derived(normalizeTeamName(name))
  const valid = $derived(cleanName !== null && mascot !== null && color !== null)
  // Say what is actually missing instead of one generic line (P-1594).
  const missing = $derived.by(() => {
    const gaps: string[] = []
    if (cleanName === null) gaps.push(`a team name (1 to ${TEAM_NAME_MAX} characters)`)
    if (mascot === null) gaps.push('a mascot')
    if (color === null) gaps.push('a color')
    if (gaps.length === 0) return null
    return `Choose ${gaps.join(' and ')}.`
  })

  function syncFromTeam(t: Pick<TeamRow, 'id' | 'name' | 'color' | 'mascot_key'>) {
    const hex = t.color.trim().toLowerCase()
    name = t.name ?? ''
    mascot = isTeamMascot(t.mascot_key) ? t.mascot_key : null
    color = isTeamColor(hex) ? hex : null
    dirty = false
  }

  $effect(() => {
    const t = team
    if (untrack(() => dirty)) return
    syncFromTeam(t)
  })

  async function save() {
    if (!cleanName || !mascot || !color || saving) return
    saving = true
    saved = false
    error = null
    try {
      await saveTeamIdentity(
        supabase,
        team.id,
        { name: cleanName, mascotKey: mascot, color },
        captainPersonId
      )
      dirty = false
      saved = true
      onsaved?.()
    } catch (e) {
      error = describeTeamError(e)
    } finally {
      saving = false
    }
  }
</script>

<form
  class="identity"
  onsubmit={(event) => {
    event.preventDefault()
    void save()
  }}
>
  <label class="field">
    <span>Team name</span>
    <input
      type="text"
      maxlength={TEAM_NAME_MAX}
      autocomplete="off"
      required
      bind:value={name}
      oninput={() => {
        dirty = true
        saved = false
      }}
    />
  </label>

  <fieldset class="picker">
    <legend>Mascot</legend>
    <div class="mascot-grid">
      {#each TEAM_MASCOTS as key (key)}
        <button
          class="mascot-option"
          class:picked={mascot === key}
          type="button"
          aria-pressed={mascot === key}
          onclick={() => {
            mascot = key
            dirty = true
            saved = false
          }}
        >
          <TeamMascotIcon mascot={key} />
          <span>{TEAM_MASCOT_LABELS[key]}</span>
        </button>
      {/each}
    </div>
  </fieldset>

  <fieldset class="picker">
    <legend>Team color</legend>
    <ColorSwatches
      value={color}
      label="Team color"
      onpick={(hex) => {
        color = hex
        dirty = true
        saved = false
      }}
    />
  </fieldset>

  {#if error}
    <p class="error-box" role="alert">{error}</p>
  {/if}
  <p class="muted tiny" role="status">
    {saved ? 'Team saved.' : (missing ?? '')}
  </p>
  <button class="btn btn-primary" type="submit" disabled={saving || !valid}>
    {saving ? 'Saving…' : 'Save team'}
  </button>
</form>

<style>
  .identity {
    display: grid;
    gap: 0.9rem;
  }

  .field {
    display: grid;
    gap: 0.35rem;
    min-width: 0;
    font-weight: 650;
  }

  .field input {
    width: 100%;
    min-width: 0;
    min-height: 44px;
    padding: 0.6rem 0.75rem;
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    background: var(--card);
    color: var(--text);
    font-weight: 500;
  }

  .picker {
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }

  .picker legend {
    padding: 0;
    margin-bottom: 0.4rem;
    font-weight: 650;
  }

  .mascot-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr));
    gap: 0.5rem;
  }

  .mascot-option {
    display: grid;
    justify-items: center;
    gap: 0.2rem;
    min-height: 44px;
    padding: 0.5rem 0.4rem;
    border: 2px solid var(--border);
    border-radius: 12px;
    background: var(--card);
    color: var(--text);
    font-size: 0.85rem;
    font-weight: 650;
  }

  .mascot-option.picked {
    border-color: var(--green-text);
    background: var(--card-soft);
  }

  .tiny {
    font-size: 0.85rem;
    margin: 0;
  }

  .error-box,
  .muted {
    margin: 0;
  }
</style>
