# host-op Edge Function

Holds the service-role key and the `HOST_CODE` secret. The static bundle never
contains either — the host panel authenticates by sending the host code in the
`x-host-code` header, which this function compares against the secret.

One exception: the `flag` action (feed "flag for review" button) is a player
action and requires no host code — it is rate-limited (~20/min per IP,
in-memory, best effort) and only sets `submissions.status = 'flagged'`.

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
