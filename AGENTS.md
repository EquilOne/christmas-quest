# AGENTS.md — Christmas Quest App

Static web app (GitHub Pages + Supabase) for Christmas Quest on **Dec 23, 2026** — hard deadline.

**This is a family party app.** It runs once a year at most for ~5–20 players, holds no sensitive data, and will never serve meaningful traffic. It does not need to scale, harden against attackers, or preserve data across games. **Optimize for: it works well on the day, on phones, for the people playing.** When a choice is between "more robust/secure/compatible" and "simpler and more likely to work at the party," pick simpler. Review findings that only matter at production scale (hostile actors, large data sets, cross-version compatibility, data retention) are policy decisions to waive, not defects.

## Plan / Spec (authoritative)

- Linear project **P-P-13** "Christmas Quest App" — the source of truth for the data model, screens, and build order (do not duplicate them here).

## Repo status

- App code on `main`: Vite + Svelte shell (`src/`), Supabase backend (`supabase/` migrations + seed), game setup defined in `config/game.json` and seeded as data by `scripts/seed-game.mjs`. Feature work happens in git worktrees per lane; merge to main after review.
- Grow this file only with verified facts.

## Initial payload (P-1511)

- The entry chunk is the only JS fetched on first paint. Static: Join, Tutorial, TaskList, Trivia, the countdown pill and toast stack, and the always-mounted report dialog. Deferred via `{#await import(...)}`: TaskDetail (with VideoTrim), Feed, Scoreboard (with HostPanel), Map, TeamCard, Draft, the captain offer, ReviewAffordance, NotificationPrompt, and NotificationSettings. Keep a screen static only if a joining player can land on it as their first view. The entry budget is 408 kB raw / 120 kB gzip (measured ~402 kB / ~118 kB with the deploy env).
- Icon artwork is `src/lib/icons/art/*.webp`, referenced by URL from the icon components. Never re-inline base64 payloads into the bundle: the browser then fetches only the icons a screen actually renders.

## Commands

**Step 1 for review and implementation agents:** run `mise run verify` before
reviewing or editing. First-time setup: `mise install`, `pnpm install --frozen-lockfile`,
then `pnpm exec playwright install chromium firefox`. The full run uses a
disposable PostgreSQL cluster and the Playwright lanes (`browser`, `browser-ballot`,
`browser-scoring`, `browser-push-prompt`, `browser-flagged-viewer`,
`browser-host-code`, and `browser-media-chromium` / `browser-media-firefox`). Use
`mise run verify:fast` for iteration without SQL or browsers. Append `--json`
for a machine-readable summary. Both tasks exit nonzero on any failed lane.

Vendored parity covers `bonuses.ts`, `game.ts`, `paged.ts`, and `scoring.ts`
(match after import-path and comment normalization); do not add new drift.
`results.ts` is an intentional split (P-1526 archive recompute vs client
download helper) and `supabase.ts` is type-only by design — neither is a
vendored copy. Knip snapshots existing unused files and exports in `.knip-suppressions.json`;
inspect them with `pnpm exec knip --no-suppressions`; after fixing dead code,
prune the file with `pnpm exec knip --prune-suppressions`. Deno lint targets function
implementation files; the Deno test lane type-checks and runs the test files.

- `mise run dev` — dev server (pnpm via mise)
- `mise run build` — build
- `mise run deploy` — build + deploy to GitHub Pages
- `mise run verify` — all local verification lanes; uses disposable PostgreSQL and Playwright browser tests
- `mise run verify:fast` — verification without PostgreSQL or browser lanes
- `pnpm check` — svelte-check typecheck (run alongside `pnpm build` after changes to `src/`; both must pass)
- `pnpm build` — verify the app builds
- `pnpm test` — identity-invariant grep (`scripts/check-identity.mjs`) + Node tests (`scripts/run-tests.mjs`)
- `mise exec -- bash tests/run-sql.sh` — SQL suite on a disposable PG cluster, including live Realtime publication parity
- `deno test -A supabase/functions/host-op/host-op.integration.test.ts` — edge function routing tests

