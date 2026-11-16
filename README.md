# Christmas Scavenger Hunt

A mobile-first web app for a live, team-vs-team scavenger hunt: real-time feed, map, and scoreboard over a Supabase backend, deployed as a static site.

## What It Does

Teams join with 4-letter codes (no accounts) and pick player names from a hardcoded roster. They complete tasks in three categories worth 10/25/50 points by difficulty, submitting photo or video evidence. During the timed game — a 60-minute soft window decaying to a 90-minute hard stop — everyone watches a live submission feed, a map of team check-ins, and a scoreboard that updates in real time. A host approves submissions, awards bonuses, and controls the game clock.

## How It Works

### Architecture

- Static Svelte 5 SPA hosted on GitHub Pages — the app has no server of its own
- All state lives in Supabase: Postgres for game data, Storage for media, Realtime for live updates
- A Supabase Edge Function (Deno) is the only privileged writer — the static bundle never holds secrets

### Identity model

- No auth: a player enters a 4-letter team code and picks their name from the hardcoded roster in `config/`
- The roster is seeded idempotently into the `people` table by SQL migrations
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
- Videos are checked for ≤30s duration pre-upload; oversized uploads are rejected client-side
- Storage bucket size caps act as a server-side backstop

### Trust model

- RLS: anon roles can read everything and write only player actions (submissions, joins, votes)
- Host-only operations — rejecting submissions, awarding bonuses, controlling the game clock, designating captains — go through the Edge Function, which holds the service-role key and checks a host code
- Host-code failures lock out per browser instance with exponential backoff; a correct code always succeeds (exempt-success). The bucket key is client-supplied, so a determined flood can still delay host actions for up to a minute at a time (global request cap) — accepted for a family game day, details in `supabase/functions/host-op/README.md`
- GPS is captured for map check-in markers only — never used to validate or reject submissions (no geo-fence)

### Config

- Roster, team codes/colors, and event tuning (decay windows, point values) are hardcoded in `config/` and seeded by migrations, kept in sync by comment
- Tasks are seeded content, each with optional coordinates so it can appear on the map
- Adding a bonus type means inserting a row in the extensible `bonuses` table — it works mid-game

## Stack

- **Vite 6 + Svelte 5** (TypeScript, strict svelte-check)
- **Supabase** (Postgres + Storage + Realtime) and a Deno Edge Function
- **GitHub Pages** hosting; **Leaflet + OSM** for the map
- **pnpm + mise** (node 24)

## Setup

```sh
mise install          # node 24 via mise.toml
pnpm install
cp .env.example .env  # fill VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY
pnpm dev
```

Local Supabase (optional, for migrations/Edge Function work):

```sh
npx supabase@3.1.0 start
npx supabase@3.1.0 db reset   # applies supabase/migrations/ in order; requires Docker
```

Deploy: `mise run deploy` (build + gh-pages to GitHub Pages). Typecheck with `pnpm check`.

## Repo Layout

- `src/` — screens and lib (Svelte components, client logic)
- `supabase/` — migrations, seed data, and the Edge Function
- `config/` — hardcoded roster, team codes/colors, event tuning

Agent-facing conventions live in `AGENTS.md`.
