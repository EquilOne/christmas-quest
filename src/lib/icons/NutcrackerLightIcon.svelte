<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'
  import art from './art/NutcrackerLightIcon.webp'

  let props: SVGAttributes<SVGSVGElement> = $props()
</script>

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 255 319" width="1em" height="1em" aria-hidden="true" {...props} focusable="false">
  <image
    width="255"
    height="319"
    preserveAspectRatio="none"
    href={art}
  />
</svg>
