<script lang="ts">
  import { sendFrostbyteTest } from '../../lib/host'
  import type { Supabase } from '../../lib/supabase'
  import type { HostCtx, HostOps } from './context'

  let {
    supabase,
    gameStart,
    ctx,
    wrap,
    done,
  }: {
    supabase: Supabase
    gameStart: number | null
    ctx: HostCtx
    wrap: HostOps['wrap']
    done: HostOps['done']
  } = $props()
</script>

<div class="card frostbyte">
  <h3 class="sub">Frostbyte narrator</h3>
  {#if gameStart == null}
    <p class="muted tiny">Start the clock first. Frostbyte only posts while the game runs.</p>
  {/if}
  <p class="muted tiny">
    Sends one narrator post to the feed without the AI, so you can check the feed card and the
    notification it fires.
  </p>
  <button
    class="btn btn-sm btn-secondary"
    type="button"
    disabled={ctx.busy || gameStart == null}
    onclick={() =>
      void wrap(async () => {
        await sendFrostbyteTest(supabase)
        done('Frostbyte test post sent to the feed.')
      })()}
  >
    Send test post
  </button>
</div>

<style>
  .frostbyte {
    display: grid;
    gap: 8px;
  }
  .frostbyte p {
    margin: 0;
    text-wrap: pretty;
  }
  .frostbyte button {
    justify-self: start;
  }
</style>
