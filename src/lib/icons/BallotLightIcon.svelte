<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'
  import art from './art/BallotLightIcon.webp'

  let props: SVGAttributes<SVGSVGElement> = $props()
</script>

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 161 180" width="1em" height="1em" aria-hidden="true" {...props} focusable="false">
  <image
    width="161"
    height="180"
    preserveAspectRatio="none"
    href={art}
  />
</svg>
