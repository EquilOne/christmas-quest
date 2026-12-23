# REHEARSAL — hosted full game + device matrix

Condensed game-day rehearsal for **Dec 23, 2026**. Supersedes the flow in
`docs/DEPLOYMENT.md` §10 (that section still describes the retired team-code
join). Deployment mechanics stay in `DEPLOYMENT.md`; notification setup stays in
`NOTIFICATIONS.md`; archive/reset protocol stays in
`supabase/functions/host-op/README.md`.

Two things get tested, and they are separate:

1. **One hosted full game** on a disposable staging project, host laptop + 4
   phones, run end to end in order.
2. **A device matrix** on the real target hardware. A green local suite proves
   nothing about camera, GPS, or push.

Family-party scale only: 4 teams, ~16 people, one run. No load, uptime, or
retention testing.

## iPhone recorder prototype: production device check

This recorder is a prototype. Automated tests include mocked tracks and a
synthetic Chromium canvas and tone, not an iPhone. They do not prove iPhone
camera switching, audio continuity, orientation, frame rate, or actual camera
quality. Independent review and deployment are separate steps. This check is
to be performed after deployment on the owner's iPhone using the production
HTTPS URL in Safari. Camera access requires a
secure context. Do not change game settings or submit test evidence unless the
owner intends to write to the production game.

- Record the iPhone model, iOS version, browser, and production build ID.
- Open a task, tap Open camera and Enable microphone, and record the on-screen
  camera track, frame, and output sizes.
  Check both cameras show at least 1920×1080 or 1080×1920 after settling. A
  lower or unavailable source should show an error rather than create a clip.
  The prototype also requires the browser to report the requested facing mode;
  if it cannot, recording stops rather than assuming the camera switched.
- Flip before starting, then speak continuously while flipping in both
  directions during one recording. Play the complete result and check the
  audio across each flip, both views, focus, correct orientation and mirroring.
  The output orientation is fixed at recording start; an incompatible rotation
  or camera source is rejected rather than upscaled or letterboxed.
- Repeat in portrait and landscape, including rotating the phone while
  recording. Check the final displayed output dimensions and playback; camera
  dimensions do not by themselves prove image quality or correct orientation.
- Record to the automatic stop and confirm the final playable clip is at most
  60 seconds. If the encoded file exceeds 50 MiB, move a trim handle to shorten
  it and verify the result is accepted, or discard and record again. The
  recorder and Mediabunny converter choose their own bitrate, so size can vary.
  The existing MediaRecorder trimming fallback requests 6 Mbps; iPhone takes
  requiring microphone audio refuse that fallback if conversion fails, because
  an audio track alone cannot verify preserved sound. Record a shorter take.
- Deny camera and microphone permissions separately, cancel while permissions
  or a flip are pending, and background the app during recording. Confirm a
  useful error or cancellation and that a new attempt works. Confirm there is
  no iPhone video file picker.
- With permission to write test evidence, submit one clip and verify sound and
  playback in the feed. Separately confirm Samsung still opens native video
  capture. Log failures before considering the prototype ready for use.

### Frontend-only rollback preparation

Before deploying the prototype, the operator can preserve the currently
deployed GitHub Pages artifact without changing production. The current deploy
task builds `dist/` and publishes it to the `gh-pages` branch. Fetch that branch
and archive its exact contents, including `CNAME` and dotfiles, in a durable
private directory outside the worktree. Run the commands in order and stop if
any command fails:

```sh
git fetch origin gh-pages
BACKUP="$(mktemp -d "$HOME/christmas-quest-pages-XXXXXX")"
git rev-parse --verify FETCH_HEAD > "$BACKUP/pages-commit.txt"
mkdir "$BACKUP/site"
git archive FETCH_HEAD | tar -x -C "$BACKUP/site"
test -f "$BACKUP/site/index.html" && test -f "$BACKUP/site/CNAME" && test -f "$BACKUP/site/.nojekyll" && printf 'Saved frontend artifact in %s\n' "$BACKUP"
```

Check that the saved commit corresponds to the known-good production release
and retain the production frontend configuration securely. The artifact already
contains its build-time configuration; do not print or commit `.env` or secrets.
If rollback is separately authorized, from the repository with `BACKUP` set to
that saved directory, republish the saved artifact without rebuilding:

```sh
pnpm exec gh-pages -d "$BACKUP/site" --dotfiles --nojekyll --silent
```

