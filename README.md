# Christmas Quest

A mobile-first web app for a live, team-vs-team Christmas Quest: real-time feed, map, and scoreboard over a Supabase backend, deployed as a static site.

## What It Does

Players join by name without accounts and wait in a player pool until seated by the host. They complete configurable tasks and trivia, submit photo or video evidence, and follow a live feed, map, and scoreboard. Hosts manage teams, roster, tasks, draft and captain offers, submissions, bonuses, votes, and the game clock. Players can flag questionable submissions for host review.

## How It Works

### Architecture

- Static Svelte 5 SPA hosted on GitHub Pages — the app has no server of its own
- All state lives in Supabase: Postgres for game data, Storage for media, Realtime for live updates
- A Supabase Edge Function (Deno) is the only privileged writer — the static bundle never holds secrets

### Identity model

- No auth: players join by name; joining creates a person record. The host seats players from the pool using the draft/seating surfaces.
- The person identity and session persist locally, so refresh resumes where the player left off.
- Team membership is host-managed; paired-player setup is retired.

### Scoring model

- Scores are never stored; every client computes them live from submissions
- The earliest approved submission per (team, task) scores once, even with multiple submitters
- Points decay linearly from the configurable soft limit to the hard limit; submissions at or past the stop are rejected
- Teams that have not completed the return task accrue the configured, capped late-return penalty; GPS otherwise remains display-only
- Bonus types are data-driven; first-team bonuses are configured per task
- Player vote bonuses are available for tasks enabled as votable

### Realtime

- Postgres tables are published via `supabase_realtime`; the feed, map, and scoreboard subscribe to them
- Clients snapshot current state on connect and resync on reconnect — no event-replay gaps
- "New" markers and drawn team paths are render-only: derived client-side, never written back to tables

### Media pipeline

