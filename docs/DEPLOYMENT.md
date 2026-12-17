# DEPLOYMENT — Christmas Quest

First-time deployment guide for the hosted stack (Supabase + GitHub Pages). Written for someone who has never deployed anything: every step says what to type, what output to expect, and how to verify before moving on.

> This document is also the body of the deployment tracking issue (Linear **P-P-13** "Christmas Quest App").

Hard deadline: **Dec 23, 2026**. Do not rush step 5's warnings.

Secrets created during this deployment live in **Proton Pass** (retrieved via the Pass CLI). Secrets this deployment creates:

| Secret | Created in | Where used |
| --- | --- | --- |
| Supabase database password | Step 2 (you generate it) | `db push` prompt, dashboard |
| `HOST_CODE` | Step 6 (you generate it) | Supabase secret + host panel login; save to Pass as `christmas-quest-host-code` |
| `OPENROUTER_API_KEY` | **Already exists in Proton Pass** | Supabase secret (Frostbyte) |
| `GITHUB_TOKEN` | Step 6 (GitHub fine-grained token) | Supabase secret for creating bug report issues |

Never commit any secret. Never paste the secret key (`sb_secret_...`, formerly `service_role`) into chat, docs, or issues.

---

## 1. Prerequisites

All of these must already be true. Check each one; do not skip a check.

1. GitHub repo with a remote configured.
   ```sh
   git remote -v
   ```
   ✅ Verify: prints an `origin` line pointing at `github.com/<github-username>/christmas-quest`. If nothing prints, you are in the wrong directory or the repo has no remote — fix that first.
