# Christmas Quest

A mobile-first web app for a live, team-vs-team Christmas Quest: real-time feed, map, and scoreboard over a Supabase backend, deployed as a static site.

## What It Does

Teams join with 4-letter codes (no accounts) and pick player names from a configurable roster. They complete tasks across configurable categories (the checked-in `config/game.json` currently carries a test seed with four categories; event categories are runtime-editable via the host panel) with default point values of 10/25/50 by difficulty, submitting photo or video evidence. During the timed game — a configurable soft window with linear point decay to a configurable hard stop (defaults 60/90 minutes) — everyone watches a live submission feed, a map of team check-ins, and a scoreboard that updates in real time. A host approves, flags, and rejects submissions, awards bonuses, and controls the game clock. Players can flag questionable submissions for host review from the feed.

## How It Works

### Architecture

- Static Svelte 5 SPA hosted on GitHub Pages — the app has no server of its own
- All state lives in Supabase: Postgres for game data, Storage for media, Realtime for live updates
- A Supabase Edge Function (Deno) is the only privileged writer — the static bundle never holds secrets

### Identity model

- No auth: a player enters a 4-letter team code and picks their name from the roster — runtime data in the `people` table, seeded from `config/game.json` and managed via the host panel
- The host can optionally enable a rate-limited free-name path so players can create their own names mid-game
- The session (team code + person) persists in localStorage, so refresh resumes where you left off
- Hard constraints — e.g. paired players must share a team — are enforced by a DB trigger, not just the UI

### Scoring model

- Scores are never stored; every client computes them live from submissions
- The earliest approved submission per (team, task) scores once, even with multiple submitters
- Points decay linearly after 60 minutes to a 90-minute hard stop; submissions at or past the stop are rejected
- Sweep bonuses derive from a formula over task counts: a base bonus for any team that sweeps a category, 2× for the first to sweep
- Host-inserted `bonus_awards` rows (and votes) are authoritative overrides

### Realtime

- Postgres tables are published via `supabase_realtime`; the feed, map, and scoreboard subscribe to them
- Clients snapshot current state on connect and resync on reconnect — no event-replay gaps
- "New" markers and drawn team paths are render-only: derived client-side, never written back to tables

### Media pipeline

