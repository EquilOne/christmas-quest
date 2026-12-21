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
  a minute at a time). The join and vote paths remain global-bucket
  rate-limited (below) and are similarly floodable.
- **Rate limiting (M1)**: limits are **global per minute-bucket**, stored in
  the `rate_limit` table with an atomic upsert (`consume_rate_limit` SQL
  function). `X-Forwarded-For` is client-supplied and is **never trusted** —
  no per-IP limiting exists, by design.
- **Join path (P-1517)**: `join-person` without a host code is player-facing
  and stays public, rate-limited to **30 joins/min global** inside
  `join_person` (P17RL). A name is an identity key (`people.name_key`,
  collate "C", unique, derived by `_shared/person-name.ts`); concurrent joins
  with the same name converge on one person row (resume-or-create).

## Actions

Player actions (no host code): `flag` (feed button; only flips an **approved**
submission to `flagged` — host-rejected stays rejected, C5), `submit-ballot`,
`join-person`, `submit-bug-report`, and the P-1519 trivia actions
`trivia-questions`, `trivia-review` (P-1571: a person's submitted attempt with
the key resolved; the id is client-asserted), `submit-trivia`, and
`respond-captain-offer`, plus the
P-1521 draft action `draft-pick`, and the P-1514 feed actions `toggle-like`,
`toggle-comment-like`, `toggle-emoji-reaction`, `add-comment`, and
`delete-comment` (see below).

Captain-or-host actions (P-1523): `update-team-identity` and `pickup-free-agent`.
Without an `x-host-code` header they are player actions authorized by the
captain's `personId` (identity) or `captainPersonId` (free agents). With a valid
host code they take the host path (no captain check; `pickup-free-agent` takes an
optional `teamId`, else the team with the fewest members that has a seat).

