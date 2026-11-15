# AGENTS.md — Christmas Scavenger Hunt App

Static web app (GitHub Pages + Supabase) for a scavenger hunt on **Dec 23, 2026** — hard deadline.

## Plan / Spec (authoritative)

- Linear project **P-P-13** "Christmas Scavenger Hunt App"
- Spec file: `~/.hermes/plans/christmas-scavenger-hunt.md` (data model, screens, build order live there — do not duplicate here)

## Repo status

- App code on `main`: Vite + Svelte shell (`src/`), Supabase backend (`supabase/` migrations + seed), hardcoded config (`config/roster.js`, `config/teams.js`). Feature work happens in git worktrees per lane; merge to main after review.
- Grow this file only with verified facts.

## Commands

- `mise run dev` — dev server (pnpm via mise)
- `mise run build` — build
- `mise run deploy` — build + deploy to GitHub Pages
- `pnpm check` — svelte-check typecheck (run alongside `pnpm build` after changes to `src/`; both must pass)
- `pnpm build` — verify the app builds

## Hard rules

- **Never commit Supabase keys** — `.env*` is gitignored; keep secrets out of tracked files.
- **Extremely mobile-first**: phones in the field are the design target; desktop is a courtesy layout.
- **No geo-fence**: GPS is captured only for map check-in markers — never used to validate or reject submissions.
- **Kid pairing**: kids can't join a team their mom isn't on. Henzley Mae → Alli A.'s team; Josie Star → Lindsay A.'s team. Declared in config as `kids: [{name, mom}]`.
- **Scores are computed live** (SUM of approved submissions + bonus awards), never stored. Counted once per task per team even with multiple submitters. Easy/Medium/Hard = 10/25/50 pts. Time decay: full points ≤60 min, linear decay to 0 at 90 min; submissions ≥90 min rejected.
- **Bonuses**: extensible `bonuses` table (sweep_category, first_team, manual, vote); adding one = insert a row, works mid-game.
- **Video**: ≤30s, ≤50MB, rejected client-side pre-upload. Photos: auto-compress via canvas, never reject for size.
- Auth: 4-letter team codes, no accounts; names picked from a hardcoded 16-name roster in repo config.
