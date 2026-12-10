<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'
  import art from './art/SnowmanLightIcon.webp'

  let props: SVGAttributes<SVGSVGElement> = $props()
</script>

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 296 316" width="1em" height="1em" aria-hidden="true" {...props} focusable="false">
  <image
    width="296"
    height="316"
    preserveAspectRatio="none"
    href={art}
  />
</svg>