Push subscription saving follows the same gate: `save-push-subscription`
with `host: true` needs the code; `host: false` is a player action. #40 adds
a server-side deadline aligned with the client's REMAINING login time: the
client reports the code's remaining time on save and touch, the server caps
it at one hour and stamps it conservatively early by a fixed transit
allowance (10s, the client's own call timeout) so arrival delay can never
extend delivery past the login. `touch-host-push { personId, endpoint,
ttlMs }` (host code required) slides it on every successful host op, and
`push-notify` drops host-only events whose deadline has passed — so a device
whose host login ended (Lock, code TTL, or a stale-code re-gate) stops
receiving host-only alerts even if the browser never wakes to demote itself.
A missing or invalid report is immediately expired (fail-closed). Lock is
confirmed-first and forced: the panel keeps the host code (and stays
unlocked) until the server confirms the demotion, and the demotion always
round-trips the server while a subscription exists — neither the opt-in nor
the flag cache can stand in for the server's answer. The stale-code path
clears the code anyway (it is server-invalid) and ends push through the
player path; offline that demotion fails and the deadline lapses — that
residual is the aligned TTL enforcement and is surfaced to the host.

Host actions (host code required): `ping`, `reject-submission`,
`rename-team`, `clock-start` (marker-less first start only —
`force` is refused because a restart WIPES and must go through
`scoring-start`; M21 narrator claims are keyed per `game_start`, so a restart
never collides with old claims), `clock-stop`, `clock-reset` (`wipe=true` also
deletes per-game scoring data and narrator posts; `force=true` overrides the
P-1526 export guard; see below), `export-results` and
`acknowledge-results-export` (P-1526; see below), `archive-media` (P-1566;
see below), `media-zip` and its GET download route (P-1611; see below),
`set-limits`, `insert-bonus`, `update-bonus`,
`award-bonus`, `award-computed`, `close-votes`, `create-team`,
`update-team`, `delete-team` (blocked at two teams or with members, submissions,
or bonus awards; `force=true` clears the onboarding chain first — see P-1519 below),
`set-team-count` (resize the team roster to 2–8: growing adds teams with fresh
4-letter codes and unused palette colors; shrinking removes the newest teams
first, all-or-nothing under the same occupied-team guard; both directions are
REFUSED while the onboarding phase is `offers`/`draft` unless `force=true`),
`rename-person`, `delete-person`, `set-small-team` (P-1520: flips one
person's `people.small_team` flag — shapes the draft's 4-max/5-max sizing),
`create-category`, `update-category`, `delete-category`, `create-task`,
`update-task`, `delete-task`, `replace-tasks`, the P-1527 scoring actions
`scoring-start`, `set-scoring-settings`, `set-task-flags`, the P-1519 trivia actions
`start-trivia`, `close-trivia`, `get-trivia-scores`, `restart-captains`,
`trivia-progress` (P-1569/P-1574: per-player trivia completion and score,
ranked before the round closes),
`skip-current-offer` (`personId`, passes that pending offer and advances the queue), the draft actions
`start-draft`, `draft-skip`, `draft-auto-pick`, the bug-report triage
actions `list-bug-reports`, `resolve-bug-report`, `dismiss-bug-report`,
`retry-bug-report-github`, and `frostbyte-test` (P-1550: inserts one narrator
post with known-good content for the current `game_start`, so the admin panel
can check the whole Frostbyte pipeline without an LLM call; each test takes
the lowest free tick so repeated tests never collide).

### Trivia and draft stage 1: Choose captains

Captain offers have no deadline. `advance_offers()` fills openings with the
next ranked candidates after the round closes or a player passes or is skipped.
The onboarding read can also top up offers if an offered player is deleted.
Players get one choice. When there are no pending offers and nobody left to
offer, the highest-ranked unseated players become captains, even if they passed
or the host skipped their offers. A pending offer blocks auto-assignment
until the player responds or the host skips it.
`get_onboarding_state` exposes `autoCaptains`
(`{personId, teamId}[]`, from the `auto`/`system` log rows) for the host panel.
Global lock order (all writers): game_state → draft_state → trivia_attempts →
captain_offers → teams → people — resets and polls block, never deadlock.

- `trivia-questions { personId }` → starts the person's attempt idempotently
  (server wall-clock `started_at`, recorded once on first fetch, serialized
  against the close via a shared phase lock) and serves the 12 questions
  without ever touching the answer key.
- `submit-trivia { personId, answers }` → one attempt per person per cycle;
  scoring happens INSIDE SQL against the private key
  (`trivia_answer_key`: RLS deny-all, no anon grant, not in the realtime
  publication). The response includes `{status:'submitted', submittedAt, score, total}`
  with no per-answer feedback. Identical resubmissions return the same result
  even after the host closes; changed answers → 409. `get_onboarding_state`
  includes `score` and `total` only in the submitted attempt for the supplied
  person ID, and omits `rank` while the phase is `idle`. Options may be strings
  or numbers; values are compared by text.
- `respond-captain-offer { personId, accept }` → transactional accept (seats
  the captain on the lowest-seated captainless team) or pass (next ranked
  candidate is offered immediately). Returns a STATUS object, never raises
  for onboarding state: `none` (no offer), `accepted`,
  `passed`, `full` (accept raced the last empty team away).
- `close-trivia` → deterministic ranking (score desc, elapsed asc,
  submitted asc, person_id) persists into `trivia_attempts.rank`; unsubmitted
  players are never ranked or offered; the offer batch rolls BEFORE the call
  returns. When captain selection ends, `draft_order` includes only teams
  with captains, and the phase advances to `draft` if at least one can pick.
  Teams without captains stay configured but sit out the draft. The host
  can then start stage 2 and lock the pool.
- `get-trivia-scores` → host-only `scores` array of `{personId, name, rank, score, total}`,
  ordered by persisted rank. Empty before close or when nobody submitted.
- `trivia-progress` (P-1569/P-1574) → host-only `progress` array of
  `{personId, name, teamId, smallTeam, submitted, score, total, rank, place}`,
  one entry per person (seated or in the pool), ordered exactly like
  `close_trivia`'s ranking (score desc, elapsed asc, submitted asc,
  person_id) with unplayed players last. `place` is available BEFORE the host
  closes the round, `rank` fills in after it. The host panel polls it with the
  rest of the section, so a player finishing shows up without a reload.
