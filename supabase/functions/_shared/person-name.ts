// Person identity (P-1517): one normalization module, imported by the Deno
// edge functions and the client alike. The database never interprets names —
// it stores `people.name` (display label) and `people.name_key` (identity,
// unique, collate "C"), both derived here. Rejected names are never cleaned:
// a name that fails the shape is refused, not repaired.
//
// Accepted limitations (by design, documented):
//   * personNameKey strips combining marks, so Indic vowel signs (and other
//     dependent marks) are lost from keys — two names differing only in vowel
//     marks collide into one identity.
//   * ß never expands to ss (lowercasing does not fold it), so "Straße" and
//     "STRASSE" stay two distinct identities.

export const PERSON_NAME_MAX = 40

// Display shape: letters, numbers, spaces, apostrophes, periods, hyphens.
// Everything else — emoji, zero-width/direction controls, symbols, control
// characters — is rejected.
const ALLOWED = /^[\p{L}\p{N} '.\-]+$/u

// Reject control characters → NFKC (compatibility forms fold, surrogates pass
// through) → collapse whitespace runs → trim → code-point length (an emoji is
// one) → allowlist.
export function normalizePersonName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (/\p{Cc}/u.test(raw)) return null
  const name = raw.normalize('NFKC').replace(/\s+/g, ' ').trim()
  const codePoints = [...name].length
  if (codePoints < 1 || codePoints > PERSON_NAME_MAX) return null
  return ALLOWED.test(name) ? name : null
}

// Identity key: whitespace collapsed, marks stripped, case folded, final
// sigma folded. Lowercase BEFORE the σ/ς fold — JS toLowerCase applies the
// Unicode Final_Sigma rule ('ΣΟΦΟΣ' → 'σοφος' with word-final ς), so folding
// σ first would split 'ΣΟΦΟΣ' and 'σοφος' into two keys. Robust to sloppy
// input so concurrent joins with the same name — normalized or not — always
// derive the same key.
export function personNameKey(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .normalize('NFKC')
}
