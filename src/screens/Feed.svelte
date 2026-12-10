<script lang="ts">
  import { tick } from 'svelte'
  import { MediaQuery, SvelteSet } from 'svelte/reactivity'
  import type { Supabase } from '../lib/supabase'
  import type { SubmissionRow } from '../lib/config'
  import ApprovedIcon from '../lib/icons/ApprovedIcon.svelte'
  import CloseDarkIcon from '../lib/icons/CloseDarkIcon.svelte'
  import CloseLightIcon from '../lib/icons/CloseLightIcon.svelte'
  import FeedDarkIcon from '../lib/icons/FeedDarkIcon.svelte'
  import FeedLightIcon from '../lib/icons/FeedLightIcon.svelte'
  import FlaggedIcon from '../lib/icons/FlaggedIcon.svelte'
  import TrophyDarkIcon from '../lib/icons/TrophyDarkIcon.svelte'
  import TrophyLightIcon from '../lib/icons/TrophyLightIcon.svelte'
  import {
    fetchFeedSnapshot,
    buildThreads,
    buildBonusEvents,
    subscribeFeed,
    mediaPublicUrl,
    submissionKey,
    teamView,
    fmtFeedTime,
    flagSubmission,
    type FeedSnapshot,
    type FeedThread,
    type FeedBonusEvent,
    type MediaRow,
    type NarratorPostRow,
  } from '../lib/feed'

  let { supabase }: { supabase: Supabase } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const FeedIcon = $derived(darkScheme.current ? FeedDarkIcon : FeedLightIcon)
  const TrophyIcon = $derived(darkScheme.current ? TrophyDarkIcon : TrophyLightIcon)
  const CloseIcon = $derived(darkScheme.current ? CloseDarkIcon : CloseLightIcon)

  let snap = $state<FeedSnapshot | null>(null)
  let loading = $state(true)
  let loadError = $state(false)
  let connected = $state(false)
  let now = $state(Date.now())

  // Issue #5: one shared native <dialog> opened with showModal() for
  // fullscreen photo viewing; the page behind stays modal-inert.
  let viewerEl = $state<HTMLDialogElement | null>(null)
  let viewer = $state<{ src: string; alt: string } | null>(null)

  async function openViewer(src: string, alt: string): Promise<void> {
    if (viewerEl?.open) return
    viewer = { src, alt }
    await tick()
    viewerEl?.showModal()
  }

  function closeViewer(): void {
    viewerEl?.close()
  }

  // C17: realtime events can arrive before the snapshot resolves (and during a
  // resync refetch). They are buffered as replay closures and applied after the
  // snapshot lands — each application wins only if the event is newer than the
  // snapshot row it touches.
  let buffered: (() => void)[] = []
  let buffering = true

  function bufferOr(run: (snap: FeedSnapshot) => 'applied' | 'stale' | 'skip'): () => void {
    return () => {
      if (!snap || buffering) {
        buffered.push(() => {
          if (!snap) return
          run(snap)
        })
        return
      }
      run(snap)
    }
  }

  function applySubmissionRow(s: FeedSnapshot, row: SubmissionRow): 'applied' | 'stale' | 'skip' {
    const i = s.submissions.findIndex((x) => x.id === row.id)
    if (i === -1) {
      const known =
        s.tasks.some((t) => t.id === row.task_id) && s.teams.some((t) => t.id === row.team_id)
      if (!known) return 'skip'
      s.submissions.push(row)
      return 'applied'
    }
    if (row.revision > s.submissions[i].revision) {
      s.submissions[i] = row
      return 'applied'
    }
    return 'stale'
  }

  function drainBuffer(): void {
    buffering = false
    const pending = buffered
    buffered = []
    for (const run of pending) run()
  }

  // (team, task) key → bump timestamp. Render-only: submissions stay
  // individual rows; the bump just reorders the card and shows a NEW marker.
  let bumpAt = $state<Record<string, number>>({})
  // m6: seen keys are stamped with the bump that revealed them — a NEWER bump
  // re-arms the NEW marker instead of being swallowed by the old seen set.
  let seenKeys = new SvelteSet<string>()

  type FlagState = 'sending' | 'host-side'
  let flagState = $state<Record<string, FlagState>>({})

  let refreshing = false
  let refreshAgain = false

  async function load(): Promise<void> {
    if (refreshing) {
      refreshAgain = true
      return
    }
    refreshing = true
    try {
      do {
        refreshAgain = false
        buffering = true
        const s = await fetchFeedSnapshot(supabase)
        loadError = !s && !snap
        if (s) snap = s
        if (snap) drainBuffer()
        else buffered = []
        loading = false
      } while (refreshAgain)
    } finally {
      refreshing = false
    }
  }

  function resync(): void {
    void load()
  }

  function bump(key: string): void {
    bumpAt = { ...bumpAt, [key]: Date.now() }
  }

  function handleSubmissionInsert(row: SubmissionRow): void {
    bufferOr((s) => {
      const result = applySubmissionRow(s, row)
      if (result === 'applied') bump(submissionKey(row))
      if (result === 'skip') resync()
      return result
    })()
  }

  function handleSubmissionUpdate(row: SubmissionRow): void {
    bufferOr((s) => {
      const result = applySubmissionRow(s, row)
      if (result === 'skip') resync()
      return result
    })()
  }

  function handleMediaInsert(row: MediaRow): void {
    bufferOr((s) => {
      if (s.media.some((m) => m.id === row.id)) return 'stale'
      s.media.push(row)
      const sub = s.submissions.find((x) => x.id === row.submission_id)
      if (!sub) {
        // Media arrived before its submission event landed — refetch to be safe.
        resync()
        return 'applied'
      }
      bump(submissionKey(sub))
      return 'applied'
    })()
  }

  function handleNarratorInsert(row: NarratorPostRow): void {
    bufferOr((s) => {
      if (!row.game_start || Date.parse(row.game_start) !== Date.parse(s.narratorGameStart ?? '')) return 'skip'
      if (row.body && !s.narratorPosts.some((p) => p.id === row.id)) s.narratorPosts.push(row)
      return 'applied'
    })()
  }

  // The frostbyte function inserts the claim with an empty body, then fills it
  // in after generation — so UPDATE carries the post content.
  function handleNarratorUpdate(row: NarratorPostRow): void {
    bufferOr((s) => {
      if (!row.body || !row.game_start || Date.parse(row.game_start) !== Date.parse(s.narratorGameStart ?? '')) return 'skip'
      const i = s.narratorPosts.findIndex((p) => p.id === row.id)
      if (i === -1) s.narratorPosts.push(row)
      else if (row.body.length >= s.narratorPosts[i].body.length) s.narratorPosts[i] = row
      return 'applied'
    })()
  }

  $effect(() => {
    const unsubscribe = subscribeFeed(supabase, {
      onSubmissionInsert: handleSubmissionInsert,
      onSubmissionUpdate: handleSubmissionUpdate,
      onMediaInsert: handleMediaInsert,
      onNarratorInsert: handleNarratorInsert,
      onNarratorUpdate: handleNarratorUpdate,
      onResync: resync,
      onConnected: (c) => (connected = c),
    })
    void load()
    return unsubscribe
  })

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30000)
    return () => clearInterval(t)
  })

  type Item =
    | { kind: 'thread'; at: number; thread: FeedThread }
    | { kind: 'bonus'; at: number; ev: FeedBonusEvent }
    | { kind: 'narrator'; at: number; post: NarratorPostRow }

  const threads = $derived(snap ? buildThreads(snap) : [])
  const bonusEvents = $derived(snap ? buildBonusEvents(snap) : [])
  const narratorPosts = $derived(snap ? snap.narratorPosts.filter((p) => p.body) : [])

  const items = $derived.by(() => {
    const list: Item[] = []
    for (const thread of threads) {
      const bump = bumpAt[thread.key]
      const base = Date.parse(thread.lastActivityAt)
      list.push({ kind: 'thread', at: bump ? Math.max(bump, base) : base, thread })
    }
    for (const ev of bonusEvents) {
      list.push({ kind: 'bonus', at: Date.parse(ev.awardedAt), ev })
    }
    for (const post of narratorPosts) {
      list.push({ kind: 'narrator', at: Date.parse(post.created_at), post })
    }
    list.sort((a, b) => b.at - a.at)
    return list
  })

  function isNew(key: string): boolean {
    // m6: the marker is stamped with the bump that produced it — a fresh bump
    // re-arms NEW even if an older bump on the same card was already viewed.
    const stamp = bumpAt[key]
    return stamp != null && !seenKeys.has(`${key}@${stamp}`)
  }

  // A card counts as viewed once it's actually on screen.
  function markViewed(node: HTMLElement, seenStamp: string) {
    const reveal = () => seenKeys.add(seenStamp)
    if (typeof IntersectionObserver === 'undefined') {
      reveal()
      return {}
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          reveal()
          io.disconnect()
        }
      },
      { threshold: 0.2 },
    )
    io.observe(node)
    return { destroy: () => io.disconnect() }
  }

  async function flag(id: string): Promise<void> {
    if (flagState[id]) return
    flagState = { ...flagState, [id]: 'sending' }
    const result = await flagSubmission(supabase, id)
    if (result === 'flagged') {
      await load()
      delete flagState[id]
    } else {
      flagState[id] = 'host-side'
    }
  }

  </script>

