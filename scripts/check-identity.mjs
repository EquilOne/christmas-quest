#!/usr/bin/env node
// Identity invariant checker (P-1517): npm test fails if a string-identity
// surface reappears in the living code — folded name lookups, enrollment
// status, or voter-string ballots. SQL history (supabase/migrations) is
// exempt: dropped migrations' names legitimately appear in `drop ... if
// exists` statements, and the DB contract itself is pinned by
// tests/identity.sql, not by grep.
//
// Usage: node scripts/check-identity.mjs [root]
//        (root defaults to the repo; a fixture root proves the checker
//        itself exits nonzero on a violation)

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, extname } from 'node:path'

const FORBIDDEN = [
  'fold_name',
  'resolve_person',
  'find_active_player',
  'register_pool_player',
  'p_voter',
  'voter_key',
  'enrollment_status',
  'allow_free_names',
  'where name =',
]

// Name-keyed filters are identity violations only against the PEOPLE table
// (categories and tasks are name-keyed by design). A match counts when its
// query chain is rooted at from('people'): every .from(...) call re-roots the
// chain, and the state carries across lines so arbitrarily long chains are
// caught. Double/single quotes, .eq/.ilike/.in/.filter, and or= string
// filters all count.
const NAME_PATTERNS = [
  ".eq('name'",
  '.eq("name"',
  ".ilike('name'",
  '.ilike("name"',
  ".in('name'",
  '.in("name"',
  ".filter('name'",
  '.filter("name"',
  ".or('name.",
  '.or("name.',
]

const FROM_RE = /\.from\((['"])([A-Za-z_]+)\1\)/g

function scanFile(rel, text, violations) {
  const lines = text.split('\n')
  let peopleChain = false
  for (const line of lines) {
    const froms = [...line.matchAll(FROM_RE)].map((m) => ({ i: m.index ?? 0, table: m[2] }))
    // Name-op attribution: the chain a match belongs to is rooted at the last
    // .from(...) before it on the line, or the chain carried from above.
    for (const pat of NAME_PATTERNS) {
      let idx = line.indexOf(pat)
      while (idx !== -1) {
        const owner = [...froms].reverse().find((f) => f.i < idx)
        if (owner ? owner.table === 'people' : peopleChain) {
          violations.push(`${rel}: ${pat}: ${line.trim().slice(0, 120)}`)
        }
        idx = line.indexOf(pat, idx + pat.length)
      }
    }
    peopleChain = froms.length ? froms[froms.length - 1].table === 'people' : peopleChain
    for (const pat of FORBIDDEN) {
      if (line.includes(pat)) violations.push(`${rel}: ${pat}: ${line.trim().slice(0, 120)}`)
    }
  }
}

const SCANNED_ROOTS = ['src', 'supabase/functions', 'scripts', 'tests', 'config']
const SCANNED_EXTS = new Set(['.ts', '.svelte', '.mjs', '.js', '.json'])
// supabase/migrations stays out of SCANNED_ROOTS: dropped migrations' names
// legitimately appear in `drop ... if exists` statements.
// The checker must not match its own pattern list.
const SKIP_FILES = new Set(['scripts/check-identity.mjs'])

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    const s = statSync(p)
    if (s.isDirectory()) yield* walk(p)
    else yield p
  }
}

const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
const violations = []
for (const base of SCANNED_ROOTS.map((b) => join(root, b))) {
  let stat
  try {
    stat = statSync(base)
  } catch {
    continue
  }
  for (const file of stat.isDirectory() ? walk(base) : [base]) {
    if (SKIP_FILES.has(relative(root, file))) continue
    if (!SCANNED_EXTS.has(extname(file))) continue
    scanFile(relative(root, file), readFileSync(file, 'utf8'), violations)
  }
}

if (violations.length > 0) {
  console.error('Identity invariant violated (P-1517): names are keys, not strings to fold.')
  for (const v of violations) console.error(`  ${v}`)
  process.exit(1)
}
console.log('check-identity: no string-identity surfaces found.')
