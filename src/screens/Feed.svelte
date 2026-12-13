<script lang="ts">
  import { tick } from 'svelte'
  import { MediaQuery, SvelteSet } from 'svelte/reactivity'
  import type { Supabase } from '../lib/supabase'
  import type { SubmissionRow } from '../lib/config'
  import StandingsMini from '../lib/StandingsMini.svelte'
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
    fetchBonuses,
    buildThreads,
    buildBonusEvents,
    subscribeFeed,
    mediaPublicUrl,
    submissionKey,
    threadedSubmissions,
    mediaTagFor,
    teamView,
    fmtFeedTime,
    flagSubmission,
    type FeedSnapshot,
    type FeedThread,
    type FeedBonusEvent,
    type MediaRow,
    type NarratorPostRow,
  } from '../lib/feed'
  import { session } from '../lib/session.svelte'
  import { castVote } from '../lib/host'
  import BallotDarkIcon from '../lib/icons/BallotDarkIcon.svelte'
  import BallotLightIcon from '../lib/icons/BallotLightIcon.svelte'
  import {
    buildLikeState,
    buildCommentLikeState,
    buildEmojiReactionState,
    fetchReactionRows,
    fetchCommentReactionRows,
    fetchEmojiReactionRows,
    fetchCommentCounts,
    fetchComments,
    fetchPeopleNames,
    fetchMyVotes,
    toggleLike as toggleLikeOp,
    toggleCommentLike as toggleCommentLikeOp,
    toggleEmojiReaction as toggleEmojiReactionOp,
    topReactions,
    withMyReaction,
    REACTION_EMOJIS,
    reactionLabel,
    addComment as addCommentOp,
    deleteComment as deleteCommentOp,
    friendlyEngagementError,
    isValidCommentBody,
    commentCodePoints,
    toCommentViews,
    type CommentView,
    type EmojiTally,
  } from '../lib/engagement'
  import { voteStackForTask, type VoteGateContext } from '../lib/voteGate'
  import {
    voteCandidates,
    buildVoteSlides,
    clampSlideIndex,
    slideIndexFromScroll,
  } from '../lib/feedVotes'

  let { supabase, onstandings }: { supabase: Supabase; onstandings: () => void } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const FeedIcon = $derived(darkScheme.current ? FeedDarkIcon : FeedLightIcon)
  const TrophyIcon = $derived(darkScheme.current ? TrophyDarkIcon : TrophyLightIcon)
  const CloseIcon = $derived(darkScheme.current ? CloseDarkIcon : CloseLightIcon)
  const BallotIcon = $derived(darkScheme.current ? BallotDarkIcon : BallotLightIcon)

  let snap = $state<FeedSnapshot | null>(null)
  let loading = $state(true)
  let loadError = $state(false)
  let connected = $state(false)
  let now = $state(Date.now())
  let headerHeight = $state(0)
  // Stuck, the pill floats this far below the shell bars (see
  // .standings-pill) so it never sits attached to the app header.
  const PILL_GAP = 10

  // The standings pill sticks PILL_GAP under the shell bars (and grows when
  // the accordion expands): publish its height plus that gap so
  // scroll-padding-top (app.css) keeps focused elements clear of it.
  $effect(() => {
    const root = document.documentElement.style
    root.setProperty('--screen-header-height', `${headerHeight + PILL_GAP}px`)
    return () => root.removeProperty('--screen-header-height')
  })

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

  // P-1515 engagement: likes/comments per submission + vote-vs-like
  // eligibility. Session (not props) so this screen needs no App.svelte
  // change while P-1509 rewrites it.
  let likeCounts = $state<Record<string, number>>({})
  let myLiked = $state(new SvelteSet<string>())
  let likeBusy = $state<Record<string, boolean>>({})
  let likeError = $state<Record<string, string | null>>({})
  let myVotes = $state<Record<string, string>>({})
  let voteBusy = $state<Record<string, boolean>>({})
  let voteError = $state<Record<string, string | null>>({})
  let voteNotice = $state<Record<string, string | null>>({})
  // Vote-card carousel: one scroll-snap track per vote-eligible thread. The
  // index is the slide actually on screen — the overlay Vote button ballots
  // for that slide's submission.
  let carouselIndex = $state<Record<string, number>>({})
  let carouselEls = $state<Record<string, HTMLElement | undefined>>({})
  let commentCounts = $state<Record<string, number>>({})
  let engagementLoaded = $state(false)
  // P-1545: comment likes share the post-like machinery, keyed by comment id.
  let commentLikeCounts = $state<Record<string, number>>({})
  let myCommentLiked = $state(new SvelteSet<string>())
  let commentLikeBusy = $state<Record<string, boolean>>({})
  let commentLikeError = $state<Record<string, string | null>>({})
  // P-1551: one emoji reaction per person per post. Tallies arrive in display
  // order (count desc, then first-created) so the pill order never shuffles.
  let emojiTallies = $state<Record<string, EmojiTally[]>>({})
  let myEmoji = $state<Record<string, string>>({})
  let emojiBusy = $state<Record<string, boolean>>({})
  let emojiError = $state<Record<string, string | null>>({})
  let emojiPick = $state<Record<string, boolean>>({})
  let emojiPickEls = $state<Record<string, HTMLElement | undefined>>({})
  let emojiTriggerEls = $state<Record<string, HTMLButtonElement | undefined>>({})
  let openThread = $state<Record<string, boolean>>({})
  let threadComments = $state<Record<string, CommentView[]>>({})
  let threadLoading = $state<Record<string, boolean>>({})
  let threadError = $state<Record<string, string | null>>({})
  let composerBody = $state<Record<string, string>>({})
  let composerComposing = $state<Record<string, boolean>>({})
  let composerBusy = $state<Record<string, boolean>>({})
  let composerError = $state<Record<string, string | null>>({})
  let threadEls = $state<Record<string, HTMLElement | undefined>>({})
  let toggleEls = $state<Record<string, HTMLButtonElement | undefined>>({})
  let engGen = 0
  // C2: per-thread generation. Every load writes only if it is still the
  // newest for that submission.
  let threadGen: Record<string, number> = {}
  let bonusGen = 0

  // C1: bonuses gate the Vote button. Award/close/reopen changes arrive on
  // the feed channel; re-read the table rather than patching payloads, and
  // let the template's eligibility derive from the fresh rows.
  async function refreshBonuses(): Promise<void> {
    const gen = ++bonusGen
    const rows = await fetchBonuses(supabase)
    if (gen !== bonusGen || !rows || !snap) return
    snap.bonuses = rows
  }

  async function loadEngagement(): Promise<void> {
    const pid = session.personId
    const ids = snap ? snap.submissions.map((s) => s.id) : []
    const gen = ++engGen
    if (!pid || ids.length === 0) {
      engagementLoaded = Boolean(pid)
      return
    }
    const [reactions, commentReactions, emojiReactions, counts, votes] = await Promise.all([
      fetchReactionRows(supabase, ids),
      fetchCommentReactionRows(supabase),
      fetchEmojiReactionRows(supabase, ids),
      fetchCommentCounts(supabase, ids),
      fetchMyVotes(supabase, pid),
    ])
    if (gen !== engGen) return
    if (reactions) {
      const st = buildLikeState(reactions, pid)
      likeCounts = Object.fromEntries(st.counts)
      myLiked = new SvelteSet(st.liked)
    }
    if (commentReactions) {
      const st = buildCommentLikeState(commentReactions, pid)
      commentLikeCounts = Object.fromEntries(st.counts)
      myCommentLiked = new SvelteSet(st.liked)
    }
    if (emojiReactions) {
      const st = buildEmojiReactionState(emojiReactions, pid)
      emojiTallies = Object.fromEntries(st.tallies)
      myEmoji = Object.fromEntries(st.mine)
    }
    if (counts) commentCounts = Object.fromEntries(counts)
    if (votes) myVotes = Object.fromEntries(votes)
    engagementLoaded = true
    // Open threads re-read too, so a teammate's comment appears live.
    for (const id of Object.keys(openThread)) {
      if (openThread[id]) void loadThread(id)
    }
  }

  // C2: no `loaded` short-circuit and no loading guard — a refresh that lands
  // while another is in flight is dropped only by an OLDER generation, never
  // silently skipped. Opening a thread always fetches.
  async function loadThread(subId: string): Promise<void> {
    const gen = (threadGen[subId] ?? 0) + 1
    threadGen = { ...threadGen, [subId]: gen }
    threadLoading = { ...threadLoading, [subId]: true }
    const rows = await fetchComments(supabase, subId)
    const names = rows
      ? await fetchPeopleNames(supabase, [...new Set(rows.map((r) => r.person_id))])
      : null
    if (threadGen[subId] !== gen) return
    if (rows && names) {
      threadComments = { ...threadComments, [subId]: toCommentViews(rows, names) }
      threadError = { ...threadError, [subId]: null }
      if (snap) commentCounts = { ...commentCounts, [subId]: rows.length }
    } else {
      threadError = { ...threadError, [subId]: "Couldn't load comments — try again." }
    }
    threadLoading = { ...threadLoading, [subId]: false }
  }

  function toggleThread(subId: string): void {
    const open = !openThread[subId]
    // Closing from inside the panel (keyboard) would drop focus on <body>;
    // hand it back to the toggle that controls the panel.
    const restore =
      openThread[subId] === true && (threadEls[subId]?.contains(document.activeElement) ?? false)
    openThread = { ...openThread, [subId]: open }
    if (!open) {
      if (restore) void tick().then(() => toggleEls[subId]?.focus())
      return
    }
    void loadThread(subId)
    void tick().then(() => threadEls[subId]?.focus())
  }

  async function restoreFocus(btn?: HTMLButtonElement | null): Promise<void> {
    if (!btn) return
    await tick()
    const active = document.activeElement
    if (active === btn || (active && active !== document.body)) return
    // Disabling a button mid-request blurs it to <body>; if the player has not
    // moved focus deliberately, hand it back so keyboard flow continues.
    btn.focus()
  }

  // L2: like toggling is not idempotent. After a failed call the server may
  // still have applied it, so re-read the reaction rows; only when that also
  // fails do we fall back to the optimistic rollback.
  async function refreshReactions(): Promise<boolean> {
    const pid = session.personId
    const ids = snap ? snap.submissions.map((s) => s.id) : []
    if (!pid || ids.length === 0) return false
    const rows = await fetchReactionRows(supabase, ids)
    if (!rows) return false
    const st = buildLikeState(rows, pid)
    likeCounts = Object.fromEntries(st.counts)
    myLiked = new SvelteSet(st.liked)
    return true
  }

  // Same reconcile as posts, for comment likes.
  async function refreshCommentReactions(): Promise<boolean> {
    const pid = session.personId
    if (!pid) return false
    const rows = await fetchCommentReactionRows(supabase)
    if (!rows) return false
    const st = buildCommentLikeState(rows, pid)
    commentLikeCounts = Object.fromEntries(st.counts)
    myCommentLiked = new SvelteSet(st.liked)
    return true
  }

  // P-1551: the emoji toggle is not idempotent either, so a failed call
  // re-reads the rows before falling back to a rollback.
  async function refreshEmojiReactions(): Promise<boolean> {
    const pid = session.personId
    const ids = snap ? snap.submissions.map((s) => s.id) : []
    if (!pid || ids.length === 0) return false
    const rows = await fetchEmojiReactionRows(supabase, ids)
    if (!rows) return false
    const st = buildEmojiReactionState(rows, pid)
    emojiTallies = Object.fromEntries(st.tallies)
    myEmoji = Object.fromEntries(st.mine)
    return true
  }

  function toggleReactionPicker(subId: string): void {
    const open = !emojiPick[subId]
    emojiPick = { ...emojiPick, [subId]: open }
    if (open) void tick().then(() => emojiPickEls[subId]?.querySelector('button')?.focus())
  }

  function closeReactionPicker(subId: string, focusTrigger = true): void {
    if (!emojiPick[subId]) return
    emojiPick = { ...emojiPick, [subId]: false }
    if (focusTrigger) void tick().then(() => emojiTriggerEls[subId]?.focus())
  }

  async function toggleEmojiFor(subId: string, emoji: string): Promise<void> {
    const pid = session.personId
    if (!pid || emojiBusy[subId]) return
    closeReactionPicker(subId, false)
    const previous = myEmoji[subId]
    const prevTallies = emojiTallies[subId] ?? []
    // Same emoji again is a toggle off (the RPC deletes the row).
    const nextEmoji = previous === emoji ? undefined : emoji
    emojiTallies = { ...emojiTallies, [subId]: withMyReaction(prevTallies, previous, nextEmoji) }
    const optimisticMine = { ...myEmoji }
    if (nextEmoji) optimisticMine[subId] = nextEmoji
    else delete optimisticMine[subId]
    myEmoji = optimisticMine
    emojiBusy = { ...emojiBusy, [subId]: true }
    emojiError = { ...emojiError, [subId]: null }
    try {
      const res = await toggleEmojiReactionOp(supabase, pid, subId, emoji)
      emojiTallies = { ...emojiTallies, [subId]: res.counts }
      if (res.emoji) myEmoji = { ...myEmoji, [subId]: res.emoji }
      else {
        const next = { ...myEmoji }
        delete next[subId]
        myEmoji = next
      }
    } catch (e) {
      if (!(await refreshEmojiReactions())) {
        emojiTallies = { ...emojiTallies, [subId]: prevTallies }
        const next = { ...myEmoji }
        if (previous) next[subId] = previous
        else delete next[subId]
        myEmoji = next
      }
      emojiError = {
        ...emojiError,
        [subId]: friendlyEngagementError(e, "Couldn't update the reaction, try again."),
      }
    } finally {
      emojiBusy = { ...emojiBusy, [subId]: false }
      await restoreFocus(emojiTriggerEls[subId])
    }
  }

  // Tap outside, or Escape while a picker is open, closes it and hands focus
  // back to the button that opened it.
  $effect(() => {
    if (!Object.values(emojiPick).some(Boolean)) return
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null
      if (!target) return
      for (const [id, open] of Object.entries(emojiPick)) {
        if (!open) continue
        if (emojiPickEls[id]?.contains(target)) continue
        if (emojiTriggerEls[id]?.contains(target)) continue
        emojiPick = { ...emojiPick, [id]: false }
      }
    }
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      const open = Object.entries(emojiPick)
        .filter(([, isOpen]) => isOpen)
        .map(([id]) => id)
      if (open.length === 0) return
      ev.preventDefault()
      const next = { ...emojiPick }
      for (const id of open) next[id] = false
      emojiPick = next
      void tick().then(() => emojiTriggerEls[open[0]]?.focus())
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  })

  async function toggleLikeFor(subId: string, btn?: HTMLButtonElement): Promise<void> {
    const pid = session.personId
    if (!pid || likeBusy[subId]) return
    const wasLiked = myLiked.has(subId)
    const prevCount = likeCounts[subId] ?? 0
    if (wasLiked) myLiked.delete(subId)
    else myLiked.add(subId)
    likeCounts = { ...likeCounts, [subId]: Math.max(0, prevCount + (wasLiked ? -1 : 1)) }
    likeBusy = { ...likeBusy, [subId]: true }
    likeError = { ...likeError, [subId]: null }
    try {
      const res = await toggleLikeOp(supabase, pid, subId)
      likeCounts = { ...likeCounts, [subId]: res.count }
      if (res.liked) myLiked.add(subId)
      else myLiked.delete(subId)
    } catch (e) {
      if (!(await refreshReactions())) {
        if (wasLiked) myLiked.add(subId)
        else myLiked.delete(subId)
        likeCounts = { ...likeCounts, [subId]: prevCount }
      }
      likeError = {
        ...likeError,
        [subId]: friendlyEngagementError(e, "Couldn't update the like — try again."),
      }
    } finally {
      likeBusy = { ...likeBusy, [subId]: false }
      await restoreFocus(btn)
    }
  }

  async function toggleCommentLikeFor(
    subId: string,
    commentId: string,
    btn?: HTMLButtonElement
  ): Promise<void> {
    const pid = session.personId
    if (!pid || commentLikeBusy[commentId]) return
    const wasLiked = myCommentLiked.has(commentId)
    const prevCount = commentLikeCounts[commentId] ?? 0
    if (wasLiked) myCommentLiked.delete(commentId)
    else myCommentLiked.add(commentId)
    commentLikeCounts = {
      ...commentLikeCounts,
      [commentId]: Math.max(0, prevCount + (wasLiked ? -1 : 1)),
    }
    commentLikeBusy = { ...commentLikeBusy, [commentId]: true }
    commentLikeError = { ...commentLikeError, [subId]: null }
    try {
      const res = await toggleCommentLikeOp(supabase, pid, commentId)
      commentLikeCounts = { ...commentLikeCounts, [commentId]: res.count }
      if (res.liked) myCommentLiked.add(commentId)
      else myCommentLiked.delete(commentId)
    } catch (e) {
      if (!(await refreshCommentReactions())) {
        if (wasLiked) myCommentLiked.add(commentId)
        else myCommentLiked.delete(commentId)
        commentLikeCounts = { ...commentLikeCounts, [commentId]: prevCount }
      }
      commentLikeError = {
        ...commentLikeError,
        [subId]: friendlyEngagementError(e, "Couldn't update the like — try again."),
      }
    } finally {
      commentLikeBusy = { ...commentLikeBusy, [commentId]: false }
      await restoreFocus(btn)
    }
  }

  // Every slide is exactly one track width wide, so index N sits N widths in.
  // Jumps are instant: a smooth glide would leave the index and the visible
  // slide disagreeing mid-animation, and the ballot must always target the
  // slide under it (reduced motion is respected by not animating at all).
  function goToSlide(key: string, index: number, count: number): void {
    const next = clampSlideIndex(index, count)
    carouselIndex = { ...carouselIndex, [key]: next }
    const el = carouselEls[key]
    if (el) el.scrollTo({ left: next * el.clientWidth })
  }

  function onCarouselScroll(key: string, count: number, ev: Event): void {
    const el = ev.currentTarget as HTMLElement
    const next = slideIndexFromScroll(el.scrollLeft, el.clientWidth, count)
    if ((carouselIndex[key] ?? 0) !== next) carouselIndex = { ...carouselIndex, [key]: next }
  }

  function onCarouselKey(key: string, count: number, ev: KeyboardEvent): void {
    const at = carouselIndex[key] ?? 0
    if (ev.key === 'ArrowRight') goToSlide(key, at + 1, count)
    else if (ev.key === 'ArrowLeft') goToSlide(key, at - 1, count)
    else if (ev.key === 'Home') goToSlide(key, 0, count)
    else if (ev.key === 'End') goToSlide(key, count - 1, count)
    else return
    ev.preventDefault()
  }

  async function castVoteFor(
    sub: SubmissionRow,
    bonusId: string,
    btn?: HTMLButtonElement
  ): Promise<void> {
    const pid = session.personId
    if (!pid || voteBusy[sub.id]) return
    voteBusy = { ...voteBusy, [sub.id]: true }
    voteError = { ...voteError, [sub.id]: null }
    voteNotice = { ...voteNotice, [sub.id]: null }
    try {
      await castVote(supabase, { bonusId, submissionId: sub.id, personId: pid })
      myVotes = { ...myVotes, [bonusId]: sub.id }
      voteNotice = { ...voteNotice, [sub.id]: 'Vote saved; change it before voting closes.' }
    } catch (e) {
      voteError = {
        ...voteError,
        [sub.id]: friendlyEngagementError(
          e,
          "Couldn't record the vote — check your connection and try again."
        ),
      }
    } finally {
      voteBusy = { ...voteBusy, [sub.id]: false }
      await restoreFocus(btn)
    }
  }

  async function postComment(subId: string): Promise<void> {
    const pid = session.personId
    if (!pid || composerBusy[subId]) return
    // L4: never swallow the submit silently. A stuck composition flag (the
    // browser skipped compositionend, e.g. IME canceled by focus loss) gets a
    // message; blur and a visibility fallback normally clear it first.
    if (composerComposing[subId]) {
      composerComposing = { ...composerComposing, [subId]: false }
      composerError = { ...composerError, [subId]: 'Finish the word you are typing, then post.' }
      return
    }
    // Validation is authoritative on CODE POINTS (each emoji counts once);
    // the textarea's maxlength is only a coarse UTF-16 guard.
    const raw = composerBody[subId] ?? ''
    if (!isValidCommentBody(raw)) {
      composerError = { ...composerError, [subId]: 'Comment must be 1–500 characters.' }
      return
    }
    composerBusy = { ...composerBusy, [subId]: true }
    composerError = { ...composerError, [subId]: null }
    try {
      const row = await addCommentOp(supabase, pid, subId, raw.trim())
      const view: CommentView = {
        id: row.id,
        body: row.body,
        createdAt: row.created_at,
        personId: row.person_id,
        authorName: session.personName ?? 'You',
        authorTeamId: session.teamId,
      }
      threadComments = { ...threadComments, [subId]: [...(threadComments[subId] ?? []), view] }
      threadError = { ...threadError, [subId]: null }
      commentCounts = { ...commentCounts, [subId]: (commentCounts[subId] ?? 0) + 1 }
      composerBody = { ...composerBody, [subId]: '' }
    } catch (e) {
      composerError = {
        ...composerError,
        [subId]: friendlyEngagementError(e, "Couldn't post the comment — try again."),
      }
    } finally {
      composerBusy = { ...composerBusy, [subId]: false }
    }
  }

  async function deleteCommentFor(subId: string, commentId: string): Promise<void> {
    const pid = session.personId
    if (!pid || composerBusy[subId]) return
    if (!window.confirm('Delete this comment?')) return
    const prev = threadComments[subId] ?? []
    threadComments = { ...threadComments, [subId]: prev.filter((c) => c.id !== commentId) }
    commentCounts = {
      ...commentCounts,
      [subId]: Math.max(0, (commentCounts[subId] ?? prev.length) - 1),
    }
    composerBusy = { ...composerBusy, [subId]: true }
    try {
      await deleteCommentOp(supabase, pid, commentId)
    } catch (e) {
      threadComments = { ...threadComments, [subId]: prev }
      commentCounts = { ...commentCounts, [subId]: prev.length }
      composerError = {
        ...composerError,
        [subId]: friendlyEngagementError(e, "Couldn't delete the comment — try again."),
      }
      return
    } finally {
      composerBusy = { ...composerBusy, [subId]: false }
    }
    toggleEls[subId]?.focus()
  }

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
      if (!row.game_start || Date.parse(row.game_start) !== Date.parse(s.narratorGameStart ?? ''))
        return 'skip'
      if (row.body && !s.narratorPosts.some((p) => p.id === row.id)) s.narratorPosts.push(row)
      return 'applied'
    })()
  }

  // The frostbyte function inserts the claim with an empty body, then fills it
  // in after generation — so UPDATE carries the post content.
  function handleNarratorUpdate(row: NarratorPostRow): void {
    bufferOr((s) => {
      if (
        !row.body ||
        !row.game_start ||
        Date.parse(row.game_start) !== Date.parse(s.narratorGameStart ?? '')
      )
        return 'skip'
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
      onReactionChange: () => void loadEngagement(),
      onCommentChange: () => void loadEngagement(),
      onCommentLikeChange: () => void loadEngagement(),
      onEmojiReactionChange: () => void loadEngagement(),
      onBonusesChange: () => void refreshBonuses(),
    })
    void load()
    return unsubscribe
  })

  // L4 fallback: an IME can be torn down without compositionend (tab switch,
  // app hidden). Clearing the flag on hide keeps Post working next time.
  $effect(() => {
    const reset = () => {
      if (document.visibilityState === 'hidden') composerComposing = {}
    }
    document.addEventListener('visibilitychange', reset)
    return () => document.removeEventListener('visibilitychange', reset)
  })

  // Engagement follows the snapshot's submission set (snapshot load,
  // resync, realtime inserts all land here; engGen drops stale races).
  $effect(() => {
    const ids = snap ? snap.submissions.map((s) => s.id).join(',') : ''
    void ids
    void loadEngagement()
  })

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30000)
    return () => clearInterval(t)
  })

  type Item =
    | { kind: 'thread'; at: number; thread: FeedThread }
    | { kind: 'bonus'; at: number; ev: FeedBonusEvent }
    | { kind: 'narrator'; at: number; post: NarratorPostRow }

  // P-1529: the vote stack is gated on the same rule cast_bonus_vote enforces
  // (src/lib/voteGate.ts). Mapped field-by-field so an approval, a team edit or
  // the host ending the game re-evaluates visibility live, not only a new row.
  const voteGate = $derived.by<VoteGateContext>(() => ({
    votableTaskIds: new Set((snap?.tasks ?? []).filter((t) => t.votable).map((t) => t.id)),
    submissions: (snap?.submissions ?? []).map((s) => ({
      id: s.id,
      task_id: s.task_id,
      team_id: s.team_id,
      status: s.status,
    })),
    teams: (snap?.teams ?? []).map((t) => ({ id: t.id })),
    endedAt: snap?.endedAt ?? null,
  }))

  const threads = $derived(snap ? buildThreads(snap) : [])
  const bonusEvents = $derived(snap ? buildBonusEvents(snap) : [])
  const narratorPosts = $derived(snap ? snap.narratorPosts.filter((p) => p.body) : [])
  // Comment authors carry live people.team_id, so the label follows host
  // seating rather than the submission's team snapshot.
  const teamLabelById = $derived(
    new Map((snap?.teams ?? []).map((team) => [team.id, teamView(team).name]))
  )
  function commentTeamLabel(teamId: string | null): string {
    if (teamId === null) return 'In the pool'
    return teamLabelById.get(teamId) ?? 'Unknown team'
  }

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

  // Spoken summary for the reaction pill's accessible name.
  function reactionSummary(subId: string): string {
    return topReactions(emojiTallies[subId] ?? [])
      .map((t) => `${reactionLabel(t.emoji)} ${t.count}`)
      .join(', ')
  }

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
      { threshold: 0.2 }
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
</header>