- `trivia-review { personId }` (P-1571) → player action (no host code): the
  named person's submitted attempt resolved against the private key, one entry
  per active question with `{id, ordinal, prompt, picked, correct, isCorrect}`
  plus `{cycle, score, total}`. Refused (409) until that attempt is submitted.
  This is the only path on which the key leaves SQL — never the key table,
  never before the attempt is final. The person id is client-asserted like
  every other player action, so one player can read another submitted player's
  review; that is the accepted trust model (AGENTS.md), not a scoping bug.
- `restart-captains` → explicit recovery if no captain can be seated or
  the remaining picking teams cannot seat the whole pool: seats, offers, and attempts
  are cleared (questions kept) and trivia reopens in `idle` — everyone
  replays the round.
- Team create/delete/count changes are refused by an SQL guard while the
  phase is `offers`/`draft` OR a live game is running; `force=true` on those
  actions runs `clear_onboarding_for_team_change(p_stop_clock := true)` first
  (clock stopped, pending evidence reservations cleared, chain cleared —
  one transaction, questions kept), then the mutation proceeds — the host
  reopens the round with `start-trivia`. A missing team 404s BEFORE any
  destructive clear. A team count (or a delete) that cannot seat the current
  roster is refused by `team_count_error` BEFORE the destructive clear, with
  the reason (players, small-team count, minimum teams), so onboarding is
  never wiped behind an impossible resize. `reset_game` is the sanctioned
  full reseed and sets a transaction-local marker so the guard steps aside
  for exactly its own transaction.
- Seeding: `scripts/seed-trivia.mjs` posts `config/trivia.json` to
  `rpc/reset_trivia` — answers travel in the checked-in file (accepted
  spoiler risk for a family party) but never leave SQL at runtime.
  `reset_trivia` clears onboarding seats too (captains → null, players back
  to the pool); `reset_game` wipes the whole trivia/draft chain (seed =
  reset).

### Snake draft (P-1521)

The draft engine lives entirely in SQL (`20261230000001_draft_picks.sql`,
with P-1598 roster rules in `20270116000003_small_team_roster.sql`).
After the last captain accepts, phase `draft` means ready, not started.
`start_draft()` records `started_at`, freezes the pool and small-team flags,
and shuffles `draft_order` once. Captains are already seated; later joiners
are free agents and never block completion. Only teams in `draft_order`
contribute capacity. The cap follows the seated player with `people.small_team`,
not `draft_order.initial_small_team`. The order determines snake positions (1-2-3-3-2-1
repeating). `draft_state` publishes the 0-based `current_pick_index`,
resolved `current_team_id`, and monotonic `turn_seq`.

Turn actions require the observed `turnSeq`; `stale_turn` returns HTTP 409
with `code` and `currentTurn` (including the new sequence). The host actions
act on the current turn at execution, but never retarget a stale request.
There is no server turn timeout for this event: the host uses skip or
auto-pick to handle stalls. Revisit a timeout after the event.

- `draft-pick { personId, pickPersonId, turnSeq }` (player action): the captain's
  session `personId` is the caller. SQL checks phase, turn,
  pool membership, capacity 5/4 (a team holding a `small_team` player caps
  at 4; captains count and are never draftable), at most one Small-team
  player per team, and
  completion feasibility (a pick that would strand someone is refused) in
  one transaction, then logs the pick, seats the player, and advances the
  turn — auto-skipping teams with no legal pick (actor `system` in
  `draft_log`). Other rule codes: `not_turn`, `full`, `flagged_spread`,
  `would_strand`, `not_in_pool`, `already_drafted`, `wrong_phase`.
  The flag is host logistics only (P-1618): no player-facing surface labels
  it, and the pick list drops flagged candidates from a captain whose team
  already holds one. That filtering is convenience; this check is the
  authority.
