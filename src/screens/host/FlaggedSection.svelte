<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../../lib/supabase'
  import { approveSubmission, rejectSubmission } from '../../lib/host'
  import { mediaPublicUrl, type MediaRow } from '../../lib/feed'
  import { pagedAll, tableOrder } from '../../lib/paged'
  import type { SubmissionRow } from '../../lib/scoring'
  import FlaggedIcon from '../../lib/icons/FlaggedIcon.svelte'
  import PartyPopperDarkIcon from '../../lib/icons/PartyPopperDarkIcon.svelte'
  import PartyPopperLightIcon from '../../lib/icons/PartyPopperLightIcon.svelte'
  import type { HostCtx, HostOps } from './context'
  import SectionShell from './SectionShell.svelte'

  let {
    supabase,
    submissions,
    onChanged,
    ctx,
    wrap,
    fail,
    done,
    backLabel,
    onback,
  }: {
    supabase: Supabase
    submissions: SubmissionRow[]
    onChanged: () => void | Promise<void>
    ctx: HostCtx
    wrap: HostOps['wrap']
    fail: HostOps['fail']
    done: HostOps['done']
    backLabel: string
    onback: () => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const PartyPopperIcon = $derived(darkScheme.current ? PartyPopperDarkIcon : PartyPopperLightIcon)

  type Media = MediaRow
  let flaggedMedia = $state<Map<string, Media[]>>(new Map())

  const flagged = $derived(submissions.filter((s) => s.status === 'flagged'))

  $effect(() => {
    const ids = flagged.map((f) => f.id)
    if (ids.length === 0) {
      flaggedMedia = new Map()
      return
    }
    let alive = true
    void pagedAll<MediaRow>(
      () => supabase.from('media').select('*').in('submission_id', ids),
      tableOrder('media')
    ).then((res) => {
      if (!alive) return
      const map = new Map<string, Media[]>()
      for (const m of res.data) {
        const list = map.get(m.submission_id)
        if (list) list.push(m)
        else map.set(m.submission_id, [m])
      }
      flaggedMedia = map
    })
    return () => {
      alive = false
    }
  })

  const doReject = (submissionId: string) =>
    wrap(async () => {
      if (!confirm('Reject this submission? The team loses those points.')) return
      await rejectSubmission(supabase, submissionId)
      onChanged()
      done('Submission rejected.')
    })

  const doApprove = (submissionId: string) =>
    wrap(async () => {
      await approveSubmission(supabase, submissionId)
      onChanged()
      done('Submission approved.')
    })

  function mediaUrl(m: Media): string {
    return mediaPublicUrl(supabase, m)
  }
</script>

<SectionShell title="Flagged for review" {backLabel} {onback}>
  {#snippet icon()}
    <FlaggedIcon />
  {/snippet}
  <div class="card">
    {#if flagged.length === 0}
      <p class="muted">Nothing flagged. <PartyPopperIcon /></p>
    {:else}
      {#each flagged as f (f.id)}
        <div class="flagged-row">
          <div class="flagged-info">
            <strong>{ctx.teamLabel(f.team_id)}</strong>
            <span class="muted">{ctx.taskTitle(f.task_id)}</span>
            <span class="muted tiny">by {f.person_name}</span>
          </div>
          {#each flaggedMedia.get(f.id) ?? [] as m (m.id)}
            {#if m.type === 'image'}
              <img class="thumb" src={mediaUrl(m)} alt="" />
            {:else}
              <!-- svelte-ignore a11y_media_has_caption -->
              <!-- m5: flagged videos play with visible controls, no audio surprise -->
              <video class="thumb" src={mediaUrl(m)} controls playsinline preload="metadata"
              ></video>
            {/if}
          {/each}
          <div class="flagged-actions">
            <button
              class="btn btn-sm btn-primary"
              type="button"
              disabled={ctx.busy}
              onclick={doApprove(f.id)}
            >
              Approve
            </button>
            <button
              class="btn btn-sm btn-danger"
              type="button"
              disabled={ctx.busy}
              onclick={doReject(f.id)}
            >
              Reject
            </button>
          </div>
        </div>
      {/each}
    {/if}
  </div>
</SectionShell>
