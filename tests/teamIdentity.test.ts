// P-1523 team identity: the shared catalog must agree with the icon loader and SQL.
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
  teamDisplayName,
  validateTeamIdentity,
} from '../supabase/functions/_shared/team-identity.ts'
import { teamDisplayName as configTeamDisplayName, teamInk } from '../src/lib/config'

const repoRoot = (() => {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir) && !existsSync(join(dir, 'package.json'))) dir = dirname(dir)
  return dir
})()

const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8')

const valid = { name: '  Rudolph  ', mascotKey: 'Reindeer', color: '#A61B1B' }

test('valid identity is trimmed, catalog-checked, and lowercased', () => {
  assert.deepEqual(validateTeamIdentity(valid), {
    value: { name: 'Rudolph', mascotKey: 'Reindeer', color: '#a61b1b' },
  })
})

test('identity refuses names outside 1–40 code points and unknown catalog values', () => {
  assert.match(validateTeamIdentity({ ...valid, name: '   ' }).error ?? '', /name must be 1–40/)
  assert.equal(
    validateTeamIdentity({ ...valid, name: 'x'.repeat(TEAM_NAME_MAX + 1) }).value,
    undefined
  )
  assert.equal(
    validateTeamIdentity({ ...valid, name: '😀'.repeat(TEAM_NAME_MAX) }).value?.name.length,
    TEAM_NAME_MAX * 2
  )
  assert.equal(
    validateTeamIdentity({ ...valid, name: '😀'.repeat(TEAM_NAME_MAX + 1) }).value,
    undefined
  )
  assert.equal(normalizeTeamName(undefined), null)
  assert.equal(validateTeamIdentity({ ...valid, mascotKey: 'Dragon' }).value, undefined)
  assert.equal(validateTeamIdentity({ ...valid, color: '#000000' }).value, undefined)
  assert.equal(validateTeamIdentity({ ...valid, color: 'a61b1b' }).value, undefined)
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
  const lists = [...sql.matchAll(/\(\s*('[^)]+)\)/g)].map((m) =>
    [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])
  )
  const mascotLists = lists.filter((l) => l.includes('Santa'))
  assert.ok(mascotLists.length >= 2, 'mascot list in the column check and in update_team_identity')
  for (const list of mascotLists) assert.deepEqual([...list].sort(), [...TEAM_MASCOTS].sort())
  const colorLists = lists.filter((l) => l.some((value) => /^#[0-9a-f]{6}$/.test(value)))
  assert.equal(colorLists.length, 1, 'palette list in update_team_identity')
  assert.deepEqual([...colorLists[0]].sort(), [...TEAM_COLORS].sort())
})

test('the palette has ten distinct colors and ten distinct names', () => {
  assert.equal(TEAM_COLORS.length, 10)
  assert.equal(new Set(TEAM_COLORS).size, 10)
  assert.equal(new Set(Object.values(TEAM_COLOR_NAMES)).size, 10)
  assert.deepEqual(Object.keys(TEAM_COLOR_NAMES).sort(), [...TEAM_COLORS].sort())
})

test('unnamed teams use the palette name or the original color fallback', () => {
  assert.equal(teamDisplayName({ color: '#E9D8A6' }), 'Team Eggnog')
  assert.equal(teamDisplayName({ color: '#123456' }), 'Team #123456')
  assert.equal(teamDisplayName({ color: '#E9D8A6', name: 'Vixen Squad' }), 'Vixen Squad')
})

test('a team display name always prefers the configured name and never the join code', () => {
  const unnamed = { name: null, color: '#a61b1b', join_code: 'DKVJ' }
  assert.equal(teamDisplayName(unnamed), 'Team Holly')
  assert.equal(teamDisplayName({ ...unnamed, name: '  Holly Hunters  ' }), 'Holly Hunters')
  assert.equal(teamDisplayName({ ...unnamed, name: '   ' }), 'Team Holly')
  assert.equal(teamDisplayName({ name: null, color: null }), 'Team')
  assert.equal(teamDisplayName({ name: null }), 'Team')
  assert.equal(teamDisplayName({}), 'Team')
})

test('P-1596: the draft and the app shell name a team through the same helper', () => {
  const unnamed = { name: null, color: '#a61b1b', join_code: 'DKVJ' }
  // The app shell (config re-export) and the shared module are one function.
  assert.equal(configTeamDisplayName, teamDisplayName)
  assert.equal(configTeamDisplayName(unnamed), teamDisplayName(unnamed))
  // No screen keeps a local join-code fallback of its own.
  for (const rel of [
    'src/screens/Draft.svelte',
    'src/screens/host/DraftHostCard.svelte',
    'src/screens/TaskList.svelte',
    'src/screens/TeamCard.svelte',
  ]) {
    const source = read(rel)
    assert.match(source, /teamDisplayName/, rel)
    assert.doesNotMatch(source, /join_code/, rel)
  }
})

test('team ink maximizes contrast against both light and dark colors', () => {
  assert.equal(teamInk('#E9D8A6'), '#1c1917')
  assert.equal(teamInk('#A67C00'), '#1c1917')
  assert.equal(teamInk('#1D3A63'), '#ffffff')
})
