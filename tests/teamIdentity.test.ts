// P-1523 team identity: the shared catalog must agree with the icon loader, SQL, and host-op palette.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  TEAM_COLOR_NAMES,
  TEAM_COLORS,
  TEAM_MASCOTS,
  TEAM_NAME_MAX,
  normalizeTeamName,
  validateTeamIdentity,
} from '../supabase/functions/_shared/team-identity.ts'

const repoRoot = (() => {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir) && !existsSync(join(dir, 'package.json'))) dir = dirname(dir)
  return dir
})()

const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8')

const valid = { name: '  Rudolph  ', mascotKey: 'Reindeer', color: '#E63946' }

test('valid identity is trimmed, catalog-checked, and lowercased', () => {
  assert.deepEqual(validateTeamIdentity(valid), {
    value: { name: 'Rudolph', mascotKey: 'Reindeer', color: '#e63946' },
  })
})

test('identity refuses names outside 1–40 code points and unknown catalog values', () => {
  assert.match(validateTeamIdentity({ ...valid, name: '   ' }).error ?? '', /name must be 1–40/)
  assert.equal(validateTeamIdentity({ ...valid, name: 'x'.repeat(TEAM_NAME_MAX + 1) }).value, undefined)
  assert.equal(validateTeamIdentity({ ...valid, name: '😀'.repeat(TEAM_NAME_MAX) }).value?.name.length, TEAM_NAME_MAX * 2)
  assert.equal(validateTeamIdentity({ ...valid, name: '😀'.repeat(TEAM_NAME_MAX + 1) }).value, undefined)
  assert.equal(normalizeTeamName(undefined), null)
  assert.equal(validateTeamIdentity({ ...valid, mascotKey: 'Dragon' }).value, undefined)
  assert.equal(validateTeamIdentity({ ...valid, color: '#000000' }).value, undefined)
  assert.equal(validateTeamIdentity({ ...valid, color: 'e63946' }).value, undefined)
})

test('every catalog mascot has a light and a dark icon on disk', () => {
  const files = new Set(readdirSync(join(repoRoot, 'src/lib/icons')))
  for (const mascot of TEAM_MASCOTS) {
    assert.ok(files.has(`${mascot}LightIcon.svelte`), `${mascot} light icon`)
    assert.ok(files.has(`${mascot}DarkIcon.svelte`), `${mascot} dark icon`)
  }
})

test('the scoreboard reads mascot icons through the single loader, not its own glob', () => {
  const scoreboard = read('src/screens/Scoreboard.svelte')
  assert.doesNotMatch(scoreboard, /import\.meta\.glob/)
  assert.doesNotMatch(scoreboard, /\{Santa,/)
  assert.match(scoreboard, /import \{ mascotLoader \} from '\.\.\/lib\/mascots'/)
})

test('client icon glob lists exactly the catalog mascots', () => {
  const glob = read('src/lib/mascots.ts').match(/\{([A-Za-z,]+)\}\{Dark,Light\}/)
  assert.ok(glob, 'mascot glob pattern')
  assert.deepEqual([...glob[1].split(',')].sort(), [...TEAM_MASCOTS].sort())
})

test('SQL catalogs match the shared mascot and palette lists', () => {
  const sql = read('supabase/migrations/20261231000001_team_identity.sql')
  const lists = [...sql.matchAll(/\(('[^)]+)\)/g)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]))
  const mascotLists = lists.filter((l) => l.includes('Santa'))
  assert.ok(mascotLists.length >= 2, 'mascot list in the column check and in update_team_identity')
  for (const list of mascotLists) assert.deepEqual([...list].sort(), [...TEAM_MASCOTS].sort())
  const colorLists = lists.filter((l) => l.includes('#e63946'))
  assert.equal(colorLists.length, 1, 'palette list in update_team_identity')
  assert.deepEqual([...colorLists[0]].sort(), [...TEAM_COLORS].sort())
})

test('host-op team palette is a subset of the identity palette, with names for each color', () => {
  const hostOp = read('supabase/functions/host-op/index.ts')
  const palette = hostOp.match(/const TEAM_PALETTE = \[([^\]]+)\]/)
  assert.ok(palette, 'TEAM_PALETTE')
  for (const hex of [...palette[1].matchAll(/'(#[0-9a-f]{6})'/g)].map((m) => m[1])) {
    assert.ok((TEAM_COLORS as readonly string[]).includes(hex), `${hex} is an identity color`)
  }
  assert.deepEqual(Object.keys(TEAM_COLOR_NAMES).sort(), [...TEAM_COLORS].sort())
})
