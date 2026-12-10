<script lang="ts">
  import type { Supabase } from '../../lib/supabase'
  import { colorName, type TeamRow, type TaskRow } from '../../lib/config'
  import { renameTeam, claimPlayer, HostOpError } from '../../lib/host'
  import { session } from '../../lib/session.svelte'
  import {
    compressImage,
    videoDurationSeconds,
    fmtSeconds,
    submitEvidence,
    discardPendingVideo,
    restorePendingVideoForPeople,
    MAX_VIDEO_BYTES,
    MAX_VIDEO_SECONDS,
  } from '../../lib/media'
  import type { Database } from '../../lib/database.types'
  import type { HostCtx, HostOps } from './context'
  import { MediaQuery } from 'svelte/reactivity'
  import ApprovedIcon from '../../lib/icons/ApprovedIcon.svelte'
  import CaptainBadgeDarkIcon from '../../lib/icons/CaptainBadgeDarkIcon.svelte'
  import CaptainBadgeLightIcon from '../../lib/icons/CaptainBadgeLightIcon.svelte'
  import MovieCameraDarkIcon from '../../lib/icons/MovieCameraDarkIcon.svelte'
  import MovieCameraLightIcon from '../../lib/icons/MovieCameraLightIcon.svelte'
  import SightingsIcon from '../../lib/icons/SightingsIcon.svelte'
  import SectionShell from './SectionShell.svelte'

  let {
    supabase,
    teams,
    people,
    tasks,
    pairs,
    gameStart,
    clockError,
    ended,
    onChanged,
    ctx,
    wrap,
    fail,
    done,
    backLabel,
    onback,
  }: {
    supabase: Supabase
    teams: TeamRow[]
    people: { id: string; name: string; team_id: string | null }[]
    tasks: TaskRow[]
    pairs: Database['public']['Tables']['player_pairs']['Row'][]
    gameStart: number | null
    clockError: boolean
    ended: boolean
    onChanged: () => void | Promise<void>
    ctx: HostCtx
    wrap: HostOps['wrap']
    fail: HostOps['fail']
    done: HostOps['done']
    backLabel: string
    onback: () => void
  } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const CaptainBadgeIcon = $derived(darkScheme.current ? CaptainBadgeDarkIcon : CaptainBadgeLightIcon)
  const MovieCameraIcon = $derived(darkScheme.current ? MovieCameraDarkIcon : MovieCameraLightIcon)

  function wrapOp(fn: () => Promise<void>): () => void {
    // Read the wrap prop at call time, not at component init.
    return () => {
      void wrap(fn)()
    }
  }

  // -------------------------------------------------------------------------
  // Captain view — captains get their own ops card.
  // -------------------------------------------------------------------------
  const captainTeam = $derived.by(() => {
    if (!session.teamId || !session.personId) return null
    const me = people.find((p) => p.id === session.personId && p.team_id === session.teamId)
    if (!me) return null
    const team = teams.find((t) => t.id === session.teamId)
    return team?.captain_person_id === me.id ? team : null
  })

  let renameInput = $state('')

  const doRename = wrapOp(async () => {
    const name = renameInput.trim()
    if (!captainTeam || !name) return
    await renameTeam(supabase, captainTeam.id, name)
    onChanged()
    done(`Team renamed to “${name}”.`)
  })

  const partnerByName = $derived.by(() => {
    const nameById = new Map(people.map((p) => [p.id, p.name]))
    const map = new Map<string, string>()
    for (const pair of pairs) {
      const a = nameById.get(pair.person_a)
      const b = nameById.get(pair.person_b)
      if (a && b) {
        map.set(a, b)
        map.set(b, a)
      }
    }
    return map
  })

  const unassigned = $derived(people.filter((p) => !p.team_id))

  const doAssign = (personId: string, teamId: string) =>
    wrap(async () => {
      const person = people.find((p) => p.id === personId)
      const partner = person ? partnerByName.get(person.name) : undefined
      if (partner && !confirm(`Assign ${person!.name}? Their pair partner ${partner} will be seated too.`)) {
        return
      }
      const result = await claimPlayer(supabase, personId, teamId)
      if (!result.ok) {
        fail(
          result.conflict ? 'That person was already assigned.' : `Couldn't assign ${person?.name ?? 'them'} — try again.`,
        )
        return
      }
      onChanged()
      done(`${person?.name ?? 'Teammate'} assigned to ${ctx.teamLabel(teamId)}.`)
    })

  const teamMembers = $derived(
    captainTeam ? people.filter((p) => p.team_id === captainTeam.id) : [],
  )

  // Proxy submit media for a non-app teammate (same pipeline as TaskDetail).
  // Credit goes to a person id (P-1517); names are labels.
  let subTeammateId = $state('')
  let subTaskId = $state('')
  let subFile = $state<Blob | File | null>(null)
  let subKind = $state<'image' | 'video' | null>(null)
  let subPreview = $state<string | null>(null)
  let subStage = $state('')
  let subError = $state<string | null>(null)
  let restoredProxy = $state(false)
  let photoInput = $state<HTMLInputElement | null>(null)
  let videoInput = $state<HTMLInputElement | null>(null)

  $effect(() => {
    const url = subPreview
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  })

  $effect(() => {
    // Proxy drafts are keyed by the RECIPIENT's person id (the teammate
    // getting credit, not the captain) — sweep the team's member ids.
    const memberIds = teamMembers.map((m) => m.id)
    if (memberIds.length === 0) return
    let current = true
    void restorePendingVideoForPeople(supabase, memberIds).then((restored) => {
      if (!current || !restored || restored.committed || subFile || subStage || subTeammateId || subTaskId) return
      subTeammateId = restored.personId
      subTaskId = restored.taskId
      subFile = restored.file
      subPreview = URL.createObjectURL(restored.file)
      subKind = 'video'
      restoredProxy = true
    })
    return () => { current = false }
  })

  function resetProxyFile() {
    void discardPendingVideo(subFile)
    subFile = null
    subPreview = null
    subKind = null
    subError = null
    restoredProxy = false
  }

  async function onProxyPhotoPick(e: Event) {
    const input = e.target as HTMLInputElement
    resetProxyFile()
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    subStage = 'Compressing photo…'
    try {
      subFile = await compressImage(f)
      subPreview = URL.createObjectURL(subFile)
      subKind = 'image'
    } catch {
      subError = "Couldn't read that photo. Try a different one."
    }
    subStage = ''
  }

  async function onProxyVideoPick(e: Event) {
    const input = e.target as HTMLInputElement
    resetProxyFile()
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    subStage = 'Checking video…'
    try {
      const duration = await videoDurationSeconds(f)
      if (duration > MAX_VIDEO_SECONDS) {
        subError = `That video is ${fmtSeconds(duration)} — trim to ${MAX_VIDEO_SECONDS}s or less.`
      } else if (f.size > MAX_VIDEO_BYTES) {
        subError = 'That video is over 50 MB. Trim it down and retry.'
      } else {
        subFile = f
        subPreview = URL.createObjectURL(f)
        subKind = 'video'
      }
    } catch {
      subError = "Couldn't read that video. Try a different one."
    }
    subStage = ''
  }

  const doProxySubmit = wrapOp(async () => {
    if (!subFile || !subKind || !subTeammateId || !subTaskId) {
      subError = 'Pick a teammate, a task, and a file.'
      return
    }
    if (clockError || gameStart == null) {
      subError = clockError ? 'Clock unavailable — submissions are paused.' : 'The game has not started yet.'
      return
    }
    if (ended || ctx.minutes >= ctx.activeLimits.hard) {
      subError = "Time's up — submissions are closed."
      return
    }
    subError = null
    const teammateName = people.find((p) => p.id === subTeammateId)?.name ?? 'them'
    subStage = subKind === 'video' ? 'Uploading video…' : 'Uploading photo…'
    try {
      await submitEvidence(supabase, {
        personId: subTeammateId, taskId: subTaskId, kind: subKind, file: subFile,
      })
    } catch (e) {
      subError = e instanceof HostOpError || e instanceof Error ? e.message : "Couldn't submit evidence."
      return
    } finally {
      subStage = ''
    }

    resetProxyFile()
    subTeammateId = ''
    onChanged()
    done(`Submitted for ${teammateName}.`)
  })
