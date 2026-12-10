<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'
  import art from './art/ReindeerLightIcon.webp'

  let props: SVGAttributes<SVGSVGElement> = $props()
</script>

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 268 307" width="1em" height="1em" aria-hidden="true" {...props} focusable="false">
  <image
    width="268"
    height="307"
    preserveAspectRatio="none"
    href={art}
  />
</svg>
