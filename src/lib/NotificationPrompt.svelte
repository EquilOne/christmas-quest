<script lang="ts">
  import type { AlertLevel } from '../../supabase/functions/_shared/notifications'
  import type { Supabase } from './supabase'
  import {
    carryPushPrompt,
    pushPromptGame,
    pushPromptWanted,
    setPushPromptChoice,
    type PushPromptChoice,
  } from './pushPrompt'
  import { pushAvailability, requestAndSubscribe, savePush } from './web-push'

  let {
    supabase,
    personId,
    gameStart,
    level,
    onlevel,
  }: {
    supabase: Supabase
    personId: string
    gameStart: number | null
    level: AlertLevel
    onlevel: (level: AlertLevel) => void
  } = $props()

  const availability = pushAvailability()
  const permissionDenied =
    availability === 'available' &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'denied'
  // The answer given in THIS mount, so the card closes without waiting for a
  // re-render from storage; a new game start changes `game` and re-asks.
  let answered = $state<string | null>(null)
  const game = $derived(pushPromptGame(gameStart))
  const visible = $derived(answered !== game && pushPromptWanted(personId, gameStart))
  let busy = $state(false)
  let error = $state('')
  let card = $state<HTMLElement>()

  // P-1621: the card is fixed over the bottom of the page, where the footer
  // action row sits, and it covered the Notifications and Host setup links.
  // While it is up it publishes the room it needs on the root, and the footer
  // row spends it as margin-block-end so it steps above the card instead of
  // under it.
  $effect(() => {
    const el = card
    if (!el || !visible) return
    const publish = () => {
      const lift = Math.max(0, Math.round(window.innerHeight - el.getBoundingClientRect().top + 8))
      document.documentElement.style.setProperty('--push-prompt-space', `${lift}px`)
    }
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(el)
    window.addEventListener('resize', publish)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', publish)
      document.documentElement.style.removeProperty('--push-prompt-space')
    }
  })

  $effect(() => {
    // A pre-game answer is carried into the clock start so starting the game
    // does not re-ask, and a mid-game reload sees the carried answer.
    if (gameStart != null) carryPushPrompt(personId, gameStart)
  })

  function finish(choice: PushPromptChoice) {
    setPushPromptChoice(personId, gameStart, choice)
    answered = game
  }

  async function enable() {
    if (busy) return
    busy = true
    error = ''
    try {
      const subscription = await requestAndSubscribe()
      const next: Exclude<AlertLevel, 'muted'> = level === 'all' ? 'all' : 'important'
      try {
        await savePush(supabase, personId, subscription, next, false)
      } catch (cause) {
        await subscription.unsubscribe().catch(() => {})
        throw cause
      }
      onlevel(next)
      finish('enabled')
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not turn on background alerts.'
      // A refusal is an answer: do not ask again this game.
      if (typeof Notification !== 'undefined' && Notification.permission === 'denied')
        finish('declined')
    } finally {
      busy = false
    }
  }
</script>

{#if visible && availability === 'install'}
  <section class="push-prompt" aria-labelledby="push-prompt-heading" bind:this={card}>
    <h2 id="push-prompt-heading">Get alerts on game day</h2>
    <p>
      To get alerts while your iPhone or iPad is locked, add Christmas Quest to your Home Screen:
    </p>
    <ol>
      <li>In Safari, tap Share → Add to Home Screen.</li>
      <li>Open the app from your Home Screen, then turn on alerts here.</li>
    </ol>
    <div class="push-prompt-actions">
      <button class="btn btn-secondary" type="button" onclick={() => finish('declined')}>
        Not now
      </button>
    </div>
  </section>
{:else if visible && availability === 'available'}
  <section class="push-prompt" aria-labelledby="push-prompt-heading" bind:this={card}>
    <h2 id="push-prompt-heading">Get alerts when the app is closed</h2>
    {#if permissionDenied}
      <p>
        Notifications are blocked for this site, so background alerts can’t be turned on here.
        In-app alerts still show while the app is open.
      </p>
      <div class="push-prompt-actions">
        <button class="btn btn-secondary" type="button" onclick={() => finish('declined')}>
          Got it
        </button>
      </div>
    {:else}
      <p>
        Task drops, scores, and reminders can reach your phone even when Christmas Quest isn’t open.
      </p>
      <div class="push-prompt-actions">
        <button class="btn btn-primary" type="button" disabled={busy} onclick={enable}>
          Enable alerts
        </button>
        <button
          class="btn btn-secondary"
          type="button"
          disabled={busy}
          onclick={() => finish('declined')}
        >
          Not now
        </button>
      </div>
      {#if error}<p class="error-box" role="alert">{error}</p>{/if}
    {/if}
  </section>
{/if}

<style>
  .push-prompt {
    position: fixed;
    inset-block-end: calc(8px + env(safe-area-inset-bottom, 0px) + var(--bottom-nav-height, 0px));
    inset-inline: 8px;
    z-index: 1310;
    display: grid;
    gap: 8px;
    max-inline-size: min(34rem, calc(100% - 16px));
    max-block-size: 60dvh;
    overflow-y: auto;
    margin-inline: auto;
    padding: 12px 14px;
    background: var(--card);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    box-shadow: var(--shadow-md);
    text-align: start;
  }
  h2 {
    margin: 0;
    font-size: 1rem;
  }
  p,
  ol {
    margin: 0;
  }
  ol {
    padding-inline-start: 1.2rem;
  }
  .push-prompt-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .push-prompt-actions .btn {
    flex: 1 1 10rem;
    min-block-size: var(--target-size);
  }
</style>