</script>

<SectionShell title="Captain — {captainTeam ? colorName(captainTeam) : ''}" {backLabel} {onback}>
  {#snippet icon()}
    <CaptainBadgeIcon />
  {/snippet}
  <div class="card">
    <!-- M10: rename (and any captain op) failures were only rendered inside
         the host-gated section — locked captains saw a silent no-op. The
         shared toast area above renders them regardless of the gate. -->
    <h3 class="sub">Team name</h3>
    <p class="muted tiny">Renaming goes through the host-op function — it needs the host code unlocked from the host panel.</p>
    <div class="gate-row">
      <input
        type="text"
        placeholder={captainTeam?.name ?? 'Team name'}
        bind:value={renameInput}
        onkeydown={(e) => e.key === 'Enter' && doRename()}
      />
      <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy || !renameInput.trim()} onclick={doRename}>
        Rename
      </button>
    </div>

    {#if unassigned.length > 0}
      <h3 class="sub">Assign teammates</h3>
      {#each unassigned as p (p.id)}
        <div class="assign-row">
          <span>{p.name}</span>
          <button
            class="btn btn-sm btn-secondary"
            type="button"
            disabled={ctx.busy || !captainTeam}
            onclick={() => captainTeam && doAssign(p.id, captainTeam.id)}
          >
            → My team
          </button>
        </div>
      {/each}
    {/if}

    <h3 class="sub">Submit for a teammate</h3>
    <label class="select-field">
      <span>Teammate receiving credit</span>
      <select bind:value={subTeammateId} disabled={ctx.busy || restoredProxy}>
        <option value="">Who's it for?</option>
        {#each teamMembers as m (m.id)}
          <option value={m.id}>{m.name}</option>
        {/each}
      </select>
    </label>
    <label class="select-field">
      <span>Evidence task</span>
      <select bind:value={subTaskId} disabled={ctx.busy || restoredProxy}>
        <option value="">Pick task…</option>
        {#each tasks as t (t.id)}
          <option value={t.id}>{t.title} ({t.points} pts)</option>
        {/each}
      </select>
    </label>
    {#if subFile}
      <div class="preview">
        {#if subKind === 'image'}
          <img src={subPreview} alt="" />
        {:else}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video src={subPreview} controls playsinline></video>
        {/if}
      </div>
    {/if}
    {#if subError}<p class="error-box">{subError}</p>{/if}
    {#if subStage}<p class="muted tiny center">{subStage}</p>{/if}
    {#if !subFile}
      <div class="two-col">
        <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy} onclick={() => photoInput!.click()}>
          <SightingsIcon /> Photo
        </button>
        <button class="btn btn-sm btn-secondary" type="button" disabled={ctx.busy} onclick={() => videoInput!.click()}>
          <MovieCameraIcon /> Video ≤{MAX_VIDEO_SECONDS}s
        </button>
      </div>
    {:else}
      <div class="two-col">
        <button
          class="btn btn-sm btn-primary"
          type="button"
          disabled={ctx.busy || clockError || !gameStart || ended || ctx.minutes >= ctx.activeLimits.hard}
          onclick={doProxySubmit}
        >
          {#if ctx.busy}
            {subStage || 'Submitting…'}
          {:else if restoredProxy}
            Resume video upload
          {:else}
            Submit <ApprovedIcon />
          {/if}
        </button>
        <button class="btn btn-sm btn-danger" type="button" disabled={ctx.busy} onclick={resetProxyFile}>
          Different file
        </button>
      </div>
    {/if}
    <input bind:this={photoInput} type="file" accept="image/*" hidden onchange={onProxyPhotoPick} />
    <input bind:this={videoInput} type="file" accept="video/*" hidden onchange={onProxyVideoPick} />
  </div>
</SectionShell>
