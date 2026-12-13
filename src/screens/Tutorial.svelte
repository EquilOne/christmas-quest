<script lang="ts">
  import type { GameLimits } from '../lib/game'

  let {
    limits,
    onfinish,
  }: {
    limits: GameLimits
    onfinish: (choice: 'completed' | 'skipped') => void
  } = $props()

  let heading = $state<HTMLHeadingElement>()
  $effect(() => {
    heading?.focus()
  })
</script>

<div class="card tutorial">
  <h1 bind:this={heading} tabindex="-1">How to play</h1>
  <p>Christmas Quest is a team scavenger hunt. Work together to earn the most points!</p>
  <p>
    <strong>Draft & tasks:</strong> Captains pick teammates in the draft. Open a task for directions and
    submit the requested photo or video. Approved tasks score once per team, and bonuses add points.
  </p>
  <p>
    <strong>Watch the clock:</strong>
    {#if limits.testMode}
      This is a test run, so there is no time limit. Take your time.
    {:else}
      Tasks are worth full points through minute {limits.soft}, then lose value until submissions
      close at minute {limits.hard}. Check in at the start marker by minute {limits.soft}{#if limits.maxPenalty > 0}
        {' '}to avoid a late penalty of up to {limits.maxPenalty} points{/if}.
    {/if}
  </p>
  <p>
    <strong>Around the app:</strong> Follow submissions in Feed, see check-ins on the Map, and watch live
    standings in Scores.
  </p>
  <div class="actions">
    <button class="btn btn-primary" type="button" onclick={() => onfinish('completed')}>
      Finish tutorial
    </button>
    <button class="btn btn-secondary" type="button" onclick={() => onfinish('skipped')}>
      Skip tutorial
    </button>
  </div>
</div>

<style>
  .tutorial {
    display: grid;
    gap: 0.75rem;
    inline-size: min(100%, 30rem);
  }

  p {
    margin: 0;
  }

  .actions {
    display: grid;
    gap: 8px;
  }
</style>
