# Frostbyte — narrator Edge Function

Narrator bot (Linear P-1451, hardened per P-1453, split per P-1608). Two kinds
of post, both rendered as Frostbyte cards in the feed:

- **Deterministic** (no LLM, no API key): ten minutes before the soft limit,
  ten minutes before the hard stop, and the game-end notice. The content is
  fixed for the game — limits, decay window, penalty cap — so it is rendered
  from `game_state`.
- **LLM**: standings every configured number of game-clock minutes
  (`game_state.frostbyte_interval_minutes`, host setting, default 10, 1-60;
  P-1586), first-place changes, the halfway beat (elapsed ≥ soft / 2,
  state-of-game commentary) and a game-over wrap-up (`tick: "over"`, stored as
  tick 0). Degrades silently without `OPENROUTER_API_KEY`.

## Invoke

```
POST { "tick": "watch" }
```

The payload is **only** `{ tick }`. Standings are computed server-side (C6,
re-review #21): the function reads teams/tasks/submissions/bonuses/awards with
the service role — **keyset-paged** (`_shared/paged.ts`), so no server
max-rows cap can truncate the inputs (#22) — and scores them with the
**VENDORED canonical client modules** (`_shared/scoring.ts` +
`_shared/bonuses.ts`, copied from `src/lib` — keep in sync, see their header
comments). That guarantees identical numbers with the client scoreboard,
including voided-award handling and full microsecond timestamp ordering; the
old hand-ported mirror (which drifted: 160/85 vs the client's 135/60) is
gone. Any client-sent `standings` field is still ignored — untrusted payloads
never reach the prompt (C6/C18).

## Scheduler (tick-watch)

`{ tick: 'watch' }` makes the function self-sufficient: it computes the elapsed
game minute from server time, posts whatever is due, and returns. Two drivers
call it, and either one alone is enough:

- **`push-notify` cron** (primary): the `quest-push` pg_cron job already runs
  every 10 seconds and already refreshes the clock, so it also POSTs
  `{ tick: 'watch' }` here with the service-role key while the game clock is
  live (and for 30 minutes after the end, so the closing posts can retry).
  No host panel, no browser, no LLM key needed. See `docs/NOTIFICATIONS.md`.
- **Host panel** (secondary): an unlocked panel invokes the watcher every 30s.

Both can race; every post is claimed through a unique index, so a reminder or
a tick is published exactly once.

Order inside one watch: deterministic reminders, then (when the game has
ended) the wrap-up, then the one-off halfway post, then the highest
due-but-unposted interval tick, then a lead change. The halfway beat goes
ahead of the periodic ticks so a catch-up backlog cannot starve it.

In a timed game, only ticks strictly below the hard limit are eligible, even
when the watcher catches up late. At the default 10-minute interval a
90-minute hard limit allows 8 periodic posts plus the wrap-up (9 LLM calls
without retries); a custom interval posts at its own multiples and stops at
the last multiple below the bound.
Test mode ignores the hard limit but schedules only through minute 120
inclusive: two hours covers an ordinary rehearsal and limits catch-up even if
a test game is left running overnight. After minute
120, the watcher can still finish missed ticks from that window, but no new
periodic ticks become due. The wrap-up still fires when the host ends the game.

## Deterministic schedule (P-1608)

| Post         | Fires when                                     | Key            | Tick |
| ------------ | ---------------------------------------------- | -------------- | ---- |
| soft warning | soft − 10 ≤ elapsed < soft (only if soft > 10) | `soft-warning` | -102 |
| hard warning | hard − 10 ≤ elapsed < hard (only if hard > 10) | `hard-warning` | -103 |
| game end     | `ended_at` is set                              | `game-end`     | -104 |

A warning fires only while its window is still open: a watcher that was down
for the whole window skips it rather than announcing a deadline that has
already passed. Content comes from `limitsFromRow` (the same validated limits
the scoreboard uses) plus whether a return task exists and the penalty cap, so
the numbers in the copy cannot disagree with the scoring mechanic.

## Halfway (LLM)

The halfway beat fires at `elapsed ≥ soft / 2` — the first moment the board can
start moving backwards — but its body is **state-of-game commentary**, not
fixed copy: the prompt gets the server-computed standings plus the decay
window, and the reply follows the shared system prompt (2-3 sentences, no
markdown, at most one emoji). Key `halfway`, tick -101, claimed through the
same `(game_start, kind, event_key)` index as the other event posts, so it
posts exactly once per game however many drivers race. An existence read gates
the claim, so the 10-second cron stops re-attempting the key once the row
exists. Without `OPENROUTER_API_KEY` the beat is silent — there is no
deterministic fallback line. A halfway row left by the old deterministic
version keeps its key and suppresses a second post.

## Lead changes (LLM)

First place is checked on every watch that has no interval tick waiting. A
change posts once, debounced to one post per 5 minutes: a change inside the
window is announced when the window closes, and only if the new leader still
leads. A tie at the top is not a lead. The key is
`lead:<team id>:<clock minute>`, so a team that takes the lead back later gets
a fresh key while the same change can never post twice. Requires the API key;
without it nothing is posted and no claim is taken.

## Secrets / env

| Var                   | Purpose                                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OPENROUTER_API_KEY`  | OpenRouter key (Supabase secret). Missing → `{"ok":false,"error":"not configured"}`, graceful — the app skips silently. Checked BEFORE claiming a tick, so the tick stays open for when the key lands. |
| `OPENROUTER_MODEL`    | Model id, default `google/gemini-3.8-flash`.                                                                                                                                                           |
| `OPENROUTER_BASE_URL` | **Test hook.** Overrides the API origin (default `https://openrouter.ai/api/v1`) so verification can mock the endpoint. Do not set in production.                                                      |

## Semantics

- **Server-side standings**: never trust client payloads; the prompt is built
  from DB state only. The standings block is bounded by **characters, not team
  count** (M20) — extra teams truncate with a "+N more" line.
- **Idempotency**: the function claims an LLM post by inserting a
  `narrator_posts` row (with the current `game_start`) BEFORE the LLM call.
  Tick-keyed posts use the unique index on `(tick, game_start)`; event posts
  (halfway, reminders, lead changes) use `(game_start, kind, event_key)`
  (`20270117000001_frostbyte_events.sql`). Racing callers resolve
  deterministically — the winner generates, losers get
  `{"ok":true,"skipped":true}` (M21: claims are keyed per game, so a clock
  restart gets a fresh namespace; `clock-start force` is the restart entry
  point in host-op). Deterministic reminders are inserted complete in one
  statement, so they need no claim at all: a duplicate key is a 23505 and
  nothing else happens.
- **Stale claims (M18)**: a claim row with an empty body older than 5 minutes
  is recyclable — deleted and re-claimed — so a crashed generator never
  suppresses a tick. Rollback of any post-claim failure covers the "winner
  failed" case; the skip-suppression window is what the 5-minute recycle
  handles.
- **Claim rollback**: any failure after claiming (rate limit, LLM error, DB
  update failure) deletes the claim row so the tick can be retried later. An
  LLM error posts nothing — no canned fallback lines; the next tick still
  tries.
- **OpenRouter responses**: the request uses a 1024-token completion budget
  and `reasoning: { effort: "low" }` to leave room for the post. Only a choice
  with `finish_reason: "stop"` and non-empty text up to 600 characters after
  trimming can be posted. A top-level or first-choice error rejects the response
  even on HTTP 200.
- **Validation**: use `"watch"`, `"over"`, or a positive safe integer multiple
  of the configured interval (default 10; a null/out-of-range row value falls
  back to 10). Direct numeric calls require a running game and that the elapsed
  clock (server time) has reached the tick; the scheduler limits apply only
  to `"watch"`. `"over"` requires `ended_at` and is stored as tick 0. Existing
  rows from the old cadence stay in the feed, and shared ticks are not reposted.
- **Abuse limit**: in-memory, >1 LLM attempt per post key per 10s → 429
  (bounding retry bursts; the unique indexes are the durable guard).

## Local verification

Run the controlled-clock integration tests with stubbed Supabase and
OpenRouter. `frostbyte.integration.test.ts` covers the interval cadence and
claims; `frostbyte.events.test.ts` covers the deterministic reminders (no API
key), the halfway LLM beat (posted once with the real standings, silent with no
key) and lead-change debouncing:

```sh
mise exec -- deno test --allow-env --deny-net --config supabase/functions/deno.json --no-lock supabase/functions/frostbyte
```

`supabase functions serve frostbyte` with a mock OpenRouter:

```
OPENROUTER_API_KEY=test OPENROUTER_BASE_URL=http://127.0.0.1:8999/v1 \
  supabase functions serve frostbyte
```

Mock returns `{"choices":[{"finish_reason":"stop","message":{"content":"..."}}]}`
(200) or e.g. 401 to exercise the error path.
