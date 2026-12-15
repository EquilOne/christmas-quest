<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import {
    compressImage,
    videoDurationSeconds,
    VideoDurationUnverifiedError,
    fmtSeconds,
    submitEvidence,
    discardPendingVideo,
    restorePendingVideo,
    MAX_VIDEO_BYTES,
    MAX_VIDEO_SECONDS,
  } from '../lib/media'
  import {
    captureSupported,
    needsInAppPhotoCamera,
    stillCaptureSupported,
    MAX_CAPTURE_SECONDS,
  } from '../lib/capture'
  import StillCapture from './StillCapture.svelte'
  import VideoCapture from './VideoCapture.svelte'
  import {
    getGameState,
    subscribeGameState,
    elapsedMinutes,
    decayedPoints,
    DEFAULT_LIMITS,
    type GameLimits,
    type GameState,
  } from '../lib/game'
  import { colorName, type TaskRow, type TeamInfo, type SubmissionRow } from '../lib/config'
  import { castVote } from '../lib/host'
  import { firstMoverPoints } from '../lib/scoring'
  import { completedTaskPoints, taskBadgeState } from '../lib/taskBadge'
  import { pagedAll, tableOrder } from '../lib/paged'
  import { serializeRefresh } from '../lib/refresh'
  import type { BonusRow } from '../lib/bonuses'
  import type { Supabase } from '../lib/supabase'
  import ApprovedIcon from '../lib/icons/ApprovedIcon.svelte'
  import BallotDarkIcon from '../lib/icons/BallotDarkIcon.svelte'
  import BallotLightIcon from '../lib/icons/BallotLightIcon.svelte'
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
    // P-1509: App warns before navigating away mid-upload/capture.
    onbusy?: (active: boolean, capturing: boolean) => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const BallotIcon = $derived(darkScheme.current ? BallotDarkIcon : BallotLightIcon)
  const ClockIcon = $derived(darkScheme.current ? ClockDarkIcon : ClockLightIcon)
  const FinishFlagIcon = $derived(darkScheme.current ? FinishFlagDarkIcon : FinishFlagLightIcon)
  const LocationPinIcon = $derived(darkScheme.current ? LocationPinDarkIcon : LocationPinLightIcon)
  const MovieCameraIcon = $derived(darkScheme.current ? MovieCameraDarkIcon : MovieCameraLightIcon)
  const PartyPopperIcon = $derived(darkScheme.current ? PartyPopperDarkIcon : PartyPopperLightIcon)
  const RecordIcon = $derived(darkScheme.current ? RecordDarkIcon : RecordLightIcon)
  const TrophyIcon = $derived(darkScheme.current ? TrophyDarkIcon : TrophyLightIcon)
  const WarningIcon = $derived(darkScheme.current ? WarningDarkIcon : WarningLightIcon)

  let gameStart = $state<number | null>(null)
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

  // M7 voting: open vote bonus for this task + its candidate submissions.
  let voteBonuses = $state<BonusRow[]>([])
  let candidates = $state<SubmissionRow[]>([])
  let teamsById = $state(new Map<string, TeamInfo>())
  let myVotes = $state<Record<string, string>>({})
  let voteBusy = $state(false)
  let voteError = $state<string | null>(null)
  let voteNotice = $state<string | null>(null)

  let photoInput = $state<HTMLInputElement | null>(null)
  let cameraInput = $state<HTMLInputElement | null>(null)
  let videoInput = $state<HTMLInputElement | null>(null)
  let capturing = $state(false)
  let capturingPhoto = $state(false)
  let takePhotoButton = $state<HTMLButtonElement | null>(null)

  $effect(() => {
    onbusy?.(busy || capturing || capturingPhoto, capturing || capturingPhoto)
  })

  const canCapture = captureSupported()
  const useInAppPhotoCamera = stillCaptureSupported() && needsInAppPhotoCamera(navigator.userAgent)

  const minutes = $derived(elapsedMinutes(gameStart, now))
  const notStarted = $derived(gameStart == null || gameStart > now)
  const gameEnded = $derived(endedAt !== null)
  const hardStopped = $derived(
    gameEnded || (!limits.testMode && gameStart !== null && minutes >= limits.hard)
  )
  // C21 fail-closed: a clock failure blocks submission rather than assuming
  // full points.
  const submitBlocked = $derived(!clockLoaded || notStarted || hardStopped || clockError)
  const earnedPoints = $derived(
    !clockLoaded || clockError
      ? undefined
      : completedTaskPoints([task], candidates.filter(isOwnTeam), gameStart, limits, endedAt).get(
          task.id
        )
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
      if (!current || !restored || file || busy || capturing || capturingPhoto) return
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

  // M7: load the open vote bonus for this task and its candidates. Reads only
  // — vote writes route through the cast-vote host-op action.
  $effect(() => {
    let aliveEffect = true
    const taskId = task.id
    const loadVotes = serializeRefresh(async () => {
      const [bonusRes, subRes, votesRes, teamsRes] = await Promise.all([
        pagedAll<BonusRow>(
          () =>
            supabase
              .from('bonuses')
              .select('*')
              .eq('rule_type', 'vote')
              .eq('active', true)
              .eq('config->>task_id', taskId),
          tableOrder('bonuses')
        ),
        pagedAll<SubmissionRow>(
          () =>
            supabase.from('submissions').select('*').eq('task_id', taskId).eq('status', 'approved'),
          tableOrder('submissions')
        ),
        pagedAll<{ id: string; created_at: string; bonus_id: string; submission_id: string }>(
          // Ballots bind to the person (P-1517) — "my votes" is person_id.
          () =>
            supabase
              .from('bonus_votes')
              .select('id, created_at, bonus_id, submission_id')
              .eq('person_id', personId),
          tableOrder('bonus_votes')
        ),
        pagedAll<TeamInfo>(
          () => supabase.from('teams').select('id,join_code,color,name'),
          tableOrder('teams')
        ),
      ])
      if (!aliveEffect) return
      if (!subRes.error) candidates = subRes.data
      if (!teamsRes.error) teamsById = new Map(teamsRes.data.map((t) => [t.id, t]))
      if (!bonusRes.error && !subRes.error && !votesRes.error) {
        const open = await Promise.all(
          bonusRes.data.map((b) => supabase.rpc('vote_is_open', { p_bonus: b.id }))
        )
        if (!aliveEffect) return
        voteBonuses = bonusRes.data.filter((_, i) => open[i].data === true)
        myVotes = Object.fromEntries(votesRes.data.map((v) => [v.bonus_id, v.submission_id]))
      }
    })
    const channel = supabase
      .channel(`task-votes:${taskId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tasks', filter: `id=eq.${taskId}` },
        loadVotes
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'teams' }, loadVotes)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'game_state' }, loadVotes)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bonuses' }, loadVotes)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'submissions', filter: `task_id=eq.${taskId}` },
        loadVotes
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bonus_votes' }, loadVotes)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') void loadVotes()
      })
    void loadVotes()
    return () => {
      aliveEffect = false
      void supabase.removeChannel(channel)
    }
  })

  function isOwnTeam(s: SubmissionRow): boolean {
    return s.team_id === team.id
  }

  function teamLabelFor(teamId: string): string {
    const t = teamsById.get(teamId)
    return t ? colorName(t) : 'Another team'
  }

  async function vote(bonusId: string, s: SubmissionRow): Promise<void> {
    if (voteBusy) return
    voteBusy = true
    voteError = null
    voteNotice = null
    try {
      await castVote(supabase, {
        bonusId,
        submissionId: s.id,
        personId,
      })
      myVotes[bonusId] = s.id
      voteNotice = 'Vote saved.'
    } catch (e) {
      voteError =
        e instanceof Error
          ? e.message
          : "Couldn't record the vote — check your connection and try again."
    }
    voteBusy = false
  }

  function onPhotoPick(e: Event) {
    const input = e.target as HTMLInputElement
    const f = input.files?.[0]
    input.value = ''
    if (f) void preparePhoto(f)
  }

  async function preparePhoto(photo: Blob) {
    capturingPhoto = false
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
      if (alive) error = "Couldn't read that photo. Try a different one."
    }
    if (!alive) return
    busy = false
    stage = ''
  }

  function openPhotoCamera() {
    error = null
    if (useInAppPhotoCamera) capturingPhoto = true
    else cameraInput?.click()
  }

  async function closePhotoCamera() {
    capturingPhoto = false
    await tick()
    takePhotoButton?.focus()
  }

  function usePhotoPicker(input: HTMLInputElement | null) {
    void closePhotoCamera()
    input?.click()
  }

  async function onVideoPick(e: Event) {
    const input = e.target as HTMLInputElement
    reset()
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    busy = true
    stage = 'Checking video…'
    try {
      const duration = await videoDurationSeconds(f)
      if (!alive) return
      // Picked files use the browser's best-effort duration estimate.
      if (duration > MAX_VIDEO_SECONDS) {
        error = `That video is ${fmtSeconds(duration)} — please trim it to ${MAX_VIDEO_SECONDS}s or less and retry.`
      } else if (f.size > MAX_VIDEO_BYTES) {
        error = 'That video is over 50 MB. Trim it down and retry.'
      } else {
        file = f
        previewUrl = URL.createObjectURL(f)
        kind = 'video'
      }
    } catch (e) {
      if (alive) {
        error =
          e instanceof VideoDurationUnverifiedError
            ? e.message
            : "Couldn't read that video. Try a different one."
      }
    }
    if (!alive) return
    busy = false
    stage = ''
  }

  // P-1504: in-app takes with elapsed or reported duration over 30s, or with
  // unverified metadata, are re-encoded before delivery. Camera-app picks
  // rely on the browser estimate; the size gate applies to both.
  function onCaptureDone(blob: Blob) {
    capturing = false
    reset()
    if (blob.size > MAX_VIDEO_BYTES) {
      error = 'That video is over 50 MB — record a shorter clip.'
      return
    }
    file = blob
    previewUrl = URL.createObjectURL(blob)
    kind = 'video'
  }

  function reset() {
    void discardPendingVideo(file)
    file = null
    previewUrl = null
    kind = null
    error = null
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
      error = 'Game over — submissions are closed.'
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
  <p class="team-line">{colorName(team)}</p>
</header>

<main class="detail">
  <div class="card">
    <div class="task-top">
      <h1 tabindex="-1">{task.title}</h1>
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
    {#if task.first_team}
      <p class="flag-note">
        <TrophyIcon /> First approved submission: +{firstMoverPoints(task.points)} bonus pts.
      </p>
    {/if}
    {#if task.is_return}
      <p class="flag-note">
        <LocationPinIcon /> Within 150 m of start: <strong>team selfie</strong> or video.
      </p>
    {/if}
    {#if task.description}<p class="desc">{task.description}</p>{/if}
    {#if clockError}
      <p class="error-box">
        <WarningIcon /> Clock unavailable — submissions are paused until the connection returns.
      </p>
    {/if}
    {#if gameEnded}
      <p class="error-box"><FinishFlagIcon /> Game over.</p>
    {:else if hardStopped}
      <p class="error-box"><ClockIcon /> Time's up — submissions closed.</p>
    {:else if clockLoaded && !clockError && notStarted}
      <p class="muted">Game hasn't started.</p>
    {/if}
  </div>

  {#if voteBonuses.length > 0}
    {#if voteNotice}<p class="vote-note">{voteNotice}</p>{/if}
    {#if voteError}<p class="error-box">{voteError}</p>{/if}
  {/if}
  {#each voteBonuses as voteBonus (voteBonus.id)}
    <div class="card">
      <h2 class="vote-title"><BallotIcon /> {voteBonus.name}</h2>
      <p class="muted tiny">Change your vote until voting closes.</p>
      {#each candidates as s (s.id)}
        <div class="vote-row">
          <span class="vote-who">
            {s.person_name}
            {#if !isOwnTeam(s)}
              <span class="vote-team">{teamLabelFor(s.team_id)}</span>
            {/if}
          </span>
          <button
            class="btn btn-secondary"
            type="button"
            disabled={voteBusy || isOwnTeam(s)}
            aria-pressed={myVotes[voteBonus.id] === s.id}
            onclick={() => vote(voteBonus.id, s)}
          >
            {#if isOwnTeam(s)}
              Your team
            {:else if myVotes[voteBonus.id] === s.id}
              <ApprovedIcon /> Voted
            {:else}
              Vote
            {/if}
          </button>
        </div>
      {:else}
        <p class="muted tiny">No approved submissions yet.</p>
      {/each}
    </div>
  {/each}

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
      {#if !file}
        {#if capturing}
          <VideoCapture ondone={onCaptureDone} onclose={() => (capturing = false)} />
        {:else if capturingPhoto}
          <StillCapture
            selfie={task.is_return}
            ondone={preparePhoto}
            onclose={closePhotoCamera}
            onchoose={() => usePhotoPicker(photoInput)}
            ondevice={() => usePhotoPicker(cameraInput)}
          />
        {:else}
          <button
            bind:this={takePhotoButton}
            class="btn btn-secondary"
            type="button"
            disabled={busy}
            onclick={openPhotoCamera}
          >
            <SightingsIcon />
            {task.is_return ? 'Take a selfie' : 'Take a photo'}
          </button>
          <button
            class="btn btn-secondary"
            type="button"
            disabled={busy}
            onclick={() => photoInput!.click()}
          >
            <SightingsIcon /> Choose a photo
          </button>
          {#if canCapture}
            <button
              class="btn btn-secondary"
              type="button"
              disabled={busy}
              onclick={() => (capturing = true)}
            >
              <RecordIcon /> Record video (up to {MAX_CAPTURE_SECONDS}s)
            </button>
            <p class="muted tiny">Trim clips over {MAX_VIDEO_SECONDS}s.</p>
          {/if}
          <button
            class="btn btn-secondary"
            type="button"
            disabled={busy}
            onclick={() => videoInput!.click()}
          >
            <MovieCameraIcon /> Pick a video (≤{MAX_VIDEO_SECONDS}s)
          </button>
        {/if}
        <!-- GH #54: Android Firefox treats capture as a facing hint and can still show its chooser. -->
        <input
          bind:this={cameraInput}
          type="file"
          accept="image/*"
          capture={task.is_return ? 'user' : 'environment'}
          hidden
          onchange={onPhotoPick}
        />
        <input bind:this={photoInput} type="file" accept="image/*" hidden onchange={onPhotoPick} />
        <input bind:this={videoInput} type="file" accept="video/*" hidden onchange={onVideoPick} />
      {:else}
        <div class="preview">
          {#if kind === 'image'}
            <img src={previewUrl} alt="" />
          {:else}
            <!-- svelte-ignore a11y_media_has_caption -->
            <video src={previewUrl} controls playsinline></video>
          {/if}
        </div>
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
            Choose different file
          {/if}
        </button>
      {/if}
      {#if busy && !file}
        <p class="muted" style="text-align:center">{stage}</p>
      {/if}
      {#if error}<p class="error-box">{error}</p>{/if}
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

  .vote-title {
    margin: 0;
    font-size: 1.05rem;
  }

  .vote-note {
    margin: 0;
    background: var(--success-bg);
    color: var(--success-text);
    border: 1px solid var(--success-text);
    border-radius: 10px;
    padding: 8px 12px;
    font-size: 0.85rem;
    font-weight: 600;
  }

  .vote-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 0;
    border-bottom: 1px dashed var(--border);
    flex-wrap: wrap;
  }

  .vote-row:last-child {
    border-bottom: none;
  }

  .vote-who {
    font-weight: 600;
    min-width: 0;
    overflow-wrap: break-word;
  }

  .vote-team {
    margin-inline-start: 6px;
    color: var(--muted);
    font-size: 0.85rem;
    font-weight: 500;
  }

  .vote-row .btn {
    width: auto;
    min-height: var(--target-size);
    padding: 0 16px;
  }
</style>
