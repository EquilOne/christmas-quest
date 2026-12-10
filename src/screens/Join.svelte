<script lang="ts">
  import { renderSVG } from 'uqr'
  import { HostOpError, joinPerson } from '../lib/host'
  import { supabase } from '../lib/supabase'
  import { normalizePersonName, PERSON_NAME_MAX } from '../../supabase/functions/_shared/person-name.ts'

  let {
    onjoined,
  }: {
    onjoined: (person: { personId: string; personName: string; teamId: string | null }) => void
  } = $props()

  // The address every other player's phone needs — the welcome IS the share
  // affordance: the link is displayed, copyable, and encoded in the QR.
  const shareUrl = new URL(import.meta.env.BASE_URL, location.origin).href
  const qrSvg = renderSVG(shareUrl, { ecc: 'M', border: 1 })

  const NAME_RULE = `Names are 1–${PERSON_NAME_MAX} letters, numbers, spaces, or ' . - — nothing else.`

  let name = $state('')
  let busy = $state(false)
  let error = $state<string | null>(null)
  // A name that is already in the game: join_person converges onto that
  // identity, so the screen pauses and asks before signing in as them.
  let resume = $state<{ personId: string; personName: string; teamId: string | null } | null>(null)
  let copied = $state(false)
  let copiedTimer: ReturnType<typeof setTimeout> | undefined

  // Fast feedback only — the edge re-normalizes authoritatively (one shared
  // module; codepoints, not HTML maxlength).
  const nameProblem = $derived.by(() => {
    if (!name.trim()) return null
    return normalizePersonName(name) ? null : NAME_RULE
  })

  const describedBy = $derived.by(() => {
    const ids = ['name-hint']
    if (nameProblem) ids.push('name-rule')
    if (error) ids.push('name-error')
    return ids.join(' ')
  })

  function clearResume() {
    resume = null
  }

  function copyLink() {
    navigator.clipboard?.writeText(shareUrl).then(
      () => {
        copied = true
        clearTimeout(copiedTimer)
        copiedTimer = setTimeout(() => (copied = false), 2000)
      },
      () => {},
    )
  }

  function signIn(personId: string, personName: string, teamId: string | null) {
    resume = null
    onjoined({ personId, personName, teamId })
  }

  async function submitName(e: SubmitEvent) {
    e.preventDefault()
    if (busy) return
    error = null
    const normalized = normalizePersonName(name)
    if (!normalized) {
      // Unreachable while the input is disabled on a shape problem; the live
      // rule text above the button is the surfaced message.
      return
    }
    busy = true
    try {
      const joined = await joinPerson(supabase!, normalized)
      if (joined.created) {
        signIn(joined.personId, joined.name, joined.teamId)
      } else {
        resume = { personId: joined.personId, personName: joined.name, teamId: joined.teamId }
      }
    } catch (e) {
      if (e instanceof HostOpError && e.status === 429) {
        error = 'Too many people are joining right now — wait a minute and try again.'
      } else if (e instanceof HostOpError && e.status !== undefined && e.status < 500) {
        error = e.message
      } else {
        error = "Can't reach the game right now. Check your connection and try again."
      }
    } finally {
      busy = false
    }
  }
</script>

<main class="screen">
  <form class="card welcome" onsubmit={submitName}>
    <img class="logo" src="{import.meta.env.BASE_URL}cq_logo.webp" width="88" height="88" alt="" />
    <h1>Christmas Quest</h1>
    <p class="muted">A family photo hunt on December 23 — one phone per person, join by name.</p>

    <section class="share" aria-label="Invite link">
      <h2 class="sub">Invite the family</h2>
      <div class="qr" aria-hidden="true">{@html qrSvg}</div>
      <div class="link-row">
        <code class="link">{shareUrl}</code>
        <button class="btn btn-sm btn-secondary" type="button" onclick={copyLink}>
          {copied ? 'Copied!' : 'Copy link'}
        </button>
      </div>
      <p class="muted tiny">Others scan the code or type this address into their browser.</p>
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
        aria-describedby={describedBy}
        disabled={busy}
        placeholder="e.g. Chase K."
        bind:value={name}
        oninput={clearResume}
      />
      <p id="name-hint" class="muted tiny">
        Already joined? Enter the same name to find yourself again.
      </p>
      {#if nameProblem}
        <p id="name-rule" class="muted tiny" aria-live="polite">{nameProblem}</p>
      {/if}

      {#if resume}
        <p class="error-box" role="alert">
          “{resume.personName}” is already in the game.
        </p>
        <button
          class="btn btn-secondary"
          type="button"
          disabled={busy}
          onclick={() => signIn(resume!.personId, resume!.personName, resume!.teamId)}
        >
          That's me — sign in
        </button>
        <p class="muted tiny">Not you? Change the name above.</p>
      {:else if error}
        <p class="error-box" id="name-error" role="alert">{error}</p>
      {/if}

      <button class="btn btn-primary" type="submit" disabled={busy || !name.trim() || nameProblem !== null}>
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
    gap: 1rem;
  }

  .logo {
    margin-inline: auto;
    display: block;
  }

  h1 {
    margin: 0;
    font-size: 1.6rem;
  }

  .sub {
    margin: 0 0 0.5rem;
    font-size: 1rem;
  }

  .share {
    border-top: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    padding-block: 1rem;
  }

  .qr {
    width: min(11rem, 60vw);
    margin: 0 auto 0.75rem;
    background: #fff;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 6px;
  }

  .qr :global(svg) {
    display: block;
    width: 100%;
    height: auto;
  }

  .link-row {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .link {
    font-size: 0.8rem;
    word-break: break-all;
    overflow-wrap: anywhere;
  }

  .join {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    text-align: start;
  }

  .name-label {
    font-weight: 650;
  }

  .name-input {
    width: 100%;
    min-height: var(--target-size);
    padding: 0.6rem 0.9rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--card);
    color: var(--text);
    font-size: 1.05rem;
  }

  .name-input:disabled {
    opacity: 0.6;
  }

  .muted.tiny {
    margin: 0;
  }
</style>