- `start-draft` (host): returns the shuffled `draftOrder` and first legal
  turn; repeat calls while active do not resnapshot or reshuffle. If the pool
  cannot be seated, `would_strand` rolls back the start.
- `draft-skip { turnSeq }` (host): passes the turn, logged `skip`/`host`.
- `update-team-identity { teamId, name, mascotKey, color, personId? }`: name 1–40
  characters after trim, mascot from the shared catalog, color from the 8-color
  palette. Allowed at any time. Captain-only without a host code (403 otherwise).
- `pickup-free-agent { personId, captainPersonId? | teamId? }`: only after the
  draft completes (`wrong_phase` otherwise). Seats an unassigned person that is
  not in the draft pool. Caps: 5 seats, or 4 when the team or the person is a
  `small_team`. A second Small-team player is not eligible for the team.
  Codes: `full`, `already_seated`, `in_draft_pool`.
- `create-team`, `update-team`, and `rename-team` (host): colors must be one of the
  8 identity palette colors and names 1–40 code points, the same rules as
  `update-team-identity`. `update-team` can no longer clear a name. `create-team`
  without a name labels the team by its mascot (`TEAM_MASCOT_LABELS`).
  The same skip sweep scans at most two snake rounds. If no team has a
  legal pick after that, use `restart-captains`.
- `draft-auto-pick { turnSeq }` (host): drafts the first legal player
  (`created_at`, then `id`), logged `auto`/`host`. If none is legal, returns
  409 `no_legal_pick`; use `draft-skip` to advance.
- `set-small-team { personId, small }` (host): available before draft start.
  Once started, flags are frozen and changes return 409. Captains are set
  only by trivia offers/auto-assignment and the draft; there is no manual
  appointment action. `delete-person` cannot remove a captain or member of
  the active draft pool. To change these, first use `restart-captains`.
- Completion: when every pool player is seated the phase flips to
  `complete` with a `complete` log entry; the pool snapshot is kept for
  audit. `restart-captains`, `reset_trivia`, and `reset_game` clear the
  pool with the rest of the chain.

### Player-facing contracts

- `join-person { name }` (P-1517): resume-or-create on the identity key.
  Normalizes through `_shared/person-name.ts` (NFKC, whitespace collapse,
  1–40 code points, allowlist — rejected shapes never reach the DB), then
  `join_person(p_name, p_name_key)` returns `{ personId, name, teamId,
created }` — `teamId` is the person's current team (null for a fresh
  join: pool players wait for the host draft; P-1518 removed the
  claim-player seating bridge).
- `submit-ballot { personId, picks: [{ bonusId, submissionId }] }` (P-1529):
  the only write path onto `bonus_votes`/`vote_ballots` (anon has no grants
  there). One ballot per player, final: `public.submit_ballot` refuses a second
  one, so there is no "change your vote" step. It requires the host's ballot
  switch (`game_state.votes_open_at`), a seated voter, exactly one pick per
  votable task that has an entry the player may pick (no skipping), approved
  entries on the bonus's own task, and never the player's own team. Errcodes:
  `P17VO` (voting is not open), `P17VB` (ballot rejected — own team, missing
  pick, duplicate task, unknown vote, already submitted). The team-count gate
  from the earlier spec is gone; `vote_is_open(p_bonus)` now just reports the
  open switch plus the bonus being an active non-judged vote on a votable task.
- Seating (P-1518 cutover): `claim-player` is gone. `people.team_id` is set
  by the host's seating/draft surface under the service role; the join flow
  never writes it.
