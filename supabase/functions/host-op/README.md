# host-op Edge Function

Holds the service-role key and the `HOST_CODE` secret. The static bundle never
contains either — the host panel authenticates by sending the host code in the
`x-host-code` header, which this function compares against the secret.

One exception: the `flag` action (feed "flag for review" button) is a player
action and requires no host code — it is rate-limited (~20/min per IP,
in-memory, best effort) and only sets `submissions.status = 'flagged'`.

`create-person` is dual-path: with a valid host code it always works (host
panel roster edits); without one it is the free-name join path, allowed only
while `game_state.allow_free_names` is true, and rate-limited like `flag`.

Setup actions (P-1452), all host-code gated: `create-team` (4-letter join code
auto-generated and uniqueness-checked), `update-team`, `delete-team` (blocked
while the team has members or submissions), `create-person` / `update-person`
/ `delete-person` (delete blocked when the person has submissions),
`create-pair` / `delete-pair`, `create-category` / `update-category` /
`delete-category` (delete blocked while tasks use it), `create-task` /
`update-task` / `delete-task` (delete blocked with submissions),
`replace-tasks` (bulk upsert-by-title; unsubmitted tasks missing from the
payload are removed), and `set-free-names`.

## Deploying secrets

Set the host code (shared secret typed into the host panel) and deploy:

```sh
supabase secrets set HOST_CODE=<choose-a-code>
supabase functions deploy host-op
```

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected into the function
runtime by Supabase automatically — never put them in the repo or client code.

## Local testing

```sh
supabase start
supabase functions serve host-op --env-file ./supabase/functions/host-op/.env
```

`.env` is gitignored — put a local `HOST_CODE=...` in it. The local service-role
key comes from `supabase status` (well-known in local docker; still never commit).
