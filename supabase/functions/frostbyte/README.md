# Frostbyte — narrator Edge Function

LLM narrator bot (Linear P-1451). Posts game-status updates to `narrator_posts`
at clock ticks 15/30/45/60/75 and a game-over wrap-up (`tick: "over"`, stored
as tick 0). The feed renders these via realtime.

## Invoke

```
POST { tick: 15 | 30 | 45 | 60 | 75 | "over", standings: [{ name, score, lastActivityMin? }] }
```

`standings` comes from the client's canonical live score computation — the
function never recomputes scoring, it only sanity-checks shape (≤8 teams,
bounded string/number sizes) before building the prompt.

## Secrets / env

| Var | Purpose |
| --- | --- |
| `OPENROUTER_API_KEY` | OpenRouter key (Supabase secret). Missing → `{"ok":false,"error":"not configured"}`, graceful — the app skips silently. Checked BEFORE claiming a tick, so the tick stays open for when the key lands. |
| `OPENROUTER_MODEL` | Model id, default `google/gemini-3.8-flash` (cheap-but-capable: ~$0.825/M input, $4.125/M output at time of writing; ~7 short calls/game is well under a cent). |
| `OPENROUTER_BASE_URL` | **Test hook.** Overrides the API origin (default `https://openrouter.ai/api/v1`) so verification can mock the endpoint. Do not set in production. |

## Semantics

- **Idempotency**: the function claims the tick by inserting a `narrator_posts`
  row BEFORE the LLM call. The unique index on `tick` makes racing clients
  resolve deterministically — the winner generates, losers get
  `{"ok":true,"skipped":true}`.
- **Claim rollback**: any failure after claiming (rate limit, LLM error, DB
  update failure) deletes the claim row so the tick can be retried later. An
  LLM error posts nothing — no canned fallback lines; the next tick still tries.
- **Game-restart recycling**: if an existing claim predates the current
  `game_start` (host restarted the clock), it is deleted and re-claimed so a
  fresh game gets its own narrator posts.
- **Validation**: tick must be 15/30/45/60/75/`"over"`; numeric ticks require
  the elapsed clock to have reached the tick and the game to be running;
  `"over"` requires `ended_at` to be set.
- **Abuse limit**: in-memory, >1 LLM attempt per tick per 10s → 429 (bounding
  retry bursts; the unique index is the durable guard).

## Local verification

`supabase functions serve frostbyte` with a mock OpenRouter:

```
OPENROUTER_API_KEY=test OPENROUTER_BASE_URL=http://127.0.0.1:8999/v1 \
  supabase functions serve frostbyte
```

Mock returns `{"choices":[{"message":{"content":"..."}}]}` (200) or e.g. 401 to
exercise the error path.
