import type { Component } from 'svelte'
import type { SVGAttributes } from 'svelte/elements'
import BullseyeDarkIcon from './icons/BullseyeDarkIcon.svelte'
import BullseyeLightIcon from './icons/BullseyeLightIcon.svelte'
import ChallengesIcon from './icons/ChallengesIcon.svelte'
import PushpinDarkIcon from './icons/PushpinDarkIcon.svelte'
import PushpinLightIcon from './icons/PushpinLightIcon.svelte'
import SightingsIcon from './icons/SightingsIcon.svelte'

export type CategoryIcon = Component<SVGAttributes<SVGSVGElement>>

export function categoryIcon(category: string, dark: boolean): CategoryIcon {
  switch (category) {
    case 'fetch':
      return dark ? BullseyeDarkIcon : BullseyeLightIcon
    case 'sightings':
      return SightingsIcon
    case 'challenges':
      return ChallengesIcon
    default:
      return dark ? PushpinDarkIcon : PushpinLightIcon
  }
}