- Feed engagement (P-1514): `toggle-like { personId, submissionId }` returns
  `{ liked, count }` and flips the caller's like (one per person per
  submission; the submission row is locked so concurrent toggles serialize).
  Use the returned `liked` — a toggle is not idempotent, so a retried request
  flips it back.
  `add-comment { personId, submissionId, body }` trims the body, requires
  1–500 characters, and returns the stored comment row.
  `delete-comment { personId, commentId }` deletes only the caller's own
  comment (`403` otherwise; `404` when missing). `toggle-comment-like
{ personId, commentId }` is the same flip contract for a comment like.
  P-1551 adds post emoji reactions: `toggle-emoji-reaction
{ personId, submissionId, emoji }` returns `{ emoji, counts }` where `emoji`
  is the caller's resulting emoji (`null` when toggled off) and `counts` is
  the post's per-emoji tally ordered count desc then first-created. One
  reaction per person per post; the same emoji deletes it, a different one
  replaces it, and an emoji outside the fixed set is a `400` before any SQL
  runs. Likes, comments, and reactions bind to `person_id`, never a name, and
  never affect scoring. Limits are per person: 60 likes/min, 60 reactions/min,
  20 comments/min, 60 comment deletes/min.

### Host validation contracts

- `clock-start { softLimitMinutes?, hardLimitMinutes? }` (P-1503):
  starts the clock (requires `game_start` null). `force` is refused with 409:
  restarts wipe and live only in `scoring-start` (P-1527). Optional limits are validated exactly like `set-limits` (pair must be
  provided together) and applied in the **same atomic update** as the fresh
  `game_start` — a restart **carries limits** (P-1503 host decision): the DB
  trigger permits limit changes only when `game_start` itself changes, is
  null, or is being cleared. Omitted limits keep the previous values. The
  host panel's restart control exposes these fields prefilled with the
  current values and omits them unless the host changes both.
- `clock-stop`: `host_clock_stop()` records `ended_at` once and advances the
  endgame in the same transaction. The service-role `refresh_game_notifications()`
  uses the same transition on reaching the hard limit and records the actual
  deadline, not the time the cron is observed. `ended_at` closes submissions
  and freezes decay and the late-return penalty. `results_finalised_at` is
  separate: it records completion of vote awards and unlocks the winner banner
  and results archive.
- `clock-reset { wipe?, force? }` (P-1526 guard, P-1517 round 2): clears the
  clock back to "not started" through the se-definer `host_clock_reset` —
  guard, clock clear, and pending-evidence invalidation land in ONE
  transaction. Pending evidence reservations (`evidence_intents`) are
  invalidated on EVERY reset, so a prior-game reservation can never produce a
  new-game submission. After the clock stops, resetting or restarting while
  voting is pending returns **409** `results_not_finalised` unless forced.
  When results were not exported (`results_exported_at` null or older than
  `results_finalised_at`), or when the archive
  no longer matches the acknowledged `results_fingerprint`, the reset refuses
  with **409 / P17IX** unless `force: true`. The 409 carries
  `code: "results_not_exported"`. The fingerprint check runs under a share-row
  exclusive lock on the archive tables, so a concurrent write cannot slip in
  between the check and the wipe. Both paths clear the finalisation timestamp
  and ballot switch (`game_state.votes_open_at`), `vote_ballots`, `bonus_votes`, `vote_decisions`,
  and the awards from those decisions. `wipe=true` also deletes the remaining
  awards, submissions, media rows, and narrator posts in the same transaction.
  Setup data (teams, roster, tasks, bonuses) and `bug_reports` survive.