This changes the Pages frontend only: it does not reset the game, database,
storage, or Edge Functions. Wait for Pages deployment, then reload and check
the build on a phone. The previous native iPhone camera UI may record at 480p
and does not guarantee 1080p or mid-record camera flip.

---

## 0. Pre-flight (before touching the hosted stack)

- [ ] Operator approval recorded for the staging project **and** for every
      destructive action in this run (reset, restart, wipe).
- [ ] Target is a **disposable staging Supabase project**, never the game-day
      project. `VITE_SUPABASE_*` in `.env` point at that ref, and the deployed
      build was produced from that `.env`.
- [ ] `pnpm exec supabase migration list` shows nothing pending.
- [ ] `node scripts/seed-game.mjs` run against that ref — output reads
      `teams: 4, categories: 4, tasks: 10, bonuses: 1, trivia: 12 questions`.
      Both seeders must have run at least once, or the host-panel reset has no
      stored setup to rebuild from.
- [ ] Edge function secrets set (`HOST_CODE` ≥12 chars, `OPENROUTER_*`,
      `GITHUB_*`, VAPID pair, `PUSH_DISPATCH_SECRET`) and the wrong-code `ping`
      curl rejects.
- [ ] Host code in Proton Pass (`christmas-quest-host-code`) on the host phone.
- [ ] `pnpm exec supabase secrets list` and the `host-op` / `frostbyte` /
      `push-notify` deploy match the commit being rehearsed.
- [ ] Host phone has location permission for the app **before** clock start —
      the start marker comes from that phone and a failed capture blocks start.
- [ ] Known clock state written down (fresh / running / ended): reset, restart,
      and export guard behave differently in each.

---

## 1. Hosted full-game rehearsal (one ordered pass)

One host laptop (host panel) + 4 phones (one per team). Staging data only.

### 1.1 Setup

- [ ] Host panel shows 4 teams, 4 categories, 10 tasks, "Best decoration" vote
      bonus, trivia idle, clock not started.
- [ ] Flag the return task: `set-task-flags` → `Couch check-in` `isReturn`.
      `config/game.json` ships **no** return flag; without this there is no
      penalty clock and no 150 m validation.
- [ ] Flag one first-mover task (`firstTeam`). No `first_team` bonus row exists
      and none can be inserted; the toggle is the only path.
- [ ] Optional: insert a `sweep_category` bonus mid-game if the run should cover
      sweeps.
- [ ] Scoring settings before start: soft 60 / hard 90 / maxPenalty 50,
      **test mode off** (decay and penalties are part of the run).

✅ Pass: every flag reads back in the host panel; nothing is editable that
should be locked later.

### 1.2 Join and player pool

- [ ] 4–8 people join by name from the welcome screen. No team, no team code.
- [ ] Reload resumes the same person; re-joining the same name converges on one
      person row instead of creating a duplicate.
- [ ] "Leave game" clears only the local session; the same name resumes the
      seat afterwards.
- [ ] Two joined players share no team assignment before the draft.

### 1.3 Trivia

- [ ] 12 questions, one per screen, progress visible, no per-answer feedback.
- [ ] Reload mid-quiz returns to the same question with answers intact.
- [ ] One attempt per person: resubmitting identical answers returns the same
      score; changed answers return 409.
- [ ] Scores/ranks hidden while phase is `idle`; closing trivia reveals ranks
      ordered score desc, elapsed asc.

### 1.4 Captains

- [ ] Offers roll in rank order after close; accept seats the captain on a
      captainless team; pass rolls the next candidate in immediately.
- [ ] No offer deadline exists (by design) — confirm the host `skip-current-offer`
      control unblocks a silent offer without taking that player out of the
      auto-assignment pool.
- [ ] If everyone passes once, the top-ranked players become captains without
      another offer. The host panel names the auto-assigned captains and the
      draft opens.

### 1.5 Snake draft

- [ ] `start-draft` shuffles once; repeat calls do not reshuffle.
- [ ] Order snakes (4 teams: 1-2-3-4-4-3-2-1…), `turn_seq` monotonic.
- [ ] A stale `turnSeq` returns 409 `stale_turn`; host skip and auto-pick both
      advance without retargeting a stale turn.
- [ ] Capacity holds at 5 seats, 4 for a small-team; completion flips phase to
      `complete`; post-draft free-agent pickup works and respects the caps.

### 1.6 Clock

- [ ] Start from the **host phone** only; the marker coordinates ride
      `scoring-start` and appear on the map.
