<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'
  import art from './art/ChallengesIcon.webp'

  let props: SVGAttributes<SVGSVGElement> = $props()
</script>

<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 264 261" width="1em" height="1em" aria-hidden="true" {...props} focusable="false">
  <image
    width="264"
    height="261"
    preserveAspectRatio="none"
    href={art}
  />
</svg>
