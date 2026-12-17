// Stable per-player option order. The seed is personId + question id, so the
// order is identical across reloads for one player, differs between players,
// and cannot change mid-attempt. Scoring matches option VALUES, never indices,
// so presentation order cannot affect the result.
function seedHash(input: string): number {
  let hash = 2166136261 >>> 0
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function mulberry32(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffleTriviaOptions<T>(
  options: readonly T[],
  personId: string,
  questionId: string
): T[] {
  const shuffled = [...options]
  const random = mulberry32(seedHash(`${personId}:${questionId}`))
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  return shuffled
}
