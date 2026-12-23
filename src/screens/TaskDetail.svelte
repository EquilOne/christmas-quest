<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import {
    compressImage,
    fmtSeconds,
    submitEvidence,
    discardPendingVideo,
    restorePendingVideo,
    MAX_VIDEO_BYTES,
    MAX_VIDEO_SECONDS,
  } from '../lib/media'
  import { MIN_TRIM_SECONDS } from '../lib/capture'
  import VideoTrim from './VideoTrim.svelte'
  import {
    getGameState,
    subscribeGameState,
    elapsedMinutes,
    decayedPoints,
    DEFAULT_LIMITS,
    type GameLimits,
    type GameState,
  } from '../lib/game'
  import { teamDisplayName, type TaskRow, type TeamInfo, type SubmissionRow } from '../lib/config'
  import { firstMoverPoints } from '../lib/scoring'
  import { completedTaskPoints, taskBadgeState } from '../lib/taskBadge'
  import { pagedAll, tableOrder } from '../lib/paged'
  import { serializeRefresh } from '../lib/refresh'
  import type { Supabase } from '../lib/supabase'
  import ApprovedIcon from '../lib/icons/ApprovedIcon.svelte'
  import ClockDarkIcon from '../lib/icons/ClockDarkIcon.svelte'
  import ClockLightIcon from '../lib/icons/ClockLightIcon.svelte'
  import FinishFlagDarkIcon from '../lib/icons/FinishFlagDarkIcon.svelte'
  import FinishFlagLightIcon from '../lib/icons/FinishFlagLightIcon.svelte'
  import LocationPinDarkIcon from '../lib/icons/LocationPinDarkIcon.svelte'
  import LocationPinLightIcon from '../lib/icons/LocationPinLightIcon.svelte'
  import MovieCameraDarkIcon from '../lib/icons/MovieCameraDarkIcon.svelte'
  import MovieCameraLightIcon from '../lib/icons/MovieCameraLightIcon.svelte'
  import PartyPopperDarkIcon from '../lib/icons/PartyPopperDarkIcon.svelte'
  import PartyPopperLightIcon from '../lib/icons/PartyPopperLightIcon.svelte'
  import RecordDarkIcon from '../lib/icons/RecordDarkIcon.svelte'
  import RecordLightIcon from '../lib/icons/RecordLightIcon.svelte'
  import SightingsIcon from '../lib/icons/SightingsIcon.svelte'
  import TrophyDarkIcon from '../lib/icons/TrophyDarkIcon.svelte'
  import TrophyLightIcon from '../lib/icons/TrophyLightIcon.svelte'
  import WarningDarkIcon from '../lib/icons/WarningDarkIcon.svelte'
  import WarningLightIcon from '../lib/icons/WarningLightIcon.svelte'

  let {
    supabase,
    team,
    task,
    personId,
    onclose,
    onreport,
    onbusy,
  }: {
    supabase: Supabase
    team: TeamInfo
    task: TaskRow
    personId: string
    onclose: () => void
    onreport: (trigger: HTMLElement) => void
    onbusy?: (active: boolean, trimming: boolean) => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const ClockIcon = $derived(darkScheme.current ? ClockDarkIcon : ClockLightIcon)
  const FinishFlagIcon = $derived(darkScheme.current ? FinishFlagDarkIcon : FinishFlagLightIcon)
  const LocationPinIcon = $derived(darkScheme.current ? LocationPinDarkIcon : LocationPinLightIcon)
  const MovieCameraIcon = $derived(darkScheme.current ? MovieCameraDarkIcon : MovieCameraLightIcon)
  const PartyPopperIcon = $derived(darkScheme.current ? PartyPopperDarkIcon : PartyPopperLightIcon)
  const RecordIcon = $derived(darkScheme.current ? RecordDarkIcon : RecordLightIcon)
  const TrophyIcon = $derived(darkScheme.current ? TrophyDarkIcon : TrophyLightIcon)
  const WarningIcon = $derived(darkScheme.current ? WarningDarkIcon : WarningLightIcon)

  let gameStart = $state<number | null>(null)
  let hasStartMarker = $state(false)
  let endedAt = $state<number | null>(null)
  let limits = $state<GameLimits>(DEFAULT_LIMITS)
  // C21: query error ≠ "not started" — keep last known good state, disable submit.
  let clockError = $state(false)
  let clockLoaded = $state(false)
  let now = $state(Date.now())
  let file = $state<Blob | File | null>(null) // ready-to-upload Blob/File
  let previewUrl = $state<string | null>(null)
  let kind = $state<'image' | 'video' | null>(null)
  let busy = $state(false)
  let stage = $state('')
  let uploadPercent = $state<number | undefined>(undefined)
  let transferring = $state(false)
  let posting = $state(false)
  let uploadController: AbortController | null = null
  let error = $state<string | null>(null)
  let done = $state(false)
  let restoredVideo = $state(false)
  let videoDuration = $state(0)
  let videoToTrim = $state<{ blob: Blob; duration: number } | null>(null)
  let cameraNotice = $state('')
  let cameraOpen = $state(false)
  let requiresVideoAudio = $state(false)

  let photoInput = $state<HTMLInputElement | null>(null)
  let videoInput = $state<HTMLInputElement | null>(null)

  $effect(() => {
    onbusy?.(busy || cameraOpen || videoToTrim !== null, videoToTrim !== null)
  })

  const mobile =
    /Android|iPad|iPhone|iPod|Mobile/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const androidFirefox =
    /Android/i.test(navigator.userAgent) && /Firefox\//i.test(navigator.userAgent)
  const iphone = /iPhone|iPod/i.test(navigator.userAgent)

  // The badge tells the player whether their team already cleared this task.
  // Approved rows only; submitting is still allowed (a resubmission is a
  // duplicate, not a second score).
  let approvedForTask = $state<SubmissionRow[]>([])
  $effect(() => {
    let aliveEffect = true
    const taskId = task.id
    const loadApproved = serializeRefresh(async () => {
      const res = await pagedAll<SubmissionRow>(
        () =>
          supabase.from('submissions').select('*').eq('task_id', taskId).eq('status', 'approved'),
        tableOrder('submissions')
      )
      if (!aliveEffect || res.error) return
      approvedForTask = res.data
    })
    const channel = supabase
      .channel(`task-approved:${taskId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'submissions', filter: `task_id=eq.${taskId}` },
        () => void loadApproved()
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') void loadApproved()
      })
    void loadApproved()
    return () => {
      aliveEffect = false
      void supabase.removeChannel(channel)
    }
  })

  const minutes = $derived(elapsedMinutes(gameStart, now))
  const notStarted = $derived(gameStart == null || gameStart > now)
  const gameEnded = $derived(endedAt !== null)
  const hardStopped = $derived(
    gameEnded || (!limits.testMode && gameStart !== null && minutes >= limits.hard)
  )
  // C21 fail-closed: a clock failure blocks submission rather than assuming
  // full points.
  const submitBlocked = $derived(!clockLoaded || notStarted || hardStopped || clockError)
  $effect(() => {
    if (submitBlocked) cameraOpen = false
  })
  const earnedPoints = $derived(
    !clockLoaded || clockError
      ? undefined
      : completedTaskPoints(
          [task],
          approvedForTask.filter((s) => s.team_id === team.id),
          gameStart,
          limits,
          endedAt
        ).get(task.id)
  )
  const badge = $derived(taskBadgeState(earnedPoints, hardStopped, gameStart, minutes, limits))

  // Revoke the object URL whenever it changes or the screen unmounts.
  $effect(() => {
    const url = previewUrl
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  })

  // m2: a compression in flight when the screen unmounts must not leak the
  // object URL it creates afterwards.
  let alive = true
  onDestroy(() => {
    alive = false
    if (!posting) uploadController?.abort()
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    // Clear the parent's in-flight flag on unmount so a later navigation is
    // not met with a stale "still uploading" prompt.
    onbusy?.(false, false)
  })

  $effect(() => {
    let current = true
    void restorePendingVideo(supabase, personId, task.id).then((restored) => {
      if (!current || !restored || file || busy || videoToTrim) return
      if (restored.committed) {
        done = true
      } else {
        file = restored.file
        previewUrl = URL.createObjectURL(restored.file)
        kind = 'video'
        restoredVideo = true
      }
    })
    return () => {
      current = false
    }
  })

  async function applyGameState(): Promise<void> {
    const gs: GameState = await getGameState(supabase)
    clockLoaded = true
    if (gs.status === 'error') {
      clockError = true
      return
    }
    clockError = false
    gameStart = gs.gameStart
    hasStartMarker = gs.startMarker !== null
    endedAt = gs.endedAt
    limits = gs.limits
  }

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000)
    applyGameState()
    // M12: host clock/limit edits reach this screen live.
    const unsub = subscribeGameState(supabase, () => void applyGameState())
    return () => {
      clearInterval(t)
      unsub()
    }
  })

  function onPhotoPick(e: Event) {
    const input = e.target as HTMLInputElement
    const f = input.files?.[0]
    input.value = ''
    if (f) void preparePhoto(f)
    else onPickerCancel()
  }

  async function preparePhoto(photo: Blob) {
    reset()
    busy = true
    stage = 'Compressing photo…'
    try {
      const compressed = await compressImage(photo)
      if (!alive) return // m2: unmounted mid-compression — reclaim, don't leak
      file = compressed
      previewUrl = URL.createObjectURL(compressed)
      kind = 'image'
    } catch {
      if (alive)
        error = mobile
          ? "Couldn't read that photo. Retake it and try again."
          : "Couldn't read that photo. Try a different one."
    }
    if (!alive) return
    busy = false
    stage = ''
  }

  function openPicker(input: HTMLInputElement | null) {
    error = null
    cameraNotice = ''
    input?.click()
  }

  function onPickerCancel() {
    if (mobile) cameraNotice = 'No evidence captured. Try opening the camera again.'
  }

  async function onVideoPick(e: Event) {
    const input = e.target as HTMLInputElement
    const f = input.files?.[0]
    input.value = ''
    if (!f) return onPickerCancel()
    await prepareVideo(f)
  }

  async function prepareVideo(f: Blob, recorded = false) {
    reset()
    requiresVideoAudio = recorded
    busy = true
    stage = 'Checking video…'
    try {
      const media = await import('../lib/trim-media')
      const details = recorded ? await media.verifyRecordedBlob(f) : null
      const duration = details?.duration ?? (await media.verifyVideoDuration(f))
      if (!alive) return
      if (details)
        cameraNotice = `Recorded output: ${details.width}×${details.height}. Check orientation and sound before submitting.`
      if (duration > MAX_VIDEO_SECONDS) {
        error = `That video is ${fmtSeconds(duration)} — please trim it to ${MAX_VIDEO_SECONDS}s or less and retry.`
        videoToTrim = { blob: f, duration }
      } else if (f.size > MAX_VIDEO_BYTES) {
        error = recorded
          ? 'That video is over 50 MB. Move a trim handle to shorten it, or record again.'
          : 'That video is over 50 MB. Trim it down and retry.'
        if (duration > MIN_TRIM_SECONDS) videoToTrim = { blob: f, duration }
      } else {
        videoDuration = duration
        file = f
        previewUrl = URL.createObjectURL(f)
        kind = 'video'
      }
    } catch (e) {
      if (alive) {
        error =
          recorded && e instanceof Error
            ? e.message
            : mobile
              ? "Couldn't verify that video's format or duration. Record it again."
              : "Couldn't verify that video's format or duration. Try a different video."
      }
    }
    if (!alive) return
    busy = false
    stage = ''
  }

  async function useTrimmedVideo(blob: Blob) {
    if (busy) return
    const requireAudio = requiresVideoAudio
    const trim = videoToTrim
    busy = true
    try {
      const details = requireAudio
        ? await import('../lib/trim-media').then((m) => m.verifyRecordedBlob(blob))
        : null
      if (!alive || videoToTrim !== trim) return
      if (blob.size > MAX_VIDEO_BYTES || (details && details.duration > MAX_VIDEO_SECONDS)) {
        throw new Error('The trimmed video is still over the limit. Try a shorter clip.')
      }
      reset()
      requiresVideoAudio = requireAudio
      if (details) {
        videoDuration = details.duration
        cameraNotice = `Recorded output: ${details.width}×${details.height}. Check orientation and sound before submitting.`
      }
      file = blob
      previewUrl = URL.createObjectURL(blob)
      kind = 'video'
    } catch (e) {
      if (alive && videoToTrim === trim) {
        error = e instanceof Error ? e.message : "Couldn't verify the trimmed video. Record again."
      }
    } finally {
      if (alive) busy = false
    }
  }

  async function closeTrim() {
    videoToTrim = null
    await tick()
    document.getElementById(file ? 'trim-evidence-video' : 'take-evidence-video')?.focus()
  }

  function reset() {
    void discardPendingVideo(file)
    file = null
    previewUrl = null
    kind = null
    error = null
    cameraNotice = ''
    requiresVideoAudio = false
    videoDuration = 0
    videoToTrim = null
    done = false
    restoredVideo = false
    stage = ''
  }

  function clearUploadStatus() {
    uploadController = null
    busy = false
    transferring = false
    posting = false
    uploadPercent = undefined
    stage = ''
  }

  function cancelUpload() {
    if (posting || !uploadController) return
    uploadController.abort()
    clearUploadStatus()
    if (kind === 'video') restoredVideo = true
    stage = kind === 'video' ? 'Upload paused.' : 'Submission canceled.'
  }

  async function submit() {
    if (!file || !kind || busy) return
    if (gameEnded) {
      error = 'Submissions are closed.'
      return
    }
    if (hardStopped) {
      error = "Time's up — submissions are closed for this game."
      return
    }
    if (clockError) {
      error = "Can't reach the game clock — submissions are paused. Check your connection."
      return
    }
    if (!clockLoaded || notStarted) return
    const controller = new AbortController()
    uploadController = controller
    busy = true
    error = null
    stage = 'Preparing submission…'
    const isVideo = kind === 'video'
    const current = () => alive && uploadController === controller
    try {
      if (isVideo) {
        const duration = await import('../lib/trim-media').then((m) =>
          m.verifyVideoDuration(file!, controller.signal)
        )
        if (!current()) return
        if (duration > MAX_VIDEO_SECONDS || file.size > MAX_VIDEO_BYTES) {
          error =
            duration > MAX_VIDEO_SECONDS
              ? `That video is ${fmtSeconds(duration)} — please trim it to ${MAX_VIDEO_SECONDS}s or less and retry.`
              : 'That video is over 50 MB. Trim it down and retry.'
          if (duration > MIN_TRIM_SECONDS) videoToTrim = { blob: file, duration }
          return
        }
      }
      await submitEvidence(
        supabase,
        { personId, taskId: task.id, kind, file },
        {
          signal: controller.signal,
          onTransferStart: () => {
            if (!current()) return
            transferring = true
            posting = !isVideo
            stage = isVideo ? 'Uploading video…' : 'Uploading photo…'
          },
          onProgress: (uploaded, total) => {
            if (!current() || total <= 0) return
            uploadPercent = Math.floor(Math.min(100, Math.max(0, (uploaded / total) * 100)))
            stage = uploadPercent === 100 ? 'Posting video…' : 'Uploading video…'
          },
        }
      )
      if (!current()) return
      reset()
      done = true
    } catch (e) {
      if (current()) {
        if (isVideo) restoredVideo = true
        error = e instanceof Error ? e.message : 'Something went wrong — try again.'
      }
    } finally {
      if (current()) clearUploadStatus()
    }
  }
</script>

<header class="header">
  <div class="header-actions">
    <button class="back" type="button" onclick={onclose}>← Back to tasks</button>
    <button
      class="report-button"
      type="button"
      aria-haspopup="dialog"
      onclick={(event) => onreport(event.currentTarget)}
    >
      Report a bug
    </button>
  </div>
  <p class="team-line">{teamDisplayName(team)}</p>
</header>

<main class="detail">
  <div class="card">
    <div class="task-top">
      <h1 tabindex="-1">{task.title}</h1>
      <div class="task-badges">
        <span class="badge badge-difficulty">{task.difficulty}</span>
        {#if badge === 'closed'}
          <span class="badge badge-hard">Closed</span>
        {:else if clockLoaded}
          <span class="badge badge-{task.difficulty}" class:badge-decaying={badge === 'decaying'}>
            {badge === 'decaying'
              ? `${decayedPoints(task.points, minutes, limits)} pts · decaying`
              : `${earnedPoints ?? task.points} pts`}
          </span>
        {/if}
        {#if badge === 'approved'}
          <span class="badge badge-easy"><ApprovedIcon /> Approved</span>
        {/if}
      </div>
    </div>
    {#if task.first_team}
      <p class="flag-note">
        <TrophyIcon /> First approved submission: +{firstMoverPoints(task.points)} bonus pts.
      </p>
    {/if}
    {#if task.is_return}
      {#if gameStart !== null && !clockError && !hasStartMarker}
        <p class="error-box" role="status">
          <WarningIcon /> This game started without a start marker, so your return location can’t be verified.
          Your team selfie or video will need host review.
        </p>
      {:else}
        <p class="flag-note">
          <LocationPinIcon /> Within 150 m of start: <strong>team selfie</strong> or video.
        </p>
      {/if}
    {/if}
    {#if task.description}<p class="desc">{task.description}</p>{/if}
    {#if clockError}
      <p class="error-box">
        <WarningIcon /> Clock unavailable — submissions are paused until the connection returns.
      </p>
    {/if}
    {#if gameEnded}
      <p class="error-box"><FinishFlagIcon /> Submissions closed.</p>
    {:else if hardStopped}
      <p class="error-box"><ClockIcon /> Time's up — submissions closed.</p>
    {:else if clockLoaded && !clockError && notStarted}
      <p class="muted">Game hasn't started.</p>
    {/if}
  </div>

  {#if done}
    <div class="card center">
      <h2><PartyPopperIcon /> Submitted!</h2>
      <p class="muted">Nice work!</p>
      <button class="btn btn-primary" type="button" onclick={onclose}>Done</button>
      {#if !submitBlocked}
        <button class="btn btn-secondary" type="button" disabled={busy} onclick={reset}>
          Add another photo/video
        </button>
        <p class="muted tiny">Extra proof doesn’t earn extra task points.</p>
      {/if}
    </div>
  {:else if !submitBlocked}
    <div class="card">
      {#if videoToTrim}
        {#if error}<p class="error-box" role="status">{error}</p>{/if}
        <VideoTrim
          blob={videoToTrim.blob}
          duration={videoToTrim.duration}
          requireAudio={requiresVideoAudio}
          ondone={useTrimmedVideo}
          onclose={closeTrim}
        />
      {:else if cameraOpen && iphone}
        {#await import('./IPhoneCamera.svelte')}
          <p role="status">Opening recorder…</p>
        {:then module}
          <module.default
            onclose={() => (cameraOpen = false)}
            ondone={(blob) => {
              cameraOpen = false
              void prepareVideo(blob, true)
            }}
          />
        {:catch}
          <p class="error-box" role="alert">
            Could not open the recorder. Check your connection and try again.
          </p>
          <button class="btn btn-secondary" type="button" onclick={() => (cameraOpen = false)}>
            Close
          </button>
        {/await}
      {:else if !file && androidFirefox}
        <p class="error-box" role="status">
          Firefox on Android opens a library picker alongside the camera. To take evidence, open
          Christmas Quest in Chrome and rejoin with the same name.
        </p>
      {:else if !file}
        <button
          class="btn btn-secondary"
          type="button"
          disabled={busy}
          onclick={() => openPicker(photoInput)}
        >
          <SightingsIcon />
          {mobile ? (task.is_return ? 'Take a selfie' : 'Take a photo') : 'Upload photo'}
        </button>
        <button
          id="take-evidence-video"
          class="btn btn-secondary"
          type="button"
          disabled={busy}
          onclick={() => (iphone ? (cameraOpen = true) : openPicker(videoInput))}
        >
          {#if mobile}<RecordIcon /> Record video{:else}<MovieCameraIcon /> Upload video{/if}
        </button>
        <p class="muted tiny">
          {#if mobile}
            Take your evidence now. If the camera won't open, check your camera permissions or open
            Christmas Quest in Chrome or Safari and rejoin with the same name.
          {:else}
            Desktop uses a file picker. Only submit evidence taken for this task.
          {/if}
        </p>
        <p class="muted tiny">
          Video limit: {MAX_VIDEO_SECONDS}s and 50 MB. Longer clips need trimming.
        </p>
        {#if cameraNotice}<p class="muted" role="status">{cameraNotice}</p>{/if}
        <input
          bind:this={photoInput}
          type="file"
          accept="image/*"
          capture={mobile ? (task.is_return ? 'user' : 'environment') : undefined}
          hidden
          onchange={onPhotoPick}
          oncancel={onPickerCancel}
        />
        {#if !iphone}
          <input
            bind:this={videoInput}
            type="file"
            accept="video/*"
            capture={mobile ? 'environment' : undefined}
            hidden
            onchange={onVideoPick}
            oncancel={onPickerCancel}
          />
        {/if}
      {:else}
        <div class="preview">
          {#if kind === 'image'}
            <img src={previewUrl} alt="" />
          {:else}
            <!-- svelte-ignore a11y_media_has_caption -->
            <video src={previewUrl} controls playsinline></video>
          {/if}
        </div>
        {#if kind === 'video' && cameraNotice}<p class="muted" role="status">{cameraNotice}</p>{/if}
        {#if kind === 'video' && videoDuration > MIN_TRIM_SECONDS}
          <button
            id="trim-evidence-video"
            class="btn btn-secondary"
            type="button"
            disabled={busy}
            onclick={() => (videoToTrim = { blob: file!, duration: videoDuration })}
          >
            Trim video
          </button>
        {/if}
        <button class="btn btn-primary" type="button" disabled={busy} onclick={submit}>
          {#if restoredVideo}
            Resume video upload
          {:else}
            Submit <ApprovedIcon />
          {/if}
        </button>
        <div class="upload-slot">
          <p class="muted" role="status">{stage}</p>
          <div class="upload-progress">
            {#if transferring}
              <progress aria-label="Upload progress" max="100" value={uploadPercent}></progress>
              {#if uploadPercent !== undefined}
                <span aria-hidden="true">{uploadPercent}%</span>
              {/if}
            {/if}
          </div>
        </div>
        <button
          class="btn btn-danger"
          type="button"
          disabled={posting}
          onclick={busy ? cancelUpload : reset}
        >
          {#if posting}
            Posting submission…
          {:else if busy}
            {kind === 'video' ? 'Pause upload' : 'Cancel submission'}
          {:else}
            {mobile
              ? kind === 'image'
                ? 'Retake photo'
                : 'Record again'
              : 'Choose different file'}
          {/if}
        </button>
      {/if}
      {#if busy && !file}
        <p class="muted" style="text-align:center">{stage}</p>
      {/if}
      {#if error && !videoToTrim}<p class="error-box" role="status">{error}</p>{/if}
      <p class="muted tiny">
        <LocationPinIcon /> Your location is captured on submit to pin your check-in on the map.
      </p>
    </div>
  {/if}
</main>

<style>
  .header {
    background: var(--bar-bg);
    color: var(--text);
    padding: calc(8px + var(--inset-top, env(safe-area-inset-top, 0px)))
      calc(16px + env(safe-area-inset-right, 0px)) 8px calc(16px + env(safe-area-inset-left, 0px));
    border-bottom: 1px solid var(--border);
    position: relative;
    z-index: 1;
  }

  .back {
    background: none;
    border: none;
    color: var(--green-text);
    font-weight: 700;
    padding: 8px 4px;
    min-height: var(--target-size);
    font-size: 1rem;
    border-radius: 8px;
  }

  .header-actions {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .report-button {
    min-height: 48px;
    padding: 4px 8px;
    color: inherit;
    border: 0;
    background: transparent;
    font-size: 0.85rem;
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 2px;
    border-radius: 8px;
  }

  .team-line {
    margin: 2px 0 0;
    font-size: 0.9rem;
    color: var(--muted);
  }

  .detail {
    flex: 1;
    padding: 16px;
    padding-bottom: max(24px, env(safe-area-inset-bottom));
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .card {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .task-top {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
  }

  /* P-1597: the badges stay one group on the header's right, so the title's
     wrap behaviour and the space-between layout are unchanged. */
  .task-badges {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .desc {
    margin: 0;
    color: var(--muted);
    text-wrap: pretty;
  }

  .flag-note {
    display: block;
    margin: 0.5rem 0 0;
    padding: 0.5rem 0.7rem;
    border: 1px solid var(--border);
    border-radius: 0.6rem;
    background: var(--warn-bg);
    color: var(--warn-text);
    font-size: 0.9rem;
    font-weight: 600;
    text-wrap: pretty;
    overflow-wrap: anywhere;
  }

  .flag-note :global(svg) {
    display: inline-block;
    width: 1.1rem;
    height: 1.1rem;
    vertical-align: -0.15em;
    margin-right: 0.35rem;
  }

  .center {
    text-align: center;
  }

  .preview img,
  .preview video {
    width: 100%;
    max-height: 40dvh;
    object-fit: contain;
    border-radius: 12px;
    background: #000;
    aspect-ratio: 4 / 3;
    max-inline-size: 100%;
    block-size: auto;
  }

  .preview img {
    background: var(--card-soft);
  }

  .upload-slot {
    display: grid;
    gap: 0.35em;
  }

  .upload-slot p {
    margin: 0;
    font-size: 0.9rem;
    line-height: 1.2;
    min-block-size: 2.4em;
    display: grid;
    align-content: center;
    text-align: center;
  }

  .upload-progress {
    display: flex;
    align-items: center;
    gap: 0.6em;
    block-size: 1.2em;
    font-variant-numeric: tabular-nums;
  }

  .upload-progress progress {
    flex: 1;
    min-inline-size: 0;
    block-size: 1.2em;
    accent-color: var(--green-text);
  }

  .upload-progress span {
    min-inline-size: 4ch;
    text-align: end;
  }

  .tiny {
    font-size: 0.8rem;
    margin: 0;
    text-align: center;
  }
</style>