- Photos are compressed client-side via canvas (JPEG output; HEIC is converted to JPEG as a side effect) — photos are never size-rejected
- Videos can be captured in-app (`getUserMedia` + `MediaRecorder`, MP4-first mime chain, 60s wall-clock capture cap, `src/lib/capture.ts` + `src/screens/VideoCapture.svelte`) with a bounded head/tail trim before posting; takes longer than 30s are mandatory-trimmed — the post button stays locked ("Trim to 30s to post") until the clip fits the output cap; browsers without MediaRecorder (notably Firefox Android, some in-app browsers) fall back to the OS camera via `<input capture>`
- Videos are checked for ≤30s duration and a 50 MB size cap (`MAX_VIDEO_BYTES`) pre-upload; oversized uploads are rejected client-side (the capture flow only delivers ≤30s clips — longer takes are trimmed first, and a full 60s take at 2 Mbps stays ≈15 MB — so captured takes skip the duration read, whose metadata iOS can mis-report)
- Video uploads use resumable tus uploads (`tus-js-client`, Supabase's `/storage/v1/upload/resumable` endpoint), so an interrupted upload resumes instead of restarting
- Storage bucket size caps act as a server-side backstop

### Trust model

- RLS: anon roles can read everything and write only player actions (submissions, joins, votes)
- Host-only operations — rejecting submissions, awarding bonuses, controlling the game clock, designating captains — go through the Edge Function, which holds the service-role key and checks a host code
- Host-code failures lock out per browser instance with exponential backoff; a correct code always succeeds (exempt-success). The bucket key is client-supplied, so a determined flood can still delay host actions for up to a minute at a time (global request cap) — accepted for a family game day, details in `supabase/functions/host-op/README.md`
- GPS is captured for map check-in markers only — never used to validate or reject submissions (no geo-fence)

### Flagging

- Players can flag a submission from the feed; flagged entries show a ⚑ badge in the feed with status `flagged`
- The host panel has a dedicated Flagged section (`src/screens/host/FlaggedSection.svelte`) to review flagged submissions and approve or reject them

### Bug reports

- Players can file bug reports from any screen (screen + task/team context captured automatically), stored in a `bug_reports` table
- Reports are delivered as GitHub issues through the `host-op` Edge Function (opaque to players; delivery status is tracked per report)
- Hosts triage reports as new / resolved / dismissed; tests in `tests/bugReports.test.ts` run via `scripts/run-bug-report-tests.mjs`

### Narrator bot (frostbyte)

- A second Edge Function, `frostbyte`, is an LLM narrator bot that posts game-status updates to a `narrator_posts` table at clock ticks (15/30/45/60/75 min) and a game-over wrap-up; the feed renders them via realtime
- Standings are computed server-side (vendored copies of the client scoring modules) — client payloads are never trusted
- A host panel heartbeat invokes the watcher every 30s (`{ tick: 'watch' }`); idempotent tick claims via a unique index make overlapping drivers safe
- Uses `OPENROUTER_API_KEY` (Supabase secret); missing key degrades gracefully — the app skips silently. Details in `supabase/functions/frostbyte/README.md`

### Design system

- Mobile-first design system with automatic dark mode: CSS `light-dark()` design tokens (with `prefers-color-scheme` fallback), light/dark focus rings, and container queries throughout (`src/app.css`)

### Config

- `config/game.json` is the event data file — roster, mom/kid pairs, teams, categories, and optionally tasks — seeded idempotently as data by `scripts/seed-game.mjs` (override with a `GAME_CONFIG_JSON` env var: JSON string or file path). The `teams` array length is the seeded team count: add or remove entries for a different-sized event
- Teams, roster, pairs, categories, and tasks are also editable at runtime via the host panel, including the **number of teams** (⚙️ Setup stepper, 1–8: growing adds teams with fresh 4-letter codes; shrinking removes the newest teams and is blocked while a team has members, submissions, or bonus awards)
- Point values are configurable game settings (defaults: 10/25/50 pts), editable via the host panel **until a task has submissions** (that task is then frozen); time limits (defaults: 60 min full / 90 min stop) are editable **pre-game only**, or carried onto a restart via the host panel's restart controls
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
mise install          # node 24 via mise.toml
pnpm install
cp .env.example .env  # fill VITE_SUPABASE_URL + VITE_SUPABASE_PUBLISHABLE_KEY
pnpm dev
```

Local Supabase (optional, for migrations/Edge Function work):

> **Warning:** `db reset` drops and recreates the local database — never run it against a database holding real game data (it's for local dev only). On a hosted project, apply migrations non-destructively with `supabase db push --remote` (the pinned CLI targets the local database by default; `--remote` selects the linked hosted project).

```sh
npx supabase start
npx supabase db reset   # applies supabase/migrations/ in order; requires Docker
```

The Supabase CLI is pinned as a devDependency (`supabase@3.5.0` in `package.json`), so plain `npx supabase` resolves the pinned version.

Deploy: `mise run deploy` (build + gh-pages to GitHub Pages). Typecheck with `pnpm check`. Deploys are guarded: when `QUEST_DEPLOY=1` is set, the Vite build fails fast if `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` are not set in the environment.

## Repo Layout

- `src/` — screens and lib (Svelte components, client logic); `src/screens/host/` holds the host panel sections
- `supabase/` — migrations, seed data, and Edge Functions (`host-op`, `frostbyte`)
- `config/` — event data file (`game.json`) — roster, pairs, teams, categories, optionally tasks
- `scripts/` — `seed-game.mjs` (seeds game data) and `run-bug-report-tests.mjs` (bug-report test runner)
- `tests/` — test suites (e.g. `bugReports.test.ts`)
- `docs/` — `DEPLOYMENT.md` (deployment details, including Edge Function secrets)

Agent-facing conventions live in `AGENTS.md`.
