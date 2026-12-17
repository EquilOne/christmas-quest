// P-1613: the notification opt-in prompt's per-player, per-game memory. An
// answer (declined or enabled) is remembered so the prompt never nags twice in
// the same game; a new game (a new clock start) or a cleared session asks
// again.
//
// The stored value is `<game>:<choice>`, where game is the clock start in ms
// or `pre` while the game has not started. A pre-game answer is carried into
// the start of the game it preceded (carryPushPrompt), so the prompt does not
// re-ask the moment the host starts the clock.
export type PushPromptChoice = 'declined' | 'enabled'

const KEY_PREFIX = 'cq:push-prompt:'

export function pushPromptGame(gameStart: number | null): string {
  return gameStart == null ? 'pre' : String(gameStart)
}

function storageKey(personId: string): string {
  return `${KEY_PREFIX}${personId}`
}

export function pushPromptRecord(
  personId: string
): { game: string; choice: PushPromptChoice } | null {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(storageKey(personId))
  } catch {
    return null
  }
  if (!raw) return null
  const split = raw.lastIndexOf(':')
  if (split <= 0) return null
  const choice = raw.slice(split + 1)
  if (choice !== 'declined' && choice !== 'enabled') return null
  return { game: raw.slice(0, split), choice }
}

export function setPushPromptChoice(
  personId: string,
  gameStart: number | null,
  choice: PushPromptChoice
): void {
  try {
    localStorage.setItem(storageKey(personId), `${pushPromptGame(gameStart)}:${choice}`)
  } catch {
    return
  }
}

export function clearPushPrompt(personId: string): void {
  try {
    localStorage.removeItem(storageKey(personId))
  } catch {
    return
  }
}

// Whether the prompt still owes this player an answer for the current game.
export function pushPromptWanted(personId: string, gameStart: number | null): boolean {
  const record = pushPromptRecord(personId)
  if (!record) return true
  if (record.game === pushPromptGame(gameStart)) return false
  // A pre-game answer covers the first start after it: the prompt carries the
  // answer there (carryPushPrompt), and a reset clears it (App on clock reset).
  return !(record.game === 'pre' && gameStart != null)
}

// Persist a pre-game answer against the game that just started, so a reload
// mid-game cannot re-ask. No-op once the record is current.
export function carryPushPrompt(personId: string, gameStart: number): void {
  const record = pushPromptRecord(personId)
  if (record?.game !== 'pre') return
  setPushPromptChoice(personId, gameStart, record.choice)
}