- `export-results` (P-1526): calls the service-role `export_game_results()` RPC
  and returns `{ ok, action, results }`. Both export and acknowledgement
  return **409** `results_not_finalised` before finalisation.
  `results` is the archive document
  (`schema_version: "1"`, raw rows, `fingerprint`; see AGENTS.md "Results
  archive"). The export stamps nothing. `results.scoreboard` is recomputed from
  the archive by `_shared/results.ts` (`scoreboardFor`). If that recomputation
  fails, the archive still ships with `scoreboard: null` and `scoreboard_error`.
- `acknowledge-results-export { fingerprint }` (P-1526): called by the client only
  after the archive file has been handed to the browser. The RPC recomputes the
  archive under the clock lock and stamps `game_state.results_exported_at` and
  `results_fingerprint` only if the fingerprint matches. A mismatch is
  **409** with `code: "results_changed"` and stamps nothing. The fingerprint is
  an md5 of the archive document, minus `exported_at` and `fingerprint`.
- `archive-media` (P-1566/P-1567): sweeps the `images` and `media` buckets into
  one dated folder and returns the download list. Everything outside
  `archive/` is moved, its path preserved:
  `evidence/<submissionId>/photo.jpg` becomes
  `archive/<YYYY-MM-DD>T<HHMM>Z/evidence/<submissionId>/photo.jpg`. The sweep
  is storage-only (no DB rows read or written), so it also backfills orphans
  from earlier games and aborted uploads, and it stays correct after the reset
  wipe has dropped the media rows. **It refuses while the clock runs or ballots
  are open** (409 `game_running` or `results_not_finalised`): moving evidence
  breaks the feed and ballot URLs. The
  internal reset/restart sweeps bypass this check because they run after their
  transaction has cleared the clock. Idempotent by construction: each move
  empties its source, so a second call moves nothing and reports the newest
  existing folder. Response:
  `{ ok, action, folder, moved, failed, files }` where `files` is the objects
  of the reported `folder` only (`bucket`, `path`, `size`, `contentType`) —
  earlier games' archive folders are never listed. `folder` is null when
  nothing was archived; when nothing needed moving it is an existing folder,
  preferring a stamp both buckets hold so the list cannot drop a bucket.
  **Partial failures never fail the call**: a missing, rejected, or
  half-uploaded object lands in `failed` with the storage error, the rest of
  the sweep continues, and the object stays where it was for the next run.
  A folder too deep to list is reported in `failed` instead of being skipped
  silently. There is no bulk move in Storage, so it is one `move` per object
  (five in flight).
  `reset-game`, `clock-reset` with `wipe=true`, and a `scoring-start` restart
  (`force=true`) run the same sweep AFTER the SQL transaction commits and
  return its summary as `media`; a sweep failure there is reported in that
  field and never turns a successful reset into an error. A refused reset
  (P17IX, 409) sweeps nothing, so live posts keep their evidence. Media is not
  part of the results archive and is not covered by the P-1526 guard: the
  guard protects the JSON record of the game.
- `media-zip { folder }` (P-1611): the plan behind the ONE media download. It
  re-lists the archived folder, refuses a folder that is not an
  `archive/<YYYY-MM-DD>T<HHMM>Z` stamp (**404** `Unknown archive folder`) or
  one with no objects (**404** `No archived media in that folder`), and
  returns `{ ok, action, folder, filename, files, failed }`. `filename` is
  `christmas-quest-media-<stamp>.zip`; `files` includes each object's
  `entryName` in the ZIP; `failed` are the folders the listing could not read.
  Host-only, like every non-player action. The panel calls it
  before the download so a broken archive is reported in the panel instead of
  replacing it with an error page.
- `GET /host-op?action=media-zip&folder=…` (P-1611): the download itself, one
  response for the whole folder. It streams a ZIP built on the fly from the
  archived objects, with every file at the root. Each plan looks up the
  folder's submission labels in one query. Where available, the name is
  `<team>-<task>-<person>-<8-char submission ID>.<ext>`. If the submission
  is gone, it uses `<original stem>-<8-char submission ID>.<ext>`; legacy
  files without a submission ID use their basename. Name parts are
  lowercased with accents stripped and non-alphanumeric runs replaced by
  dashes. Collisions get `-2`, `-3`, and so on before the extension.
  Extensionless videos get a type extension when known. The response comes
  with `Content-Disposition: attachment; filename="christmas-quest-media-<stamp>.zip"`.
  **No host code**: a download started from an anchor is a plain navigation,
  so it cannot carry a header, and the archived media is already public (the
  panel's per-file fallback links point straight at the public bucket URLs).
  Same trust model as the buckets themselves. Entries are STORE (no deflate:
  photos and videos are already compressed) with data descriptors, one object
  in memory at a time, so a few hundred MB of evidence costs one object of
  server memory and nothing on the phone — and no ZIP object is ever written
  back to a bucket, which is what keeps it working past the 50 MiB per-object
  storage cap. **A failed object never aborts the archive**: it is skipped,
  logged, and listed in a `failed-files.txt` entry at the root, so the host
  still gets every file that could be read. No Zip64: archives stay under
  4 GiB. The results JSON export is untouched and stays a separate file.
- `set-limits { softLimitMinutes, hardLimitMinutes }` (P-1503): allowed only
  while `game_state.game_start` is null — the update is filtered on
  `game_start IS NULL`, so a started clock returns **409** ("Time limits are
  locked once the game starts"). To change limits mid-cycle, restart via
  `scoring-start` with the new limits. A `BEFORE UPDATE` trigger on
  `game_state` (`lock_time_limits_once_started`, migration 20261224000001) is
  the backstop for writes that bypass these actions, and a second trigger
  (migration 20261224000002) blocks deleting (or truncating) the `game_state`
  row — a delete-and-reinsert would otherwise reset `game_start` and bypass
  the lock. Point values are editable until a task has submissions (a
  task with submissions is frozen — 409 from `update-task`); teams,
  categories, and bonuses stay editable anytime.
- The `open-votes` host action was removed. `clock-stop` and automatic
  hard-limit expiry both call the internal SQL `open_votes()` to activate
  one non-judged round per votable task: the newest active explicitly
  configured vote bonus in insertion order, or the automatic 10-point
  bonus if none is active. These choices stay on the ballot through
  finalisation. An explicit bonus added during voting can only replace
  the award on a future ballot. If any task has at least two eligible submissions it
  sets `votes_open_at` and queues the sticky "Voting is open" alerts.
  Otherwise it awards single entries and finalises without opening a ballot.
- `submit_ballot()` takes the clock row's write lock before validating and
  recording picks. The second of two concurrent ballots sees the first commit
  and finalises if no seated player lacks a ballot. A player who has no
  eligible picks submits an empty ballot; it is not a way to skip a pick.
- `close-votes`: awards every open round in one transaction, clears the
  switch, and stamps `results_finalised_at`. The host can finalise at any
  time during voting and must do so if anyone abstains; there is no timeout.
  Plurality wins; ties use `config.tiebreak` (`earliest` default /
  `latest`), then submission ID. A task with exactly one eligible entry is
  auto-awarded (the owner's call for a ballot with no real choice); a task with
  no eligible entries awards nothing. Each round's result comes back in
  `results[]`, and the previous vote award is superseded, never stacked.
- `close_vote(p_bonus, p_round)` / `reopen_vote(p_bonus, p_round)` remain
  callable per bonus (service role) for a single round. They are the
  test-fixture path for a second round on
  one bonus (`tests/results-export.sql`, `tests/test-mode.sql`) — no client
  caller, and `reopen_vote` survives only because those fixtures need it.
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
  may be `earliest` or `latest`. The task must be votable unless the host
  judges the bonus. A bonus selected for the current ballot cannot change
  config, rule type, or active state while the ballot is open.
- `update-bonus { active }` (host panel deactivate/reactivate): a deactivated
  bonus refuses new stored awards (`record_awards` fails), removes its live
  sweep points, and pays its existing stored awards 0 points in the live
  scoreboard and the exported recompute — the `bonus_awards` rows themselves
  stay in the DB and archive. A votable task whose only explicit vote bonus
  is deactivated falls back to the automatic 10-point vote bonus on the
  ballot.
- **Deployment**: recreate the hosted database; in-place migration is not
  supported. `20270119000008_one_vote_bonus_per_task.sql` refuses to run on
  an open ballot: choosing a new bonus per task could discard picks already
  cast against the old bonus IDs. Finalise voting on the old schema first.
  Applying the migration in place after finalisation changes archived bonus
  rows and invalidates the acknowledged results fingerprint for games with
  bonuses. Export and acknowledge a fresh results JSON before resetting.
- `update-task { taskId, patch }` (C15/C9): patch keys are validated
  (`title`, `category` must exist, `difficulty`, `points` int 0–1000 — sent
  explicitly only when the host overrides the difficulty-snapped value — and
  optional `lat`/`lng` and boolean `votable` and `first_team`). A task with
  submissions is frozen: the clean 409 comes from this function; the DB
  trigger is the backstop. The seeded return task's role is not editable.
- `rename-person { personId, name }` (P-1517, owner amendment #1): allowed
  only BEFORE the game starts — `rename_person` updates `name` and
  `name_key` atomically from one shared normalization; a taken key is a 409,
  and the rename is hard-blocked (P17IM, 409) once the clock starts. There
  is no other rename path: `guard_person_identity` rejects every direct
  name/name_key write, service_role included.
- `replace-tasks` (M25): validated, then executed by the `replace_tasks(jsonb)`
  SQL function — **one transaction**; any failure rolls back the whole call.
  Frozen tasks (with submissions) must be included verbatim; changing or
  omitting one is a clean 409. Include the seeded return task by its current
  title; `is_return` can be omitted or echoed unchanged.

### Scoring mechanic (P-1527)

- `scoring-start { force?, bypassExportGuard?, softLimitMinutes?,
hardLimitMinutes?, maxPenalty?, startLat, startLng, startAccuracy? }` — the
  clock start **with the start marker**: `startLat`/`startLng` are required
  (the host phone's position, captured client-side before the call; a failed
  capture blocks the start in the host UI, so the server never invents a
  marker). Optional limits and `maxPenalty` apply in the same atomic update as
  the fresh `game_start`. Valid ranges: lat ±90, lng ±180, accuracy 0–50000,
  soft/hard integers with soft < hard ≤ 600, maxPenalty 0–1000. A stale clock
  returns 409. `clock-start` remains for marker-less callers but **refuses**
  `force`: every restart goes through this action.
- **Restart = wipe (owner decision, H1)**: `force: true` starts a NEW game.
  One se-definer call (`host_game_restart`) checks the P-1526 export guard,
  deletes submissions + media rows, bonus votes/awards, vote decisions,
  narrator posts, and pending evidence reservations, then sets the fresh
  clock/marker/settings and clears `results_exported_at`/fingerprint — all in
  one transaction. The previous game survives only in the exported archive,
  so an ended, unexported (or changed-since-export) game returns
  **409 / `results_not_exported`** unless the host explicitly sends
  `bypassExportGuard: true` (the UI offers that only after naming what is
  lost). Setup data (teams, roster, tasks, bonuses) is never touched.
- `set-scoring-settings { softLimitMinutes, hardLimitMinutes, maxPenalty }` —
  the same validation, allowed only while `game_start` is null (409 once the
  game starts; the same `lock_time_limits_once_started` trigger covers
  `max_penalty`).
- `set-task-flags { taskId, firstTeam }` sets `tasks.first_team` (20% first-approved
  award). It cannot be enabled for the return task and is frozen after a task
  has submissions (409).
- `reset_game` requires exactly one `is_return: true` task in the seed.
  The seeded return task cannot be deleted or reassigned. `is_return` makes
  `link_uploaded_evidence` validate the submission
  GPS against the start marker (150 m, `haversine_m`); a mismatch, missing
  GPS, or missing marker lands the submission as `flagged` — never rejected
  silently, so the host's flag review is the escape hatch. `first_team` is
  scored live from the earliest APPROVED submission (never stored) whose
  decayed value is still above 0. Players cannot `flag` a return-task
  submission (409) — it is the penalty clock, so it is host-reviewed only.
  The return task's own `tasks.lat`/`tasks.lng` are informational; validation
  always uses `game_state.start_lat`/`start_lng` (the host phone at start).
- **Export (P-1526)**: `results_archive()` carries `max_penalty` and the
  start marker in its `game` object, and task rows ride `to_jsonb` (so
  `is_return`/`first_team` are included). The recomputed `scoreboard` adds
  each task line's decayed points/minutes and each team's `latePenalty`;
  a pre-P-1527 dump without `max_penalty` scores with the seeded default 50.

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
