<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'
  import { mascotLoader } from '../lib/mascots'
  import type { TeamMascot } from '../../supabase/functions/_shared/team-identity.ts'

  let { mascot }: { mascot: TeamMascot } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const load = $derived(mascotLoader(mascot, darkScheme.current))
</script>

<span class="mascot">
  {#if load}
    {#await load() then icon}
      {@const Icon = icon.default}
      <Icon />
    {:catch}
      <span aria-hidden="true"></span>
    {/await}
  {/if}
</span>

<style>
  .mascot {
    display: inline-flex;
    width: 3rem;
    height: 3rem;
    align-items: center;
    justify-content: center;
    font-size: 2.6rem;
    flex-shrink: 0;
  }
</style>
