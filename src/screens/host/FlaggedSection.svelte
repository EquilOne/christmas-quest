<script lang="ts">
  import { tick } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import type { Supabase } from '../../lib/supabase'
  import { approveSubmission, rejectSubmission } from '../../lib/host'
  import { mediaPublicUrl, type MediaRow } from '../../lib/feed'
  import { pagedAll, tableOrder } from '../../lib/paged'
  import type { SubmissionRow } from '../../lib/scoring'
  import CloseDarkIcon from '../../lib/icons/CloseDarkIcon.svelte'
  import CloseLightIcon from '../../lib/icons/CloseLightIcon.svelte'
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
  const CloseIcon = $derived(darkScheme.current ? CloseDarkIcon : CloseLightIcon)

  type Media = MediaRow
  interface Viewer {
    kind: 'image' | 'video'
    src: string
    alt: string
    caption: string
  }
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

  // P-1615 (GH #69): the Feed's fullscreen viewer, reused here — one native
  // modal <dialog> in the top layer, so the platform supplies focus
  // containment, Escape and the device close gesture (CloseWatcher), and the
  // queue behind stays inert. A flagged photo is unjudgeable at 72px.
  let viewerEl = $state<HTMLDialogElement | null>(null)
  let viewer = $state<Viewer | null>(null)
  // html:has(dialog[open]) locks the page while the viewer is up, so the
  // queue's offset is remembered and restored on dismissal.
  let viewerScroll = 0

  async function openViewer(m: Media, f: SubmissionRow): Promise<void> {
    if (viewerEl?.open) return
    const task = ctx.taskTitle(f.task_id)
    viewer = {
      kind: m.type === 'video' ? 'video' : 'image',
      src: mediaUrl(m),
      alt: `Evidence from ${f.person_name} for ${task}`,
      caption: `${ctx.teamLabel(f.team_id)} · ${task} · by ${f.person_name}`,
    }
    viewerScroll = window.scrollY
    await tick()
    viewerEl?.showModal()
  }

  function closeViewer(): void {
    viewerEl?.close()
  }

  function onViewerClose(): void {
    viewer = null
    if (window.scrollY !== viewerScroll) window.scrollTo(0, viewerScroll)
  }

  // Native modal focus containment still lets a lone close button hand one
  // Tab stop to <body>. Wrap inside the viewer instead, so the queue's own
  // controls are never reachable while it is up.
  function onViewerKeydown(ev: KeyboardEvent): void {
    if (ev.key !== 'Tab' || !viewerEl) return
    const stops = [...viewerEl.querySelectorAll<HTMLElement>('button, video[controls]')]
    if (stops.length === 0) return
    const first = stops[0]
    const last = stops[stops.length - 1]
    const active = document.activeElement
    if (ev.shiftKey && (active === first || !viewerEl.contains(active))) {
      ev.preventDefault()
      last.focus()
    } else if (!ev.shiftKey && (active === last || !viewerEl.contains(active))) {
      ev.preventDefault()
      first.focus()
    }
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
              <button
                class="thumb-btn"
                type="button"
                onclick={() => openViewer(m, f)}
                aria-label="View photo from {f.person_name} fullscreen"
              >
                <img class="thumb" src={mediaUrl(m)} alt="" />
              </button>
            {:else}
              <div class="media-video">
                <!-- svelte-ignore a11y_media_has_caption -->
                <!-- m5: flagged videos play with visible controls, no audio surprise -->
                <video class="thumb" src={mediaUrl(m)} controls playsinline preload="metadata"
                ></video>
                <button
                  class="thumb-btn expand"
                  type="button"
                  onclick={() => openViewer(m, f)}
                  aria-label="Play video from {f.person_name} fullscreen"
                >
                  ⤢ Fullscreen
                </button>
              </div>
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

<!--
  P-1615: the queue's approve/reject stay where they are — the viewer is
  media only, so a judgement never happens on top of a half-hidden action
  row. Closing (✕, Escape, the device close gesture, or a tap on a photo)
  restores the queue's scroll offset.
-->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
  bind:this={viewerEl}
  class="viewer"
  aria-labelledby="flagged-viewer-caption"
  onclose={onViewerClose}
  onkeydown={onViewerKeydown}
  onclick={() => {
    if (viewer?.kind !== 'video') closeViewer()
  }}
>
  {#if viewer}
    {#if viewer.kind === 'video'}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video
        class="viewer-media"
        src={viewer.src}
        aria-label={viewer.alt}
        controls
        playsinline
        preload="metadata"
      ></video>
    {:else}
      <img class="viewer-media" src={viewer.src} alt={viewer.alt} />
    {/if}
  {/if}
  <p class="viewer-caption" id="flagged-viewer-caption">{viewer?.caption ?? ''}</p>
  <button class="viewer-close" type="button" onclick={closeViewer} aria-label="Close fullscreen">
    <CloseIcon />
  </button>
</dialog>
