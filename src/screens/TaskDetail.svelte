<script lang="ts">
  import {
    compressImage,
    videoDurationSeconds,
    fmtSeconds,
    getPosition,
    uploadToBucket,
    MAX_VIDEO_BYTES,
    MAX_VIDEO_SECONDS,
  } from '../lib/media'
  import {
    getGameStart,
    getGameLimits,
    elapsedMinutes,
    decayedPoints,
    DEFAULT_LIMITS,
    type GameLimits,
  } from '../lib/game'
  import { colorName, type TaskRow, type TeamInfo } from '../lib/config'
  import type { Supabase } from '../lib/supabase'

  let {
    supabase,
    team,
    task,
    personName,
    onclose,
  }: {
    supabase: Supabase
    team: TeamInfo
    task: TaskRow
    personName: string
    onclose: () => void
  } = $props()

  let gameStart = $state<number | null>(null)
  let limits = $state<GameLimits>(DEFAULT_LIMITS)
  let now = $state(Date.now())
  let file = $state<Blob | File | null>(null) // ready-to-upload Blob/File
  let previewUrl = $state<string | null>(null)
  let kind = $state<'image' | 'video' | null>(null)
  let busy = $state(false)
  let stage = $state('')
  let error = $state<string | null>(null)
  let done = $state(false)

  let photoInput = $state<HTMLInputElement | null>(null)
  let videoInput = $state<HTMLInputElement | null>(null)

  const minutes = $derived(elapsedMinutes(gameStart, now))
  const hardStopped = $derived(gameStart !== null && minutes >= limits.hard)
  const currentPoints = $derived(decayedPoints(task.points, minutes, limits))

  // Revoke the object URL whenever it changes or the screen unmounts.
  $effect(() => {
    const url = previewUrl
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  })

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000)
    getGameStart(supabase).then((g) => (gameStart = g))
    getGameLimits(supabase).then((l) => (limits = l))
    return () => clearInterval(t)
  })

  async function onPhotoPick(e: Event) {
    const input = e.target as HTMLInputElement
    reset()
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    busy = true
    stage = 'Compressing photo…'
    try {
      file = await compressImage(f)
      previewUrl = URL.createObjectURL(file)
      kind = 'image'
    } catch {
      error = "Couldn't read that photo. Try a different one."
    }
    busy = false
    stage = ''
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
      if (duration > MAX_VIDEO_SECONDS + 0.5) {
        error = `That video is ${fmtSeconds(duration)} — please trim it to ${MAX_VIDEO_SECONDS}s or less and retry.`
      } else if (f.size > MAX_VIDEO_BYTES) {
        error = 'That video is over 50 MB. Trim it down and retry.'
      } else {
        file = f
        previewUrl = URL.createObjectURL(f)
        kind = 'video'
      }
    } catch {
      error = "Couldn't read that video. Try a different one."
    }
    busy = false
    stage = ''
  }

  function reset() {
    file = null
    previewUrl = null
    kind = null
    error = null
    done = false
  }

  async function submit() {
    if (!file || !kind || busy) return
    if (hardStopped) {
      error = "Time's up — submissions are closed for this game."
      return
    }
    busy = true
    error = null
    stage = kind === 'video' ? 'Uploading video…' : 'Uploading photo…'
    try {
      const bucket = kind === 'video' ? 'media' : 'images'
      const ext =
        kind === 'video' && 'name' in file
          ? (file.name.split('.').pop()?.toLowerCase() ?? 'mp4')
          : 'jpg'
      const path = `${team.id}/${task.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
      await uploadToBucket(bucket, path, file)

      stage = 'Checking in…'
      const pos = await getPosition() // display-only check-in data; never validated

      stage = 'Submitting…'
      const { data: sub, error: subErr } = await supabase
        .from('submissions')
        .insert({
          task_id: task.id,
          team_id: team.id,
          person_name: personName,
          status: 'approved',
          lat: pos?.lat ?? null,
          lng: pos?.lng ?? null,
        })
        .select('id')
        .single()
      if (subErr || !sub) throw new Error("Couldn't save the submission — try again.")

      const { error: mediaErr } = await supabase
        .from('media')
        .insert({ submission_id: sub.id, type: kind, storage_path: path })
      if (mediaErr) throw new Error('Submitted, but the evidence file may be missing. Show your host.')

      reset()
      done = true
    } catch (e) {
      error = e instanceof Error ? e.message : 'Something went wrong — try again.'
    }
    busy = false
    stage = ''
  }
</script>

<header class="header">
  <button class="back" type="button" onclick={onclose}>← Back to tasks</button>
  <p class="team-line">{colorName(team)}</p>
</header>

<main class="detail">
  <div class="card">
    <div class="task-top">
      <h1>{task.title}</h1>
      <span class="badge badge-{task.difficulty}">{task.points} pts</span>
    </div>
    {#if task.description}<p class="desc">{task.description}</p>{/if}
    {#if gameStart && minutes >= limits.soft && !hardStopped}
      <p class="decay-note">⏱ Live: this task is worth {currentPoints} pts right now (ends at 0:00)</p>
    {/if}
    {#if hardStopped}
      <p class="error-box">⏱ Time's up — submissions closed.</p>
    {/if}
  </div>

  {#if done}
    <div class="card center">
      <h2>🎉 Submitted!</h2>
      <p class="muted">Nice work. Back to the list for the next one.</p>
      <button class="btn btn-primary" type="button" onclick={onclose}>Done</button>
    </div>
  {:else if !hardStopped}
    <div class="card">
      {#if !file}
        <button class="btn btn-secondary" type="button" disabled={busy} onclick={() => photoInput!.click()}>
          📷 Take / pick a photo
        </button>
        <button class="btn btn-secondary" type="button" disabled={busy} onclick={() => videoInput!.click()}>
          🎥 Pick a video (≤{MAX_VIDEO_SECONDS}s)
        </button>
        <input
          bind:this={photoInput}
          type="file"
          accept="image/*"
          hidden
          onchange={onPhotoPick}
        />
        <input
          bind:this={videoInput}
          type="file"
          accept="video/*"
          hidden
          onchange={onVideoPick}
        />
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
          {busy ? stage : 'Submit ✅'}
        </button>
        <button class="btn btn-danger" type="button" disabled={busy} onclick={reset}>
          Choose different file
        </button>
      {/if}
      {#if busy && !file}
        <p class="muted" style="text-align:center">{stage}</p>
      {/if}
      {#if error}<p class="error-box">{error}</p>{/if}
      <p class="muted tiny">📍 Your location is captured on submit to pin your check-in on the map.</p>
    </div>
  {/if}
</main>

<style>
  .header {
    background: var(--green);
    color: #fff;
    padding: calc(12px + env(safe-area-inset-top)) 16px 16px;
    border-radius: 0 0 20px 20px;
  }

  .back {
    background: none;
    border: none;
    color: #fff;
    font-weight: 700;
    padding: 8px 0;
    min-height: 44px;
    font-size: 1rem;
  }

  .team-line {
    margin: 0;
    font-size: 0.9rem;
    color: rgba(255, 255, 255, 0.75);
  }

  .detail {
    flex: 1;
    padding: 16px;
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
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
  }

  .task-top h1 {
    font-size: 1.25rem;
  }

  .desc {
    margin: 0;
    color: var(--muted);
  }

  .decay-note {
    margin: 0;
    color: var(--danger-text);
    font-weight: 700;
    font-size: 0.95rem;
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
  }

  .tiny {
    font-size: 0.8rem;
    margin: 0;
    text-align: center;
  }
</style>
