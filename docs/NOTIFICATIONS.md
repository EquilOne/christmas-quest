# Christmas Quest notifications

The in-app tray and unread dots work without Web Push or notification permission. New alerts come from committed Supabase rows; the app also reconciles them when it comes back into view. A quiet device still gets unread dots. Captain offers stay untimed in draft stage 1 (P-1535); pass or have the host skip to advance the offer.

## Enable Web Push on a test deployment

GitHub Pages can serve `manifest.webmanifest` and `sw.js` from the same HTTPS origin as the app. The worker does not cache assets. Supabase stores the browser subscription privately and sends VAPID-authenticated pushes; a Supabase Cron job runs the sender and clock checks even when no game screen is open.

1. Generate one VAPID pair, for example with `pnpm dlx web-push generate-vapid-keys --json`. Keep the private key out of the repo and the Pages build. Set `VITE_VAPID_PUBLIC_KEY` for the Pages build.
2. Apply the notifications migration and deploy `host-op` and `push-notify`. Set Edge Function secrets `VAPID_PUBLIC_KEY` (same public key as the build), `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (a real `mailto:` contact), and `PUSH_DISPATCH_SECRET` (a separate random value). `push-notify` has gateway JWT checks off and rejects calls missing its dispatch secret.
3. Enable Supabase Cron (`pg_cron`) and `pg_net`. In Vault, save the project HTTPS URL as `quest_push_project_url` and the same dispatch secret as `quest_push_dispatch_secret`. Schedule the sender for the test or event:

   ```sql
   select cron.schedule('quest-push', '10 seconds', $job$
     select net.http_post(
       url := (select decrypted_secret from vault.decrypted_secrets
               where name = 'quest_push_project_url') || '/functions/v1/push-notify',
       headers := jsonb_build_object(
         'Content-Type', 'application/json',
         'x-push-dispatch-secret', (select decrypted_secret from vault.decrypted_secrets
                                    where name = 'quest_push_dispatch_secret')
       ),
       body := '{}'::jsonb,
       timeout_milliseconds := 9000
     );
   $job$);
   ```

   Inspect Edge Function logs and HTTP results during the dry run; a 502 includes the count the provider rejected or timed out on. Delivery is best effort, not retried after a claim; 404/410 removes stale devices. Stop the schedule after the event with `select cron.unschedule('quest-push');`.
4. Join and open **Notifications** (in the Game menu, pool, or draft). On Android Chrome tap **Enable background alerts**. On iOS/iPadOS 16.4+, tap Safari **Share → Add to Home Screen**, then join from that icon and enable alerts there. **Important only** is the default; **All** also sends ordinary feed entries. Host push is authorized server-side by a deadline capped at the client's REMAINING login time (P-1550): every successful host op renews it, Lock stays logged in until the server confirms the demotion (offline Lock keeps the panel unlocked with a retry, and the deadline backstop ends delivery within the remaining login window), an expired deadline stops delivery even if the browser never wakes, and a stale-code re-gate clears the code with its own surfaced residual.

## Phone dry run

Use both an Android Chrome tab and an iPhone Home Screen install. With the phones locked or the app in the background, advance a captain offer and a draft turn, post evidence from the other phone (enable **All** on the recipient), open a vote by satisfying the entry gate, award a bonus, and cross a return deadline. Verify the recipient and tap each notification to check its destination under the deployed app path. For a short test game, set the soft and hard limits to e.g. 2 and 4 minutes before starting. The reminder fires in the final 15 minutes (immediately for shorter games); an approved return should retire that team's reminder.

The local suite covers notification generation, recipient filtering, encrypted VAPID requests with a mocked push service, worker click routing, and in-app display. It does not substitute for locked-phone delivery on real push services.
