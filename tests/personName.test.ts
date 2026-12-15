// The shared identity module (P-1517): display-name shape and identity-key
// derivation. This is the TS twin of the SQL suite (tests/identity.sql) —
// the DB never interprets names, so this module IS the rule.
//
// Runs via scripts/run-tests.mjs (esbuild + node's built-in test runner).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  normalizePersonName,
  personNameKey,
  PERSON_NAME_MAX,
} from '../supabase/functions/_shared/person-name.ts'

test('NFD and NFC inputs converge (composed É)', () => {
  assert.equal(normalizePersonName('E\u0301milie'), 'Émilie')
  assert.equal(normalizePersonName('\u00c9milie'), 'Émilie')
  assert.equal(personNameKey('E\u0301milie'), personNameKey('\u00c9milie'))
})

test('case is display-only: keys fold', () => {
  assert.equal(personNameKey('Chase K.'), personNameKey('CHASE K.'))
  assert.equal(personNameKey('Chase K.'), personNameKey('chase k.'))
})

test('whitespace: NBSP, U+3000, and FEFF trim like spaces; runs collapse', () => {
  assert.equal(normalizePersonName('  Bob  '), 'Bob')
  assert.equal(normalizePersonName('Bob\u00a0'), 'Bob') // NBSP
  assert.equal(normalizePersonName('\u3000Bob\u3000'), 'Bob') // U+3000
  assert.equal(normalizePersonName('\ufeffBob\ufeff'), 'Bob') // BOM/FEFF
  assert.equal(normalizePersonName('Mary   Ann'), 'Mary Ann')
  assert.equal(normalizePersonName('Mary\u00a0\u3000 Ann'), 'Mary Ann')
  assert.equal(personNameKey('Mary  Ann'), personNameKey('Mary Ann'))
})

test('length counts code points: 40 ok, 41 rejected; non-BMP letters count as one', () => {
  // '𐐀' (Deseret letter, U+10400) is 2 UTF-16 units, 1 code point, no
  // compatibility decomposition — NFKC keeps it and the allowlist allows it.
  assert.equal('𐐀'.repeat(PERSON_NAME_MAX).length, 80)
  assert.equal(normalizePersonName('𐐀'.repeat(PERSON_NAME_MAX)), '𐐀'.repeat(PERSON_NAME_MAX))
  assert.equal(normalizePersonName('𐐀'.repeat(PERSON_NAME_MAX + 1)), null)
  assert.equal(normalizePersonName('x'.repeat(PERSON_NAME_MAX)), 'x'.repeat(PERSON_NAME_MAX))
  assert.equal(normalizePersonName('x'.repeat(PERSON_NAME_MAX + 1)), null)
  assert.equal(normalizePersonName('👍'.repeat(1)), null) // emoji never allowed
})

test('emoji, zero-width, direction, and control characters are REJECTED, never stripped', () => {
  assert.equal(normalizePersonName('Bob👍'), null) // emoji
  assert.equal(normalizePersonName('Bob\u200b'), null) // ZWSP
  assert.equal(normalizePersonName('Bob\u200d'), null) // ZWJ
  assert.equal(normalizePersonName('\u202eBob\u202c'), null) // RTL overrides
  assert.equal(normalizePersonName('\u0001Bob'), null) // control
  assert.equal(normalizePersonName('Bob\u007f'), null) // DEL
  assert.equal(normalizePersonName('Bob\u00ad'), null) // soft hyphen
  assert.equal(normalizePersonName('Bob~'), null) // symbol outside the allowlist
})

test('tabs, newlines, and other control characters are rejected before whitespace collapse', () => {
  for (const raw of [
    'Ada\tL',
    'Ada\nL',
    'Ada\rL',
    'Ada\vL',
    'Ada\fL',
    'Ada\u0085L',
    '\tAda',
    'Ada\u0000',
  ]) {
    assert.equal(normalizePersonName(raw), null, JSON.stringify(raw))
  }
})

test('Chase K. variants collapse to ONE identity key', () => {
  for (const v of ['Chase K.', 'chase k.', 'CHASE K.', '  Chase   K. ', '\u0043hase K.']) {
    assert.equal(personNameKey(normalizePersonName(v) ?? ''), 'chase k.')
  }
})

test('Émilie variants collapse to ONE identity key', () => {
  for (const v of ['Émilie', 'E\u0301milie', 'emilie', 'ÉMILIE']) {
    assert.equal(personNameKey(normalizePersonName(v) ?? ''), 'emilie')
  }
})

test('Greek final sigma folds: ΣΟΦΟΣ, σοφος, ΣΟΦΙΑ, σοφια, Σοφία → one key', () => {
  // ς (final sigma) and σ fold together; accents are marks and vanish.
  // Lowercase-first matters: toLowerCase applies the Final_Sigma rule
  // ('ΣΟΦΟΣ' → word-final ς), so the ς/σ fold must run AFTER lowercasing —
  // otherwise ΣΟΦΟΣ (which lowercases to word-final ς) and σοφος split.
  const sigma = ['ΣΟΦΟΣ', 'σοφος', 'σοφος'.replace(/σ/g, 'ς'), 'ΣΟΦΟϹ'.replace('Ϲ', 'Σ')].map((n) =>
    personNameKey(n)
  )
  assert.equal(new Set(sigma).size, 1)
  // The key holds only plain σ (U+03C3), never word-final ς (U+03C2).
  assert.ok(!personNameKey('ΣΟΦΟΣ').includes('ς'))
  const sophia = ['ΣΟΦΙΑ', 'σοφια', 'Σοφία', 'ΣοϕΙΑ'.replace('ϕ', 'φ'), 'σοφι\u0301α'].map((n) =>
    personNameKey(n)
  )
  assert.equal(new Set(sophia).size, 1)
  assert.equal(personNameKey('ΣΟΦΙΑ'), 'σοφια')
})

