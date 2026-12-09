# Browser regression: shell touch reachability + landmark hierarchy (P-1507)

Reproducible browser-level regression for the re-review findings the static
suite (`tests/shellSizing.test.ts`) cannot cover: computed geometry at 200%
text on tiny viewports, real touch composition (Chromium), and landmark
structure on the rendered shell.

Covers, at 320/360/393 × 350px viewports with 32px root font (200% text):

- **Map floor applies and never fills the viewport** — `.screen-body-map`
  computes `min(12rem, 50dvh)`; the map canvas stays ≤ ~55% of the viewport
  so a non-map touch surface (and page scroll area) always exists.
- **Touch-drag from mid-map must not strand the user** — the Leaflet pane
  pans (map stays usable), and a follow-up drag over non-map content still
  scrolls the page and brings the bottom nav fully into view.
- **Landmark hierarchy** — exactly one `<main>`, no `<main>` nested inside a
  `<section>` or another `<main>`, exactly one banner (role selector +
  Chromium AX tree), h1 present on each screen.

Real compositor-level touch scrolling is only observable on Chromium
(CDP touch injection). Firefox runs the same geometry/landmark assertions
plus a synthetic-TouchEvent Leaflet pan; see "Limitations".

## Requirements

- The fixture build (below) and a Playwright module resolvable by the
  harness (see "Playwright module").
- Chromium: system binary at `/usr/bin/chromium` (or bundle via
  `npx playwright install chromium` and drop the `executablePath`).
- Firefox: Playwright's bundled browser (`npx playwright install firefox`).
- Supabase JS client and Leaflet are repo dependencies (already installed).

## Run

```sh
# 1. Fixture build — the harness intercepts this URL (and mocks the REST
#    tables, realtime websocket, and OSM tiles):
VITE_SUPABASE_URL=http://127.0.0.1:46150 \
VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
pnpm build

# 2. Playwright module — any one of:
#    a) PLAYWRIGHT_PATH=/path/to/playwright/index.mjs
#    b) installed globally (npm i -g playwright)
#    c) resolvable as a bare import from this repo

# 3. The regression (default: chromium, then firefox):
node tests/browser/shell-touch-regression.mjs
node tests/browser/shell-touch-regression.mjs --browser chromium

# Mutation spot-check — a later equal-specificity `.screen-body {
# min-height: 0 }` (the cascade/touch failure mode) must fail the harness:
node tests/browser/shell-touch-regression.mjs --mutate --expect-fail
```

The `--mutate --expect-fail` run injects that rule into the served CSS and
exits 0 only when at least one assertion fails; if the mutant passes, the
harness exits non-zero. This run is NOT wired into `pnpm test` (no browser
binary is needed by the shared runner) — run it manually.

## Limitations

- Touch swipes are injected via the Chrome DevTools Protocol, which
  Playwright only supports on Chromium. On Firefox the harness verifies the
  computed floor/cap, landmark structure, nav reachability at the default
  and programmatic scroll positions, and Leaflet pan via synthetic
  TouchEvents; the compositor-level "swipe pans map but page stays
  scrollable" behavior is asserted on Chromium only.
- The mutation spot-check fails fast on the first viewport; it is not a
  full pass of the matrix.
