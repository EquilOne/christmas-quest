# AGENTS.md — Christmas Quest App

Static web app (GitHub Pages + Supabase) for Christmas Quest on **Dec 23, 2026** — hard deadline.

**This is a family party app.** It runs once a year at most for ~5–20 players, holds no sensitive data, and will never serve meaningful traffic. It does not need to scale, harden against attackers, or preserve data across games. **Optimize for: it works well on the day, on phones, for the people playing.** When a choice is between "more robust/secure/compatible" and "simpler and more likely to work at the party," pick simpler. Review findings that only matter at production scale (hostile actors, large data sets, cross-version compatibility, data retention) are policy decisions to waive, not defects.

## Plan / Spec (authoritative)

- Linear project **P-P-13** "Christmas Quest App"
- Spec file: `~/.hermes/plans/christmas-quest.md` (data model, screens, build order live there — do not duplicate here)

## Repo status

- App code on `main`: Vite + Svelte shell (`src/`), Supabase backend (`supabase/` migrations + seed), game setup defined in `config/game.json` and seeded as data by `scripts/seed-game.mjs`. Feature work happens in git worktrees per lane; merge to main after review.
- Grow this file only with verified facts.

## Commands

- `mise run dev` — dev server (pnpm via mise)
- `mise run build` — build
- `mise run deploy` — build + deploy to GitHub Pages
- `pnpm check` — svelte-check typecheck (run alongside `pnpm build` after changes to `src/`; both must pass)
- `pnpm build` — verify the app builds
- `pnpm test` — identity-invariant grep (`scripts/check-identity.mjs`) + Node tests (`scripts/run-tests.mjs`)
- `PATH="$HOME/.local/share/mise/installs/postgres/15/bin:$PATH" bash tests/run-sql.sh` — SQL identity suite on a disposable PG cluster (never a hosted DB)
- `deno test -A supabase/functions/host-op/host-op.integration.test.ts` — edge function routing tests

## Identity (P-1517)

- A person's identity is `people.name_key` (text, collate "C", unique) — the
  display `name` is just a label. Both come from the ONE shared normalization
  module `supabase/functions/_shared/person-name.ts` (imported by Deno edge
  functions AND the client; no copy in src/lib). The DB never folds,
  normalizes, or interprets names.
- `name`/`name_key`/`id` are immutable after creation via ordinary writes
  (`guard_person_identity`, P17IM, service_role included). The only rename
  path is host-op `rename-person` (host code) BEFORE the game starts.
- Ballots and evidence bind to `person_id` once (`guard_artifact_person`,
  P17IM); `bonus_votes.voter_name` and `submissions.person_name` are display
  snapshots, never read back for identity. Votes/joins run as service_role
  through SQL functions; anon holds the public read set + `prepare_evidence`
  only.

## Seed = reset (P-1517/P-1526)

- `scripts/seed-game.mjs` posts `config/game.json` to `rpc/reset_game` — one
  transaction truncates setup + scoring tables and rebuilds
  teams/categories/tasks/bonuses (bonus `config.taskTitle` → `task_id`
  resolved inside SQL). People are never seeded; joining creates them.
- Hosted databases are RECREATED, not upgraded (no backward compatibility).
- `reset_game` refuses to destroy a game that ENDED without an exported
  result (`game_state.results_exported_at`, P-1526) unless forced
  (`--force` / `GAME_RESET_FORCE=1`).

## Results archive (P-1526)

- Export: Host panel > Game clock > Results > Export results, or host-op
  `export-results`. Downloads `christmas-quest-<YYYY-MM-DD>.json` (local date,
  pretty-printed). Allowed mid-game. Each export stamps
  `game_state.results_exported_at` (`clock_timestamp()`, same call). The P17IX
  reset guard needs that stamp after `ended_at`, so a game that ends after an
  export must be exported again.
