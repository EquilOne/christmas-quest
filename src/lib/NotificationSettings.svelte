<script lang="ts">
  import type { AlertLevel } from '../../supabase/functions/_shared/notifications'
  import { getHostCode } from './host'
  import { session } from './session.svelte'
  import type { Supabase } from './supabase'
  import {
    pushAvailability,
    registerPushWorker,
    removePush,
    savePush,
    subscribeForPush,
  } from './web-push'

  let {
    supabase,
    personId,
    level,
    signal,
    onlevel,
    onsignal,
    onclose,
  }: {
    supabase: Supabase
    personId: string
    level: AlertLevel
    signal: boolean
    onlevel: (level: AlertLevel) => void
    onsignal: (signal: boolean) => void
    onclose: () => void
  } = $props()

  let dialog: HTMLDialogElement
  const availability = pushAvailability()
  const hostKey = 'cq:host-push'
  const canHost = Boolean(getHostCode())
  let host = $state(false)
  let registration = $state<ServiceWorkerRegistration>()
  let subscription = $state<PushSubscription | null>(null)
  let error = $state('')
  let busy = $state(false)
  let loading = $state(availability === 'available')

  $effect(() => {
    dialog.showModal()
    try {
      host = canHost && localStorage.getItem(hostKey) === personId
    } catch {
      host = false
    }
    if (availability !== 'available') return
    void registerPushWorker()
      .then(async (worker) => {
        subscription = await worker.pushManager.getSubscription()
        registration = worker
      })
      .catch(() => (error = 'Could not start background alerts on this device.'))
      .finally(() => (loading = false))
  })

  async function applyPush(next: AlertLevel, enable = false, nextHost = host) {
    busy = true
    error = ''
    try {
      if (next === 'muted' && subscription) {
        await removePush(supabase, personId, subscription)
        subscription = null
      } else if (registration && next !== 'muted' && (subscription || enable)) {
        const sub = subscription ?? (await subscribeForPush(registration))
        try {
          if (personId !== session.personId) {
            await sub.unsubscribe()
            return
          }
          await savePush(supabase, personId, sub, next, nextHost)
          if (personId !== session.personId) {
            await removePush(supabase, personId, sub)
            return
          }
        } catch (e) {
          if (!subscription) await sub.unsubscribe()
          throw e
        }
        subscription = sub
      }
      onlevel(next)
      host = nextHost
      try {
        if (host) localStorage.setItem(hostKey, personId)
        else localStorage.removeItem(hostKey)
      } catch {
        return
      }
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not update background alerts.'
    } finally {
      busy = false
    }
  }

  async function disable() {
    if (!subscription) return
    busy = true
    error = ''
    try {
      await removePush(supabase, personId, subscription)
      subscription = null
    } catch {
      error = 'Could not remove background alerts. Try again.'
    } finally {
      busy = false
    }
  }
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="notification-heading"
  {onclose}
  oncancel={(event) => {
    if (busy) event.preventDefault()
  }}
>
  <h2 id="notification-heading">Notifications</h2>
  <label>
    Alert level
    <select
      disabled={busy || loading}
      value={level}
      onchange={(event) => {
        const next = event.currentTarget.value as AlertLevel
        event.currentTarget.value = level
        void applyPush(next)
      }}
    >
      <option value="all">All</option>
      <option value="important">Important only</option>
      <option value="muted">Muted</option>
    </select>
  </label>
  <label>
    <input
      type="checkbox"
      checked={signal}
      onchange={(event) => onsignal(event.currentTarget.checked)}
    />
    Chime and vibration for urgent alerts
  </label>
  {#if availability === 'install'}
    <p>To get alerts when your iPhone or iPad is locked:</p>
    <ol>
      <li>In Safari, tap Share → Add to Home Screen.</li>
      <li>Open Christmas Quest from your Home Screen and enable alerts here.</li>
    </ol>
  {:else if availability === 'available'}
    {#if canHost}
      <label>
        <input
          type="checkbox"
          checked={host}
          disabled={busy || loading}
          onchange={(event) => void applyPush(level, false, event.currentTarget.checked)}
        />
        Include host alerts on this device
      </label>
    {/if}
    {#if subscription}
      <button class="btn btn-secondary" type="button" disabled={busy} onclick={disable}>
        Turn off background alerts
      </button>
    {:else}
      <button
        class="btn btn-primary"
        type="button"
        disabled={busy || !registration || level === 'muted'}
        onclick={() => void applyPush(level, true)}
      >
        Enable background alerts
      </button>
    {/if}
  {:else}
    <p>
      {availability === 'unconfigured'
        ? 'Background alerts aren’t configured for this build.'
        : 'Background alerts aren’t supported in this browser.'}
      You can still see alerts while the app is open.
    </p>
  {/if}
  {#if error}<p class="error-box" role="alert">{error}</p>{/if}
  <button class="btn btn-secondary" type="button" disabled={busy} onclick={() => dialog.close()}>
    Done
  </button>
</dialog>

<style>
  dialog {
    inline-size: min(calc(100% - 24px), 28rem);
    max-block-size: 90dvh;
    padding: 16px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--card);
    color: var(--text);
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 60%);
  }
  h2 {
    margin: 0 0 8px;
  }
  select {
    min-block-size: var(--target-size);
  }
  label {
    display: flex;
    align-items: center;
    gap: 8px;
    min-block-size: var(--target-size);
  }
  button {
    margin-block: 4px;
  }
</style>