- [ ] Second start returns 409; `set-limits` after start returns 409; point
      values freeze per task once that task has a submission.
- [ ] Each deadline beat lands once (P-1619): the soft warning in the last 15
      minutes before the soft limit, "Points are now decaying" at the soft
      limit, the hard warning in the final 10 minutes, and "Submissions closed"
      with the frozen return penalty at the hard stop. Check the tray with no
      push subscription; the same rows are what the devices receive.

### 1.7 Submissions

- [ ] Photo submit from each team; GPS captured on submit, never blocks.
- [ ] Video submit: device-camera recording, trimmed if needed to ≤60 s, ≤50 MB, posts and
      plays in feed and host review.
- [ ] Duplicate submission on an already-completed task posts without changing
      the score.
- [ ] Interrupt an upload (reload mid-upload), retry, and land it cleanly.
- [ ] Past the hard limit a new submission is refused (timed mode); with test
      mode on it would be accepted — know which mode is running.

### 1.8 Feed

- [ ] New submission card appears within ~2 s on a second phone, no refresh.
- [ ] Like, comment, delete-own-comment, emoji reaction all reconcile; a
      duplicate bumps its thread instead of creating a second card.
- [ ] Rejection closes the thread; a resubmission after rejection is a
      standalone post.

### 1.9 Scoreboard

- [ ] Team points appear after approval; reject/flag drops them live.
- [ ] Past the soft limit the badge shows the decayed value and turns yellow;
      past hard it reads Closed and turns red.
- [ ] Return penalty accrues only while a team's return is unapproved.

### 1.10 Map

- [ ] Check-in markers match each submit's GPS.
- [ ] Pills and the drag-up check-ins sheet open and close; a removed check-in
      closes the bubble and returns focus.
- [ ] Map pinch-zoom and pan do not scroll the page (device check also in §2).

### 1.11 Bonuses

- [ ] Manual award to a team lands in the scoreboard breakdown.
- [ ] First-mover pays once per configured task, from the earliest approved
      non-zero submission.
- [ ] Sweep bonus (if inserted) behaves the same mid-game.

### 1.12 Voting

- [ ] Vote gate: cards show Vote only when every team has one approved entry on
      the votable task and the task has ≥2 approved entries — or after the game
      ends.
- [ ] Voting for your own team is refused; changing a vote replaces it.
- [ ] Close awards plurality (ties per `config.tiebreak`); reopen does not clear
      ballots; re-close is idempotent; post-close vote returns 409.

### 1.13 Return task

- [ ] Submit the return task inside 150 m of the start marker → approved.
- [ ] Submit ~300 m away → `flagged`, host review queue, **never dropped**.
- [ ] Players cannot `flag` a return submission themselves.

### 1.14 Frostbyte

- [ ] `frostbyte-test` from the admin panel inserts one narrator post (LLM-free
      pipeline check).
- [ ] One periodic tick observed: needs ≥15 elapsed game minutes (shortest tick
      is 15 and must be strictly below the hard limit). Budget the idle time.
- [ ] Deterministic reminders appear without `OPENROUTER_API_KEY` and with the
      host panel closed (P-1608): ten minutes before each deadline, and the
      game-end notice. The `quest-push` cron drives the watcher, so closing
      the panel must not stop them.
- [ ] With `OPENROUTER_API_KEY` set, the halfway beat (halfway to the soft
      limit) posts one state-of-game commentary card naming the current leader.
- [ ] End game → wrap-up post within ~30 s; check `narrator_posts` if the feed
      card is missed.

### 1.15 End, export, acknowledge

- [ ] End game sets `ended_at` and stops the clock for everyone.
- [ ] Export downloads `christmas-quest-<YYYY-MM-DD>.json`; scoreboard
      recomputes from the archive without `scoreboard_error`.
- [ ] Acknowledge stamps `results_exported_at` + fingerprint.
- [ ] Reset an ended, unexported game → 409 `results_not_exported` (P17IX). A
      reset after a matched acknowledge succeeds.

### 1.16 Reset and second game

- [ ] Host-panel reset: scoreboard zero for every team, feed empty, clock and
      marker cleared, teams back to seeded names/mascots/colors, trivia reopened,
      settings editable again.
- [ ] Everyone joins by name at the start — people are never seeded.
- [ ] Prior-game evidence reservations cannot submit into the new game (intents
      are invalidated on reset).
- [ ] Bug reports survive the reset.
- [ ] Start a second game from the reset state and confirm the clock runs.

