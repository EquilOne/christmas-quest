<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'
  import art from './art/ScissorsDarkIcon.webp'

  let props: SVGAttributes<SVGSVGElement> = $props()
</script>

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 187 191" width="1em" height="1em" aria-hidden="true" {...props} focusable="false">
  <image
    width="187"
    height="191"
    preserveAspectRatio="none"
    href={art}
  />
</svg>
