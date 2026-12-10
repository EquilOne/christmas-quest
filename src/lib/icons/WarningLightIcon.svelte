<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'
  import art from './art/WarningLightIcon.webp'

  let props: SVGAttributes<SVGSVGElement> = $props()
</script>

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 182 160" width="1em" height="1em" aria-hidden="true" {...props} focusable="false">
  <image
    width="182"
    height="160"
    preserveAspectRatio="none"
    href={art}
  />
</svg>
