// Stand-in for src/lib/session.svelte.ts when bundling tests with esbuild.
// The real module uses Svelte 5 runes ($state), which are undefined outside a
// compiled Svelte context. esbuild --alias redirects the './session.svelte'
// import to this file so the test and the code under test share ONE instance.
export const session: {
  teamCode: string | null
  teamId: string | null
  personId: string | null
  personName: string | null
} = {
  teamCode: null,
  teamId: null,
  personId: null,
  personName: null,
}
export function setSession(_next: Partial<typeof session>): void {}
export function clearSession(): void {}