test('Ёлка and елка share a key (Ё NFKD-decomposes to Е + diaeresis)', () => {
  assert.equal(personNameKey('Ёлка'), personNameKey('елка'))
})

test('CJK passes through (letters, allowed)', () => {
  assert.equal(normalizePersonName('田中 太郎'), '田中 太郎')
  assert.equal(personNameKey('田中 太郎'), '田中 太郎')
})

test('documented limitation: ß and ss stay DIFFERENT identities', () => {
  assert.notEqual(personNameKey('Straße'), personNameKey('STRASSE'))
})

test('shape rejections: non-strings, empty, whitespace-only', () => {
  assert.equal(normalizePersonName(42), null)
  assert.equal(normalizePersonName(null), null)
  assert.equal(normalizePersonName(undefined), null)
  assert.equal(normalizePersonName(''), null)
  assert.equal(normalizePersonName('   '), null)
})

test('check-identity.mjs exits nonzero on a planted violation (mutation fixture)', () => {
  const root = mkdtempSync(join(tmpdir(), 'identity-check-'))
  try {
    mkdirSync(join(root, 'src'))
    // Assembled from parts so the checker scanning this test file doesn't
    // match its own fixture. Every variant below targets people; the
    // categories chain must NOT trip (names are keys there by design).
    const eqSingle = ["supabase.from('people').select('*')", ".eq('na", "me', personName)"].join('')
    const eqDouble = 'sb.from("people").select("*").eq("na' + 'me", personName)'
    const inArray = "sb.from('people').select('id').in('na" + "me', names)"
    const filter = "sb.from('people').select('id').filter('na" + "me', 'eq', personName)"
    const orFilter = "sb.from('people').select('id').or('na" + "me.eq.Foo')"
    const orMidList =
      "sb.from('people').select('id').or('team_id.eq.111,na" + "me.ilike.*bob*,team_id.eq.222')"
    const sqlCategories = 'db.raw(`select id from public.categories where na' + 'me = ${cat}`)'
    const sqlPeople = 'db.raw(`update people set team_id = 1 where na' + 'me = ${nm}`)'
    const longChain = [
      "sb.from('people')",
      "  .select('id, name, team_id, small_team, created_at')",
      '  .order("name")',
      '  .range(0, 999)',
      '  .limit(500)',
      '  .throwOnError()',
      "  .eq('na" + "me', longChainName)",
    ].join('\n')
    const cleanCategories = [
      'const cats = await admin',
      "  .from('categories')",
      "  .select('id, name')",
      "  .eq('name', category)",
    ].join('\n')
    writeFileSync(
      join(root, 'src', 'regression.ts'),
      `export const q = ${eqSingle}\n${eqDouble}\n${inArray}\n${filter}\n${orFilter}\n${orMidList}\n` +
        `export const raw1 = ${sqlCategories}\nexport const raw2 = ${sqlPeople}\n${longChain}\n${cleanCategories}\n`
    )
    let exitCode = 0
    let out = ''
    try {
      out = execFileSync(
        process.execPath,
        [join(import.meta.env.TEST_REPO_ROOT, 'scripts', 'check-identity.mjs'), root],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      ).toString()
    } catch (e) {
      exitCode = e.status
      out = String(e.stdout) + String(e.stderr)
    }
    assert.notEqual(exitCode, 0, 'checker must fail on planted name filters against people')
    assert.match(out, /Identity invariant violated/)
    assert.match(out, /\.eq\('name'/)
    assert.match(out, /\.eq\("name"/)
    assert.match(out, /\.in\('name'/)
    assert.match(out, /\.filter\('name'/)
    assert.match(out, /\.or\('name\./)
    assert.match(
      out,
      /\.or\( name condition \)/,
      'a mid-list or= name condition on people is caught'
    )
    assert.match(out, /where\s+name\s*=/, 'raw people SQL name filter is caught')
    assert.match(
      out,
      /\.eq\('name', longChainName\)/,
      'long people chains are caught past the old 6-line window'
    )
    assert.doesNotMatch(out, /raw1/, 'category SQL name filters are exempt (names are keys there)')
    assert.doesNotMatch(
      out,
      /regression\.ts.*categories/,
      'categories-by-name is not an identity surface'
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-identity.mjs passes on a clean fixture (categories-by-name is not identity)', () => {
  const root = mkdtempSync(join(tmpdir(), 'identity-check-clean-'))
  try {
    mkdirSync(join(root, 'src'))
    writeFileSync(
      join(root, 'src', 'fine.ts'),
      "export const cat = supabase.from('categories').select('id').eq('name', category)\n"
    )
    const out = execFileSync(
      process.execPath,
      [join(import.meta.env.TEST_REPO_ROOT, 'scripts', 'check-identity.mjs'), root],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    ).toString()
    assert.match(out, /no string-identity surfaces/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
