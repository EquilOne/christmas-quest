# Browser regression: shell touch reachability + landmark hierarchy (P-1507)

Reproducible browser-level regression for the re-review findings the static
suite (`tests/shellSizing.test.ts`) cannot cover: computed geometry at 200%
text on tiny viewports, real touch composition (Chromium), and landmark
structure on the rendered shell.

The default run uses 320/360/393 × 350px viewports with a 32px root font
(200% text). It checks that the `.map-wrap` floor computes to
`min(12rem, 50dvh)`, the canvas stays within 55% of the viewport, and the
entire empty-state message can be scrolled into view outside the map.
Tasks and Map must each have one top-level main. The default run checks a
banner and h1 on Tasks only.

Chromium uses CDP touch swipes to pan Leaflet without scrolling the page,
then swipes outside the map to reach the nav and return to the top bar.
Firefox verifies Leaflet pan with mouse drags and nav reachability with
programmatic scrolling, not TouchEvents.

`--landmarks` checks Tasks, Task Detail, Feed, Map, Scoreboard, Join and
standalone Host Setup across 10 viewport, font and theme combinations per
engine. Each view must have one top-level main, with an h1 except on Map and
a banner except on Join. Host Setup must have exactly one main and one banner.
Chromium also checks native AX counts for main and banner.

# Check-in map pills (P-1512)

`map-pills.browser.mjs` covers the Map screen's pills and details bubble on
the same fixture build: 44px native-button targets across 320/360/393 at 32px
text in light and dark, tap and Enter/Space open one bubble, Escape and the
close control return focus to the pill, the list selects coincident pins,
the bubble never covers the selected pill, realtime changes to submissions,
teams and tasks reconcile pills by id (a removed selected check-in closes the
bubble and moves focus to the list heading), and the tile-failure fallback
stays usable.

```sh
node tests/browser/map-pills.browser.mjs
node tests/browser/map-pills.browser.mjs --browser chromium
```

# Feed engagement (P-1515)

`feed-engagement.browser.mjs` covers the feed's per-submission Vote/Like row
and comment threads on the same fixture build: Vote only when the P-1529 vote
gate is open (open, non-judged vote bonus; every team entered on the task or the
game ended; two approved entries) and the submission is approved from a rival
team (own team, pending, judged, inactive, and no-bonus rows fall back to
Like); the gate itself — with one approved entry the card is an ordinary thread
(no gold, no ballot, nothing disabled or locked), approving a second entry opens
the stack live, closing the bonus hides it, and a team added or deleted without
an entry closes or reopens it, all without a reload; keyboard voting and focus
returning to Vote/Like after the busy state; optimistic like toggle with server
reconcile and a 429 revert that
keeps the retry hint; the bonus close (no winner) and reopen flipping
Vote↔Like live; comments loaded lazily into an inline thread (oldest first,
author + relative time, empty state, comment added while closed appears on
reopen, a comment arriving mid-refresh is not lost), the 1–500 code point
composer with a visible label and trimmed counter, author-only delete behind
a confirm, and a persistent aria-live region per thread plus one per row for
failures; like/comment/direct-delete realtime updates reach the open feed;
44px targets, `aria-expanded`/`aria-pressed`, accessible names that include
the visible Vote/Like label, focus moving into the thread and back, and
320/360 at 32px text in light and dark with no horizontal overflow. The IME
composition guard is static (unit-visible code only) — the suite does not
drive a real IME.

```sh
node tests/browser/feed-engagement.browser.mjs
node tests/browser/feed-engagement.browser.mjs --browser chromium
```

# Scoring mechanic (P-1527)

`scoring.browser.mjs` covers the scoring UI on the same fixture build:
first-mover and return-to-start badges, the live return penalty on the
scoreboard (row badge, champion note, breakdown), the return task's 150 m +
team-selfie instructions, and the host clock start with a mocked geolocation
failure (blocked, actionable message, no host-op call) and success (the
marker coordinates ride `scoring-start`), and the single reset control: the
ended state keeps only the wipe warning (no restart button, no next-game limit
fields), and the reset dialog offers Export results before any reset attempt
(with no wipe checkbox — a reset always rebuilds from the stored setup).
320/360 px at 32px text, light and dark; no horizontal overflow on any screen
it opens.

```sh
node tests/browser/scoring.browser.mjs
node tests/browser/scoring.browser.mjs --browser chromium
```

# Host code persistence (#16)

`host-code.browser.mjs` covers the host code's 1-hour sliding persistence:
unlocking stores `{ code, expiresAt }` with an expiry about an hour out, a
reload and a leave-and-return keep the panel unlocked, the explicit Lock
button re-gates it, and a seeded expired entry re-gates it on boot (while a
seeded live entry unlocks without typing; the run asserts the expired record
is removed). 320/393 px at 32px text, light and dark.

```sh
node tests/browser/host-code.browser.mjs
node tests/browser/host-code.browser.mjs --browser chromium
```

# Hidden scrollbars (#15)

`scrollbars.browser.mjs` proves scrolling still works with scrollbars hidden:
the document overflows and `window.scrollTo` moves it, `scrollbar-width`
computes to `none` on the document and on an inner `overflow: auto` scroller,
Chromium's loaded stylesheet carries `::-webkit-scrollbar { display: none }`,
and `html:has(dialog[open]) { overflow: hidden }` still locks the page with the
report dialog open. Scrollbar _width_ is only measurable where the engine uses
classic scrollbars (both engines here use overlay scrollbars, which report
none in every configuration); the script reports which engines that covered.

```sh
node tests/browser/scrollbars.browser.mjs
node tests/browser/scrollbars.browser.mjs --browser chromium
```

## Requirements

- The fixture build and a Playwright module resolvable by the harness.
  For a global install (`pnpm add -g playwright`), set
  `export PLAYWRIGHT_PATH="$(pnpm root -g)/playwright/index.mjs"`.
  The harness does not search global package installs automatically.
- Chromium: system binary at `/usr/bin/chromium` (or bundle via
  `pnpm dlx playwright install chromium` and drop the `executablePath`).
- Firefox: Playwright's bundled browser (`pnpm dlx playwright install firefox`).
- Supabase JS client and Leaflet are repo dependencies (already installed).

## Run

```sh
# 1. Fixture build — the harness intercepts this URL (and mocks the REST
#    tables, realtime websocket, and OSM tiles):
VITE_SUPABASE_URL=http://127.0.0.1:46150 \
VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
pnpm build

# 2. Run the checks (default: chromium, then firefox):
node tests/browser/shell-touch-regression.mjs
node tests/browser/shell-touch-regression.mjs --browser chromium
node tests/browser/shell-touch-regression.mjs --landmarks

# Inject a later equal-specificity `.map-wrap { min-height: 0 }`:
node tests/browser/shell-touch-regression.mjs --mutate --expect-fail

# Unrelated failure: no map and no CSS. This invocation must exit 1:
node tests/browser/shell-touch-regression.mjs --mutate --expect-fail --no-map-no-css
```

The mutation spot-check runs at 320 × 350px and exits 0 only if the injected
rule changes the computed map floor from the expected 175px to 0px on every
requested browser. Unrelated failures and browser launch failures exit
nonzero. These checks are manual and are not part of `pnpm test`.
