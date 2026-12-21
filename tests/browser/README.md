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

# Check-in map pills (P-1512) and the check-ins sheet (P-1583)

`map-pills.browser.mjs` covers the Map screen's pills and details bubble on
the same fixture build: 44px native-button targets across 320/360/393 at 32px
text in light and dark, tap and Enter/Space open one bubble, Escape and the
close control return focus to the pill, the list selects coincident pins,
the bubble never covers the selected pill, realtime changes to submissions,
teams and tasks reconcile pills by id (a removed selected check-in closes the
bubble and moves focus to the check-ins toggle button `#check-ins-heading`),
and the tile-failure fallback stays usable.

P-1583 makes the check-ins list an overlay bottom sheet inside `.map-wrap`:
a collapsed peek (handle + `Check-ins (N)`) that expands to at most 70dvh
with an internal scrolling list; the collapsed list is `hidden` and `inert`.
The toggle is the native button `#check-ins-heading` with
`aria-expanded`/`aria-controls="map-check-in-list"`, and it toggles on click,
Enter, Space, ArrowUp (open) and ArrowDown (close). A primary-pointer drag
with 6px slop snaps the sheet open/closed and a sub-slop drag is a single
toggle; `pointercancel` restores the pre-drag state. Leaflet's zoom control
and attribution moved to a top control row above the sheet (the sheet lane
paints above the map panes, the bubble above the sheet, the countdown pill
above both — asserted relationally, see below) and stay reachable in both
states, while a drag above the peek still pans the map without scrolling the
page.

The suite covers all of that, plus: the peek count following the live list;
Escape order (an open bubble closes first, then the sheet collapses, focus
ending on the toggle); a list selection collapsing the sheet, focusing the
bubble and centering the selected pill in the visible band between the
control row/bubble and the sheet; focus restoration from a list-opened
bubble (toggle), a pill-opened bubble (pill) and a removed last check-in (the
map canvas); sheet-vs-pill hit tests (the sheet paints over any pill it
covers); internal list scroll (wheel, and CDP touch on Chromium) moving the
list and not the page at 320 × 350 at 32px text; and mouse drag up/down,
tap-vs-drag, and CDP touch drag + `touchCancel` on Chromium.

## Countdown-pill clearance (P-1583 band fix)

The peek's lane reserves the band
`pill height + 20px - (viewport bottom gap above the nav)`, so in a normal
pinned layout the collapsed peek must sit above the floating countdown pill,
which the band used to miss entirely (`band=0` put the peek at 571–631 over
the pill's 587–619). `runBandClearance` checks that at 393 × 700 at 16px and
360 × 700 at 32px by **rect comparison**, never hit testing — the pill is
`pointer-events: none`, so `elementFromPoint` can never see it:

- `collapsed peek clears the countdown pill` — `peek.bottom <= pill.top + 1`
- `collapsed peek clears the nav` — `peek.bottom <= nav.top`
- `countdown pill stacks above the sheet` — relational: the pill's computed
  `z-index` is greater than the sheet's effective layer (the sheet itself is
  `z-index: auto`, so it resolves to its lane's layer). No layer constant is
  asserted anywhere in the suite.
- `countdown pill sits above the nav`, and the expanded sheet keeps the same
  clearance

The same file checks the other two layers relationally: the sheet paints above
Leaflet's marker pane, and an open bubble paints above the sheet (`bubble >
sheet`) — plus the pill/bubble rectangles all live in the map band between the
control row, the bubble and the sheet. Exact z values (sheet lane, bubble,
pill, nav) are implementation details and are never pinned by an assertion.

The 393 × 700 tile-failure run also asserts every pill box stays inside the
usable map band (below the control row, above the sheet, inside the viewport)
once the fallback has re-fitted; Leaflet animates that re-fit, so the check
first waits for the pill boxes to stop moving.

Short-viewport behavior at 200% text:

- At 320 × 350 the pill overlaps the peek's lower padding (the toggle's own
  hit target and the label still resolve to the toggle), so the matrix
  asserts nav clearance, the toggle/label hit, and no horizontal overflow
  rather than full pill clearance.
- At 393 × 350 with a pinned nav (200% text) the controls reserve and pill band
  would leave the sheet lane at zero height. The map switches the sheet to a
  tight layout: the peek drops its handle and padding, the bottom band clears
  only the nav, and the expanded sheet uses the full lane (list ≈63px). The
  `map-pills` suite asserts the collapsed peek clears the controls and nav
  (zoom and attribution are reachable), the expanded list has real height, and
  its first row is pointer-clickable and opens the bubble.

`restyle.browser.mjs` also rides the Map screen: its fixture now gives the
approved/flagged submissions coordinates (a null `lat`/`lng` dropped every
check-in, which made the older list assertions vacuous), and its map block
measures the collapsed peek against the countdown pill, then expands the sheet
(tapping `#check-ins-heading`, since a collapsed list is `display:none` and
reports zero rects) and checks that scrolling the list to the end keeps the
last check-in above the pill.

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
is removed). It also covers vote and sweep configuration in the host panel,
including category refresh and a stale-selection rejection. 320/393 px at
32px text, light and dark. The full `mise run verify` suite has 20 lanes,
including `browser-host-code`; `verify:fast` skips browser lanes.

