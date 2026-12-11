<script lang="ts">
  import type { NotificationEvent } from '../../supabase/functions/_shared/notifications'

  let {
    events,
    onopen,
    ondismiss,
  }: {
    events: NotificationEvent[]
    onopen: (event: NotificationEvent) => void
    ondismiss: (id: number) => void
  } = $props()
</script>

{#if events.length}
  <section class="notifications" aria-label="Game alerts">
    {#each [...events]
      .sort((a, b) => Number(b.sticky) - Number(a.sticky) || b.id - a.id)
      .slice(0, 3) as event (event.id)}
      <div class="toast">
        <div class="message" role={event.sticky ? 'alert' : 'status'}>
          <strong>{event.title}</strong>
          <span>{event.body}</span>
        </div>
        <button type="button" aria-label={'Open ' + event.title} onclick={() => onopen(event)}>
          Open
        </button>
        <button
          type="button"
          aria-label={'Dismiss ' + event.title}
          onclick={() => ondismiss(event.id)}
        >
          ✕
        </button>
      </div>
    {/each}
  </section>
{/if}

<style>
  .notifications {
    position: sticky;
    inset-block-start: var(--top-bar-height, 0px);
    z-index: 1170;
    display: grid;
    gap: 4px;
    inline-size: min(100%, 34rem);
    max-block-size: calc(
      100dvh - var(--top-bar-height, 0px) - var(--bottom-nav-height, 0px) - 60px
    );
    overflow-y: auto;
    margin-inline: auto;
    padding: 4px max(8px, var(--inset-right)) 4px max(8px, var(--inset-left));
  }
  .toast {
    display: flex;
    background: var(--card);
    box-shadow: var(--shadow-md);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
  }
  button {
    min-block-size: var(--target-size);
    min-inline-size: var(--target-size);
    padding: 6px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text);
    font: inherit;
  }
  .message {
    flex: 1;
    padding: 6px;
    text-align: start;
    overflow-wrap: anywhere;
  }
  strong {
    display: block;
  }
  @media (max-height: 360px) {
    .notifications {
      position: static;
      max-block-size: none;
    }
  }
</style>