2. Node 24 + pnpm via mise.
   ```sh
   mise run build
   ```
   ✅ Verify: build completes without errors. If `mise: command not found`, install mise first (https://mise.jdx.dev). If pnpm is missing, `mise x pnpm -- --version` should still resolve it inside mise tasks.
3. Docker (only needed for the local stack — optional for this guide, but nice to have).
   ```sh
   docker info
   ```
   ✅ Verify: prints system info, no errors.
4. Proton Pass CLI working and unlocked.
   ```sh
   pass-cli vault list
   ```
   ✅ Verify: you can see the vault containing `OPENROUTER_API_KEY` (`pass-cli item list --vault-name <vault>` lists entries).
5. A Supabase account at https://supabase.com (sign up with GitHub is easiest).

---

## 2. Create the hosted Supabase project

1. Open https://supabase.com/dashboard in your browser and sign in.
2. Click **New project** (top right).
   - **Name**: `christmas-quest`
   - **Database Password**: click **Generate a password**, then **immediately copy it into Proton Pass** (new entry, e.g. `christmas-quest-db-password`). You cannot view this password later — losing it means resetting it. Do not proceed until it is saved.
   - **Region**: choose the region closest to the players (Dallas-area event → `us-central` / `Central US` if offered, else the nearest US region).
   - Plan: Free tier is fine for this event.
3. Click **Create new project**. Provisioning takes 1–3 minutes; the dashboard shows a spinner then lands on the project home page.
4. Find the **Project URL** and API keys. Keys now live under **Project Settings → API Keys** (there is no separate "API" settings page):
   - **Project URL** — looks like `https://<project-ref>.supabase.co`. You can copy it from the **Connect** dialog (top bar) or the API Keys page.
   - **Publishable key** — starts with `sb_publishable_...`. This is the public client key (replaces the old `anon` JWT).
   - **Secret key** — starts with `sb_secret_...`. This is the master key (replaces the old `service_role` JWT). **Copy it into Proton Pass now** (`christmas-quest-service-role`), never into any file in the repo.

   Legacy `eyJ...` JWT keys (anon / service_role) remain valid until end of 2026 and are interchangeable for these docs — but prefer the new `sb_publishable_` / `sb_secret_` keys when creating the project. `supabase-js` accepts `sb_publishable_` as-is wherever an anon key is expected.
5. Find the **project ref**: it is the 20-character string in the dashboard URL between `/project/` and `/`, e.g. `https://supabase.com/dashboard/project/abcdefghijklmnopqrst` → ref is `abcdefghijklmnopqrst`. It is also the first segment of the Project URL. Write it down; you'll use it repeatedly.

✅ Verify: you have four things written down — project ref, DB password (in Pass), publishable key, secret key (in Pass).

---

## 3. Link the local repo

Run from the repo root.

1. Log in (opens a browser; approve the prompt):
   ```sh
   pnpm exec supabase login
   ```
   Expected: `Supabase CLI logged in` (or "already logged in"). The browser shows a success page.

> The Supabase CLI is pinned as a devDependency (`supabase@3.5.0` in `package.json`), so plain `pnpm exec supabase` everywhere in this guide resolves the pinned version — no `@<version>` suffix needed.
2. Link the project:
   ```sh
   pnpm exec supabase link --project-ref <project-ref>
   ```
   Expected: `Linked to project <ref>` (it may also prompt for the DB password — enter the one from Pass).

✅ Verify: `cat supabase/.temp/project-ref 2>/dev/null || pnpm exec supabase projects list` shows your project. Linking wrote it to `supabase/.temp/`.

---

## 4. Push migrations

```sh
pnpm exec supabase db push --remote
```

- With the pinned CLI, `db push` and `db dump` target the **local** database by default; `--remote` targets the linked hosted project. Local-stack tools (`db start`, `db reset`) stay local-only: the hosted database is only ever touched by explicit `--remote` commands.
- It prompts for the database password — paste the one from Proton Pass.
- `db push` reports each applied migration and ends with a confirmation like `Finished supabase db push.` Do **not** rely on a remembered migration count — the migration directory grows over time. Instead, compare against the checked-in directory before pushing:
  ```sh
  ls supabase/migrations/*.sql | wc -l
  ```
  and after pushing, confirm nothing is pending:
  ```sh
  pnpm exec supabase migration list
  ```
  ✅ Expect `migration list` to show no unapplied (local-only) entries against the remote.

> ⚠️ **NEVER run `pnpm exec supabase db reset` against this hosted project.** `db reset` is for the local stack only; against hosted it drops all data.

> ⚠️ **Apply migrations BEFORE deploying the `host-op` Edge function and the Pages frontend.** A mismatched order (new function/frontend against an old schema) makes RPC calls fail with `PGRST202` errors. If you see `PGRST202`, re-run `db push --remote` and redeploy the function. `PGRST202` can also appear from a stale PostgREST schema cache after migrations even when the function is deployed — the fix is a schema reload (dashboard: **Settings → API Keys → reload schema**, or `NOTIFY pgrst, 'reload schema';`), not another re-push.

Verify:

- Dashboard → **Table Editor** (left sidebar): you should see tables including `teams`, `people`, `player_pairs`, `categories`, `tasks`, `submissions`, `media`, `bonus_awards`, `bonus_votes`, `evidence_intents`, `vote_decisions`, `narrator_posts`, `game_state`, `rate_limit`, `host_lockout`, `bug_reports`.
- Optional sanity check (prints a schema dump; confirm it doesn't error):
  ```sh
  pnpm exec supabase db dump --remote --file /tmp/opencode/schema-check.sql
  ```

✅ Verify: Table Editor shows the tables and `game_state` has row id 1.

---

## 5. Seed the game and trivia

The seeder is `scripts/seed-game.mjs`. It needs two env vars: `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. It reads the game definition from `config/game.json` unless `GAME_CONFIG_JSON` overrides it. After the game reset succeeds, it saves the payload as the stored setup (the snapshot the host panel's full reset rebuilds from) and seeds trivia from `config/trivia.json` if that file is present.

1. In the dashboard: **Project Settings → API Keys**, click **reveal/copy** next to the **Secret key** (`sb_secret_...`). Set the two env vars the seeder needs — but never paste a secret value into a shell command, because typed/pasted commands land in your shell history. Inject it from Proton Pass instead, via `pass-cli item view` with the exact vault/item/field:

   ```sh
   export SUPABASE_URL="https://<project-ref>.supabase.co"
   export SUPABASE_SERVICE_ROLE_KEY="$(pass-cli item view --vault-name api-keys --item-title christmas-quest-secret-key --field "API Key")"
   ```

   Equivalent URI form: `pass-cli item view "pass://<SHARE_ID>/<ITEM_ID>/API Key"` (get the share/item IDs with `pass-cli item list --vault-name api-keys --output json`). There is no `show` subcommand in `pass-cli`.
   If your Pass CLI cannot print a secret to stdout, use a hidden prompt instead (input is not echoed and is never recorded in history):
   ```sh
   printf 'Secret key (input hidden): '
   read -rs SUPABASE_SERVICE_ROLE_KEY
   export SUPABASE_SERVICE_ROLE_KEY
   echo
   ```
   These exports live **only in this shell session**. Never put the secret in `.env`, a file, or chat. Closing the terminal clears it.
2. Run the seeder:
   ```sh
   node scripts/seed-game.mjs
   ```
   Expected output:
   ```
   Seed complete (reset) — teams: 4, categories: 4, tasks: 10, bonuses: 1, trivia: 8 questions. Source: config/game.json
   ```
3. Seeding **resets** setup and scoring data. People are not seeded; they join by name. Export an ended game's results before reseeding.
4. To reseed only trivia, run `node scripts/seed-trivia.mjs` with the same credentials. If a game reset succeeds but trivia seeding fails, `seed-game.mjs` exits nonzero and reports the partial failure. Fix the error and run the trivia-only command rather than resetting the game again.

✅ Verify: dashboard → **Table Editor** → `teams`, `categories`, `tasks`, `bonuses`, and `trivia_questions` row counts match the seed output.

When done with this step, `unset SUPABASE_SERVICE_ROLE_KEY` (you'll re-export for nothing else — the Edge Functions get it injected automatically).

---

## 6. Set Edge Function secrets

Supabase injects `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` automatically. Open your project's [Edge Function Secrets](https://supabase.com/dashboard/project/_/functions/secrets) in the Supabase Dashboard. Enter the keys and values below and click **Save**. Paste secret values only into the dashboard, not into shell commands.

1. **Host code** (the shared secret you type into the host panel). Use Proton Pass to generate a random code of at least 12 characters with mixed case and digits. Save it as `christmas-quest-host-code` and set `HOST_CODE` to that value.
2. **OpenRouter** (Frostbyte narrator). Set `OPENROUTER_API_KEY` to the key from Proton Pass and `OPENROUTER_MODEL` to `google/gemini-3.8-flash`.
3. Do **not** set `OPENROUTER_BASE_URL` in production (it's a test-only override).
4. **Bug reports** (`host-op`). Enable Issues on the destination repository and create the `bug` and `test-report` labels. Choose a private repository if reports should not be public. Save a fine-grained GitHub token scoped to that repository with **Issues: Read and write** in Proton Pass. Set `GITHUB_TOKEN` to that token and `GITHUB_REPO` to `<owner>/<repo>`.
   Intake is closed by default. After deploying and verifying the function, set `BUG_REPORTS_OPEN` to `true` in the dashboard. Set it to `false` to pause intake; players are told to contact the game host, and the host can still triage existing reports.

✅ Verify:
```sh
pnpm exec supabase secrets list
```
Expected: `HOST_CODE`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, and (when configured) `GITHUB_TOKEN`, `GITHUB_REPO`, `BUG_REPORTS_OPEN` listed.

---

## 7. Deploy the Edge Functions

```sh
pnpm exec supabase functions deploy host-op --no-verify-jwt
pnpm exec supabase functions deploy frostbyte
```

`host-op` serves players without user JWTs. Its handler still requires the host code for all host-only actions, including bug report access and triage.

Expected output for each: `Deployed Function <name> ...` / `Function <name> execution domain ...` with no errors. Note: these run on Supabase's edge runtime, not your local Deno — local `functions serve` behavior may differ slightly.

Verify with curl (use your project ref; no auth needed for these two endpoints — host-op checks its own host code):

- **host-op ping with a wrong code** → must be rejected:
  ```sh
  curl -s -X POST "https://<project-ref>.supabase.co/functions/v1/host-op" \
    -H 'Content-Type: application/json' \
    -H 'x-host-code: definitely-wrong' \
    -d '{"action":"ping"}'
  ```
  ✅ Expect: an invalid-host-code response (401-style `{"ok":false,...}` mentioning host code).
- **frostbyte with no due tick** → graceful response:
  ```sh
  curl -s -X POST "https://<project-ref>.supabase.co/functions/v1/frostbyte" \
    -H 'Content-Type: application/json' \
    -d '{"tick":"watch"}'
  ```
  ✅ Expect: `{"ok":true,...}` (skipped, or "not configured" if the game hasn't started — either is graceful, not a 500).

---

## 8. Configure the frontend env

1. Create `.env` at the repo root (it is gitignored — confirm with `git check-ignore .env`):
   ```sh
   cat > .env <<'EOF'
   VITE_SUPABASE_URL=https://<project-ref>.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=<publishable-key>   # the sb_publishable_... key from API Keys
   EOF
   ```
   The publishable key is public-by-design (it ships in the bundle) — `supabase-js` accepts it wherever an anon key is expected. The **secret key** (`sb_secret_...`) NEVER goes here or anywhere client-side.
2. Typecheck and build:
   ```sh
   pnpm check
   pnpm build
   ```
   ✅ Verify: both pass. The env-present entry chunk is **~402 kB / ~119 kB gzip** (`scripts/check-bundle.mjs` fails above 410 kB / 121 kB; leaflet, mediabunny, the screens and Sentry are all separate lazy chunks). If you see a deceptively small bundle (~100 kB range), the `.env` wasn't picked up — env-less builds tree-shake supabase-js. Confirm `dist/` contains the URL by `grep -l "<project-ref>" dist/assets/*`.
3. Sentry release and source maps:
   - `VITE_SENTRY_DSN` is required for deploys (the `QUEST_DEPLOY` guard enforces it). Paste the project's **Default DSN** from Sentry → Project Settings into `.env`; it is public-by-design, but never commit `.env`.
   - The SDK is not in the entry chunk (P-1620): `src/lib/errorReporting.ts` imports it after the first screen has painted, so a joining phone plays before it downloads error reporting. Crash reporting only — no tracing, no replay (`tracesSampleRate: 0`). Errors thrown before the SDK arrives are queued and forwarded, so an early crash is still reported.
   - Set `VITE_BUILD_ID` to a release/commit identifier (e.g. `git rev-parse --short HEAD`; 1–64 letters, digits, dots, underscores or hyphens). The app sends it as Sentry's `release` and the build names the uploaded source maps to match; without it both fall back to `christmas-quest-unknown`. Bug reports use it too; a production build otherwise uses the hashed JavaScript asset name.
   - To upload hidden source maps, set `SENTRY_AUTH_TOKEN` in the **build-time environment only** (e.g. in the gitignored `.env`, never committed). Without it, builds succeed locally and simply skip the upload.

---

## 9. Deploy to GitHub Pages

One-time setup:

1. Open `https://github.com/<github-username>/christmas-quest` → **Settings** → **Pages** (left sidebar).
2. Under **Build and deployment** → **Source**: choose **Deploy from a branch**. Branch: `gh-pages`, folder: `/ (root)`. If `gh-pages` doesn't exist yet in the dropdown, do step 3 first, then come back and select it.
   - Custom domain: also under **Pages**, set **Custom domain** to `christmasquest.app` (apex, no `www`). The repo publishes a checked-in `public/CNAME` file containing `christmasquest.app` (Vite copies it into every `dist/`, and `gh-pages -d dist` publishes it), so a Pages deploy never deletes the domain file from the `gh-pages` branch. The domain is **not active yet**: DNS records must still be configured per **§9.1 Custom domain DNS setup** below and the Pages custom-domain check must pass — both are owner steps outside this repo. Once the DNS check passes and the certificate provisions, enable **Enforce HTTPS**.
3. Deploy:
   ```sh
   mise run deploy
   ```
   What this runs (from `mise.toml` → `package.json`): a deploy-mode build (`QUEST_DEPLOY=1 vite build`) then `gh-pages -d dist`, which pushes the `dist/` folder to the `gh-pages` branch. The deploy build **fails fast (exit 1)** if `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` are missing — so `.env` from step 8 must exist first.
4. Wait 1–2 minutes for the GitHub Pages build: repo → **Actions** tab shows a `pages build and deployment` run going green.

Site URL: **`https://christmasquest.app`** (canonical production domain — apex, no `www`)

The site is served by GitHub Pages from the `gh-pages` branch; `https://<github-username>.github.io/christmas-quest/` remains the Pages origin. Custom domain setup happens here in **Settings → Pages → Custom domain** (set `christmasquest.app`, then re-enable **Enforce HTTPS** once the certificate provisions); the published `public/CNAME` file keeps the domain attached across deploys. DNS records (CNAME/apex records at the registrar) are managed outside this repo — do not invent them here; the exact records are in §9.1. Until DNS is verified by the domain owner, `christmasquest.app` will not resolve to the Pages site.

✅ Verify: load `https://christmasquest.app` in your phone or browser — the app shell renders and the **join screen shows the seeded roster** (4 names). If it shows a blank page or 404, see troubleshooting below.

### 9.1 Custom domain DNS setup (Cloudflare → GitHub Pages)

One-time, owner-only steps to make `christmasquest.app` actually resolve to the Pages site. Prerequisites:

- You can log in to the domain's registrar and its DNS zone (Cloudflare, nameservers `kehlani.ns.cloudflare.com` / `lex.ns.cloudflare.com`, zone status **Active**).
- You have **Settings → Pages** access on the `christmas-quest` GitHub repo (the Pages domain is already set to `christmasquest.app`; DNS is what's missing).

**Step 1 — Add DNS records in Cloudflare.**

Log in at dash.cloudflare.com → select the `christmasquest.app` zone → **DNS** → **Records** → **Add record**. Add these five records:

| Type | Name | Content | TTL | Proxy status |
| --- | --- | --- | --- | --- |
| A | `@` | `185.199.108.153` | Auto | **DNS only** (grey cloud) |
| A | `@` | `185.199.109.153` | Auto | **DNS only** |
| A | `@` | `185.199.110.153` | Auto | **DNS only** |
| A | `@` | `185.199.111.153` | Auto | **DNS only** |
| CNAME | `www` | `EquilOne.github.io` | Auto | **DNS only** |

Critical: every record must be **DNS only** — click the orange cloud icon to turn it grey. GitHub Pages certificates fail through the Cloudflare proxy, and GitHub's domain check rejects proxied records. Don't touch any existing unrelated records.

**Step 2 — Confirm the domain in GitHub Settings → Pages.**

Open repo → **Settings** → **Pages** → **Custom domain**: it should already read `christmasquest.app` (backed by the checked-in `public/CNAME`). Wait for the domain check to pass — typically a few minutes, up to an hour after the DNS records propagate. Once it passes, the **Enforce HTTPS** checkbox unlocks; enable it (the certificate provisions automatically; if it's briefly unavailable, wait a few minutes and reload).

**Step 3 — Verify DNS resolution.**

```sh
dig +short christmasquest.app A        # expect the four 185.199.10x.153 addresses
dig +short www.christmasquest.app CNAME  # expect EquilOne.github.io.
```

If `dig` isn't installed (Fedora: `sudo dnf install bind9-dnsutils`), use the web fallback:

```sh
curl -s "https://dns.google/resolve?name=christmasquest.app&type=A"
```

Expect `"data": "185.199.108.153"` (and siblings) in the answer array.

**Step 4 — Verify the site.**

Open `https://christmasquest.app` — the app shell should render with the roster. Note: `VITE_SUPABASE_*` vars are baked in at build time (step 8), so a working site proves the deploy build included them; DNS only changes *where* the site is served from, not its contents.

Troubleshooting:

| Symptom | Cause / fix |
| --- | --- |
| "Domain does not resolve" / DNS check fails | A record missing, wrong IP, or record still proxied (orange cloud). Re-check the table above. |
| GitHub warning "NotServedByPagesError" or certificate won't provision | Records are proxied through Cloudflare, or stale DNS. Set all five records to DNS only, then re-save **Custom domain** in Settings → Pages (remove and re-enter `christmasquest.app`) to re-trigger the check. |
| Records correct but still not resolving locally | Negative caching: previous NXDOMAIN answers are cached up to ~1800 s (30 min). Wait it out, or test against `dig @1.1.1.1 …`. |
| Certificate error / HTTPS off after check passes | Enforce HTTPS wasn't enabled, or was toggled off while DNS changed. Wait for provisioning, then re-enable. |

DNS records are managed in Cloudflare, never in this repo — the only repo artifact is `public/CNAME` (`christmasquest.app`), which must stay checked in.

---

## 10. End-to-end rehearsal on the hosted stack

Do this on your phone (that's the design target) plus the host panel on a laptop. Ordered script:

1. **Join**: open the site, enter a team code and pick a tester name from the roster: `Chase K.`, `Liz K.`, `Naomi A.`, or `Katy O.`.
2. **Host panel**: on the laptop, open the host panel, paste `HOST_CODE` from Pass. It should authenticate (correct code always wins, even mid-lockout).
3. **Clock**: click **start clock** — do this before submitting anything; submissions are rejected while the clock hasn't started.
4. **Pick a task**: open the task list, select an easy task (e.g. "Candy cane hunt").
5. **Submit**: take/choose a test **photo**, submit → then a short **video** on another task.
6. **Feed**: the feed card appears (realtime) within a second or two — no refresh needed.
7. **Scoreboard**: your team shows points (photo easy = 10).
8. **Map check-in**: check-ins are not a separate action — GPS is captured **on submit** (the task and video screens note "Your location is captured on submit to pin your check-in on the map"). After your submissions, open the **Map** screen: your team's check-in markers appear (GPS is marker-only, never used to validate).
9. **Host flows**: **flag/reject** the test submission (feed shows the state change; scoreboard drops the points), and **award a manual bonus** to a team.
10. **Scoreboard updates** live for each of those.
11. **Frostbyte narrator**: periodic ticks are due every **configured interval minutes** (`game_state.frostbyte_interval_minutes`, host setting in the Clock section, default **10**), starting at the interval. In timed mode, only ticks strictly below the hard limit are eligible; a hard limit at or below the interval suppresses all periodic ticks. Test mode ignores that limit and schedules ticks through minute 120 inclusive. The `quest-push` cron drives `frostbyte { tick: 'watch' }` every 10s (P-1608), so no panel needs to stay open; the host panel's own 30s watch runs alongside it.
    - **Deterministic reminders (no LLM key needed)**: halfway to the soft limit, ten minutes before the soft limit, ten minutes before the hard stop, and the game-end notice. They are keyed by `kind` + `event_key`, so each posts exactly once per game. Check them in dashboard → **Table Editor → narrator_posts** (`kind` column) or in the feed.
    - **Fast check (no waiting)**: after **End game** (host panel → Game clock), the game-end reminder and the wrap-up tick (`tick: 'over'`, tick 0) fire on the next watcher invocation once `ended_at` is set — expect both within ~10s. Verify via dashboard → **Table Editor → narrator_posts** if you miss the feed cards.
    - **Full periodic-tick check (P-1570, after redeploying `frostbyte`)**: start in test mode or use a timed hard limit **greater than 20** (e.g. 90). Allow at least 21 minutes and look for feed posts just after minutes 10 and 20, then end the game and check the wrap-up. **Send test post** bypasses the LLM and doesn't verify scheduled generation.
12. **Vote round**: as host, close a vote, then reopen it, then close it again — the feed/status should track each transition.
13. **Video upload interruption**: start a video upload, reload the page mid-upload, then retry — the second upload should succeed cleanly.

### Wrap-up ordering: expiry → End game → wrap-up → Restart

Hitting the hard limit closes submissions ("Time's up — submissions closed"), but it does **not** put the game in the ended state: `ended_at` is only set when the host explicitly presses **End game**. After ending, the narrator's wrap-up post fires (see step 11), and only then does the host panel show the **Restart** control with its optional limit fields. So the correct order after a time-out or a completed rehearsal is:

1. **End game** (explicit host action — stops the clock for everyone).
2. Wait for the wrap-up narrator post (~30s with the watcher running).
3. **Restart** from the ended-state card — empty limit fields keep the current limits; filled fields apply new limits atomically with the fresh clock start.

### Staging preflight checklist (before any rehearsal)

Run through this before touching the hosted stack, and confirm each item with the operator:

- [ ] **Operator approval recorded** for the staging environment and every destructive action below (restart with wipe, data resets).
- [ ] The rehearsal runs against a **disposable, isolated staging project** (its own Supabase project ref) — never against the game-day production project. Destructive drills belong here, not in production.
- [ ] Migrations applied and current (`pnpm exec supabase migration list` shows nothing pending).
- [ ] Game and trivia data seeded (`scripts/seed-game.mjs` run against the staging ref; output includes `trivia: 8 questions`).
- [ ] Secrets set (`pnpm exec supabase secrets list`: `HOST_CODE`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, plus bug-report secrets if rehearsing reports) and step 7 curls pass.
- [ ] `.env` points at the **staging** project URL and publishable key, and the deployed build was produced from that `.env`.
- [ ] Clock state is known before starting: fresh (not started), running, or ended — because restart and reset behave differently in each state.
- [ ] Expectations are about **flow, not outcomes**: this runbook verifies that each flow works end-to-end on the current deployed build; it does not promise a specific deployed version, and device-specific success (camera, GPS, upload speeds on a given phone) is only ever confirmed live, never assumed.

### Scope note: current-flow tests vs future onboarding rehearsal

What precedes is the **current-flow** rehearsal: verifying that the deployed flows (join, submit, feed, scoreboard, host controls, narrator, bug reports) work on the hosted stack as built today. A separate **onboarding rehearsal** — practicing game-day onboarding with real players and the real roster — comes later, after the production project is seeded and cleared. Don't mix them: onboarding rehearsal assumes the current-flow tests have already passed on staging, and it uses the production-safe procedures (no destructive resets) described in step 11's game-day notes.

### Bug report rehearsal

On a staging project and test issue repository, open intake and submit a report before joining. After joining, stage a photo on Task Detail, open and submit a bug report, and return to confirm the photo is still staged. In the unlocked host panel, find both reports and their issue links, resolve one and dismiss the other. Verify the new count and filters update. Report status in the app does not close or reopen the GitHub issue.

For an API smoke check, set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `HOST_CODE` in your shell for that test project, then run:

```sh
fn="$SUPABASE_URL/functions/v1/host-op"
id="$(node -p 'crypto.randomUUID()')"
report="$(printf '{"action":"submit-bug-report","id":"%s","screen":"join","description":"Deployment smoke test"}' "$id")"
op() { curl -si -H 'Content-Type: application/json' -H "apikey: $SUPABASE_PUBLISHABLE_KEY" "$fn" "$@"; }
op -d "$report"
op -d "$report"
op -d "${report/Deployment smoke test/Different description}"
op -H 'x-host-code: deliberately-incorrect' -d '{"action":"list-bug-reports"}'
op -H "x-host-code: $HOST_CODE" -d '{"action":"list-bug-reports","status":"new","pageSize":20}'
op -H "x-host-code: $HOST_CODE" -d "$(printf '{"action":"resolve-bug-report","id":"%s"}' "$id")"
curl -si -H "apikey: $SUPABASE_PUBLISHABLE_KEY" "$SUPABASE_URL/rest/v1/bug_reports?select=id"
```

Expect two saved receipts with the same reference and creation time, one issue, `409` for changed text, `401` for wrong host code, a private host list with no request hashes, and no direct table access. The API receipt includes `githubIssueUrl` when available and `githubFailed: true` if issue delivery failed; the database report is saved either way. Test a bad token in staging: the player still gets a receipt, and the host can retry from the report after fixing the token. Published issues never contain the player's report ID or task/team references; they carry an opaque `bug-…` reference (also shown in the host queue). Before manually retrying a timeout or other uncertain failure, search GitHub for that `bug-…` reference and check recent issues; GitHub does not deduplicate issue POSTs. If a report stays in “delivery unconfirmed” after refresh, investigate by the `bug-…` reference before changing its delivery state. Reporter names stay in the host queue and are not automatically sent to GitHub.

Test paused intake with a fresh UUID (`403`) and restore it afterward. On a disposable instance, verify the shared limits of 12 new reports per minute and 60 per hour (`429` with `Retry-After`); retries of already saved payloads do not consume the allowance.

Implementation checks: `pnpm check`, `VITE_SUPABASE_URL=http://127.0.0.1:3151 VITE_SUPABASE_PUBLISHABLE_KEY=fixture-publishable pnpm build`, `DENO_DIR=/tmp/opencode/deno-cache deno check supabase/functions/host-op/index.ts`, and `git diff --check` passed. The migration and report API passed on isolated local Postgres/PostgREST with GitHub responses mocked. A mobile-width Chromium run against `pnpm preview --host 127.0.0.1 --port 5152 --strictPort` verified retry, focus, staged photo preservation, and host triage. No hosted changes were made; verify live GitHub delivery during rehearsal. No generated database types were changed: there is no types script, and the client uses the Edge Function contract.

Common failures:

| Symptom | Cause / fix |
| --- | --- |
| CLI says project not found on `link` | Wrong `<project-ref>` — re-copy from the dashboard URL, not the project name |
| `db push --remote` password prompt keeps looping | Wrong DB password — use "Reset database password" in dashboard → Settings → Database, update Pass, retry |
| Pages shows 404 / blank page | Missing/incorrect base path — confirm `vite.config.js` has `base: './'` (relative paths work on any Pages subpath or on the `christmasquest.app` apex domain), re-run `mise run deploy`, hard-refresh (Ctrl+Shift+R) |
| Function returns 401 | Missing/typo'd secret or header — re-check `secrets list`, and that the wrong-code curl was intentional (401 on bad code is correct) |
| Join screen roster empty | Seeder didn't run against this project — redo step 5, check the URL you exported |

---

## 11. Reset vs wipe vs Storage (read before game day — no runnable SQL here)

Earlier revisions of this guide included a copy-paste SQL block that deleted per-game data and blanked the roster. That block was **removed deliberately**: as written it was unsafe — it reassigned every person off their team (`update people set team_id = null`), which silently unassigns the game roster, it ran as independent autocommitting statements in the SQL editor (a mid-way failure leaves half-deleted state), and it never touched Supabase Storage, so deleted submissions left orphaned uploaded blobs. Do not resurrect it. The same applies to any reset SQL copied from the tracking issue: it predates the `vote_decisions` table (whose rows reference `bonus_awards`), so a block that deletes awards without decisions first can fail on a foreign key.

### The supported paths (host panel, not SQL)

**Reset game (the single control)** — a FULL reset from the stored seed setup, in one transaction. It clears the clock and start marker, rebuilds teams, categories, tasks, and bonuses from the saved config (team names, mascots, and colors return to their seeded values), reopens trivia, and deletes every score, seat, captain offer, and draft pick. Everyone rejoins by name at the start; the host panel stays unlocked (the host code survives). The P-1526 export guard refuses an ended, unexported game with a 409 until the results are exported (or "Reset anyway" is confirmed).

The snapshot it rebuilds from is written by the seed scripts: `scripts/seed-game.mjs` stores the game payload and `scripts/seed-trivia.mjs` stores the question set (`public.game_setup`, service-role only). A database seeded before this migration, or one where the scripts were never run, has no snapshot: the reset then fails with "No stored setup — run scripts/seed-game.mjs and scripts/seed-trivia.mjs". Run both seeders once after deploying this migration.

**Storage is not wiped.** Uploaded photo/video blobs in Supabase Storage are orphaned by a reset and remain until manually removed. They cost nothing on the free tier for this event's volume and are harmless — if you want them gone anyway, delete them from dashboard → **Storage** in the **disposable staging project only**, with the operator's explicit approval. This guide intentionally does not provide a production cleanup command; there is no supported automated Storage purge.

### Where destructive drills happen

Any drill involving the reset, data deletion, or Storage removal happens in the **disposable isolated staging project**, with the operator's explicit approval recorded beforehand. The production (game-day) project's only sanctioned cleanup is the host panel reset, run by the host, after the final rehearsal and before the game — and only because the operator has approved exactly that action in advance.

### Manual verification after a reset

Open the app and confirm: the reset landed everyone on the join screen, scoreboard reads zero for every team, feed is empty, teams are back to their seeded names/mascots/colors, trivia reopens, and starting the clock works with limits editable again.

---

## 12. Game-day checklist

- [ ] Secrets set and confirmed (`secrets list`: `HOST_CODE`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`)
- [ ] Functions deployed (`host-op`, `frostbyte`) and step 7 curls pass
- [ ] Bug report rehearsal passes; GitHub issue links work and `BUG_REPORTS_OPEN` is set as intended
- [ ] Pages live: `https://christmasquest.app` loads with the roster
- [ ] Rehearsal data cleared (step 11: host panel reset) — scoreboard zero, teams back to their seeded names, everyone rejoined at the start
- [ ] Host phone has Proton Pass with `christmas-quest-host-code`
- [ ] Real limits confirmed 60/90 in the host panel before the clock starts (time limits are editable **pre-game only** — they lock once the clock starts; mid-cycle changes go through RESTART, which carries new limits; point values are editable **until a task has submissions** — per-task lock)

**If the host code is forgotten**: generate a new one (`openssl rand -base64 18`), save it to Proton Pass, then set `HOST_CODE` in the dashboard (**Edge Function Secrets**, same page as step 6) — paste it there rather than into a shell command, so it never enters shell history or a process argument list. No redeploy of the function is needed — the secret is read at invocation.
