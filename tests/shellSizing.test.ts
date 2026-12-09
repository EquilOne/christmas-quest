// Regression coverage for the mobile shell lane (P-1507 review fixes,
// branch p-1507-mobile-shell). Three findings, committed here as static
// source assertions (the shared esbuild runner has no DOM):
//
// 1. Map 0px collapse: the Map screen's flex body had min-height: 0, so when
//    the measured-height sticky-bar logic left the wrapped shell bars in
//    flow (200% text on 320–393px-wide, ~350px-tall viewports), the map
//    body flexed away entirely. A rem-based floor on the map screen body
//    keeps it renderable and reachable by page scroll.
// 2. Duplicate banner landmarks: only the top bar may be a banner. Shell
//    screen bodies are <section> wrappers, so the screen-local <header>s
//    are sectioning-content descendants and expose role=generic, not banner
//    (ARIA in HTML: https://www.w3.org/TR/html-aria/#el-header). Heading
//    semantics (h1) are untouched.
// 3. Shell clearance variables --top-bar-height / --bottom-nav-height must
//    stay set (bind:offsetHeight scheme) and consumed (html scroll-padding).
//
// Browser-geometry checks — 320/360/393px × default/200% text × light/dark,
// chromium + firefox, including the Map screen — are NOT reproducible here;
// they live in the fixture protocol at /tmp/opencode/p1507-shell-fixture.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// The shared runner bundles this file to node_modules/.cache/<name>.mjs, so
// walk up from the bundle location to the directory holding package.json.
const repoRoot = (() => {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir) && !existsSync(join(dir, 'package.json'))) {
    dir = dirname(dir)
  }
  if (!existsSync(join(dir, 'package.json'))) throw new Error('repo root not found')
  return dir
})()

const app = await readFile(resolve(repoRoot, 'src/App.svelte'), 'utf8')
const appCss = await readFile(resolve(repoRoot, 'src/app.css'), 'utf8')

test('map screen body defines a rem-based min-height floor (0px collapse regression)', async () => {
  // The map branch is the only screen body with the dedicated modifier.
  assert.match(app, /<section class="screen-body screen-body-map">/)
  const style = app.slice(app.indexOf('<style>'))
  // Base rule still flex-collapses (min-height: 0) and is overridden by the
  // later map rule; rem units survive 200% text scaling.
  assert.match(style, /\.screen-body \{[^}]*min-height: 0;/)
  const mapRule = style.match(/\.screen-body-map \{([^}]*)\}/)
  assert.ok(mapRule, '.screen-body-map rule missing')
  assert.match(mapRule[1], /min-height: 12rem;/)
  assert.ok(
    style.indexOf('.screen-body-map') > style.indexOf('.screen-body {'),
    '.screen-body-map must follow .screen-body to win the cascade',
  )
})

test('shell clearance variables are set and consumed for scroll padding', () => {
  for (const name of ['--top-bar-height', '--bottom-nav-height']) {
    assert.match(app, new RegExp(`setProperty\\('${name}'`))
  }
  assert.match(appCss, /scroll-padding-top: calc\(var\(--top-bar-height, 0px\)/)
  assert.match(appCss, /scroll-padding-bottom: calc\(var\(--bottom-nav-height, 0px\)/)
})

test('exactly one banner per shell view: screen bodies are section wrappers', async () => {
  // The top bar is the app shell's only <header>.
  assert.equal([...app.matchAll(/<header\b/g)].length, 1)
  assert.match(app, /<header class="top-bar"/)
  // All four shell screen bodies (tasks, feed, map, scoreboard) are wrapped
  // in <section>, demoting any descendant <header> to role=generic.
  const wrappers = [...app.matchAll(/<(section|div)\s+class="screen-body/g)]
  assert.equal(wrappers.length, 4)
  assert.ok(wrappers.every(([, el]) => el === 'section'), 'every screen body must be a <section>')
  // The demoted screen-local headers still exist and keep heading semantics.
  for (const screen of ['TaskList', 'Feed', 'Scoreboard']) {
    const src = await readFile(resolve(repoRoot, `src/screens/${screen}.svelte`), 'utf8')
    assert.match(src, /<header class="header">/)
    assert.match(src, /<h1>/)
  }
})
