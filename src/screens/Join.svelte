<script lang="ts">
  import { renderSVG } from 'uqr'
  import { HostOpError, joinPerson } from '../lib/host'
  import { supabase } from '../lib/supabase'
  import {
    normalizePersonName,
    PERSON_NAME_MAX,
  } from '../../supabase/functions/_shared/person-name.ts'

  let {
    onjoined,
    notice = null,
  }: {
    onjoined: (person: { personId: string; personName: string; teamId: string | null }) => void
    notice?: string | null
  } = $props()

  // Relative Vite bases ('./') and nested Pages bases ('/quest/') both
  // resolve against the CURRENT DOCUMENT, not the bare origin: new URL('./',
  // 'https://host/quest/') lands on 'https://host/quest/'. The QR encodes
  // exactly the string that is displayed.
  const shareUrl = new URL(import.meta.env.BASE_URL, location.href).href
  // Spec quiet zone: 4 modules of margin on every side.
  const qrSvg = renderSVG(shareUrl, { ecc: 'M', border: 4 })

  const NAME_RULE = `Names are 1–${PERSON_NAME_MAX} letters, numbers, spaces, or ' . - — nothing else.`

  let name = $state('')
  let busy = $state(false)
  let error = $state<string | null>(null)
  // A name that is already in the game: join_person converges onto that
  // identity, so the screen pauses and asks before signing in as them.
  // Contract: duplicates are ALWAYS 200 + created=false convergence — there
  // is deliberately no 409 (a shared device signs the next person in by
  // name; the previous person recovers by re-entering their name). A 409 is
  // handled defensively anyway: it shows the same recovery affordance, and
  // confirming re-runs the join, which converges.
  let resume = $state<{
    personId: string | null
    personName: string
    teamId: string | null
    detail: string | null
  } | null>(null)
  // IME guard: a native submit that fires mid-composition (Safari submits
  // before compositionend) is held until the composition ends.
  let composing = $state(false)
  let copyState = $state<'idle' | 'ok' | 'fail'>('idle')
  let copiedTimer: ReturnType<typeof setTimeout> | undefined
  let heading = $state<HTMLHeadingElement>()

  // Fast feedback only — the edge re-normalizes authoritatively (one shared
  // module; codepoints, not HTML maxlength).
  const nameProblem = $derived.by(() => {
    if (!name.trim()) return null
    return normalizePersonName(name) ? null : NAME_RULE
  })

  const describedBy = $derived.by(() => {
    // name-rule is always mounted (a live region must exist before its text
    // changes to be announced).
    const ids = ['name-hint', 'name-rule']
    if (error) ids.push('name-error')
    return ids.join(' ')
  })

  // The view heading takes focus so arriving here (boot, leave, removal
  // notice) never strands the focus on <body>.
  $effect(() => {
    heading?.focus()
  })

  function clearResume() {
    resume = null
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl)
      copyState = 'ok'
    } catch {
      copyState = 'fail'
    }
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => (copyState = 'idle'), 2500)
  }

  function signIn(personId: string, personName: string, teamId: string | null) {
    resume = null
    onjoined({ personId, personName, teamId })
  }

  async function doJoin(rawName: string): Promise<boolean> {
    const normalized = normalizePersonName(rawName)
    if (!normalized) return false
    busy = true
    try {
      const joined = await joinPerson(supabase!, normalized)
      if (joined.created) {
        signIn(joined.personId, joined.name, joined.teamId)
      } else {
        resume = {
          personId: joined.personId,
          personName: joined.name,
          teamId: joined.teamId,
          detail: null,
        }
      }
      return true
    } catch (e) {
      if (e instanceof HostOpError && e.status === 429) {
        error = 'Too many people are joining right now — wait a minute and try again.'
      } else if (e instanceof HostOpError && e.status === 409) {
        // Defensive: join_person converges, so a 409 should not fire — but if
        // one ever does, it gets the same recovery affordance as a converged
        // duplicate (confirming re-runs the join, which converges).
        resume = { personId: null, personName: normalized, teamId: null, detail: e.message }
      } else if (e instanceof HostOpError && e.status !== undefined && e.status < 500) {
        error = e.message
      } else {
        error = "Can't reach the game right now. Check your connection and try again."
      }
      return false
    } finally {
      busy = false
    }
  }

  function confirmSignIn() {
    if (!resume || busy) return
    if (resume.personId) {
      signIn(resume.personId, resume.personName, resume.teamId)
      return
    }
    // No person id (409 path): re-run the join — convergence returns the
    // existing person, which signs straight in.
    const expected = resume.personName
    resume = null
    void (async () => {
      if (!(await doJoin(name))) return
      // doJoin may have repopulated resume with the converged person.
      const r = resume as { personId: string; personName: string; teamId: string | null } | null
      if (r?.personId && r.personName === expected) {
        resume = null
        signIn(r.personId, r.personName, r.teamId)
      }
    })()
  }

  async function submitName(e: SubmitEvent) {
    e.preventDefault()
    if (busy || composing) return
    error = null
    if (!name.trim()) {
      // `required` handles the empty case natively (browser-announced); this
      // is the fallback for engines that deliver the submit anyway.
      error = 'Enter your name to join.'
      return
    }
    await doJoin(name)
  }
</script>