<header class="header">
  <div class="title-row">
    <h1 tabindex="-1"><FeedIcon /> Feed</h1>
    {#if !connected}
      <span class="conn conn-off">reconnecting…</span>
    {:else}
      <span class="conn conn-on">live</span>
    {/if}
  </div>
  <p class="sub">All teams' evidence and bonus events</p>
</header>

<div class="feed">
  {#if loading}
    <p class="muted center-note">Loading the feed…</p>
  {:else if loadError}
    <p class="error-box">Couldn't load the feed. Check your connection and try again.</p>
    <button class="btn btn-secondary" type="button" onclick={load}>Retry</button>
  {:else if items.length === 0}
    <p class="muted center-note">Nothing yet — be the first team to submit!</p>
  {:else}
    {#each items as item (item.kind === 'thread' ? item.thread.key : item.kind === 'bonus' ? `b:${item.ev.id}` : `n:${item.post.id}`)}
      {#if item.kind === 'narrator'}
        <div class="card narrator-card" data-narrator-tick={item.post.tick}>
          <div class="narrator-head">
            <span class="narrator-emoji">❄️</span>
            <span class="narrator-name">Frostbyte</span>
            <span class="narrator-time">{fmtFeedTime(item.post.created_at, now)}</span>
          </div>
          <p class="narrator-body">{item.post.body}</p>
        </div>
      {:else if item.kind === 'bonus'}
        {@const v = teamView(item.ev.team)}
        <div class="card bonus-card" data-bonus-id={item.ev.id}>
          <span class="bonus-emoji"><TrophyIcon /></span>
          <div class="bonus-body">
            <span class="bonus-line">
              <span class="dot" style="background: {v.hex}"></span>
              <strong>{v.name}</strong> earned
              <strong>{item.ev.bonusName}</strong>
            </span>
            <span class="bonus-meta">
              +{item.ev.points} pts{item.ev.isSweep ? ' · sweep' : ''} · {fmtFeedTime(item.ev.awardedAt, now)}
            </span>
          </div>
        </div>
      {:else}
        {@const v = teamView(item.thread.team)}
        {@const flagged = isNew(item.thread.key)}
        {@const seenStamp = `${item.thread.key}@${bumpAt[item.thread.key] ?? 0}`}
        <section
          class="card thread"
          class:is-new={flagged}
          data-thread-key={item.thread.key}
          use:markViewed={seenStamp}
        >
          <div class="thread-head">
            <span class="avatar" style="background: {v.hex}">{v.name.charAt(0)}</span>
            <span class="team-name">{v.name}</span>
            <span class="task-name">· {item.thread.task.title}</span>
            {#if flagged}
              <span class="new-marker">NEW</span>
            {/if}
            <span class="thread-time">{fmtFeedTime(item.thread.lastActivityAt, now)}</span>
          </div>

          {#each item.thread.submissions.filter((s) => s.media.length > 0 && s.status !== 'rejected') as sub (sub.id)}
            <div class="media-cluster">
              {#each sub.media as m (m.id)}
                <!-- svelte-ignore a11y_media_has_caption -->
                {#if m.type === 'video'}
                  <video
                    class="video"
                    controls
                    playsinline
                    preload="metadata"
                    src={mediaPublicUrl(supabase, m)}
                  ></video>
                {:else}
                  <button
                    class="photo-btn"
                    type="button"
                    onclick={() => openViewer(mediaPublicUrl(supabase, m), `Evidence from ${sub.person_name}`)}
                  >
                    <img
                      class="photo"
                      loading="lazy"
                      alt="Evidence from {sub.person_name}"
                      src={mediaPublicUrl(supabase, m)}
                    />
                  </button>
                {/if}
              {/each}
            </div>
          {/each}

          <ul class="rows">
            {#each item.thread.submissions as sub (sub.id)}
              <li class="row">
                <div class="row-main">
                  <span class="person">{sub.person_name}</span>
                  <span class="time">{fmtFeedTime(sub.created_at, now)}</span>
                </div>
                <div class="row-side">
                  {#if sub.status === 'flagged'}
                    <span class="badge badge-medium"><FlaggedIcon /> flagged</span>
                  {:else if sub.status === 'rejected'}
                    <span class="badge badge-hard">rejected</span>
                  {:else if sub.status === 'approved'}
                    <span class="badge badge-easy"><ApprovedIcon /> approved</span>
                  {/if}
                  {#if flagState[sub.id] === 'sending'}
                    <span class="flag-note">sending…</span>
                  {:else if flagState[sub.id] === 'host-side'}
                    <span class="flag-note">Flagging is host-side for now — tell the host!</span>
                  {:else if sub.status !== 'rejected' && sub.status !== 'flagged'}
                    <button
                      class="flag-btn"
                      type="button"
                      onclick={() => flag(sub.id)}
                      aria-label="Flag this submission for review"
                    ><FlaggedIcon /> Flag</button>
                  {/if}
                </div>
              </li>
            {/each}
          </ul>
        </section>
      {/if}
    {/each}
  {/if}
</div>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
  bind:this={viewerEl}
  class="viewer"
  aria-label="Fullscreen photo"
  onclick={closeViewer}
  onclose={() => (viewer = null)}
>
  {#if viewer}
    <img class="viewer-img" src={viewer.src} alt={viewer.alt} />
  {/if}
  <button class="viewer-close" type="button" onclick={closeViewer} aria-label="Close"><CloseIcon /></button>
</dialog>

<style>
  .header {
    background: var(--card);
    color: var(--text);
    padding: max(12px, env(safe-area-inset-top)) 16px 14px;
    padding-left: max(16px, env(safe-area-inset-left));
    padding-right: max(16px, env(safe-area-inset-right));
    border-bottom: 1px solid var(--border);
    position: relative;
    z-index: 1;
  }

  .title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .sub {
    color: var(--muted);
    margin: 4px 0 0;
    font-size: 0.9rem;
    text-wrap: pretty;
  }

  .conn {
    font-size: 0.75rem;
    font-weight: 700;
    padding: 4px 10px;
    border-radius: 999px;
    white-space: nowrap;
    border: 1px solid var(--border);
    color: var(--muted);
    background: var(--card-soft);
  }

  .conn-on {
    color: var(--success-text);
    border-color: var(--success-text);
    background: var(--success-bg);
  }

  .conn-off {
    background: var(--warn-bg);
    border-color: var(--warn-text);
    color: var(--warn-text);
  }

  .feed {
    flex: 1;
    padding: 16px;
    padding-bottom: calc(84px + env(safe-area-inset-bottom));
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .center-note {
    text-align: center;
    margin-top: 24px;
  }

  .dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    flex-shrink: 0;
    display: inline-block;
  }

  /* Post-card treatment: the card carries no padding — the head and the
     action rows inset themselves so proof media can run edge-to-edge. */
  .thread {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 0;
    content-visibility: auto;
    contain-intrinsic-size: auto 420px;
  }

  .thread.is-new {
    border-color: var(--gold);
    box-shadow: 0 0 0 2px light-dark(rgb(146 96 10 / 0.25), rgb(245 158 11 / 0.35));
  }

  .thread-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 12px 14px 0;
  }

  .team-name {
    font-weight: 700;
    font-size: 1.05rem;
  }

  .task-name {
    color: var(--muted);
  }

  .thread-time {
    margin-left: auto;
    color: var(--muted);
    font-size: 0.82rem;
    white-space: nowrap;
  }

  .new-marker {
    background: var(--gold);
    color: light-dark(#ffffff, #1c0a00);
    font-size: 0.72rem;
    font-weight: 800;
    letter-spacing: 0.06em;
    padding: 3px 10px;
    border-radius: 999px;
  }

  /* Proof media: full-bleed across the card. Single item spans the card
     width; multiple items fall back to a 2-up grid. */
  .media-cluster {
    display: grid;
    grid-template-columns: 1fr;
    gap: 8px;
  }

  .media-cluster:has(> :nth-child(2)) {
    grid-template-columns: repeat(2, 1fr);
  }

  .photo {
    width: 100%;
    aspect-ratio: 4 / 5;
    object-fit: cover;
    background: var(--card-soft);
    max-inline-size: 100%;
    block-size: auto;
  }

  .media-cluster:has(> :nth-child(2)) .photo {
    aspect-ratio: 1;
  }

  .photo-btn {
    display: block;
    width: 100%;
    min-height: var(--target-size);
    padding: 0;
    border: 0;
    background: none;
    cursor: zoom-in;
  }

  /* Fullscreen viewer: native <dialog> in the top layer. Tap anywhere, the
     ✕ button, or Esc closes; pinch gestures zoom (iOS natively, Android via
     the pinch-zoom touch-action opt-in). */
  .viewer {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    max-width: none;
    max-height: none;
    margin: 0;
    padding: 0;
    border: 0;
    background: rgb(0 0 0 / 0.94);
    overscroll-behavior: contain;
  }

  .viewer::backdrop {
    background: rgb(0 0 0 / 0.94);
    overflow: hidden;
    overscroll-behavior: contain;
  }

  .viewer-img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    touch-action: pinch-zoom;
  }

  .viewer-close {
    position: absolute;
    top: max(10px, env(safe-area-inset-top));
    right: max(10px, env(safe-area-inset-right));
    min-width: var(--target-size);
    min-height: var(--target-size);
    color: #fff;
    font-size: 1.1rem;
    background: rgb(0 0 0 / 0.5);
    border: 1px solid rgb(255 255 255 / 0.4);
    border-radius: 999px;
  }

  .video {
    grid-column: 1 / -1;
    width: 100%;
    border-radius: 0;
    background: #000;
    aspect-ratio: 16 / 9;
    max-inline-size: 100%;
    block-size: auto;
  }

  .rows {
    list-style: none;
    margin: 0;
    padding: 0 14px 6px;
    border-top: 1px solid var(--border);
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 0;
    border-bottom: 1px solid var(--border);
    flex-wrap: wrap;
  }

  .row:last-child {
    border-bottom: none;
    padding-bottom: 2px;
  }

  .row-main {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
  }

  .person {
    font-weight: 600;
    overflow-wrap: break-word;
  }

  .time {
    color: var(--muted);
    font-size: 0.82rem;
    white-space: nowrap;
  }

  .row-side {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }

  .flag-btn {
    background: var(--card);
    border: 2px solid var(--gold);
    color: var(--gold);
    font-weight: 700;
    border-radius: 999px;
    padding: 8px 16px;
    min-height: var(--target-size);
    font-size: 0.9rem;
    transition: background-color 0.15s ease;
  }

  .flag-btn:hover {
    background: var(--warn-bg);
  }

  .flag-note {
    color: var(--muted);
    font-size: 0.82rem;
    font-weight: 600;
    text-wrap: pretty;
  }

  .bonus-card {
    display: flex;
    align-items: center;
    gap: 12px;
    background: light-dark(#fdf6e3, #422006);
    border-color: var(--gold);
  }

  .bonus-emoji {
    font-size: 1.6rem;
  }

  .bonus-body {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .bonus-line {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .bonus-meta {
    color: var(--muted);
    font-size: 0.85rem;
  }

  .narrator-card {
    background: light-dark(linear-gradient(135deg, #eff6ff, #e0f2fe), linear-gradient(135deg, #0c2a3a, #082f49));
    border: 2px solid light-dark(#bae6fd, #155e75);
  }

  .narrator-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .narrator-emoji {
    font-size: 1.3rem;
  }

  .narrator-name {
    font-weight: 800;
    color: light-dark(#0c4a6e, #7dd3fc);
    letter-spacing: 0.02em;
  }

  .narrator-time {
    margin-left: auto;
    color: var(--muted);
    font-size: 0.82rem;
    white-space: nowrap;
  }

  .narrator-body {
    margin: 0;
    color: var(--text);
    line-height: 1.5;
    text-wrap: pretty;
  }
</style>