```sh
node tests/browser/host-code.browser.mjs
node tests/browser/host-code.browser.mjs --browser chromium
```

# Flagged queue fullscreen viewer (P-1615)

`flagged-viewer.browser.mjs` covers the host's Flagged queue at 390 × 844 on a
10-row fixture (photos plus one video): a flagged photo is a 44px button that
opens the same native modal `<dialog>` viewer the feed uses, the media covers
the whole viewport with `object-fit: contain` so the evidence is legible
instead of a 72px thumb, and the caption names team, task and author. A flagged
video keeps its inline controls (`m5`) and gets its own labelled fullscreen
button; the fullscreen video has controls and a tap on it does not dismiss.
Dismissal by ✕, Escape, or a tap on a photo returns to the queue at the offset
the viewer took over at, with the row count intact and focus back on the
thumbnail that opened it; Tab wraps inside the dialog instead of handing a stop
to `<body>`; and approve/reject still work afterwards (host-op receives
`approved`/`rejected` and the row leaves the queue). Also asserts no horizontal
overflow. Runs in the verify suite as `browser-flagged-viewer`.

```sh
node tests/browser/flagged-viewer.browser.mjs
node tests/browser/flagged-viewer.browser.mjs --browser chromium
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

# Notification opt-in prompt (P-1613)

`push-prompt.browser.mjs` drives the post-join prompt at 390px with mocked
push APIs (a fake `serviceWorker` registration, `PushManager`, and
`Notification`, so no real push service is involved). It proves: the prompt
appears after joining (not on first paint), at a 44px touch size and clear of
the bottom nav; **Enable alerts** requests permission from the click,
subscribes, saves the subscription with the level, and the Notifications panel
shows the subscription afterwards; **Not now** is remembered across a reload
while the panel stays usable; a build without `VITE_VAPID_PUBLIC_KEY` renders
no prompt, registers no worker, and explains the build in the panel; and with
permission blocked the prompt explains it instead of offering a dead button
while in-app toasts and unread dots keep working. The suite builds its own
push-configured fixture; `QUEST_TEST_DIST` (when set) is used as the
key-less build, so point it at a build made without `VITE_VAPID_PUBLIC_KEY`.

```sh
node tests/browser/push-prompt.browser.mjs
node tests/browser/push-prompt.browser.mjs --browser chromium
```

## Requirements

- The fixture build and a Playwright module resolvable by the harness.
  For a global install (`pnpm add -g playwright`), set
  `export PLAYWRIGHT_PATH="$(pnpm root -g)/playwright/index.mjs"`.
  The harness does not search global package installs automatically.
- Chromium: Playwright's bundled build (`pnpm exec playwright install chromium`).
  Both suites launch it by default; set `CHROME_BIN` to use a system binary
  instead.
- Firefox: Playwright's bundled browser (`pnpm dlx playwright install firefox`).
- Supabase JS client and Leaflet are repo dependencies (already installed).

## Run

```sh
# 1. Fixture build — the harness intercepts this URL (and mocks the REST
#    tables, realtime websocket, and OSM tiles). QUEST_DEPLOY=0 keeps the
#    default absolute base so the harness can serve the built assets:
QUEST_DEPLOY=0 \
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