The complete verify lane list and setup contract are maintained in `scripts/verify.mjs`; `mise.toml` defines `verify` and `verify:fast`. Do not describe `pnpm test` as the full verification suite: it runs the identity invariant check and Node tests only.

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
  through SQL functions; anon holds the public read set plus the evidence path
  (inserts on `submissions`/`media` and `prepare_evidence`) and nothing else.

## Seed = reset (P-1517/P-1526)

- `scripts/seed-game.mjs` posts `config/game.json` to `rpc/reset_game` — one
  transaction truncates setup + scoring tables and rebuilds
  teams/categories/tasks/bonuses (bonus `config.taskTitle` → `task_id`
  resolved inside SQL). It then seeds `config/trivia.json`, if present, via
  `rpc/reset_trivia`. People are never seeded; joining creates them.
- Trivia is a round of exactly 12 questions: `validate_trivia_question`
  (ordinals 1–12), `reset_trivia`, and the round-size guards reject any other
  count, so `config/trivia.json` must stock 12 in ordinal order.
  `src/lib/triviaShuffle.ts` shuffles option order per player (seed = person
  id + question id) so answers are not position-guessable; scoring matches
  option values, never indices.
- The seed must contain exactly one `is_return: true` task: the team selfie
  at the start location. Reset rejects missing or duplicate return tasks.
  The host can edit its points like other tasks but cannot delete it or
  change its role; bulk replacement must include it by its current title.
- Every seeded team carries its own `mascot_key`, written through to the
  `teams` row and the stored setup snapshot. `config/game.json` names them
  explicitly (XMAS Santa, SNOW Reindeer, ELFS Elf, BELL Gingerbread); a team
  without one takes the next unused catalog mascot in `TEAM_MASCOTS` order, so
  a reseed is reproducible and no two seeded teams share a mascot. `reset_game`
  stores the key as sent and permits duplicates — distinctness is the seed's
  job, not the DB's.
- Set `"votable": true` on a task to allow a player vote round. At clock stop,
  each votable task uses the newest active explicit player vote bonus, or the
  automatic 10-point bonus when there is none. Omit `votable` or set it to
  `false` to leave voting off.
  A full host reset restores this flag from the last seed, not from live edits.
  A vote task keeps its normal task points; the round is only the "best entry"
  award. Voting opens automatically after the hard limit or a host clock stop
  if any votable task has at least two eligible entries (`votes_open_at`).
  Each seated player picks one entry per task they can pick (no own-team entry,
  no skipping) from a persistent Feed card and submits one final ballot.
  Everyone voting or the host closing votes finalises results, with no timeout.
  With no contest, single entries are awarded and results finalise immediately.
  There is no team-count gate.
- If trivia seeding fails, the command exits nonzero; the game reset has
  already succeeded. Fix the error and run `scripts/seed-trivia.mjs` for
  a trivia-only reseed.
- Hosted databases are RECREATED, not upgraded (no backward compatibility).
- `game_state.ended_at` stops submissions, decay and the return penalty.
  `results_finalised_at` marks completed voting (or no contest) and unlocks the
  winner banner and archive. Reset requires an acknowledged final archive
  (P-1526) after the clock stops, unless forced (`--force` / `GAME_RESET_FORCE=1`).

## Results archive (P-1526)

- Protocol, fields, and the reset guard: `supabase/functions/host-op/README.md`
  (`export-results`, `acknowledge-results-export`, `clock-reset`). Document type
  and standings: `supabase/functions/_shared/results.ts`.
- Export downloads `christmas-quest-<YYYY-MM-DD>.json`, then the client
  acknowledges the download. Only an acknowledged archive that still matches
  its fingerprint satisfies the P17IX reset guard.
- Not archived: award reasons and submission review notes (no columns), per-award
  points (derived, shown in `scoreboard`), the trivia answer key (private table),
  and feed likes/comments (engagement is disposable per game and is cleared by
  every reset/wipe with its submission).
