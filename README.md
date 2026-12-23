# Christmas Quest

A mobile-first web app for a live, team-vs-team Christmas Quest: real-time feed, map, and scoreboard over a Supabase backend, deployed as a static site.

## What It Does

Players join by name without accounts and wait in a player pool until seated by the host. They complete configurable tasks and trivia, submit photo or video evidence, and follow a live feed, map, and scoreboard. Hosts manage teams, roster, tasks, draft and captain offers, submissions, bonuses, votes, and the game clock. Players can flag questionable submissions for host review.

## How It Works

### Architecture

- Static Svelte 5 SPA hosted on GitHub Pages — the app has no server of its own
- All state lives in Supabase: Postgres for game data, Storage for media, Realtime for live updates
- Supabase Edge Functions (Deno) are the only privileged writers — the static bundle never holds secrets

### Identity model

- No auth: players join by name; joining creates a person record. The host seats players from the pool using the draft/seating surfaces.
- The person identity and session persist locally, so refresh resumes where the player left off.
- Team membership is host-managed; paired-player setup is retired.
- A host-only small-team flag (invisible to players) marks a team carrying someone who needs a car seat but is not a tracked player: it caps that team at 4 tracked players, and a captain whose team already holds one does not see other flagged players in the draft.

### Scoring model

- Scores are never stored; every client computes them live from submissions
- The earliest approved submission per (team, task) scores once, even with multiple submitters
- Points decay linearly from the configurable soft limit to the hard limit; submissions at or past the stop are rejected
- Teams that have not completed the return task accrue the configured, capped late-return penalty; GPS otherwise remains display-only
- Bonus types are data-driven; first-team bonuses are configured per task
- Voting is post-game only: after the host ends the game, Open votes offers one quiz-style ballot across every votable task from a persistent Feed card, and each seated player submits once, final

### Realtime

- Postgres tables are published via `supabase_realtime`; the feed, map, and scoreboard subscribe to them
- Clients snapshot current state on connect and resync on reconnect — no event-replay gaps
- "New" markers and drawn team paths are render-only: derived client-side, never written back to tables

### Media pipeline

