<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'
  import firstLight from './art/medal-1-light.webp'
  import firstDark from './art/medal-1-dark.webp'
  import secondLight from './art/medal-2-light.webp'
  import secondDark from './art/medal-2-dark.webp'
  import thirdLight from './art/medal-3-light.webp'
  import thirdDark from './art/medal-3-dark.webp'
  import fourthLight from './art/medal-4-light.webp'
  import fourthDark from './art/medal-4-dark.webp'
  import fifthLight from './art/medal-5-light.webp'
  import fifthDark from './art/medal-5-dark.webp'
  import sixthLight from './art/medal-6-light.webp'
  import sixthDark from './art/medal-6-dark.webp'

  let {
    place,
    decorative = false,
    size = 40,
  }: {
    place: number
    decorative?: boolean
    size?: number
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const medals = [
    { light: firstLight, dark: firstDark, label: '1st place' },
    { light: secondLight, dark: secondDark, label: '2nd place' },
    { light: thirdLight, dark: thirdDark, label: '3rd place' },
    { light: fourthLight, dark: fourthDark, label: '4th place' },
    { light: fifthLight, dark: fifthDark, label: '5th place' },
    { light: sixthLight, dark: sixthDark, label: '6th place' },
  ]
  const medal = $derived(medals[place - 1])
</script>

{#if medal}
  <img
    src={darkScheme.current ? medal.dark : medal.light}
    alt={decorative ? '' : medal.label}
    aria-hidden={decorative || undefined}
    style:width={`${size}px`}
  />
{/if}

<style>
  img {
    display: block;
    aspect-ratio: 4 / 5;
    object-fit: contain;
    flex: none;
  }
</style>
