import type { Component } from 'svelte'
import type { TeamMascot } from '../../supabase/functions/_shared/team-identity.ts'

const loaders = import.meta.glob<{ default: Component }>(
  './icons/{Santa,Reindeer,Snowman,Elf,Penguin,PolarBear,Gingerbread,Nutcracker}{Dark,Light}Icon.svelte'
)

export function mascotLoader(
  mascot: TeamMascot,
  dark: boolean
): (() => Promise<{ default: Component }>) | null {
  return loaders[`./icons/${mascot}${dark ? 'Dark' : 'Light'}Icon.svelte`] ?? null
}
