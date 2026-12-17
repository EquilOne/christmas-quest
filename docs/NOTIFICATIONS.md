# Christmas Quest notifications

The in-app tray and unread dots work without Web Push or notification permission. New alerts come from committed Supabase rows; the app also reconciles them when it comes back into view. A quiet device still gets unread dots. Captain offers stay untimed in draft stage 1 (P-1535); pass or have the host skip to advance the offer.

After joining, a dismissible prompt offers background alerts (P-1613). It is additive: dismissing it, denying permission, or running a build without a VAPID key all leave the tray, unread dots, and the Notifications panel working.

## Enable Web Push on a test deployment

GitHub Pages can serve `manifest.webmanifest` and `sw.js` from the same HTTPS origin as the app. The worker does not cache assets. Supabase stores the browser subscription privately and sends VAPID-authenticated pushes; a Supabase Cron job runs the sender and clock checks even when no game screen is open.

1. Generate one VAPID pair, for example with `pnpm dlx web-push generate-vapid-keys --json`. Keep the private key out of the repo and the Pages build. Set `VITE_VAPID_PUBLIC_KEY` for the Pages build.
2. Apply the notifications migration and deploy `host-op` and `push-notify`. Set Edge Function secrets `VAPID_PUBLIC_KEY` (same public key as the build), `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (a real `mailto:` contact), and `PUSH_DISPATCH_SECRET` (a separate random value). `push-notify` has gateway JWT checks off and rejects calls missing its dispatch secret.
3. Enable Supabase Cron (`pg_cron`) and `pg_net`. Migration `20270116000008_push_dispatch.sql` creates the single-row `public.push_dispatch_config` table (project URL and dispatch secret; RLS on, all access revoked from `anon` and `authenticated`) and schedules `quest-push` every 10 seconds against it. The secret is deliberately not in the migration: after the push, write it once as the table owner, for example with `pnpm exec supabase db query --remote --yes "update public.push_dispatch_config set dispatch_secret = '<dispatch secret>';"`, using the same value as the Edge Function secret.

   ```sql
   select cron.schedule('quest-push', '10 seconds', $job$
     select net.http_post(
       url := (select project_url from public.push_dispatch_config) || '/functions/v1/push-notify',
       headers := jsonb_build_object(
         'Content-Type', 'application/json',
         'x-push-dispatch-secret', (select dispatch_secret from public.push_dispatch_config)
       ),
       body := '{}'::jsonb,
       timeout_milliseconds := 9000
     );
   $job$);
   ```

   Only the `postgres` role owns the job and can read the secret. Inspect Edge Function logs and HTTP results (`net._http_response`) during the dry run; a healthy dispatch with no subscribed devices answers `{"sent":0,"stale":0,"failed":0}`, and a 502 includes the count the provider rejected or timed out on. Delivery is best effort, not retried after a claim; 404/410 removes stale devices. Stop the schedule after the event with `select cron.unschedule('quest-push');`.

   **The same job drives Frostbyte** (P-1608): after refreshing the clock, `push-notify` POSTs `{ "tick": "watch" }` to the `frostbyte` function with the service-role key while the game clock is live (and for 30 minutes after the end). That is what makes the deterministic reminders (soft/hard deadline, game end) fire with no host panel open and no `OPENROUTER_API_KEY`, and what lets the LLM posts (interval ticks, halfway commentary, lead changes, wrap-up) fire with no panel open when the key is configured; the host panel's own 30-second watch still runs alongside it and the unique claim indexes keep either driver from double-posting. Web Push secrets are not required for this part: the narrator drive happens before the VAPID check, so a project with push unconfigured still gets narration.

   **The same refresher queues the deadline pushes** (P-1619). `refresh_game_notifications()` writes one row per beat, keyed on the game so the 10-second refresher cannot duplicate it: `deadline:<game_start>:soft-warning` in the last 15 minutes before the soft limit, `deadline:<game_start>:soft` when decay starts, `deadline:<game_start>:hard-warning` in the final 10 minutes, and `game-end:<game_start>` when submissions close (the same key the ended_at trigger uses, so an early end and the hard stop cannot both fire). They are `important` and seated-only, so an **Important only** device receives them; a game that never started, a test game, and a warning window the refresher missed queue nothing. The return reminder stays a separate per-team copy and retires on an approved return, so a team that already returned hears about decay, not about returning. Frostbyte posts need no wiring: `notify_narrator` already inserts a `frostbyte` event the sender claims.
4. Join and answer the opt-in prompt that appears in the pool (P-1613): **Enable alerts** asks the browser for permission from that tap, then saves the subscription. **Not now** is remembered for the rest of that game (a new game start asks again); the **Notifications** panel stays available either way. The prompt never appears when the build has no `VITE_VAPID_PUBLIC_KEY`. On Android Chrome tap **Enable background alerts** in the panel instead if you dismissed the prompt. On iOS/iPadOS 16.4+, the prompt shows Safari **Share → Add to Home Screen** guidance and no Enable button (a Safari tab cannot receive push); open the app from its Home Screen icon and enable alerts there. **Important only** is the default; **All** also sends ordinary feed entries. Host push is authorized server-side by a deadline capped at the client's REMAINING login time (P-1550): every successful host op renews it, Lock stays logged in until the server confirms the demotion (offline Lock keeps the panel unlocked with a retry, and the deadline backstop ends delivery within the remaining login window), an expired deadline stops delivery even if the browser never wakes, and a stale-code re-gate clears the code with its own surfaced residual.

## Phone dry run

Use both an Android Chrome tab and an iPhone Home Screen install. With the phones locked or the app in the background, advance a captain offer and a draft turn, post evidence from the other phone (enable **All** on the recipient), open a vote by satisfying the entry gate, award a bonus, run a full clock (soft warning, decay, hard warning, closed), and cross a return deadline. Verify the recipient and tap each notification to check its destination under the deployed app path. For a short test game, set the soft and hard limits to e.g. 2 and 4 minutes before starting; the soft warning then fires at the start, decay at 2, the hard warning immediately after (its window is the final 10 minutes) and closed at 4. An approved return should retire that team's reminder without silencing the generic deadline beats.

The local suite covers notification generation, recipient filtering, encrypted VAPID requests with a mocked push service, worker click routing, and in-app display. It does not substitute for locked-phone delivery on real push services.
