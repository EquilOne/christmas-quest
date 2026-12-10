<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'
  import art from './art/CaptainBadgeLightIcon.webp'

  let props: SVGAttributes<SVGSVGElement> = $props()
</script>

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1262 1471" width="1em" height="1em" aria-hidden="true" {...props} focusable="false">
  <image
    width="1262"
    height="1471"
    preserveAspectRatio="none"
    href={art}
  />
</svg>
