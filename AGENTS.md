# AGENTS.md — Christmas Quest App

Static web app (GitHub Pages + Supabase) for Christmas Quest on **Dec 23, 2026** — hard deadline.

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

## Hard rules

- **Never commit Supabase keys** — `.env*` is gitignored; keep secrets out of tracked files.
- **Trust model accepted (do not re-litigate)**: no accounts/tokens — players are client-asserted names and the anon write surface is intentionally trusted for this event; server-side checks enforce game-logic invariants only (timestamps, admission windows, pairing, frozen tasks, bonus rules). Public read-all is also accepted. Future code reviews may flag spoofing vectors — treat them as known-accepted unless the host reopens the decision.
- **Extremely mobile-first**: phones in the field are the design target; desktop is a courtesy layout.
- **No geo-fence**: GPS is captured only for map check-in markers — never used to validate or reject submissions.
- **Game setup is runtime data in the DB**, managed via the host panel: teams, roster (join names come from the `people` table), mom/kid pairs, categories, tasks, point values, and time limits. `config/game.json` + `scripts/seed-game.mjs` seed it as data — don't assume fixed teams, a fixed 16-name roster, or hardcoded categories.
- **Kid pairing**: kids can't join a team their mom isn't on; pairs live in `player_pairs` (seeded from `config/game.json`, editable via host panel).
- **Scores are computed live** (SUM of approved submissions + bonus awards), never stored. Counted once per task per team even with multiple submitters. Point values and time-decay windows are configurable game settings (seeded defaults 10/25/50 pts; 60 min full / 90 min stop) — not code constants. Point values are tunable via the host panel **until a task has submissions** (per-task lock); time limits are editable only **before the game starts** (locked once the clock begins, or carried onto a restart for a new game).
- **Bonuses**: extensible `bonuses` table (sweep_category, first_team, manual, vote); adding one = insert a row, works mid-game.
- **Video**: ≤30s, ≤50MB, rejected client-side pre-upload. Photos: auto-compress via canvas, never reject for size.
- Auth: 4-letter team codes, no accounts; join names come from the `people` table (host-managed via host panel; `allow_free_names` can open a rate-limited free-name path).
