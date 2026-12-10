<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'
  import art from './art/ReindeerDarkIcon.webp'

  let props: SVGAttributes<SVGSVGElement> = $props()
</script>

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 271 322" width="1em" height="1em" aria-hidden="true" {...props} focusable="false">
  <image
    width="271"
    height="322"
    preserveAspectRatio="none"
    href={art}
  />
</svg>
