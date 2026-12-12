<script lang="ts">
  import type { Snippet } from 'svelte'

  // Shared sub-screen chrome for the nested host menu: a back control named
  // after the view it returns to and a clear section header. Focus lands on
  // the heading when the section is drilled into (user-initiated only — the
  // shell mounts on navigation, never on initial page load).
  let {
    title,
    icon,
    backLabel,
    onback,
    children,
  }: {
    title: string
    icon?: Snippet
    // Optional: a standalone card (no drill-in, #44) renders without a back
    // control and never takes the mount focus.
    backLabel?: string
    onback?: () => void
    children: Snippet
  } = $props()

  let heading = $state<HTMLHeadingElement | null>(null)

  $effect(() => {
    if (!onback) return
    heading?.focus({ preventScroll: true })
  })
</script>

{#if backLabel && onback}
  <div class="hp-nav">
    <button class="hp-back" type="button" onclick={onback}>‹ {backLabel}</button>
  </div>
{/if}
<h2 class="hp-title" tabindex="-1" bind:this={heading}>
  {#if icon}{@render icon()}{' '}{/if}{title}
</h2>
{@render children()}