- Mascot: no separate field. From P-1523 onward `teams.mascot_key` is archived
  with the team row. Before that the client derived the mascot from the team id.
- Rebuild standings from a dump, with Deno:
  `deno eval --allow-read "import { scoreboardFor } from './supabase/functions/_shared/results.ts'; console.log(JSON.stringify(scoreboardFor(JSON.parse(Deno.readTextFileSync('dump.json')))))"`.
  It reads only `game`, `teams`, `tasks`, `submissions`, `bonuses`, and `bonus_awards`.

## Media archive (P-1566/P-1567)

- Photos and videos live in the public `images`/`media` buckets at
  `evidence/<submissionId>/{photo.jpg,video}`. The host-op `archive-media`
  action sweeps everything outside `archive/` into
  `archive/<YYYY-MM-DD>T<HHMM>Z/<original path>` and returns that folder's
  object list (earlier games' folders are never listed). It refuses while the
  clock runs or voting is pending: archiving moves the blobs out of the
  live feed and ballot. `reset-game`, `clock-reset` with `wipe=true`, and a
  `scoring-start` restart run the same sweep after their transaction commits
  (when the clock is already cleared) and return it as `media`.
- The sweep is storage-only: no DB rows, so it works after the wipe has
  dropped the media rows and backfills orphans from earlier games. Per-object
  failures are reported (`failed`) and skipped, never fatal.
- The host panel's Results card and reset dialog use one Download button with
  Media/JSON checkboxes: JSON runs the P-1526 export → download →
  acknowledge protocol, Media sweeps then saves the whole folder as ONE zip
  (P-1611). Both options are disabled until results are finalised. Media is not in the JSON archive and is
  not covered by the P-1526 guard (the guard protects the results record, not
  the blobs).
- **One download (P-1611)**: the host-op `media-zip` action plans it (names
  `christmas-quest-media-<stamp>.zip`, refuses an empty folder) and a
  `GET /host-op?action=media-zip&folder=…` route streams the zip out of
  storage, so the phone performs one navigation instead of one save, prompt,
  and wait per file. The route carries no host code (a navigation cannot send
  a header; the archived media is already public) and is STORE-only, one
  object in memory at a time, so a few hundred MB costs no phone memory and no
  second copy in the buckets (which cap an object at 50 MiB). An unreadable
  object is skipped and listed in a `failed-files.txt` entry inside the zip.
  The per-file public URLs stay in the panel as an explicit manual fallback.

## Hard rules

- **Never commit Supabase keys** — `.env*` is gitignored; keep secrets out of tracked files.
- **Trust model accepted (do not re-litigate)**: no accounts/tokens — players are client-asserted names and the anon write surface is intentionally trusted for this event; server-side checks enforce game-logic invariants only (timestamps, admission windows, frozen tasks, bonus rules). Public read-all is also accepted. Future code reviews may flag spoofing vectors — treat them as known-accepted unless the host reopens the decision.
- **Family-party scale is the bar** (owner directive): one game a year, ~5–20 players, no sensitive data, no adversarial users. Do not add complexity for scale, uptime, multi-tenancy, retention, or hostile-input defense. A temporarily broken app between merges is fine; a working app on Dec 23 is the only must. Data is disposable between games; results are archived via the JSON export (P-1526) before reset.
- **Extremely mobile-first**: phones in the field are the design target; desktop is a courtesy layout.
- **GPS is display-only except for the return task**: submissions capture GPS for map check-in markers and never reject a submission — with ONE exception, the return-to-start task (`tasks.is_return`, P-1527): its submission must be within 150 m of the start marker (the host phone's position at clock start) to count as approved; a mismatch is auto-flagged for host review, never silently dropped. Every other task stays display-only.
- **Game setup is runtime data in the DB**, managed via the host panel: teams, roster (joining creates `people` rows by name), categories, tasks, point values, and time limits. `config/game.json` + `scripts/seed-game.mjs` seed it as data via `rpc/reset_game` (seed = reset) — don't assume fixed teams or hardcoded categories.
- **Player pool (P-1518 cutover)**: joining stores `{personId, personName}` only — no team for a fresh join; recovery of an already-seated person carries their `team_id` (the session picks it up and lands in the app). Unassigned players wait in the pool; `people.team_id` is set by the host's seating/draft surface, never by the join flow. Mom/kid pairs are gone (owner decision: no `player_pairs`, no pairing triggers — kids join by name like everyone). "Leave game" signs out **locally** (confirm + clear localStorage): the person row stays — pool players remain draftable, teamed players keep their seat — and the same name resumes it.
- **Small-team flag** (`people.small_team`) is a host-only logistics marker for a team carrying someone who needs a car seat but is not a tracked player. It caps that team at 4 tracked players (5 otherwise), is invisible to players, and locks once set; a captain whose team already holds a flagged player does not see other flagged players in the draft.
- **Scores are computed live** (SUM of approved submissions + bonus awards − the live return penalty), never stored. Counted once per task per team even with multiple submitters. The scoring mechanic (P-1527) is driven by three settings: `soft_limit_minutes` (the deadline), `hard_limit_minutes`, and `max_penalty` (default 50) — submissions decay linearly from full points at soft to 0 at hard; if a return task is configured, each team accrues `round(maxPenalty × (minutesLate / (hard − soft))²)`, capped at maxPenalty. The rounded penalty can stay at 0 briefly after soft; it freezes at the eligible approved return's submission time or when the host ends the game, whichever comes first. No return task or test mode means no late penalty. Point values, decay windows, and the penalty cap are host settings, not code constants: point values are tunable **until a task has submissions** (per-task lock); all three scoring settings, plus the Frostbyte cadence (`frostbyte_interval_minutes`, default 10, 1–60; P-1586), are editable only **before the game starts** (locked once the clock begins; a full seed reset restores 10). A restart is a NEW game (owner decision): it wipes the previous game's submissions, votes, bonuses, narrator posts, and pending evidence in one transaction, behind the P-1526 export guard — the export archive is the only record.
- **Bonuses**: extensible `bonuses` table (sweep_category, manual, vote); adding one = insert a row, works mid-game. Deactivation removes the bonus's points from live and exported standings. Stored award records remain in the archive and show 0 points while the bonus is inactive. First-mover is a per-task toggle only (`tasks.first_team`, P-1527/P-1528) — `first_team` bonus rows are retired and cannot be inserted.
- **Notifications (P-1531)**: in-app alerts and unread indicators do not require push permission. Web Push is optional and uses private subscriptions, VAPID, and the `push-notify` Edge Function scheduled through Supabase Cron (`quest-push`, every 10 seconds). The opt-in prompt (`src/lib/NotificationPrompt.svelte`) never auto-requests permission, its dismissal is remembered for that game, and a build without `VITE_VAPID_PUBLIC_KEY` never offers it; iOS needs a Home Screen install first. Clock pushes (P-1619) are generic deadline/decay beats keyed per game (`deadline:<game_start>:soft-warning|soft|hard-warning`, and `game-end:<game_start>` for the hard stop shared with the ended_at trigger): important, seated-only, skipped in test mode, and never for a game that has not started. The return reminder stays a separate per-team copy that retires on an approved return. See `docs/NOTIFICATIONS.md` for deployment and device-test details.
- **Video**: ≤60s, ≤50MB, trimmed client-side before upload when over either limit (container-packet duration verified on pick and submit); trim output enforces ≤60s and ≤50MB at up to a 1920px long edge. iPhone video is uploads-only (normal file picker, no `capture` and no in-app recorder); Android mobile keeps native video capture. Photos: auto-compress via canvas, never reject for size.
- Auth: no accounts; joining is free-name by design (welcome screen → `join-person` → `join_person`), identity = `name_key`. Team codes are gone as a join mechanism (P-1518) — players join by name; `teams.join_code` survives only as host setup data.