<div class="standings-pill" bind:offsetHeight={headerHeight}>
  <StandingsMini {supabase} teamId={session.teamId} {onstandings} collapsible flat />
</div>

<div class="feed">
  {#if loading}
    <p class="muted center-note">Loading feed…</p>
  {:else if loadError}
    <p class="error-box">Couldn't load the feed. Check your connection and try again.</p>
    <button class="btn btn-secondary" type="button" onclick={load}>Retry</button>
  {:else if items.length === 0}
    <p class="muted center-note">Nothing on the feed yet.</p>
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
              <strong>{v.name}</strong>
              {#if session.teamId !== null && item.ev.team.id === session.teamId}
                <span class="own-team-tag">Your team</span>
              {/if}
              earned
              <strong>{item.ev.bonusName}</strong>
            </span>
            <span class="bonus-meta">
              +{item.ev.points} pts{item.ev.isSweep ? ' · sweep' : ''} · {fmtFeedTime(
                item.ev.awardedAt,
                now
              )}
            </span>
          </div>
        </div>
      {:else}
        {@const v = teamView(item.thread.team)}
        {@const flagged = isNew(item.thread.key)}
        {@const seenStamp = `${item.thread.key}@${bumpAt[item.thread.key] ?? 0}`}
        <!--
          P-1529: the vote stack renders only once public.vote_is_open is true
          — open non-judged vote bonus, every team entered on the task (or the
          game ended) and at least two approved entries. Until then the card is
          an ordinary thread: nothing locked, nothing disabled. Once open, the
          stack still needs a rival-team approved submission from the viewer.
        -->
        {@const vBonus = voteStackForTask(snap?.bonuses ?? [], item.thread.task.id, voteGate)}
        {@const candidates = voteCandidates(item.thread.submissions, vBonus, session.teamId)}
        {@const slides = buildVoteSlides(candidates)}
        {@const voteCard = candidates.length > 0}
        <section
          class="card thread"
          class:is-new={flagged}
          class:vote-card={voteCard}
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

          {#if voteCard && vBonus && slides.length > 0}
            {@const count = slides.length}
            {@const idx = clampSlideIndex(carouselIndex[item.thread.key] ?? 0, count)}
            {@const slide = slides[idx]}
            {@const shown = item.thread.submissions.find((s) => s.id === slide.submissionId)}
            {@const mine = myVotes[vBonus.id] === slide.submissionId}
            <div class="vote-carousel">
              <!--
                role=group + aria-roledescription announces the carousel; the
                track is focusable so arrow keys scroll it like any horizontal
                scroller, and each slide names its position. Chrome (arrows,
                dots) is hidden for a single candidate.
              -->
              <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
              <div class="carousel" class:over-video={slide.media.type === 'video'}>
                <div
                  class="carousel-track"
                  role="group"
                  aria-roledescription="carousel"
                  aria-label="Vote candidates for {item.thread.task.title}"
                  tabindex="0"
                  bind:this={carouselEls[item.thread.key]}
                  onscroll={(e) => onCarouselScroll(item.thread.key, count, e)}
                  onkeydown={(e) => onCarouselKey(item.thread.key, count, e)}
                >
                  {#each slides as s, i (s.media.id)}
                    {@const who = item.thread.submissions.find((x) => x.id === s.submissionId)}
                    <div
                      class="slide"
                      class:voted={myVotes[vBonus.id] === s.submissionId}
                      role="group"
                      aria-roledescription="slide"
                      aria-label="{i + 1} of {count}: {who?.person_name ?? 'A player'}"
                    >
                      {#if s.media.type === 'video'}
                        <!-- svelte-ignore a11y_media_has_caption -->
                        <video
                          class="video carousel-video"
                          controls
                          playsinline
                          preload="metadata"
                          src={mediaPublicUrl(supabase, s.media)}
                        ></video>
                      {:else}
                        <button
                          class="photo-btn"
                          type="button"
                          onclick={() =>
                            openViewer(
                              mediaPublicUrl(supabase, s.media),
                              `Evidence from ${who?.person_name ?? 'a player'}`
                            )}
                        >
                          <img
                            class="photo"
                            loading="lazy"
                            alt="Evidence from {who?.person_name ?? 'a player'}"
                            src={mediaPublicUrl(supabase, s.media)}
                          />
                        </button>
                      {/if}
                    </div>
                  {/each}
                </div>
                {#if count > 1}
                  <button
                    class="car-arrow prev"
                    type="button"
                    aria-label="Previous candidate"
                    onclick={() => goToSlide(item.thread.key, idx - 1, count)}
                  >
                    ‹
                  </button>
                  <button
                    class="car-arrow next"
                    type="button"
                    aria-label="Next candidate"
                    onclick={() => goToSlide(item.thread.key, idx + 1, count)}
                  >
                    ›
                  </button>
                {/if}
                <!--
                  Scrim-backed overlay: only the 44px button takes pointer
                  events, so a tap elsewhere on the photo still opens the
                  fullscreen viewer.
                -->
                <div class="vote-overlay">
                  <button
                    class="act-btn vote-btn"
                    type="button"
                    disabled={voteBusy[slide.submissionId] ?? false}
                    aria-pressed={mine}
                    aria-label={mine
                      ? `Voted for ${shown?.person_name ?? 'this'}'s submission — change vote`
                      : `Vote for ${shown?.person_name ?? 'this'}'s submission`}
                    onclick={(e) => shown && castVoteFor(shown, vBonus.id, e.currentTarget)}
                  >
                    <BallotIcon />
                    {mine ? 'Voted' : 'Vote'}
                  </button>
                </div>
              </div>
              {#if count > 1}
                <div class="car-dots">
                  {#each slides as s, i (s.media.id)}
                    <button
                      class="car-dot"
                      class:active={i === idx}
                      type="button"
                      aria-current={i === idx ? 'true' : undefined}
                      aria-label="Show candidate {i + 1} of {count}"
                      onclick={() => goToSlide(item.thread.key, i, count)}
                    >
                      <span></span>
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          {/if}

          <!-- Candidate media already lives in the carousel above; rejected
               proof still shows under a tag instead of disappearing. -->
          {#each threadedSubmissions(item.thread.submissions).filter((s) => !(voteCard && candidates.includes(s))) as sub (sub.id)}
            {@const mediaTag = mediaTagFor(sub.status)}
            <div class="media-cluster-wrap">
              {#if mediaTag}
                <p class="media-tag">{mediaTag}</p>
              {/if}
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
                      onclick={() =>
                        openViewer(mediaPublicUrl(supabase, m), `Evidence from ${sub.person_name}`)}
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
            </div>
          {/each}

          <ul class="rows">
            {#each item.thread.submissions as sub (sub.id)}
              <li class="row" data-submission-id={sub.id}>
                <!-- Poster left, review state right on the same line. -->
                <div class="row-head">
                  <span class="person">{sub.person_name}</span>
                  <span class="time">{fmtFeedTime(sub.created_at, now)}</span>
                  <!-- P-1551: reaction pills sit beside the review badge. -->
                  <div class="row-meta">
                    {#if (emojiTallies[sub.id] ?? []).length > 0}
                      <span
                        class="badge reaction-top"
                        aria-label="Reactions: {reactionSummary(sub.id)}"
                      >
                        {#each topReactions(emojiTallies[sub.id] ?? []) as t, i (t.emoji)}
                          {#if i > 0}<span class="reaction-dot">·</span>{/if}
                          <span class:mine={myEmoji[sub.id] === t.emoji}>{t.emoji} {t.count}</span>
                        {/each}
                      </span>
                    {/if}
                    {#if sub.status === 'flagged'}
                      <span class="badge badge-medium"><FlaggedIcon /> flagged</span>
                    {:else if sub.status === 'rejected'}
                      <span class="badge badge-hard">rejected</span>
                    {:else if sub.status === 'approved'}
                      <span class="badge badge-easy"><ApprovedIcon /> approved</span>
                    {/if}
                  </div>
                </div>

                <!-- Like, Comments, React, Flag share one line, in that order. -->
                <div class="action-row">
                  {#if session.personId}
                    <button
                      class="act-btn like-btn"
                      class:liked={myLiked.has(sub.id)}
                      type="button"
                      disabled={likeBusy[sub.id] ?? false}
                      aria-pressed={myLiked.has(sub.id)}
                      aria-label={myLiked.has(sub.id)
                        ? `Liked · ${likeCounts[sub.id] ?? 0} likes — unlike ${sub.person_name}'s submission`
                        : `Like ${sub.person_name}'s submission`}
                      onclick={(e) => toggleLikeFor(sub.id, e.currentTarget)}
                    >
                      ♥ {myLiked.has(sub.id) ? 'Liked' : 'Like'} · {likeCounts[sub.id] ?? 0}
                    </button>
                    <button
                      class="act-btn"
                      type="button"
                      aria-expanded={openThread[sub.id] ?? false}
                      aria-controls="thread-{sub.id}"
                      onclick={() => toggleThread(sub.id)}
                      bind:this={toggleEls[sub.id]}
                    >
                      {engagementLoaded ? `Comments · ${commentCounts[sub.id] ?? 0}` : 'Comments'}
                    </button>
                    <button
                      class="act-btn reaction-btn"
                      class:picked={Boolean(myEmoji[sub.id])}
                      type="button"
                      disabled={emojiBusy[sub.id] ?? false}
                      aria-expanded={emojiPick[sub.id] ?? false}
                      aria-controls="reaction-picker-{sub.id}"
                      aria-label={myEmoji[sub.id]
                        ? `Your reaction on ${sub.person_name}'s submission, change it`
                        : `React to ${sub.person_name}'s submission`}
                      bind:this={emojiTriggerEls[sub.id]}
                      onclick={() => toggleReactionPicker(sub.id)}
                    >
                      react
                    </button>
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
                    >
                      <FlaggedIcon /> Flag
                    </button>
                  {/if}
                </div>

                {#if session.personId && emojiPick[sub.id]}
                  <!--
                    P-1551: the picker is a full-width strip under the row, not
                    a floating popover — on a phone nothing can overflow the
                    card, and every choice keeps a 44px target.
                  -->
                  <div
                    class="reaction-picker"
                    id="reaction-picker-{sub.id}"
                    role="group"
                    aria-label="Pick a reaction"
                    bind:this={emojiPickEls[sub.id]}
                  >
                    {#each REACTION_EMOJIS as emoji (emoji)}
                      <button
                        class="reaction-choice"
                        type="button"
                        aria-pressed={myEmoji[sub.id] === emoji}
                        aria-label={reactionLabel(emoji)}
                        onclick={() => toggleEmojiFor(sub.id, emoji)}
                      >
                        {emoji}
                      </button>
                    {/each}
                  </div>
                {/if}

                {#if session.personId}
                  <!--
                    L6: likes stay available on flagged/rejected rows —
                    engagement is social, never scoring.
                  -->
                  <p
                    class="row-msg"
                    class:note={!likeError[sub.id] &&
                      !commentLikeError[sub.id] &&
                      !emojiError[sub.id] &&
                      !voteError[sub.id] &&
                      Boolean(voteNotice[sub.id])}
                    role="status"
                  >
                    {likeError[sub.id] ??
                      commentLikeError[sub.id] ??
                      emojiError[sub.id] ??
                      voteError[sub.id] ??
                      voteNotice[sub.id] ??
                      ''}
                  </p>

                  {#if openThread[sub.id]}
                    <section
                      class="thread-panel"
                      id="thread-{sub.id}"
                      tabindex="-1"
                      aria-label="Comments on {sub.person_name}'s submission"
                      bind:this={threadEls[sub.id]}
                    >
                      {#if threadLoading[sub.id]}
                        <p class="muted">Loading comments…</p>
                      {/if}
                      <!--
                        M3: the live region is mounted for every open thread;
                        only its text changes, so screen readers announce load
                        failures reliably.
                      -->
                      <p class="row-msg thread-status" role="status">{threadError[sub.id] ?? ''}</p>
                      {#if !threadLoading[sub.id] && !threadError[sub.id] && (threadComments[sub.id] ?? []).length === 0}
                        <p class="muted">No comments yet.</p>
                      {:else if (threadComments[sub.id] ?? []).length > 0}
                        <ul class="comments">
                          {#each threadComments[sub.id] as c (c.id)}
                            <li class="comment">
                              <div class="comment-head">
                                <span class="comment-author">{c.authorName}</span>
                                <span class="comment-team">{commentTeamLabel(c.authorTeamId)}</span>
                                <span class="time">{fmtFeedTime(c.createdAt, now)}</span>
                                {#if session.personId}
                                  <!--
                                    L6: comment likes are social too — no
                                    review-state or vote gating, and the
                                    row's error live region carries failures
                                    for both like kinds.
                                  -->
                                  <button
                                    class="comment-like-btn"
                                    class:liked={myCommentLiked.has(c.id)}
                                    type="button"
                                    disabled={commentLikeBusy[c.id] ?? false}
                                    aria-pressed={myCommentLiked.has(c.id)}
                                    aria-label={myCommentLiked.has(c.id)
                                      ? `Liked · ${commentLikeCounts[c.id] ?? 0} likes — unlike ${c.authorName}'s comment`
                                      : `Like ${c.authorName}'s comment`}
                                    onclick={(e) =>
                                      toggleCommentLikeFor(sub.id, c.id, e.currentTarget)}
                                  >
                                    ♥ {myCommentLiked.has(c.id) ? 'Liked' : 'Like'} ·
                                    {commentLikeCounts[c.id] ?? 0}
                                  </button>
                                {/if}
                                {#if c.personId === session.personId}
                                  <button
                                    class="comment-del"
                                    type="button"
                                    disabled={composerBusy[sub.id] ?? false}
                                    aria-label="Delete your comment from {fmtFeedTime(
                                      c.createdAt,
                                      now
                                    )}"
                                    onclick={() => deleteCommentFor(sub.id, c.id)}
                                  >
                                    Delete
                                  </button>
                                {/if}
                              </div>
                              <p class="comment-body">{c.body}</p>
                            </li>
                          {/each}
                        </ul>
                      {/if}

                      <form
                        class="composer"
                        onsubmit={(e) => {
                          e.preventDefault()
                          void postComment(sub.id)
                        }}
                      >
                        <label class="composer-label" for="composer-{sub.id}">Add a comment</label>
                        <!--
                          maxlength is only a coarse UTF-16 guard (an emoji is
                          two units); postComment's 1–500 CODE POINT check is
                          the authoritative limit, matching the server.
                        -->
                        <textarea
                          id="composer-{sub.id}"
                          class="composer-input"
                          rows="2"
                          maxlength="2000"
                          value={composerBody[sub.id] ?? ''}
                          oninput={(e) => {
                            composerBody = { ...composerBody, [sub.id]: e.currentTarget.value }
                          }}
                          oncompositionstart={() => {
                            composerComposing = { ...composerComposing, [sub.id]: true }
                          }}
                          oncompositionend={() => {
                            composerComposing = { ...composerComposing, [sub.id]: false }
                          }}
                          onblur={() => {
                            if (composerComposing[sub.id]) {
                              composerComposing = { ...composerComposing, [sub.id]: false }
                            }
                          }}
                          disabled={composerBusy[sub.id] ?? false}
                          aria-describedby="composer-meta-{sub.id} composer-error-{sub.id}"
                        ></textarea>
                        <div class="composer-meta" id="composer-meta-{sub.id}">
                          <span title="Up to 500 characters — emoji count as one">
                            {commentCodePoints((composerBody[sub.id] ?? '').trim())}/500 characters
                          </span>
                          <button
                            class="act-btn composer-post"
                            type="submit"
                            disabled={composerBusy[sub.id] ?? false}
                          >
                            Post
                          </button>
                        </div>
                        <p class="row-msg" id="composer-error-{sub.id}" role="status">
                          {composerError[sub.id] ?? ''}
                        </p>
                      </form>
                    </section>
                  {/if}
                {/if}
              </li>
            {/each}
          </ul>

          <!--
            A vote card whose candidates carry no media keeps its ballot: the
            overlay lives over an image, so without one it sits under the rows.
          -->
          {#if voteCard && vBonus && slides.length === 0 && candidates[0]}
            {@const target = candidates[0]}
            <div class="card-vote">
              <button
                class="act-btn vote-btn"
                type="button"
                disabled={voteBusy[target.id] ?? false}
                aria-pressed={myVotes[vBonus.id] === target.id}
                aria-label={myVotes[vBonus.id] === target.id
                  ? `Voted for ${target.person_name}'s submission — change vote`
                  : `Vote for ${target.person_name}'s submission`}
                onclick={(e) => castVoteFor(target, vBonus.id, e.currentTarget)}
              >
                <BallotIcon />
                {myVotes[vBonus.id] === target.id ? 'Voted' : 'Vote'}
              </button>
            </div>
          {/if}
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
  <button class="viewer-close" type="button" onclick={closeViewer} aria-label="Close">
    <CloseIcon />
  </button>
</dialog>

<style>
  .header {
    background: var(--bar-bg);
    color: var(--text);
    /* The shell bar already consumed the notch inset: subtract its published
       height (never below the 12px floor) instead of adding the inset twice.
       The inset flows through the :root --inset-top token, which the browser
       tests override to fake a notch. When the bar is NOT pinned (200% text)
       --top-bar-height is unset, so the notch is counted here at scroll 0 as
       well as on the bar. The header spans the full shell width like the app
       header chrome and scrolls away with the page. */
    padding: 12px 16px 14px;
    padding-block-start: max(
      12px,
      var(--inset-top, env(safe-area-inset-top, 0px)) - var(--top-bar-height, 0px)
    );
    padding-left: calc(16px + env(safe-area-inset-left, 0px));
    padding-right: calc(16px + env(safe-area-inset-right, 0px));
    border-bottom: 1px solid var(--border);
  }

  /* tabindex="-1" marks the title a programmatic focus target only: it is
     never in the tab order, so the global gold focus ring is not needed on
     it. Buttons and links keep the global ring. */
  .header h1 {
    outline: none;
  }

  /* The title header above scrolls away; the standings ride a floating pill
     that sticks under the shell bars (the setup bar sits above the top bar
     in host setup, where the pill never shows). P-1557: stuck, it floats
     PILL_GAP below the bars instead of sitting attached to the app header,
     and that gap counts toward the published height (see the $effect) so
     scroll-padding-top still clears the pill. Like the old pinned header, it
     never grows past the space under the bars: past that it scrolls inside
     itself (200% text). */
  .standings-pill {
    position: sticky;
    top: calc(var(--top-bar-height, 0px) + var(--setup-bar-height, 0px) + 10px);
    z-index: 5;
    margin-block-start: 10px;
    margin-inline: 16px;
    padding: 6px 12px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 999px;
    box-shadow: var(--shadow-md);
    max-block-size: calc(100dvh - var(--top-bar-height, 0px) - var(--setup-bar-height, 0px) - 10px);
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  /* Collapsed the pill hugs the leader row; expanded it holds a full list, so
     it takes the card radius instead of a capsule. */
  .standings-pill:has(:global(.leader[aria-expanded='true'])) {
    border-radius: var(--radius);
  }

  /* In the old header the flat accordion's top border separated the title row
     from the standings; alone in the pill it would read as a second edge, so
     the pill is the only chrome. */
  .standings-pill :global(.accordion.flat) {
    margin-block-start: 0;
    border-block-start: 0;
  }

  /* App.svelte wraps this row for the feed screen via a direct-child
     selector on the screen shell; the header stays a direct child of the
     screen shell, so the wrap is declared here too (reconnecting pill at
     200% text). */
  .title-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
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
    /* Clear the floating countdown pill past the last card. */
    padding-bottom: calc(
      84px + env(safe-area-inset-bottom) + var(--countdown-pill-height, 0px) + 12px
    );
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

  /* Vote card: the task has an open vote and this team's submission is on
     the ballot, so the card reads gold like the Vote button over it. */
  .thread.vote-card {
    border-color: var(--gold);
    box-shadow: 0 0 0 2px light-dark(rgb(146 96 10 / 0.2), rgb(245 158 11 / 0.3));
  }

  @media (forced-colors: active) {
    .thread.vote-card {
      border-color: Highlight;
    }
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
  .media-cluster-wrap {
    position: relative;
    display: grid;
  }

  /* A host rejection is information, not a deletion: the proof stays in the
     thread with a quiet tag over the tile. The review note is never shown. */
  .media-tag {
    position: absolute;
    inset-block-start: 8px;
    inset-inline-start: 8px;
    z-index: 1;
    margin: 0;
    padding: 2px 10px;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    background: var(--card);
    color: var(--muted);
    font-size: 0.8rem;
    font-weight: 700;
    line-height: 1.5;
    /* The tile underneath stays fully tappable. */
    pointer-events: none;
  }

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
    flex-direction: column;
    gap: 6px;
    padding: 10px 0;
    border-bottom: 1px solid var(--border);
  }

  .row:last-child {
    border-bottom: none;
    padding-bottom: 2px;
  }

  .row-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex-wrap: wrap;
  }

  /* The card's right-hand meta group: reaction pill beside the review badge. */
  .row-head .row-meta {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    min-width: 0;
  }

  /* Same size as the review badge; the viewer's own emoji is highlighted. */
  .reaction-top .mine {
    color: var(--gold);
    font-weight: 800;
  }

  .reaction-dot {
    color: var(--muted);
    padding: 0 2px;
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

  /* Per-submission engagement row (P-1515, one line since the redesign):
     Like, Reactions, Comments, Flag in that order, spread evenly across the
     card (GH #30). 44px targets; wraps only when 200% text cannot fit a line,
     never spilling past the card. */
  .action-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    width: 100%;
  }

  .action-row .act-btn,
  .action-row .flag-btn {
    flex: 1 1 0;
  }

  .act-btn {
    background: var(--card-soft);
    border: 2px solid var(--border-strong);
    color: var(--text);
    font-weight: 700;
    border-radius: 999px;
    padding: 8px 12px;
    min-height: var(--target-size);
    min-width: var(--target-size);
    font-size: 0.9rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    white-space: nowrap;
    cursor: pointer;
  }

  .act-btn:disabled {
    opacity: 0.55;
    cursor: wait;
  }

  .act-btn:hover {
    background: var(--card);
  }

  .like-btn.liked {
    background: var(--gold-soft);
    border-color: var(--gold);
    color: var(--text);
  }

  .reaction-btn.picked {
    background: var(--gold-soft);
    border-color: var(--gold);
    color: var(--text);
  }

  /* P-1551: the picker opens as a strip under the engagement row, so on a
     phone it can never overflow the card. 44px targets, wraps at 200% text. */
  .reaction-picker {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding: 4px;
    background: var(--card-soft);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }

  .reaction-choice {
    background: var(--card);
    border: 2px solid var(--border-strong);
    border-radius: 999px;
    min-width: var(--target-size);
    min-height: var(--target-size);
    font-size: 1.25rem;
    line-height: 1;
    cursor: pointer;
  }

  .reaction-choice:hover {
    background: var(--card-soft);
  }

  .reaction-choice[aria-pressed='true'] {
    background: var(--gold-soft);
    border-color: var(--gold);
  }

  /* Gold ballot, scrim-backed over the candidate image. */
  .vote-btn {
    background: var(--gold);
    border-color: var(--gold);
    color: light-dark(#ffffff, #1c0a00);
    box-shadow: 0 1px 8px rgb(0 0 0 / 0.4);
  }

  .vote-btn:hover {
    background: var(--gold);
  }

  .vote-btn[aria-pressed='true'] {
    background: var(--gold-soft);
    border-color: var(--gold);
    color: var(--text);
  }

  .card-vote {
    display: flex;
    justify-content: flex-end;
    padding: 0 14px 10px;
  }

  /* Vote carousel: full-bleed scroll-snap track, one candidate per slide. */
  .vote-carousel {
    display: block;
  }

  .carousel {
    position: relative;
    background: var(--card-soft);
  }

  .carousel-track {
    display: flex;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scroll-snap-type: x mandatory;
    scrollbar-width: none;
  }

  .carousel-track::-webkit-scrollbar {
    display: none;
  }

  .carousel-track:focus-visible {
    outline: 3px solid var(--focus-ring);
    outline-offset: -3px;
  }

  .slide {
    position: relative;
    flex: 0 0 100%;
    min-width: 0;
    scroll-snap-align: start;
  }

  /* The candidate the viewer already picked keeps a gold edge. */
  .slide.voted::after {
    content: '';
    position: absolute;
    inset: 0;
    box-shadow: inset 0 0 0 3px var(--gold);
    pointer-events: none;
  }

  .carousel-video {
    grid-column: auto;
    display: block;
    width: 100%;
    aspect-ratio: 16 / 9;
  }

  .car-arrow {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    min-width: var(--target-size);
    min-height: var(--target-size);
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 999px;
    border: 1px solid rgb(255 255 255 / 0.6);
    background: rgb(0 0 0 / 0.62);
    color: #ffffff;
    font-size: 1.4rem;
    line-height: 1;
    cursor: pointer;
  }

  .car-arrow.prev {
    left: 8px;
  }

  .car-arrow.next {
    right: 8px;
  }

  /* Only the button is hit-testable; the rest of the scrim passes taps
     through to the photo underneath. */
  .vote-overlay {
    position: absolute;
    right: 8px;
    bottom: 8px;
    padding: 8px;
    pointer-events: none;
    background: radial-gradient(120% 120% at 100% 100%, rgb(0 0 0 / 0.5), transparent 70%);
  }

  /* Native video controls live at the bottom edge, so the ballot moves up. */
  .carousel.over-video .vote-overlay {
    bottom: auto;
    top: 8px;
  }

  .vote-overlay .vote-btn {
    pointer-events: auto;
  }

  .car-dots {
    display: flex;
    justify-content: center;
  }

  .car-dot {
    min-width: var(--target-size);
    min-height: var(--target-size);
    padding: 0;
    border: 0;
    background: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .car-dot > span {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--border-strong);
    opacity: 0.55;
  }

  .car-dot.active > span {
    background: var(--gold);
    opacity: 1;
  }

  @media (forced-colors: active) {
    .slide.voted::after {
      box-shadow: inset 0 0 0 3px Highlight;
    }

    .car-arrow,
    .car-dot > span {
      border: 1px solid CanvasText;
    }
  }

  .row-msg {
    width: 100%;
    margin: 2px 0 0;
    color: var(--warn-text);
    font-size: 0.85rem;
    font-weight: 600;
    text-wrap: pretty;
  }

  .row-msg.note {
    color: var(--muted);
    font-weight: 500;
  }

  .thread-panel {
    width: 100%;
    border-top: 1px solid var(--border);
    padding-top: 8px;
    outline: none;
    /* Focusing an expanded thread must not park it under the sticky pill:
       html's scroll-padding covers the bar plus the published pill height,
       this only adds breathing room. */
    scroll-margin-top: 8px;
  }

  .comments {
    list-style: none;
    margin: 0 0 8px;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .comment {
    background: var(--card-soft);
    border-radius: 10px;
    padding: 8px 10px;
  }

  .comment-head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
  }

  .comment-author {
    font-weight: 700;
  }

  .comment-team {
    color: var(--muted);
    font-size: 0.8rem;
  }

  /* P-1577: a visible own-team tag (text, not colour alone). */
  .own-team-tag {
    display: inline-block;
    padding: 1px 8px;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    background: var(--card-soft);
    color: var(--text);
    font-size: 0.75rem;
    font-weight: 700;
    white-space: nowrap;
  }

  .comment-like-btn {
    margin-left: auto;
    background: none;
    border: 0;
    padding: 6px 10px;
    min-height: var(--target-size);
    min-width: var(--target-size);
    color: var(--muted);
    font-weight: 700;
    font-size: 0.85rem;
    cursor: pointer;
  }

  .comment-like-btn.liked {
    color: var(--gold);
  }

  .comment-like-btn:disabled {
    opacity: 0.55;
    cursor: wait;
  }

  .comment-del {
    /* Grouped beside the like on the right; the like's auto margin does the
       push (an author row always carries the like, never the delete alone). */
    margin-left: 0;
    background: none;
    border: 0;
    padding: 6px 10px;
    min-height: var(--target-size);
    color: var(--warn-text);
    font-weight: 700;
    font-size: 0.85rem;
    cursor: pointer;
  }

  .comment-body {
    margin: 2px 0 0;
    overflow-wrap: break-word;
    line-height: 1.45;
    text-wrap: pretty;
  }

  .composer-label {
    display: block;
    font-weight: 700;
    font-size: 0.9rem;
    margin-bottom: 6px;
  }

  .composer-input {
    width: 100%;
    box-sizing: border-box;
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    padding: 10px;
    font: inherit;
    color: var(--text);
    background: var(--card);
    resize: vertical;
    min-height: calc(var(--target-size) + 20px);
  }

  .composer-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 6px;
  }

  .composer-meta > span {
    color: var(--muted);
    font-size: 0.82rem;
  }

  .composer-post {
    margin-left: auto;
  }

  /* Only .flag-btn animates; .act-btn has no transition, so it needs no rule. */
  @media (prefers-reduced-motion: reduce) {
    .flag-btn {
      transition: none;
    }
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
    background: light-dark(
      linear-gradient(135deg, #eff6ff, #e0f2fe),
      linear-gradient(135deg, #0c2a3a, #082f49)
    );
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
