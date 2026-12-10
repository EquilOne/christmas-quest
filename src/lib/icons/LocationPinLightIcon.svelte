<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'
  import art from './art/LocationPinLightIcon.webp'

  let props: SVGAttributes<SVGSVGElement> = $props()
</script>

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 136 185" width="1em" height="1em" aria-hidden="true" {...props} focusable="false">
  <image
    width="136"
    height="185"
    preserveAspectRatio="none"
    href={art}
  />
</svg>
