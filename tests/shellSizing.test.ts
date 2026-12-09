// Regression coverage for the mobile shell lane (P-1507 review fixes,
// branch p-1507-mobile-shell). Three findings, committed here as static
// source assertions (the shared esbuild runner has no DOM):
//
// 1. Map 0px collapse and touch scroll-trap: the Map screen's flex body had
//    min-height: 0, so when the measured-height sticky-bar logic left the
//    wrapped shell bars in flow (200% text on 320–393px-wide, ~350px-tall
//    viewports), the map body flexed away entirely. A rem-based floor keeps
//    it renderable; the dvh half-cap keeps non-map page area around it so a
//    touch pan on the map can never strand the page scroll or the bars.
// 2. Landmark hierarchy: the shell renders one <main> per view at the shell
//    level (the .screen-body wrappers); screens render no <main> of their
//    own, so no main is nested inside sectioning/landmark content. The
//    app bar and the standalone Host Setup header are separate banners
//    on mutually exclusive views. Screen-local headers inside main are
//    non-banner. Heading semantics (h1) are untouched.
//    The concrete role a browser assigns a non-banner header is
//    engine-dependent (newer Chromium AX drafts report `sectionheader`) and
//    is not asserted here.
// 3. Shell clearance variables --top-bar-height / --bottom-nav-height must
//    stay set (bind:offsetHeight scheme) and consumed (html scroll-padding).
//
// Browser-geometry checks — 320/360/393px × default/200% text × light/dark,
// chromium + firefox, including touch panning on the Map screen — are NOT
// reproducible here; tests/browser/ holds the Playwright touch harness.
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
const map = await readFile(resolve(repoRoot, 'src/screens/Map.svelte'), 'utf8')

test('map surface has a dvh-capped rem floor and the empty state is outside it', () => {
  const mapRules = [...map.matchAll(/(^|\n)\s*\.map-wrap \{([^}]*)\}/g)]
  assert.equal(mapRules.length, 1)
  assert.match(mapRules[0][2], /min-height: min\(12rem, 50dvh\);/)
  assert.match(map, /<div class="map-wrap">\s*<div class="map-canvas" [^>]*><\/div>\s*<\/div>/)
  assert.match(map, /<p class="map-note muted" role="status">No check-ins yet/)
})

test('shell clearance variables are set and consumed for scroll padding', () => {
  for (const name of ['--top-bar-height', '--bottom-nav-height']) {
    assert.match(app, new RegExp(`setProperty\\('${name}'`))
  }
  assert.match(appCss, /scroll-padding-top: calc\(var\(--top-bar-height, 0px\)/)
  assert.match(appCss, /scroll-padding-bottom: calc\(var\(--bottom-nav-height, 0px\)/)
})

test('shell views and standalone host setup have one main and one banner', async () => {
  assert.equal([...app.matchAll(/<header\b/g)].length, 2)
  assert.match(app, /<header class="top-bar"/)
  assert.match(
    app,
    /\{#if hostSetup\}\s*<header>[\s\S]*?<\/header>\s*<main class="screen-body">\s*<Scoreboard [^>]* setup \/>\s*<\/main>\s*\{:else\}/,
  )
  const wrappers = [...app.matchAll(/<(section|main|div)\s+class="screen-body/g)]
  assert.equal(wrappers.length, 5)
  assert.ok(wrappers.every(([, el]) => el === 'main'), 'every screen body must be the shell <main>')
  assert.equal([...app.matchAll(/<section\s+class="screen-body/g)].length, 0)
  // The shell main hosts the screens' own content shells, which are <div>s
  // (never a second <main>), and keep their h1 headings.
  for (const screen of ['TaskList', 'Feed', 'Scoreboard']) {
    const src = await readFile(resolve(repoRoot, `src/screens/${screen}.svelte`), 'utf8')
    assert.equal([...src.matchAll(/<main\b/g)].length, 0, `${screen} must not render <main>`)
    assert.match(src, /<header class="header">/)
    assert.match(src, /<h1>/)
  }
  // Standalone screens render the view's single main themselves (top-level
  // branches outside any .screen-body wrapper, never inside a section).
  for (const screen of ['Join', 'TaskDetail']) {
    const src = await readFile(resolve(repoRoot, `src/screens/${screen}.svelte`), 'utf8')
    assert.equal([...src.matchAll(/<main\b/g)].length, 1)
  }
})