- Photos are compressed client-side via canvas (JPEG output; HEIC is converted to JPEG as a side effect) — photos are never size-rejected
- Videos can be captured in-app (`getUserMedia` + `MediaRecorder`, MP4-first mime chain, 60s wall-clock cap from the Record tap, `src/lib/capture.ts` + `src/screens/VideoCapture.svelte`) with a bounded head/tail trim before posting; takes longer than 30s must be trimmed. The fallback video picker lets the browser offer the camera or gallery.
- Videos are checked for ≤30s duration and a 50 MB size cap (`MAX_VIDEO_BYTES`) pre-upload; oversized uploads are rejected client-side (the capture flow only delivers ≤30s clips — longer takes are trimmed first, and a full 60s take at 2 Mbps stays ≈15 MB — so captured takes skip the duration read, whose metadata iOS can mis-report)
- Video uploads use resumable tus uploads (`tus-js-client`, Supabase's `/storage/v1/upload/resumable` endpoint), so an interrupted upload resumes instead of restarting
- Storage bucket size caps act as a server-side backstop

### Trust model

- RLS: anon roles can read everything and write only player actions (submissions, joins, votes)
- Host-only operations — including clock, draft, seating, moderation, and bonus controls — go through the Edge Function, which holds the service-role key and checks a host code
- Host-code failures lock out per browser instance with exponential backoff; a correct code always succeeds (exempt-success). The bucket key is client-supplied, so a determined flood can still delay host actions for up to a minute at a time (global request cap) — accepted for a family game day, details in `supabase/functions/host-op/README.md`
- GPS is captured for map check-in markers only — never used to validate or reject submissions (no geo-fence)

### Flagging

- Players can flag a submission from the feed; flagged entries show a ⚑ badge in the feed with status `flagged`
- The host panel has a dedicated Flagged section (`src/screens/host/FlaggedSection.svelte`) to review flagged submissions and approve or reject them

### Notifications

- An in-app notification tray and unread indicators work without notification permission; optional Web Push supports background alerts.
- Push delivery uses Supabase Edge Functions, private subscriptions, VAPID keys, and Supabase Cron. Setup and phone testing are documented in `docs/NOTIFICATIONS.md`.

### Bug reports

- Players can file bug reports from any screen (screen + task/team context captured automatically), stored in a `bug_reports` table
- Reports are delivered as GitHub issues through the `host-op` Edge Function (opaque to players; delivery status is tracked per report)
- Hosts triage reports as new / resolved / dismissed; run their tests with `node scripts/run-tests.mjs tests/bugReports.test.ts`

### Narrator bot (frostbyte)

- A second Edge Function, `frostbyte`, is an LLM narrator bot that posts to `narrator_posts` every configured number of game-clock minutes (host setting, default 10) plus a game-over wrap-up; the feed renders the updates via realtime
- Standings are computed server-side (vendored copies of the client scoring modules) — client payloads are never trusted
- A host panel heartbeat invokes the watcher every 30s (`{ tick: 'watch' }`); idempotent tick claims via a unique index make overlapping drivers safe
- Uses `OPENROUTER_API_KEY` (Supabase secret); missing key degrades gracefully — the app skips silently. Details in `supabase/functions/frostbyte/README.md`

### Design system

- Mobile-first design system with automatic dark mode: CSS `light-dark()` design tokens (with `prefers-color-scheme` fallback), light/dark focus rings, and container queries throughout (`src/app.css`)

### Config

- `config/game.json` is the event setup seed, including teams, categories, tasks, and bonuses; `scripts/seed-game.mjs` resets setup from it. Trivia is seeded from `config/trivia.json` when present. Override game config with `GAME_CONFIG_JSON` (JSON string or file path).
- Teams, players, categories, and tasks are editable at runtime in the host panel. Fresh players join by name and are seated by the host.
- Point values are editable until a task has submissions; scoring limits are editable before the game starts. Return penalty settings and task voting/first-team options are configured in game data/host controls.
- Tasks carry optional coordinates so they can appear on the map
- Adding a bonus type means inserting a row in the extensible `bonuses` table — it works mid-game

## Stack

- **Vite 6 + Svelte 5** (TypeScript, strict svelte-check)
- **Supabase** (Postgres + Storage + Realtime) and a Deno Edge Function
- **GitHub Pages** hosting (production domain: `https://christmasquest.app`); **Leaflet + OSM** for the map
- **tus-js-client** for resumable video uploads
- **pnpm + mise** (node 24)

## Setup

```sh
mise install          # Node, Deno, and PostgreSQL versions from mise.toml
pnpm install --frozen-lockfile
cp .env.example .env  # fill VITE_SUPABASE_URL + VITE_SUPABASE_PUBLISHABLE_KEY
pnpm dev
```

Local Supabase (optional, for migrations/Edge Function work):

> **Warning:** `db reset` drops and recreates the local database — never run it against a database holding real game data (it's for local dev only). On a hosted project, apply migrations non-destructively with `supabase db push --remote` (the pinned CLI targets the local database by default; `--remote` selects the linked hosted project).

```sh
pnpm exec supabase start
pnpm exec supabase db reset   # applies supabase/migrations/ in order; requires Docker
```

The Supabase CLI is pinned as a devDependency (`supabase@3.5.0` in `package.json`), so plain `pnpm exec supabase` resolves the pinned version.

`mise run dev` starts the dev server; `pnpm check` type-checks and `pnpm build` builds. `mise run deploy` builds and publishes to GitHub Pages. Run `mise run verify` for all local verification lanes, including disposable PostgreSQL and Playwright browser tests; `mise run verify:fast` omits SQL and browser lanes. Deploy builds require `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`.

For local database or Edge Function work, see the local Supabase instructions below and `docs/DEPLOYMENT.md` for hosted deployment. Never run `supabase db reset` against a hosted project.

## Repo Layout

- `src/` — screens and lib (Svelte components, client logic); `src/screens/host/` holds the host panel sections
- `supabase/` — migrations, seed data, and Edge Functions (`host-op`, `frostbyte`)
- `config/` — event data file (`game.json`) — roster, pairs, teams, categories, optionally tasks
- `scripts/`: `seed-game.mjs` resets game setup from config; `seed-trivia.mjs` seeds trivia; `verify.mjs` runs the verification lanes
- `tests/`: `bugReports.test.ts` covers bug reporting; `capture.test.ts` covers video capture and trimming rules
- `docs/` — `DEPLOYMENT.md` (hosted deployment) and `NOTIFICATIONS.md` (Web Push setup and device testing)

Agent-facing conventions live in `AGENTS.md`.
