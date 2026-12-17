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
const feed = await readFile(resolve(repoRoot, 'src/screens/Feed.svelte'), 'utf8')
const scoreboard = await readFile(resolve(repoRoot, 'src/screens/Scoreboard.svelte'), 'utf8')

test('map surface has a dvh-capped rem floor and the empty state is outside it', () => {
  const mapRules = [...map.matchAll(/(^|\n)\s*\.map-wrap \{([^}]*)\}/g)]
  assert.equal(mapRules.length, 1)
  assert.match(mapRules[0][2], /min-height: min\(12rem, 50dvh\);/)
  // P-1583: the wrap publishes the measured control-row height the check-ins
  // sheet lane insets itself from (bind:this sits between the class and the
  // style directive), and the map canvas is its FIRST child — the bubble and
  // the sheet lane follow it inside the wrap.
  assert.match(
    map,
    /<div\s+class="map-wrap"[^>]*style:--map-controls-height="\{controlsHeight\}px"[^>]*>\s*<div class="map-canvas" [^>]*><\/div>/
  )
  assert.match(map, /<p class="map-note muted" role="status">No check-ins yet/)
})

test('shell clearance variables are set and consumed for scroll padding', () => {
  for (const name of ['--top-bar-height', '--bottom-nav-height', '--setup-bar-height']) {
    assert.match(app, new RegExp(`setProperty\\('${name}'`))
  }
  // The setup bar sits above the page header, so focus scrolling clears it too.
  assert.match(
    appCss,
    /scroll-padding-top: calc\(\s*var\(--top-bar-height, 0px\) \+ var\(--setup-bar-height, 0px\) \+ var\(--screen-header-height, 0px\) \+\s*5px\s*\)/
  )
  assert.match(appCss, /scroll-padding-bottom: calc\(var\(--bottom-nav-height, 0px\)/)
})

test('shell views and standalone host setup have one main and one banner', async () => {
  assert.equal([...app.matchAll(/<header\b/g)].length, 2)
  assert.match(app, /<header class="top-bar"/)
  assert.match(
    app,
    // P-1511: the setup view's Scoreboard is a deferred chunk, so the branch
    // renders it through the lazy wrapper — still one banner, one main, and
    // the same setup-mode Scoreboard.
    /\{:else if hostSetup\}\s*<header class="setup-bar" bind:offsetHeight=\{setupBarHeight\}>\s*<button\s+class="btn btn-secondary"[\s\S]*?<\/header>\s*<main class="screen-body">\s*\{#await import\('\.\/screens\/Scoreboard\.svelte'\)\}[\s\S]*?<ScoreboardScreen supabase=\{supabase!\} setup onreset=\{handleGameReset\} \/>[\s\S]*?\{@render screenLoadFailed\('host setup'\)\}\s*\{\/await\}\s*<\/main>\s*<div class="footer-links report-footer">\{@render reportButton\('scoreboard'\)}<\/div>\s*\{:else if !joined\}/
  )
  const wrappers = [...app.matchAll(/<(section|main|div)\s+class="screen-body/g)]
  assert.equal(wrappers.length, 6)
  assert.ok(
    wrappers.every(([, el]) => el === 'main'),
    'every screen body must be the shell <main>'
  )
  assert.equal([...app.matchAll(/<section\s+class="screen-body/g)].length, 0)
  // The shell main hosts the screens' own content shells, which are <div>s
  // (never a second <main>), and keep their h1 headings.
  for (const screen of ['TaskList', 'Feed', 'Scoreboard']) {
    const src = await readFile(resolve(repoRoot, `src/screens/${screen}.svelte`), 'utf8')
    assert.equal([...src.matchAll(/<main\b/g)].length, 0, `${screen} must not render <main>`)
    assert.match(src, /<header class="header"[\s>]/)
    // P-1509: the h1 carries tabindex="-1" so navigation can focus it.
    assert.match(src, /<h1(\s|>)/)
  }
  // Standalone screens render the view's single main themselves (top-level
  // branches outside any .screen-body wrapper, never inside a section).
  for (const screen of ['Join', 'TaskDetail']) {
    const src = await readFile(resolve(repoRoot, `src/screens/${screen}.svelte`), 'utf8')
    assert.equal([...src.matchAll(/<main\b/g)].length, 1)
  }
})

test('page headers scroll away while the info pills pin under the shell bars', async () => {
  const taskList = await readFile(resolve(repoRoot, 'src/screens/TaskList.svelte'), 'utf8')
  const sources = { TaskList: taskList, Feed: feed, Scoreboard: scoreboard }
  // The shell bar already spent the notch inset: subtract its height, floor
  // 12px. The inset flows through the --inset-top token seam (app.css) so the
  // browser suites can fake a notch on both engines.
  const notch =
    /padding-block-start: max\(\s*12px,\s*var\(--inset-top, env\(safe-area-inset-top, 0px\)\) - var\(--top-bar-height, 0px\)\s*\);/
  const sticky = [/position: sticky;/, /z-index: 5;/]
  // P-1557 / P-1562: stuck, both pills float a gap under the bars so neither
  // sits attached to the app header.
  const pinned = {
    TaskList: {
      top: /top: calc\(var\(--top-bar-height, 0px\) \+ var\(--setup-bar-height, 0px\) \+ 10px\);/,
      cap: /max-block-size: calc\(\s*100dvh - var\(--top-bar-height, 0px\) - var\(--setup-bar-height, 0px\) - 10px\s*\);/,
    },
    Feed: {
      top: /top: calc\(var\(--top-bar-height, 0px\) \+ var\(--setup-bar-height, 0px\) \+ 10px\);/,
      cap: /max-block-size: calc\(\s*100dvh - var\(--top-bar-height, 0px\) - var\(--setup-bar-height, 0px\) - 10px\s*\);/,
    },
  }
  const blockOf = (src: string, selector: string): string => {
    const m = src.match(new RegExp(`${selector.replace(/\./g, '\\.')} \\{([^}]*)\\}`))
    assert.ok(m, `${selector} block`)
    return m[1]
  }
  for (const [name, src] of Object.entries(sources)) {
    assert.equal(
      [...src.matchAll(new RegExp(notch.source, 'g'))].length,
      1,
      `${name} header subtracts the shell bar from the notch inset`
    )
    // A raw env() inside a header rule would bypass the token seam the notch
    // fixtures override on both engines.
    const headerRules = src.match(/\.header(?:\.[a-z]+)? \{[^}]*\}/g) ?? []
    assert.ok(headerRules.length >= 1, `${name} has a header rule`)
    for (const rule of headerRules) {
      for (const line of rule.split('\n').filter((l) => l.includes('env(safe-area-inset-top'))) {
        assert.match(
          line,
          /var\(--inset-top/,
          `${name} header reads the notch through --inset-top (${line.trim()})`
        )
      }
    }
    // The header spans the full shell width like the app header chrome
    // (edge-to-edge, no side margins) and stays opaque over the content
    // scrolling beneath it.
    const headerBlock = blockOf(src, '.header')
    assert.doesNotMatch(
      headerBlock,
      /margin-inline:/,
      `${name} header is full width (no side margins)`
    )
    assert.match(headerBlock, /background: var\(--bar-bg\);/, `${name} header matches the app bar`)
    assert.match(
      headerBlock,
      /border-bottom: 1px solid var\(--border\);/,
      `${name} header carries the app bar border`
    )
    assert.doesNotMatch(headerBlock, /border-radius:/, `${name} header is a flat edge-to-edge bar`)
  }
  // TaskList and Feed headers are plain flow: the title scrolls away, and the
  // screen's info module rides a floating pill that pins under BOTH shell
  // bars (the setup bar sits above the page when host setup is open, where
  // these screens never show).
  for (const name of ['TaskList', 'Feed'] as const) {
    const src = sources[name]
    const pillClass = name === 'Feed' ? 'standings-pill' : 'tasks-pill'
    assert.doesNotMatch(
      blockOf(src, '.header'),
      /position: sticky;/,
      `${name} title header scrolls away with the page`
    )
    assert.doesNotMatch(
      src,
      /<header class="header" bind:offsetHeight/,
      `${name} measures the pill, not the scrolling title header`
    )
    const pill = blockOf(src, `.${pillClass}`)
    for (const rule of sticky) {
      assert.match(pill, rule, `${name} ${pillClass} pins under the shell bars`)
    }
    assert.match(pill, pinned[name].top, `${name} ${pillClass} pins under the shell bars`)
    // Floating wide pill: capsule shape, opaque card surface, border and
    // shadow above the content, inset by the body gutter.
    assert.match(pill, /border-radius: 999px;/, `${name} ${pillClass} is a capsule`)
    assert.match(pill, /background: var\(--card\);/, `${name} ${pillClass} stays opaque`)
    assert.match(pill, /border: 1px solid var\(--border\);/, `${name} ${pillClass} has an edge`)
    assert.match(pill, /box-shadow: var\(--shadow-md\);/, `${name} ${pillClass} floats`)
    assert.match(pill, /margin-inline: 16px;/, `${name} ${pillClass} is inset by the gutter`)
    // The pill hosts an expanding accordion and is the only element that can
    // outgrow a short phone at 200% text: a sticky box taller than the
    // viewport pins its own top and clips the rest unreachably, so it never
    // takes more than the space under the bars and scrolls inside itself.
    assert.match(pill, pinned[name].cap, `${name} ${pillClass} caps at the space under the bars`)
    assert.match(pill, /overflow-y: auto;/, `${name} ${pillClass} scrolls internally past the cap`)
  }
  // The pill carries the pinned-height measurement the header used to.
  assert.match(
    feed,
    /<div class="standings-pill" bind:offsetHeight=\{headerHeight\}>/,
    'feed measures the standings pill'
  )
  assert.match(
    taskList,
    /<div class="tasks-pill" bind:offsetHeight=\{headerHeight\}>/,
    'task list measures the tasks pill'
  )
  // Scoreboard has no info pill: its header scrolls away like the others and
  // nothing pinned remains to publish for scroll-padding-top.
  const scoreHeader = blockOf(scoreboard, '.header')
  assert.doesNotMatch(scoreHeader, /position: sticky;/, 'scoreboard header scrolls away')
  assert.doesNotMatch(scoreHeader, /z-index:/, 'scoreboard header paints no overlay')
  assert.doesNotMatch(scoreHeader, /top:/, 'scoreboard header has no pin offset')
  assert.doesNotMatch(scoreboard, /class:pinned=\{!setup\}/, 'no setup-only pin switch')
  assert.doesNotMatch(
    scoreboard,
    /--screen-header-height/,
    'scoreboard publishes no header height (nothing pinned)'
  )
  assert.doesNotMatch(scoreboard, /bind:offsetHeight/, 'scoreboard measures no pinned element')
  // Map and Trivia have no page header (the map canvas and the quiz card are
  // the whole view), so there is nothing to convert there. TaskDetail carries
  // the same full-width app-bar chrome and scrolls away (nothing pinned).
  const taskDetail = await readFile(resolve(repoRoot, 'src/screens/TaskDetail.svelte'), 'utf8')
  const detailHeader = blockOf(taskDetail, '.header')
  assert.match(
    detailHeader,
    /background: var\(--bar-bg\);/,
    'task detail header matches the app bar'
  )
  assert.match(
    detailHeader,
    /border-bottom: 1px solid var\(--border\);/,
    'task detail header carries the app bar border'
  )
  assert.doesNotMatch(detailHeader, /margin-inline:/, 'task detail header is full width')
  assert.doesNotMatch(detailHeader, /border-radius:/, 'task detail header is a flat bar')
  assert.doesNotMatch(detailHeader, /position: sticky;/, 'task detail header scrolls away')
})

// The task list pill reads the same data the list renders (no new fetches):
// collapsed it counts the team's completed tasks, expanded it breaks the
// count down per category with the list's own category labels.
test('task list pill summarizes progress from the loaded data', async () => {
  const taskList = await readFile(resolve(repoRoot, 'src/screens/TaskList.svelte'), 'utf8')
  // Accordion: a toggle button with aria wiring, expanding in place.
  assert.match(taskList, /aria-expanded=\{pillOpen\}/)
  assert.match(taskList, /aria-controls="tasks-pill-body"/)
  assert.match(taskList, /id="tasks-pill-body" hidden=\{!pillOpen\}/)
  // Collapsed count is the team's done-of-total, named through teamDisplayName.
  assert.match(
    taskList,
    /\{teamDisplayName\(team\)\}: \{pillStats\.done\} of \{pillStats\.total\} tasks done/
  )
  // Expanded breakdown: the grouped categories with their labels and counts.
  assert.match(taskList, /\{part\.label\} \{part\.done\}\/\{part\.total\}/)
  // Counts derive from tasks + grouped through the same taskDone predicate
  // the list rows use — no hardcoded totals, no extra queries.
  assert.match(taskList, /done: tasks\.filter\(\(t\) => taskDone\(t\)\)\.length/)
  assert.match(taskList, /byCategory: grouped\.map/)
  // Loading and empty stay graceful (counts would read as "0 of 0").
  assert.match(taskList, /class="pill-line muted">Loading tasks…</)
  assert.match(taskList, /class="pill-line muted">No tasks yet\.</)
  // Scoring/decay logic is untouched by the header change.
  assert.match(taskList, /decayedPoints\(task\.points, minutes, limits\)/)
  assert.match(taskList, /inDecay/)
})

// P-1558: collapsed, the details must actually disappear. The breakdown sets
// display: flex, which outranks the UA [hidden] { display: none } rule, so
// the component needs an attribute-scoped override declared after the base
// rule; without it the collapsed pill keeps showing every category count.
test('task list pill breakdown hides when collapsed', async () => {
  const taskList = await readFile(resolve(repoRoot, 'src/screens/TaskList.svelte'), 'utf8')
  const base = taskList.match(/\.pill-breakdown\s*\{([^}]*)\}/)
  assert.ok(base, '.pill-breakdown rule')
  assert.match(base[1], /display:\s*flex;/)
  const override = taskList.match(/\.pill-breakdown\[hidden\]\s*\{([^}]*)\}/)
  assert.ok(override, '.pill-breakdown[hidden] rule')
  assert.match(override[1], /display:\s*none;/)
  assert.ok(
    taskList.indexOf('.pill-breakdown[hidden]') > taskList.indexOf('.pill-breakdown {'),
    '.pill-breakdown[hidden] follows the base rule'
  )
})

// Host setup replaces the shell bars, but the page still scrolls: the setup
// bar pins to the viewport top so "Back to game" is always reachable.
test('host setup bar pins to the viewport top', async () => {
  const setupBar = app.match(/(^|\n)\s*header\.setup-bar \{([^}]*)\}/)
  assert.ok(setupBar, 'header.setup-bar rule')
  assert.match(setupBar[2], /position: sticky;/)
  assert.match(setupBar[2], /top: 0;/)
  assert.match(setupBar[2], /z-index: 45;/)
  assert.match(setupBar[2], /background: var\(--bg\);/)
  assert.match(setupBar[2], /border-bottom: 1px solid var\(--border\);/)
  // The onboarding actions reuse the plain .setup-bar class and must stay in
  // flow (never pinned in the welcome flow).
  assert.doesNotMatch(app, /(^|\n)\s*\.setup-bar \{[^}]*position: sticky/)
  assert.match(app, /<header class="setup-bar" bind:offsetHeight=\{setupBarHeight\}>/)
  assert.match(
    app,
    /if \(!hostSetup\) return\s*const root = document\.documentElement\.style\s*root\.setProperty\('--setup-bar-height', `\$\{setupBarHeight\}px`\)/,
    'setup bar publishes its measured height while host setup is open'
  )
  assert.match(app, /removeProperty\('--setup-bar-height'\)/, 'setup bar height is cleared on exit')
})

// The header clocks are replaced by the shell's floating countdown pill: no
// screen title area carries a clock or status line any more.
test('page headers carry no clock or status line', async () => {
  const taskList = await readFile(resolve(repoRoot, 'src/screens/TaskList.svelte'), 'utf8')
  for (const src of [taskList, scoreboard]) {
    for (const icon of [
      'ClockDarkIcon',
      'ClockLightIcon',
      'FinishFlagDarkIcon',
      'FinishFlagLightIcon',
      'WarningDarkIcon',
      'WarningLightIcon',
    ]) {
      assert.doesNotMatch(src, new RegExp(`import ${icon} from`))
    }
    assert.doesNotMatch(src, /fmtCountdown/)
  }
  assert.doesNotMatch(taskList, /class="clock"/)
  assert.doesNotMatch(scoreboard, /class="status/)
  // Titles and the task list's team line stay.
  assert.match(taskList, /<h1 tabindex="-1">Tasks<\/h1>/)
  assert.match(
    scoreboard,
    /<h1 tabindex="-1">\s*\{#if setup\}\s*<GearIcon \/> Admin panel\s*\{:else\}\s*<TrophyIcon \/> Scoreboard\s*\{\/if\}\s*<\/h1>/
  )
  // Scoring/decay logic is untouched by the header change.
  assert.match(taskList, /decayedPoints\(task\.points, minutes, limits\)/)
  assert.match(taskList, /inDecay/)
})

// The floating pill must never flash a placeholder: it renders nothing until
// a clock read resolves, and it remembers the last good read across the shell
// unmount a task detail causes. Its label is the pure, unit-tested state
// machine in src/lib/countdown.ts (tests/countdown.test.ts).
test('floating countdown pill waits for its first clock read', async () => {
  const pill = await readFile(resolve(repoRoot, 'src/lib/CountdownPill.svelte'), 'utf8')
  assert.match(pill, /<script module lang="ts">/)
  assert.match(pill, /let lastGood: GameClockSnapshot \| null = null/)
  assert.match(pill, /let ready = \$state\(lastGood !== null\)/)
  // No error label before an actual failed read.
  assert.match(pill, /let clockError = \$state\(false\)/)
  assert.match(pill, /\{#if ready\}[\s\S]*?role="timer"[\s\S]*?\{\/if\}/)
  // The realtime channel keeps running while nothing renders.
  assert.match(pill, /subscribeGameState\(supabase, \(\) => void apply\(\)\)/)
  // Seeds from the snapshot and only publishes the last good read.
  assert.match(
    pill,
    /lastGood = \{ gameStart: gs\.gameStart, endedAt: gs\.endedAt, limits: gs\.limits \}/
  )
  assert.match(pill, /countdownLabel\(\{/)
  assert.ok(
    existsSync(resolve(repoRoot, 'tests/countdown.test.ts')),
    'label state machine has a unit test'
  )
  // Mounted with the nav on every joined shell view, never inside <main>.
  assert.match(
    app,
    /\{#if showShell && !hostSetup\}[\s\S]{0,300}?<CountdownPill supabase=\{supabase!\} \/>[\s\S]{0,200}?<footer class="bottom-nav"/
  )
  assert.equal([...app.matchAll(/<CountdownPill/g)].length, 1)
})

// The feed's standings live in the sticky pill below the title header, not
// above the cards and not in the scrolling title header.
test('feed standings live in the sticky pill outside the header', async () => {
  const standingsSrc = await readFile(resolve(repoRoot, 'src/lib/StandingsMini.svelte'), 'utf8')
  // The accordion lives in a sticky pill: an uncapped expansion would pin
  // the pill's own top and hide the rows below the viewport fold.
  const flat = standingsSrc.match(/\.accordion\.flat \.accordion-preview \{([^}]*)\}/)
  assert.ok(flat, '.accordion.flat .accordion-preview block')
  assert.match(flat[1], /max-block-size: min\(40dvh, 18rem\);/)
  assert.match(flat[1], /overflow-y: auto;/)
  assert.match(flat[1], /overscroll-behavior: contain;/)
  // The 44px leader target is never capped by the preview rule.
  assert.doesNotMatch(standingsSrc.match(/\.leader \{([^}]*)\}/)?.[1] ?? '', /max-block-size/)
  const start = feed.indexOf('<header class="header"')
  const headerEnd = feed.indexOf('</header>', start)
  const pillStart = feed.indexOf('<div class="standings-pill"')
  const standings = feed.indexOf('<StandingsMini')
  const pillEnd = feed.indexOf('</div>', standings)
  assert.ok(
    start !== -1 && headerEnd !== -1 && pillStart !== -1 && standings !== -1 && pillEnd !== -1,
    'header + standings pill present'
  )
  // The title header holds no standings: they render inside the pill.
  assert.ok(headerEnd < pillStart, 'standings render outside <header>')
  assert.ok(pillStart < standings && standings < pillEnd, 'standings render inside the pill')
  // And nowhere else (the .feed body no longer opens with them).
  assert.equal([...feed.matchAll(/<StandingsMini/g)].length, 1)
  assert.match(feed, /<StandingsMini [^>]* collapsible flat \/>/)
  // The open accordion lists the places behind the leader — 1st lives only
  // in the trigger row (#37).
  assert.match(standingsSrc, /\{@render preview\(true\)\}/)
})

// P-1513: the 72rem desktop tier is replaced by a hard 36rem shell cap.
test('shell caps at 36rem with no wide desktop tier', () => {
  const appBlock = appCss.match(/#app \{[^}]*\}/)
  assert.ok(appBlock, 'single #app block')
  assert.match(appBlock[0], /max-width: 36rem;/)
  // rem-based, so the cap tracks 200% text instead of pixel-locking.
  assert.doesNotMatch(appBlock[0], /max-width: [^;]*px/)
  // The obsolete tier is the 72rem re-widen inside a 960px media query — only
  // that is dead: an unrelated 960px rule with a small max-width is fine.
  assert.doesNotMatch(appCss, /max-width:\s*72rem/)
  const tier960 = appCss.match(/@media \(min-width: 960px\) \{([\s\S]*?)\n\}/)
  const rewidens = (tier960?.[1]?.match(/max-width:\s*[\d.]+(rem|px)/g) ?? []).filter((m) => {
    const [value, unit] = m.replace(/^max-width:\s*/, '').split(/(?=rem|px)/)
    return unit === 'rem' ? parseFloat(value) >= 36 : parseFloat(value) >= 576
  })
  assert.equal(rewidens.length, 0, 'a 960px tier must not re-widen the shell cap (36rem)')
})

// P-1513: proof media runs edge-to-edge inside the post card; the head and
// action rows inset themselves instead.
test('feed posts are Instagram-style with edge-to-edge media', () => {
  const thread = feed.match(/\.thread \{([^}]*)\}/)
  assert.ok(thread, '.thread block')
  assert.match(thread[1], /padding: 0;/)
  const strip = feed.match(/\.proof-carousel \{([^}]*)\}/)
  assert.ok(strip, '.proof-carousel block')
  assert.doesNotMatch(strip[1], /padding/)
  const track = feed.match(/\.carousel-track \{([^}]*)\}/)
  assert.ok(track, '.carousel-track block')
  assert.match(track[1], /overflow-x: auto/)
  assert.match(track[1], /scroll-snap-type: x mandatory/)
  assert.doesNotMatch(track[1], /padding/)
  const photo = feed.match(/\.photo \{([^}]*)\}/)
  assert.ok(photo, '.photo block')
  assert.match(photo[1], /width: 100%;/)
  assert.doesNotMatch(photo[1], /border-radius/)
  // Header carries the relative activity time; the action rows sit below the
  // media with their own horizontal inset.
  assert.match(feed, /class="thread-time"/)
  assert.match(feed, /\.rows \{[^}]*padding: 0 14px 6px;/)
  // The two-column feed branch died with the 72rem tier — only that obsolete
  // breakpoint is forbidden; future narrow-layout container queries are fine.
  assert.doesNotMatch(feed, /min-width:\s*44rem/)
})

// P-1544: the ranked list starts at 2nd place — the champion profile is
// itself the expandable first-place card, so the leader never appears twice.
// P-1513: first place is a profile header — mascot avatar (from the existing
// icon set), team color, score, members — visible without expanding, with the
// metadata reflowing under the avatar so a wide score can't squeeze it.
test('scoreboard shows the champion profile without expansion', () => {
  assert.match(scoreboard, /class="card champ-profile" aria-label="First place"/)
  const profile = scoreboard.indexOf('champ-profile')
  const list = scoreboard.indexOf('{#each ranked')
  assert.ok(
    profile !== -1 && list !== -1 && profile < list,
    'profile renders before the ranked list, outside expansion'
  )
  // Mascot icons are lazy-loaded per champion (one webp-backed icon), never
  // imported eagerly — 16 icons in the entry bundle cost ~234 kB gzip. A
  // failed import is caught: the stale icon is dropped, then retried on a
  // bounded timer and on connectivity recovery; a theme change re-imports
  // the other pair's key instead of keeping a stale icon.
  assert.match(scoreboard, /import \{ mascotLoader \} from '\.\.\/lib\/mascots'/)
  assert.doesNotMatch(scoreboard, /import\.meta\.glob/)
  assert.match(scoreboard, /mascotKey\(teamId\)/)
  for (const mascot of [
    'Santa',
    'Reindeer',
    'Snowman',
    'Elf',
    'Penguin',
    'PolarBear',
    'Gingerbread',
    'Nutcracker',
  ]) {
    assert.doesNotMatch(scoreboard, new RegExp(`import ${mascot}(Dark|Light)Icon`))
  }
  assert.match(scoreboard, /load\(\)\.then\(\s*\(m\) => \{[\s\S]*?\},\s*\(\) => \{/)
  // A key change (new leader, theme flip) drops the previous icon before the
  // replacement import resolves.
  assert.match(scoreboard, /if \(shownMascotKey !== name\) \{\s*MascotIcon = null/)
  // Totals beyond the realistic bound render capped, never reflowed away.
  assert.match(scoreboard, /const MAX_DISPLAYED_SCORE = 999_999/)
  assert.match(scoreboard, /champScoreLabel\(champ\.total\)/)
  assert.match(scoreboard, /\.champ-total \{[^}]*overflow-wrap: anywhere;/)
  assert.match(scoreboard, /MascotIcon = null/)
  assert.match(scoreboard, /mascotFailures\+\+/)
  assert.match(scoreboard, /setTimeout\(\(\) => mascotRetryToken\+\+/)
  assert.match(scoreboard, /addEventListener\('online', retry\)/)
  assert.match(scoreboard, /membersByTeam\.get\(champTeam\.id\)/)
  // Reflow: a wrapping flex row — avatar and score share the first line when
  // they fit (score pushed right), the metadata takes the full card width on
  // its own line when there is no room for a 12rem column, and an extreme
  // score wraps onto its own line instead of squeezing anything.
  const champBlock = scoreboard.match(/\.champ-profile \{([^}]*)\}/)
  assert.ok(champBlock, '.champ-profile block')
  assert.match(champBlock[1], /display: flex;/)
  assert.match(champBlock[1], /flex-wrap: wrap;/)
  const metaBlock = scoreboard.match(/\.champ-meta \{([^}]*)\}/)
  assert.ok(metaBlock, '.champ-meta block')
  assert.match(metaBlock[1], /flex: 1 1 12rem;/)
  const totalBlock = scoreboard.match(/\.champ-total \{([^}]*)\}/)
  assert.ok(totalBlock, '.champ-total block')
  assert.match(totalBlock[1], /font-size: clamp\(/)
  assert.match(totalBlock[1], /font-variant-numeric: tabular-nums;/)
  // A wide members line wraps instead of overflowing.
  assert.match(scoreboard, /\.champ-members \{[^}]*overflow-wrap: break-word;/)
  // Ranking + expandable breakdown kept for every team behind first place;
  // the champion profile is the first-place card itself (#36).
  assert.match(scoreboard, /expanded\.has\(score\.teamId\)/)
  assert.doesNotMatch(scoreboard, /min-width:\s*44rem/)
})

// P-1544: one first-place card (the champion profile carries the standard
// expandable breakdown) and a finished game gets a summary above the standings.
test('scoreboard dedupes first place and summarizes a finished game', () => {
  // The ranked list never repeats the leader: it starts at 2nd place.
  assert.match(scoreboard, /\{#each ranked\.slice\(1\) as score, i \(score\.teamId\)\}/)
  assert.match(scoreboard, /MedalIcon place=\{i \+ 2\}/)
  // The champion profile reuses the standard breakdown through one snippet.
  assert.match(scoreboard, /aria-expanded=\{expanded\.has\(champ\.teamId\)\}/)
  assert.match(scoreboard, /\{@render breakdown\(champ, champTeam\)\}/)
  assert.match(scoreboard, /\{@render breakdown\(score, team\)\}/)
  // After the host ends the game the summary renders above the standings.
  assert.match(scoreboard, /\{#if ended\}\s*\{@render gameSummary\(\)\}\s*\{\/if\}/)
  assert.match(scoreboard, /aria-label="Game summary"/)
  assert.match(scoreboard, /const finalStats/)
})

// P-1513: a joined user reaches host setup from the top bar — same setup
// view as the pre-join entry, no new auth path.
test('joined top bar reaches host setup', () => {
  assert.match(app, /\{#if showShell && !hostSetup\}/)
  assert.match(app, /aria-controls="game-menu"/)
  assert.match(app, /id="game-menu" hidden=\{menuScreen === null\}/)
  assert.match(app, /onclick=\{\(\) => runMenuAction\(openHostSetup\)\}>Host setup<\/button>/)
  assert.match(app, /bind:this=\{hostSetupButton\}\s*onclick=\{openHostSetup\}/)
  // #16: exiting the panel keeps the host code (1-hour sliding TTL), so a
  // back-navigation does not re-lock it; only the Lock button clears it.
  assert.doesNotMatch(app, /clearHostCode/)
  // The setup bar carries the same safe-area insets as the shell bars, via
  // overridable :root tokens (env() cannot be faked; tests override the
  // tokens to fake a notch).
  assert.match(app, /class="setup-bar"/)
  assert.match(app, /\.setup-bar \{[^}]*var\(--inset-top\)/)
  assert.match(appCss, /--inset-top: env\(safe-area-inset-top, 0px\)/)
  // Shell bars unmounting must not leave stale scroll-padding behind.
  assert.match(app, /if \(!showShell \|\| hostSetup\) return/)
})

// P-1568: Firefox Android reports 100dvh larger than the visible area while
// its chrome animates, so the quiz card can end up taller than the space the
// shell actually shows. The quiz stage must therefore scroll on its own and
// never center content out of reach: a centered flex item that overflows is
// clipped at BOTH edges (the top is unreachable), while auto margins center
// the card only while it fits and top-align it as soon as it does not.
test('trivia quiz stage scrolls instead of centering the card off screen', async () => {
  const trivia = await readFile(resolve(repoRoot, 'src/screens/Trivia.svelte'), 'utf8')
  const stage = trivia.match(/(^|\n)\s*\.stage \{([^}]*)\}/)
  assert.ok(stage, '.stage rule')
  assert.match(stage[2], /min-block-size: 0;/)
  assert.match(stage[2], /overflow-y: auto;/)
  assert.match(stage[2], /justify-content: flex-start;/)
  assert.doesNotMatch(stage[2], /justify-content: center;/)
  const card = trivia.match(/(^|\n)\s*\.card \{([^}]*)\}/)
  assert.ok(card, '.card rule')
  assert.match(card[2], /margin-block: auto;/)
  // The options keep a 44px target and wrap long answers instead of clipping.
  const option = trivia.match(/(^|\n)\s*\.option \{([^}]*)\}/)
  assert.ok(option, '.option rule')
  assert.match(option[2], /min-height: 56px;/)
  assert.match(option[2], /overflow-wrap: anywhere;/)
})

// P-1571: the review verdict is text, not color: every row carries a visible
// Correct/Wrong label next to its green/red surface, and a missed question
// adds the gold correct answer.
test('trivia review labels its verdicts and the correct answer', async () => {
  // P-1571: the review list and its fetch are lazy chunks (a player only
  // reaches them after a submission), loaded on demand by the panel that
  // Trivia.svelte imports only once the attempt is final.
  const review = await readFile(resolve(repoRoot, 'src/screens/TriviaReview.svelte'), 'utf8')
  const panel = await readFile(resolve(repoRoot, 'src/screens/TriviaReviewPanel.svelte'), 'utf8')
  const trivia = await readFile(resolve(repoRoot, 'src/screens/Trivia.svelte'), 'utf8')
  assert.match(trivia, /import\('\.\/TriviaReviewPanel\.svelte'\)/)
  assert.match(panel, /import\('\.\/TriviaReview\.svelte'\)/)
  assert.match(panel, /import\('\.\.\/lib\/triviaReview'\)/)
  assert.match(review, /No answer given/)
  assert.match(review, /Your answer: \$\{q\.picked\}/)
  assert.match(review, /<span aria-hidden="true">✓<\/span> Correct/)
  assert.match(review, /<span aria-hidden="true">✗<\/span> Wrong/)
  assert.match(review, /<span class="answer-correct">Answer: \{q\.correct\}<\/span>/)
  const row = review.match(/(^|\n)\s*\.answer-row \{([^}]*)\}/)
  assert.ok(row, '.answer-row rule')
  assert.match(row[2], /border: 2px solid var\(--danger-text\);/)
  const correct = review.match(/(^|\n)\s*\.answer-row\.correct \{([^}]*)\}/)
  assert.ok(correct, '.answer-row.correct rule')
  assert.match(correct[2], /border-color: var\(--success-text\);/)
  const gold = [...review.matchAll(/\.answer-correct \{([^}]*)\}/g)].map((m) => m[1])
  assert.ok(
    gold.some((block) => /color: var\(--gold\);/.test(block)),
    '.answer-correct carries the gold color'
  )
})