<main class="screen">
  <form class="card welcome" onsubmit={submitName}>
    <img class="logo" src="{import.meta.env.BASE_URL}cq_logo.webp" width="88" height="88" alt="" />
    <h1 bind:this={heading} tabindex="-1">Christmas Quest</h1>
    <div class="lede">
      <p class="muted">The spirit of Christmas is out there. Will you find it?</p>
    </div>

    {#if notice}
      <p class="notice-box" role="status">{notice}</p>
    {/if}

    <section class="share" aria-label="Invite link">
      <h2 class="sub">Invite the family</h2>
      <div class="qr" aria-hidden="true">{@html qrSvg}</div>
      <div class="link-row">
        <code class="link">{shareUrl}</code>
        <button class="btn btn-sm btn-secondary" type="button" onclick={copyLink}>
          {copyState === 'ok' ? 'Copied!' : copyState === 'fail' ? 'Copy failed' : 'Copy link'}
        </button>
      </div>
      {#if copyState === 'fail'}
        <p class="muted tiny" role="status">Copy failed — long-press the link above to copy it.</p>
      {/if}
    </section>

    <div class="join">
      <label class="name-label" for="person-name">Your name</label>
      <input
        id="person-name"
        class="name-input"
        type="text"
        autocomplete="name"
        enterkeyhint="go"
        spellcheck="false"
        required
        aria-required="true"
        aria-describedby={describedBy}
        disabled={busy}
        placeholder="e.g. Holly N."
        bind:value={name}
        oninput={clearResume}
        oncompositionstart={() => (composing = true)}
        oncompositionend={() => (composing = false)}
      />
      <p id="name-hint" class="muted tiny">Already joined? Enter your name again.</p>
      <p id="name-rule" class="muted tiny live-rule" aria-live="polite">{nameProblem ?? ''}</p>

      {#if resume}
        <p class="error-box" role="alert">
          “{resume.personName}” {resume.detail ?? 'is already in the game.'}
        </p>
        <button class="btn btn-secondary" type="button" disabled={busy} onclick={confirmSignIn}>
          That's me — sign in
        </button>
        <p class="muted tiny">Not you? Edit the name.</p>
      {:else if error}
        <p class="error-box" id="name-error" role="alert">{error}</p>
      {/if}

      <button class="btn btn-primary" type="submit" disabled={busy || nameProblem !== null}>
        {busy ? 'Joining…' : 'Join'}
      </button>
    </div>
  </form>
</main>

<style>
  .welcome {
    width: min(100%, 24rem);
    text-align: center;
    display: flex;
    flex-direction: column;
    /* The whole page fits the window: the card's rhythm tightens on short
       viewports and never goes below its rem floor (which scales with the
       user's text size). */
    gap: clamp(0.375rem, 1.1dvh, 1rem);
  }

  /* The shell's .screen rules live in App.svelte and are component-scoped, so
     this view's own main element repeats them: full-height column, card
     centered, and the same gutters the shell uses (safe-area aware). */
  .screen {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    padding: max(24px, env(safe-area-inset-top, 0px)) max(16px, env(safe-area-inset-right, 0px))
      max(24px, env(safe-area-inset-bottom, 0px)) max(16px, env(safe-area-inset-left, 0px));
  }

  .logo {
    margin-inline: auto;
    display: block;
    /* 88px on a tall phone, shaved to 56px on a short one. */
    width: clamp(3.5rem, 8dvh, 5.5rem);
    height: auto;
  }

  h1 {
    margin: 0;
    font-size: 1.6rem;
  }

  /* Programmatic focus lands here on every view change so screen readers
     announce the view; the heading is not an interactive control and is not
     keyboard-tabbable, so no focus-ring belongs on it (#11). */
  h1:focus {
    outline: none;
  }

  /* Tagline, with the date/one-phone fact kept as a subordinate line. */
  .lede {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .lede p {
    margin: 0;
    text-wrap: pretty;
  }

  .sub {
    margin: 0 0 0.5rem;
    font-size: 1rem;
  }

  .notice-box {
    background: var(--card-soft);
    color: var(--text);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    padding: 0.875rem 1rem;
    font-weight: 500;
    text-wrap: pretty;
  }

  .share {
    border-top: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    padding-block: clamp(0.375rem, 1.5dvh, 1rem);
  }

  .qr {
    /* At least 140px so it stays scannable; shrinks from 11rem on short
       viewports. Square via its own box (the SVG fills the content box). */
    width: clamp(140px, 18dvh, 11rem);
    aspect-ratio: 1;
    margin: 0 auto clamp(0.375rem, 1dvh, 0.75rem);
    background: #fff;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    padding: 6px;
  }

  .qr :global(svg) {
    display: block;
    width: 100%;
    height: auto;
  }

  /* #12: the address reads first, the copy button sits beneath it. */
  .link-row {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
  }

  .link {
    font-size: 0.8rem;
    max-inline-size: 100%;
    word-break: break-all;
    overflow-wrap: anywhere;
  }

  .join {
    display: flex;
    flex-direction: column;
    gap: clamp(0.375rem, 0.9dvh, 0.6rem);
    text-align: start;
  }

  .name-label {
    font-weight: 650;
  }

  .name-input {
    width: 100%;
    min-height: var(--target-size);
    padding: 0.6rem 0.9rem;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--card);
    color: var(--text);
    font-size: 1.05rem;
  }

  .name-input:disabled {
    opacity: 0.6;
  }

  /* The persistent live validation region: mounted before its text changes,
     collapsed to nothing while empty. */
  .live-rule {
    margin: 0;
    min-height: 0;
  }

  .live-rule:empty {
    margin-block: 0;
  }

  .muted.tiny {
    margin: 0;
    font-size: 0.8rem;
    text-align: center;
  }
</style>