- Photos are compressed client-side via canvas (JPEG output; HEIC is converted to JPEG as a side effect) — photos are never size-rejected
- Videos are limited to 60 s and 50 MB (`MAX_VIDEO_SECONDS`, `MAX_VIDEO_BYTES`). Picked or camera-captured videos over either limit route to the mandatory client-side trim (`src/lib/capture.ts`, `src/lib/trim-media.ts`) before submission; picked files are duration-checked from container packets on pick and rechecked on submit, and trim output enforces ≤60 s and ≤50 MB at up to a 1920px long edge (Mediabunny transcodes at 5 Mbps for 1920×1080 output, scaled by output pixels; the MediaRecorder fallback requests 5 Mbps).
- On iPhone, Record video opens the normal file picker/library upload with no `capture` attribute and no in-app recorder; Android mobile keeps native camera capture (`capture="environment"`), and desktop uses normal file pickers.
- Video uploads use resumable tus uploads (`tus-js-client`, Supabase's `/storage/v1/upload/resumable` endpoint), so an interrupted upload resumes instead of restarting
- Storage bucket size caps act as a server-side backstop

### Trust model

- RLS: anon roles can read the public tables and insert submissions and media only — joins, votes, trivia, and every host operation run as service_role through security-definer functions or the Edge Function
- Host-only operations — including clock, draft, seating, moderation, and bonus controls — go through the Edge Function, which holds the service-role key and checks a host code
- Host-code failures lock out per browser instance with exponential backoff; a correct code always succeeds (exempt-success). The bucket key is client-supplied, so a determined flood can still delay host actions for up to a minute at a time (global request cap) — accepted for a family game day, details in `supabase/functions/host-op/README.md`
- GPS is captured for map check-in markers and never rejects a submission, with one exception: the return-to-start task must be submitted within 150 m of the start marker (the host phone's position at clock start), and a mismatch is flagged for host review rather than dropped

### Flagging

- Players can flag a submission from the feed; flagged entries show a ⚑ badge in the feed with status `flagged`
- The host panel has a dedicated Flagged section (`src/screens/host/FlaggedSection.svelte`) to review flagged submissions and approve or reject them

### Notifications

- An in-app notification tray and unread indicators work without notification permission; optional Web Push supports background alerts.
- The push opt-in is additive and never requests permission on its own: it appears after joining, dismissing it is remembered for that game, and a build without a VAPID public key never offers it. iOS needs the app installed to the Home Screen first.
- Push delivery uses a `push-notify` Edge Function, private subscriptions, VAPID keys, and Supabase Cron, which calls the sender and the clock checks every 10 seconds even with no screen open. Setup and phone testing are documented in `docs/NOTIFICATIONS.md`.

### Bug reports

- Players can file bug reports from any screen (screen + task/team context captured automatically), stored in a `bug_reports` table
- Reports are delivered as GitHub issues through the `host-op` Edge Function (opaque to players; delivery status is tracked per report)
- Hosts triage reports as new / resolved / dismissed; run their tests with `node scripts/run-tests.mjs tests/bugReports.test.ts`

### Narrator bot (frostbyte)

- The `frostbyte` Edge Function is an LLM narrator bot that posts to `narrator_posts` every configured number of game-clock minutes (host setting, default 10) plus lead changes, halfway state-of-game commentary, and a game-over wrap-up; the feed renders the updates via realtime
- Standings are computed server-side (vendored copies of the client scoring modules) — client payloads are never trusted
- The soft/hard deadline warnings and the game-end notice stay deterministic (no key needed); only the periodic, lead-change, halfway, and wrap-up posts call the LLM
- The `quest-push` cron POSTs `{ tick: 'watch' }` every 10s, so narration runs with no panel open; the host panel's own 30s watch runs alongside it, and idempotent tick claims via a unique index make overlapping drivers safe
- Uses `OPENROUTER_API_KEY` (Supabase secret); without the key the LLM posts are skipped silently and the deterministic reminders still fire. Details in `supabase/functions/frostbyte/README.md`

### Results and media archive

- After the game ends, the host panel's Results card exports the game as `christmas-quest-<YYYY-MM-DD>.json` and the client acknowledges the download; an ended game cannot be reset until that acknowledged archive exists
- Media is swept out of the live paths into `archive/<stamp>/…` and downloaded as ONE streamed zip (`media-zip` plus a `GET /host-op?action=media-zip` route), not file by file
- Both options sit behind one Download button with Media/JSON checkboxes; the Media option stays disabled while the clock runs. Protocol details in `supabase/functions/host-op/README.md`

### Design system

- Mobile-first design system with automatic dark mode: CSS `light-dark()` design tokens (with `prefers-color-scheme` fallback), light/dark focus rings, and container queries throughout (`src/app.css`)

### Config

- `config/game.json` is the event setup seed, including teams (each with its own mascot), categories, tasks, and bonuses; `scripts/seed-game.mjs` resets setup from it. Trivia is a 12-question round seeded from `config/trivia.json` when present, and the SQL guards enforce the size. Override game config with `GAME_CONFIG_JSON` (JSON string or file path).
- Trivia option order is shuffled per player (`src/lib/triviaShuffle.ts`, seeded from person id + question id), so answers are not position-guessable; scoring matches option values, never indices
- Teams, players, categories, and tasks are editable at runtime in the host panel. Fresh players join by name and are seated by the host.
- Point values are editable until a task has submissions; scoring limits are editable before the game starts. Return penalty settings and task voting/first-team options are configured in game data/host controls.
- Tasks carry optional coordinates so they can appear on the map
- Adding a bonus type means inserting a row in the extensible `bonuses` table — it works mid-game

## Stack

- **Vite 6 + Svelte 5** (TypeScript, strict svelte-check)
- **Supabase** (Postgres + Storage + Realtime) and Deno Edge Functions
- **GitHub Pages** hosting (production domain: `https://christmasquest.app`); **Leaflet + OSM** for the map
- **tus-js-client** for resumable video uploads
- **pnpm + mise** (node 24)

## Setup

```sh
mise install          # Node, Deno, and PostgreSQL versions from mise.toml
pnpm install --frozen-lockfile
cp .env.example .env  # fill VITE_SUPABASE_URL + VITE_SUPABASE_PUBLISHABLE_KEY (VITE_VAPID_PUBLIC_KEY enables push)
pnpm dev
```

Local Supabase (optional, for migrations/Edge Function work):

> **Warning:** `db reset` drops and recreates the local database — never run it against a database holding real game data (it's for local dev only). On a hosted project, apply migrations non-destructively with `supabase db push --remote` (the pinned CLI targets the local database by default; `--remote` selects the linked hosted project).

```sh
pnpm exec supabase start
pnpm exec supabase db reset   # applies supabase/migrations/ in order; requires Docker
```

The Supabase CLI is pinned as a devDependency (`supabase@3.5.0` in `package.json`), so plain `pnpm exec supabase` resolves the pinned version.

`mise run dev` starts the dev server; `pnpm check` type-checks and `pnpm build` builds. `mise run deploy` builds and publishes to GitHub Pages. Run `mise run verify` for all local verification lanes, including disposable PostgreSQL and the Playwright browser lanes; `mise run verify:fast` omits SQL and browser lanes. Deploy builds require `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`.

For local database or Edge Function work, see the local Supabase instructions below and `docs/DEPLOYMENT.md` for hosted deployment. Never run `supabase db reset` against a hosted project.

## Repo Layout

- `src/` — screens and lib (Svelte components, client logic); `src/screens/host/` holds the host panel sections
- `supabase/` — migrations, seed data, and Edge Functions (`host-op`, `frostbyte`, `push-notify`)
- `config/` — event seed data: `game.json` (teams with mascots, categories, tasks, bonuses) and `trivia.json` (the 12-question round)
- `scripts/`: `seed-game.mjs` resets game setup (and trivia) from config; `seed-trivia.mjs` reseeds trivia only; `verify.mjs` runs the verification lanes; `check-bundle.mjs` enforces the entry budget
- `tests/`: Node unit tests plus SQL suites and the Playwright browser lanes run by `verify.mjs`
- `docs/` — `DEPLOYMENT.md` (hosted deployment), `NOTIFICATIONS.md` (Web Push setup and device testing), and `REHEARSAL.md` (game-day rehearsal runbook)

Agent-facing conventions live in `AGENTS.md`.
