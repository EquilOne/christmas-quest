# Frostbyte — narrator Edge Function

LLM narrator bot (Linear P-1451, hardened per P-1453). Posts game-status
updates to `narrator_posts` every configured number of game-clock minutes
(`game_state.frostbyte_interval_minutes`, host setting, default 10, 1–60;
P-1586) and a game-over wrap-up (`tick: "over"`, stored as tick 0). The feed
renders these via realtime.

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
game minute from server time, fires the highest due-but-unposted tick, and
fires the wrap-up once `ended_at` is set. Keep an unlocked Host Panel open at
base camp; it invokes the watcher every 30s. Player feeds don't invoke it.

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

Alternative driver: a Supabase cron schedule
(`supabase functions schedule` / a `pg_cron`+`net.http_post` job or an
external cron hitting the function URL with the anon key) invoking
`{ tick: 'watch' }` every 30s — the function is idempotent, so overlapping
drivers are safe.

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
- **Idempotency**: the function claims the tick by inserting a `narrator_posts`
  row (with the current `game_start`) BEFORE the LLM call. The unique index on
  `(tick, game_start)` makes racing callers resolve deterministically — the
  winner generates, losers get `{"ok":true,"skipped":true}` (M21: claims are
  keyed per game, so a clock restart gets a fresh namespace; `clock-start
force` is the restart entry point in host-op).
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
- **Abuse limit**: in-memory, >1 LLM attempt per tick per 10s → 429 (bounding
  retry bursts; the unique index is the durable guard).

## Local verification

Run the controlled-clock integration test with stubbed Supabase and OpenRouter:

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
