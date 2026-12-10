<script lang="ts">
  import {
    TEAM_COLORS,
    TEAM_COLOR_NAMES,
    type TeamColor,
  } from '../../supabase/functions/_shared/team-identity.ts'

  let {
    value,
    label,
    onpick,
  }: {
    value: string | null
    label: string
    onpick: (color: TeamColor) => void
  } = $props()
</script>

<div class="swatch-row" role="group" aria-label={label}>
  {#each TEAM_COLORS as hex (hex)}
    <button
      class="swatch"
      class:picked={value === hex}
      type="button"
      style="background: {hex}"
      aria-label={TEAM_COLOR_NAMES[hex]}
      aria-pressed={value === hex}
      onclick={() => onpick(hex)}
    ></button>
  {/each}
</div>

<style>
  .swatch-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
  }

  .swatch {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    border: 3px solid var(--card);
    box-shadow: 0 0 0 1px var(--border-strong);
    padding: 0;
  }

  .swatch.picked {
    box-shadow: 0 0 0 3px var(--text);
  }
</style>