- Document, `schema_version` "1": `exported_at`, `game` (`game_start`,
  `ended_at`, `soft_limit_minutes`, `hard_limit_minutes`), and the row lists
  `teams` (+ `members[{id,name}]`), `people`, `categories`, `tasks`, `bonuses`,
  `submissions` (+ `task_title`, `team_name`, `media[]`), `bonus_awards` (+
  `bonus_name`, `team_name`), `bonus_votes`, `vote_decisions`. Columns keep their
  schema names; `submissions.created_at` is the submission time. host-op adds
  `scoreboard` (`teams` ranked, `sweeps`, `firstTeams`).
- Media: storage paths only. `images` bucket for images, `media` bucket for video.
- Not archived (no column, or derived): award reasons, submission review notes,
  and per-award points (they come from `bonuses.points` or the sweep formula and
  appear in `scoreboard`).
- Rebuild standings from a dump, with Deno:
  `deno eval --allow-read "import { scoreboardFor } from './supabase/functions/_shared/results.ts'; console.log(JSON.stringify(scoreboardFor(JSON.parse(Deno.readTextFileSync('dump.json')))))"`.
  It reads only `game`, `teams`, `tasks`, `submissions`, `bonuses`, `bonus_awards`.
  `tests/results-export.check.ts` (run by `tests/run-sql.sh`) proves the dump
  recomputes to the live scoreboard.

## Hard rules

- **Never commit Supabase keys** — `.env*` is gitignored; keep secrets out of tracked files.
- **Trust model accepted (do not re-litigate)**: no accounts/tokens — players are client-asserted names and the anon write surface is intentionally trusted for this event; server-side checks enforce game-logic invariants only (timestamps, admission windows, frozen tasks, bonus rules). Public read-all is also accepted. Future code reviews may flag spoofing vectors — treat them as known-accepted unless the host reopens the decision.
- **Family-party scale is the bar** (owner directive): one game a year, ~5–20 players, no sensitive data, no adversarial users. Do not add complexity for scale, uptime, multi-tenancy, retention, or hostile-input defense. A temporarily broken app between merges is fine; a working app on Dec 23 is the only must. Data is disposable between games; results are archived via the JSON export (P-1526) before reset.
- **Extremely mobile-first**: phones in the field are the design target; desktop is a courtesy layout.
- **No geo-fence**: GPS is captured only for map check-in markers — never used to validate or reject submissions.
- **Game setup is runtime data in the DB**, managed via the host panel: teams, roster (joining creates `people` rows by name), categories, tasks, point values, and time limits. `config/game.json` + `scripts/seed-game.mjs` seed it as data via `rpc/reset_game` (seed = reset) — don't assume fixed teams or hardcoded categories.
- **Player pool (P-1518 cutover)**: joining stores `{personId, personName}` only — no team for a fresh join; recovery of an already-seated person carries their `team_id` (the session picks it up and lands in the app). Unassigned players wait in the pool; `people.team_id` is set by the host's seating/draft surface, never by the join flow. Mom/kid pairs are gone (owner decision: no `player_pairs`, no pairing triggers — kids join by name like everyone). "Leave game" signs out **locally** (confirm + clear localStorage): the person row stays — pool players remain draftable, teamed players keep their seat — and the same name resumes it.
- **Scores are computed live** (SUM of approved submissions + bonus awards), never stored. Counted once per task per team even with multiple submitters. Point values and time-decay windows are configurable game settings (seeded defaults 10/25/50 pts; 60 min full / 90 min stop) — not code constants. Point values are tunable via the host panel **until a task has submissions** (per-task lock); time limits are editable only **before the game starts** (locked once the clock begins, or carried onto a restart for a new game).
- **Bonuses**: extensible `bonuses` table (sweep_category, first_team, manual, vote); adding one = insert a row, works mid-game.
- **Video**: ≤30s, ≤50MB, rejected client-side pre-upload. Photos: auto-compress via canvas, never reject for size.
- Auth: no accounts; joining is free-name by design (welcome screen → `join-person` → `join_person`), identity = `name_key`. Team codes are gone as a join mechanism (P-1518) — players join by name; `teams.join_code` survives only as host setup data.
