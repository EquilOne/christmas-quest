# host-op Edge Function

Holds the service-role key and the `HOST_CODE` secret. The static bundle never
contains either — the host panel authenticates by sending the host code in the
`x-host-code` header, which this function compares against the secret.

## Trust rules (review findings M1/M2/C4)

- **Host code strength**: choose a code of **≥12 characters** (mixed case +
  digits). It is the only barrier on every host action.
- **Host-code lockout (M2, redesigned per re-review #13)**: buckets are
  **per browser instance** (`x-host-instance` id sent by the client) in the
  `host_lockout` table. The code is compared **first** — a correct code always
  succeeds (**exempt-success**) and clears its bucket, so bad attempts from
  elsewhere can never lock the real host out. Wrong attempts increment an
  **atomic** counter (`record_host_failure`: one
  `INSERT … ON CONFLICT … RETURNING` statement, no read-then-write race) with
  **exponential backoff** after **20 failures** (doubling, capped at 10
  minutes), and the counter **auto-expires after 10 clean minutes**.
- **Residual DoS exposure (documented honestly)**: the bucket key is
  client-supplied and untrusted — it only partitions buckets, it does not
  authenticate anyone. An attacker can rotate fake instance ids to evade the
  per-instance backoff; the **global 120 coded requests/min** cap
  (`host-code-requests` in `rate_limit`) is what actually bounds brute force
  (a ≥12-char code at ~2 guesses/s is infeasible, but the cap is a shared
  bucket: a flood of host-shaped requests can delay the host panel for up to
  a minute at a time). The free-name and vote paths remain global-bucket
  rate-limited (below) and are similarly floodable.
- **Rate limiting (M1)**: limits are **global per minute-bucket**, stored in
  the `rate_limit` table with an atomic upsert (`consume_rate_limit` SQL
  function). `X-Forwarded-For` is client-supplied and is **never trusted** —
  no per-IP limiting exists, by design.
- **Free-name join path (C4 — accepted trust decision)**: `create-person`
  without a host code is a player-facing feature and stays public, but ONLY
  when the request includes an existing `joinCode` and
  `game_state.allow_free_names` is true, and is rate-limited harder
  (**5/min global**). Accepted risk: anyone can create roster names while the
  flag is on; the host can turn it off mid-game and delete stray people.

## Actions

Player actions (no host code): `flag` (feed button; only flips an **approved**
submission to `flagged` — host-rejected stays rejected, C5), `cast-vote`,
`claim-player`, and free-path `create-person`.

Host actions (host code required): `ping`, `reject-submission`,
`set-captain`, `rename-team`, `clock-start` (`force` restarts; M21 narrator
claims are keyed per `game_start`, so a restart never collides with old
claims; may carry new `softLimitMinutes`/`hardLimitMinutes` applied atomically
with the fresh `game_start`), `clock-stop`, `set-limits`, `insert-bonus`, `update-bonus`,
`award-bonus`, `award-computed`, `close-vote`, `reopen-vote`, `create-team`, `update-team`,
`delete-team` (blocked with members, submissions, or bonus awards), `set-team-count`
(resize the team roster to 1–8: growing adds teams with fresh 4-letter codes and
unused palette colors; shrinking removes the newest teams first, all-or-nothing
under the same occupied-team guard), `create-person`,
`update-person`, `delete-person`, `create-pair`, `delete-pair`,
`create-category`, `update-category`, `delete-category`, `create-task`,
`update-task`, `delete-task`, `replace-tasks`, `set-free-names`.

### Player-facing contracts

- `cast-vote { bonusId, submissionId, voterKey }` (C2): the only write path
  onto `bonus_votes` (anon INSERT/UPDATE policies were removed). Validates the
  bonus is a **vote** bonus and still **active** (closed → 409), the
  submission exists and is approved, and the voter's team differs from the
  submission's team. Upsert on `(bonus_id, voter_key)` — changing your vote
  replaces it, recorded at server `now()`.
- `claim-player { personId, teamId, joinCode? }` (C3): the only write path to
  `people.team_id` (anon column grant revoked). Atomic claim: the UPDATE
  requires `team_id IS NULL`, so races resolve to one winner (loser gets 409).
  Resume (same person + same team) returns `resumed: true`. A seated person
  can only be moved by a host via the host panel (service role). `joinCode`
  is optional but validated against the team when present.

### Host validation contracts

- `clock-start { force?, softLimitMinutes?, hardLimitMinutes? }` (P-1503):
  starts the clock (requires `game_start` null) or force-restarts an ended
  game. Optional limits are validated exactly like `set-limits` (pair must be
  provided together) and applied in the **same atomic update** as the fresh
  `game_start` — a restart **carries limits** (P-1503 host decision): the DB
  trigger permits limit changes only when `game_start` itself changes, is
  null, or is being cleared. Omitted limits keep the previous values. The
  host panel's restart control exposes these fields prefilled with the
  current values and omits them unless the host changes both.
- `set-limits { softLimitMinutes, hardLimitMinutes }` (P-1503): allowed only
  while `game_state.game_start` is null — the update is filtered on
  `game_start IS NULL`, so a started clock returns **409** ("Time limits are
  locked once the game starts"). To change limits mid-cycle, restart via
  `clock-start` with the new limits. A `BEFORE UPDATE` trigger on
  `game_state` (`lock_time_limits_once_started`, migration 20261224000001) is
  the backstop for writes that bypass these actions, and a second trigger
  (migration 20261224000002) blocks deleting (or truncating) the `game_state`
  row — a delete-and-reinsert would otherwise reset `game_start` and bypass
  the lock. Point values are editable until a task has submissions (a
  task with submissions is frozen — 409 from `update-task`); teams,
  categories, `allow_free_names`, and bonuses stay editable anytime.
- `close-vote { bonusId, round }`: atomically records the result and replaces
  the previous award, or removes it from scoring when no votes are eligible.
  Plurality wins; ties use `config.tiebreak` (`earliest` default / `latest`),
  then submission ID. Retrying the same closed round returns its stored result.
- `reopen-vote { bonusId, round }`: opens the next round without changing the
  prior score or clearing ballots. `round` is the bonus's current `vote_round`;
  stale requests cannot close or reopen a later round.
- `award-bonus` / `award-computed` (C12): validate the submission is
  **approved**, belongs to the **award's team**, the bonus rule type matches
  (vote bonuses can only award their own task's submissions; sweeps are never
  stored — DB trigger backs this), and the **first_team winner cap** —
  CANONICAL task_ids semantics (#10): with `task_ids` configured there is ONE
  winner per entry (earliest non-already-winning team, teams dedupe across
  entries), so the stored-award cap is `task_ids.length`; without `task_ids`
  the cap is `config.n` (default 1). The client scoreboard computes and
  displays exactly these counts (vendored `_shared/bonuses.ts` documents the
  same rule).
- `insert-bonus` / `update-bonus` for vote bonuses (M9): `config.task_id`
  must exist in `tasks`, `config.judged` must be a boolean, `config.tiebreak`
  must be `earliest` or `latest`.
- `update-task { taskId, patch }` (C15/C9): patch keys are validated
  (`title`, `category` must exist, `difficulty`, `points` int 1–1000 — sent
  explicitly only when the host overrides the difficulty-snapped value — and
  optional `lat`/`lng`). A task with submissions is frozen: the clean 409
  comes from this function; the DB trigger is the backstop.
- `update-person` (M11): renames are blocked (409) unless the person has no
  submissions AND no votes (`voter_key` stores the name).
  `player_pairs` references people by **id**, so renames never break pairs.
- `replace-tasks` (M25): validated, then executed by the `replace_tasks(jsonb)`
  SQL function — **one transaction**; any failure rolls back the whole call.
  Frozen tasks (with submissions) must be included verbatim; changing or
  omitting one is a clean 409.

## Deploying secrets

Set the host code (shared secret typed into the host panel) and deploy:

```sh
supabase secrets set HOST_CODE=<choose-a-code-≥12-chars>
supabase functions deploy host-op
```

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected into the function
runtime by Supabase automatically — never put them in the repo or client code.

## Local env setup

**Important:** CLI v3 `supabase functions serve` serves ALL functions, and a
per-function `--env-file` only applies to the named function — other functions
(e.g. Frostbyte) would start with their secrets unset. Keep **one combined env
approach**: put ALL function vars (`HOST_CODE`, `OPENROUTER_API_KEY`,
`OPENROUTER_MODEL`, …) in a single `.env` at the `supabase/` level:

```sh
supabase start
supabase functions serve --env-file ./supabase/.env
```

If you truly need different vars per function, serve each one explicitly with
its own `--env-file` (e.g. `supabase functions serve host-op --env-file
./supabase/functions/host-op/.env` in one terminal) rather than relying on one
serve call to cover everything.

`.env` is gitignored — put local secrets only in it. The local service-role
key comes from `supabase status` (well-known in local docker; still never commit).