✅ Pass for §1: all sixteen legs green in one pass, one operator note per leg.
Any red leg is a fix issue with the failing step number — not a "retry later".

---

## 2. Device / hardware matrix

The party is phones in the field. Use Chrome for evidence capture on the
Galaxy S24 Ultra and Safari on iPhone.

| Device | Browser | Proves |
| --- | --- | --- |
| Galaxy S24 Ultra | Chrome (primary) | whole loop, 320–393 px, native capture, GPS, touch map, push |
| Any Android | Firefox | capture prompts players to switch to Chrome and rejoin by name; no picker (GH #54) |
| iPhone (iOS 16.4+) | Safari tab | layout, camera, video record/trim, GPS, in-app-only alerts |
| iPhone | Home Screen PWA | Web Push after Add to Home Screen, tap deep link |
| Any Android | in-app browser (Instagram/Messenger) | best-effort fallback, not a gate |

Per-device checks:

- [ ] **Camera**: Take a photo and Record video open the device camera without
      a library action in Task Detail. Verify front/rear switching, zoom, and
      flash where the camera app supports them. Cancel or deny access, then
      check the guidance and confirm retry works.
- [ ] **Camera app hand-off**: a photo or short video returns to the submission
      preview; a video over 60 s cannot submit until trimmed. Check that video
      records and plays back with sound.
- [ ] **Desktop exception**: Upload photo and Upload video intentionally use
      normal file pickers without `capture`.
- [ ] **Video trim**: drag both handles, preview the kept region, save ≤60 s;
      the end handle is reachable at both ends. Check up to 1080p (1920×1080)
      output for landscape 16:9 video.

HTML `capture` requests the device camera but cannot control or hide the
browser's own chooser. Task Detail does not open the known Android Firefox
chooser; use Chrome and rejoin by name instead. If another mobile browser
shows the library, record the browser and version and try Safari or Chrome.
Headless tests cannot verify the native UI.

- [ ] **Real GPS**: marker accuracy in the venue's building/outdoors; the return
      task boundary behaves at ~100 m and ~200 m. Samsung power saving must not
      freeze the fix.
- [ ] **Map touch**: one-finger drag pans without scrolling the page; two-finger
      pinch zooms without fighting the sheet; pills stay 44 px.
- [ ] **Layout**: 320 / 360 / 393 CSS px at 200% text, light and dark, no
      horizontal overflow, no bottom-nav/report overlap, safe-area insets.
- [ ] **Keyboard/forced colors** spot check: trivia, offer, draft, and the shell
      at 320 px.
- [ ] **Push, locked phone**: recipient gets the alert with the screen locked and
      the app backgrounded; tapping it lands on the right screen under the
      deployed path. Test captain offer, draft turn, feed post (with All), vote
      open, bonus award, the four deadline beats (soft warning, decay, hard
      warning, closed), a Frostbyte post, and the return deadline.
- [ ] **Upload over cellular**: a 60 s video posts on the venue's real network
      (or a throttled hotspot), with progress and a working retry.

---

## 3. Local vs hosted vs real device

What each layer can actually prove. Do not claim a device gate from a local run.

| Check | Local (`mise run verify`, Playwright fixtures) | Hosted project | Real device |
| --- | --- | --- | --- |
| Typecheck, build, bundle size | yes | — | — |
| SQL invariants: scoring, decay, penalty, vote gate, reset guard, export fingerprint, draft rules, identity guards | yes (disposable PG cluster) | — | — |
| Edge function routing, auth, rate limits | yes (Deno) | curl smoke | — |
| Layout, 200% text, forced colors, 44 px, landmarks | yes (Chromium + Firefox, 320/360/393) | — | final gate |
| Keyboard flows, focus return, dialog semantics | yes | — | spot check |
| Map pan via CDP touch / mouse drag, pill geometry | yes | — | pinch + drag on glass |
| Feed Vote/Like gating, comments, live updates | yes (mocked realtime) | yes (real realtime, two phones) | yes |
| Host panel clock start with GPS marker | mocked success/failure only | yes | yes |
| Realtime latency <2 s | no (mocked) | yes | yes |
| RLS/grants against the real project | SQL suite only | yes | — |
| Camera capture, system picker, mic | no | no | **only** |
| Video trim encode on device | unit/duration only | no | **only** |
| Real GPS accuracy, return-task distance | no (mocked coords) | no | **only** |
| Upload over real network / tus retry | no | yes (with real files) | yes |
| Web Push: VAPID, cron, locked delivery, deep link | mocked service + worker unit tests | config + logs | **only** |
| Frostbyte LLM output and tick cadence | mocked/unit | yes | — |
| HTTPS/manifest/service-worker install | no (fixture origin) | yes | yes |

Local commands: `mise run verify` (all lanes), `mise run verify:fast` (no
Postgres, no browser). Manual browser suites live in `tests/browser/` and are
not part of `pnpm test`.

---

## 4. Abort and rollback

Abort the run when: index/payload mismatch on the deployed build, a data-loss
bug outside the sanctioned reset, the export guard refusing a correctly
acknowledged archive, or anything that would leave the game-day project
touched.

- [ ] Stop taking submissions; do not "test around" a money leg (clock, export,
      reset).
- [ ] **Export first, always.** An ended game cannot be reset or clock-reset
      until its archive is exported and acknowledged (409 `results_not_exported`,
      code P17IX). Forcing (`--force`, `GAME_RESET_FORCE=1`,
      `bypassExportGuard`) throws the game away — it is the last resort on a
      disposable project only.
- [ ] Roll back by **re-seeding the staging project** (`scripts/seed-game.mjs`,
      then `seed-trivia.mjs` on a partial failure), not by hand-editing rows.
- [ ] Storage is never wiped by a reset: blobs from the rehearsal stay orphaned
      in the staging bucket. Clear them manually in staging only, or leave them
      (harmless at this volume).
- [ ] Data is disposable between games. The JSON archive is the only record;
      award reasons, submission review notes, per-award points, the trivia key,
      and feed likes/comments are not archived.
- [ ] If the staging project is unrecoverable, create a fresh project, push
      migrations, seed, redeploy functions, rebuild Pages from the staging
      `.env` — nothing in the app carries state.
- [ ] Record the abort reason and the last green step on the tracking issue
      before leaving the keyboard.

---

## 5. Outstanding dependencies

| Issue | Blocks | Note |
| --- | --- | --- |
| P-1570 | §1.14 | Frostbyte has never been observed working end to end. Rehearsal cannot claim the narrator leg until this is verified on the hosted stack; `frostbyte-test` covers the pipeline, not the LLM call. |
| P-1581 | §2 camera/picker/mic | Android Firefox pickers, upload progress, and VideoCapture button overlap (#54/#55/#56). Re-run the affected device rows after it lands. |
| P-1584 | §1.14 cadence | Ticks are still 15/30/45/60/75 on `main`; the 10-minute cadence changes what "one observed tick" means. Rehearse against whatever cadence is deployed, or redo the leg. |
| P-1576 | §2 video trim | Dual-handle slider + Mediabunny encode replaces the current trim UX; trim drag and encode time are device gates that must be redone after the rebuild. |
| P-1507 | §2 layout | Review findings (320 px brand collision, bottom-nav/report overlap, non-color current indicator, 44 px at 200% text) are device-verified only on the S24 Ultra Firefox pass. |
| P-1520 | §1.3–1.5 | Review findings on trivia/captain/draft UI (reconnect, offer countdown, host selection controls); the onboarding legs are only as trustworthy as that review. |
| P-1580 | §1.7–1.8 | Duplicate-submission pooling, thread bump, rejected-standalone posts (#60). Feed leg changes when it lands. |
| P-1582 | §1.9 | Decay badges, live penalty visibility, closed state (#61/#62/#63). Scoreboard readings differ before/after. |
| P-1583 | §1.10, §2 | Check-ins become a drag-up bottom sheet (#59); the map touch rows are re-run after it lands. |

Undocumented setting worth knowing: **test mode** (`game_state.test_mode`), opt-in
before start, locked with the scoring settings. It removes the time limit, decay,
and late-return penalty while keeping return GPS and first-mover rules. Nice for
a fast flow run; never use it for the scoring legs of §1.

---

## 6. Doc drift to fix alongside this file

- `docs/DEPLOYMENT.md` §10 (steps 1, and the "roster" in §9's verify) still
  describe team codes and a seeded 4-name roster. Joining is by name into a
  pool; people are never seeded.
- `docs/DEPLOYMENT.md` §4 lists `player_pairs` in the table check; that table is
  gone.
- `docs/DEPLOYMENT.md` §10 step 11 still says the 1/2-minute Frostbyte trick
  works (it was corrected later in the same step) — the shortest periodic tick
  is 15 minutes and must be strictly below the hard limit.
