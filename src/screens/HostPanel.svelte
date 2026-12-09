<script lang="ts">
  import { colorHex, colorName, DIFFICULTY_POINTS, type CategoryRow, type TaskRow, type TeamRow } from '../lib/config'
  import type { Supabase } from '../lib/supabase'
  import type { Database } from '../lib/database.types'
  import { session } from '../lib/session.svelte'
  import {
    awardBonus,
    awardComputed,
    approveSubmission,
    castVote,
    claimPlayer,
    insertBonus,
    rejectSubmission,
    renameTeam,
    setCaptain,
    setLimits,
    startGameClock,
    stopGameClock,
    updateTask,
    verifyHostCode,
    getHostCode,
    setHostCode,
    clearHostCode,
    HostOpError,
    createTeam,
    updateTeam,
    deleteTeam,
    setTeamCount,
    createPerson,
    updatePerson,
    deletePerson,
    createPair,
    deletePair,
    createCategory,
    updateCategory,
    deleteCategory,
    createTask,
    deleteTask,
    replaceTasks,
    setFreeNames,
    closeVote,
    reopenVote,
  } from '../lib/host'
  import { mediaPublicUrl, type MediaRow } from '../lib/feed'
  import { onDestroy, untrack } from 'svelte'
  import { DEFAULT_LIMITS, elapsedMinutes } from '../lib/game'
  import { pagedAll, tableOrder } from '../lib/paged'
  import type { BonusRow, ScoreboardData, SubmissionRow } from '../lib/scoring'
  import { startNarratorWatcher } from '../lib/narrator'
  import BugReportQueue from './BugReportQueue.svelte'
  import {
    compressImage,
    videoDurationSeconds,
    fmtSeconds,
    submitEvidence,
    discardPendingVideo,
    restorePendingVideo,
    MAX_VIDEO_BYTES,
    MAX_VIDEO_SECONDS,
  } from '../lib/media'

  let {
    supabase,
    scoreboard,
    teams,
    people,
    submissions,
    tasks,
    bonuses,
    gameStart,
    clockError,
    ended,
    limits,
    onChanged,
  }: {
    supabase: Supabase
    scoreboard: ScoreboardData | null
    teams: TeamRow[]
    people: { id: string; name: string; team_id: string | null }[]
    submissions: SubmissionRow[]
    tasks: TaskRow[]
    bonuses: BonusRow[]
    gameStart: number | null
    clockError: boolean
    ended: boolean
    limits: { soft: number; hard: number } | null
    onChanged: () => void | Promise<void>
  } = $props()

  // -------------------------------------------------------------------------
  // Host gate — code verified against the Edge Function, kept in sessionStorage.
  // -------------------------------------------------------------------------
  let unlocked = $state(getHostCode() !== null)
  let codeInput = $state('')
  let gateError = $state<string | null>(null)
  let checking = $state(false)
  let mounted = true
  onDestroy(() => { mounted = false })

  async function unlock() {
    if (!codeInput.trim() || checking) return
    const candidate = codeInput.trim()
    checking = true
    gateError = null
    try {
      await verifyHostCode(supabase, candidate)
      if (!mounted) return
      setHostCode(candidate)
      codeInput = ''
      unlocked = true
    } catch (e) {
      gateError = e instanceof Error ? e.message : "Couldn't unlock host controls."
    } finally {
      checking = false
    }
  }

  function lock() {
    clearHostCode()
    unlocked = false
  }

  $effect(() => {
    if (!unlocked) return
    return startNarratorWatcher(supabase, () => ({ gameStart: clockError ? null : gameStart, ended })).stop
  })

  // -------------------------------------------------------------------------
  // Shared action state (one toast area at the top of the panel).
  // -------------------------------------------------------------------------
  let busy = $state(false)
  let error = $state<string | null>(null)
  let notice = $state<string | null>(null)

  function wrap(fn: () => Promise<void>) {
    return async () => {
      if (busy) return
      busy = true
      error = null
      notice = null
      try {
        await fn()
      } catch (e) {
        error = e instanceof HostOpError || e instanceof Error ? e.message : 'Something went wrong.'
      }
      busy = false
    }
  }

  let now = $state(Date.now())

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30000)
    return () => clearInterval(t)
  })

  const minutes = $derived(elapsedMinutes(gameStart, now))
  const activeLimits = $derived(limits ?? DEFAULT_LIMITS)
  const teamById = $derived(new Map(teams.map((t) => [t.id, t])))
  const taskById = $derived(new Map(tasks.map((t) => [t.id, t])))
  function teamLabel(teamId: string): string {
    const t = teamById.get(teamId)
    return t ? colorName(t) : 'Unknown team'
  }

  // -------------------------------------------------------------------------
  // Game clock.
  // -------------------------------------------------------------------------
  const doStartClock = wrap(async () => {
    if (clockError) return
    const restart = ended
    // Restart-carries-limits (P-1503): the optional fields below are prefilled
    // with the current values; sending them only when changed. Empty/unchanged
    // keeps the current limits; the server stays authoritative.
    let limits: { soft: number; hard: number } | undefined
    if (restart && (!restartLimitEmpty(restartSoft) || !restartLimitEmpty(restartHard))) {
      if (restartLimitEmpty(restartSoft) || restartLimitEmpty(restartHard)) {
        error = 'Set both limits, or clear both to keep the current values.'
        return
      }
      const soft = Number(restartSoft)
      const hard = Number(restartHard)
      if (soft !== activeLimits.soft || hard !== activeLimits.hard) {
        if (!Number.isInteger(soft) || soft < 1 || !Number.isInteger(hard) || hard < 1) {
          error = 'Limits must be whole minutes, at least 1.'
          return
        }
        if (hard > 600) {
          error = 'Hard limit capped at 600 minutes.'
          return
        }
        if (soft >= hard) {
          error = 'Soft limit must be less than the hard limit.'
          return
        }
        limits = { soft, hard }
      }
    }
    if (
      !confirm(
        `${restart ? 'Restart' : 'Start'} the game clock now? This sets fresh ${restartPreview.soft}/${restartPreview.hard}-minute timers.`,
      )
    ) {
      return
    }
    await startGameClock(supabase, restart, limits)
    await onChanged()
    notice = limits
      ? `Game on! Clock restarted with new limits: ${limits.soft}/${limits.hard} min.`
      : 'Game on! Clock started.'
  })

  const doStopClock = wrap(async () => {
    if (clockError) return
    if (!confirm('End the game? This stops the clock for everyone.')) return
    await stopGameClock(supabase)
    onChanged()
    notice = 'Game ended.'
  })

  // Time limits — inputs seeded from the live row; typing takes precedence so
  // frequent realtime refreshes don't wipe in-progress edits.
  let limitsSoft = $state<number | ''>('')
  let limitsHard = $state<number | ''>('')
  let limitsDirty = false
  $effect(() => {
    if (!limitsDirty && limits) {
      limitsSoft = limits.soft
      limitsHard = limits.hard
    }
  })

  const doSetLimits = wrap(async () => {
    if (gameStart != null) {
      error = 'Time limits are locked once the game starts.'
      return
    }
    const soft = Number(limitsSoft)
    const hard = Number(limitsHard)
    if (!Number.isInteger(soft) || soft < 1 || !Number.isInteger(hard) || hard < 1) {
      error = 'Limits must be whole minutes, at least 1.'
      return
    }
    if (hard > 600) {
      error = 'Hard limit capped at 600 minutes.'
      return
    }
    if (soft >= hard) {
      error = 'Soft limit must be less than the hard limit.'
      return
    }
    if (
      !confirm(
        `Set time limits to soft ${soft} min / hard ${hard} min?\nThis locks once the game clock starts.`,
      )
    ) {
      return
    }
    await setLimits(supabase, soft, hard)
    limitsDirty = false
    await onChanged()
    notice = `Time limits updated: ${soft}/${hard} min.`
  })

  // F4: if the clock starts while unsaved limit edits exist, drop them and
  // reseed from the server values — disabled inputs must never show numbers
  // the server would reject.
  $effect(() => {
    if (gameStart == null || !limitsDirty) return
    limitsDirty = false
    if (limits) {
      limitsSoft = limits.soft
      limitsHard = limits.hard
    }
  })

  // Restart-carries-limits: restart-only fields, seeded from the effective
  // values while the game shows as ended; reseeding stops once the host edits.
  // Svelte binds cleared number inputs as null, so empty means '' or null.
  let restartSoft = $state<number | ''>('')
  let restartHard = $state<number | ''>('')
  let restartLimitsTouched = false
  const restartLimitEmpty = (v: number | '' | null | undefined): boolean => v === '' || v == null
  const restartPreview = $derived(
    restartLimitEmpty(restartSoft) || restartLimitEmpty(restartHard)
      ? activeLimits
      : { soft: Number(restartSoft), hard: Number(restartHard) },
  )
  $effect(() => {
    if (!ended) {
      restartLimitsTouched = false
      return
    }
    if (!restartLimitsTouched) {
      restartSoft = activeLimits.soft
      restartHard = activeLimits.hard
    }
  })

  // P-1503: limits lock once the clock starts; editable again while
  // game_start is null (fresh/new game).
  const limitsLocked = $derived(gameStart != null)

  // -------------------------------------------------------------------------
  // Flagged queue.
  // -------------------------------------------------------------------------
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
      () =>
        supabase
          .from('media')
          .select('*')
          .in('submission_id', ids),
      tableOrder('media'),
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
      notice = 'Submission rejected.'
    })

  const doApprove = (submissionId: string) =>
    wrap(async () => {
      await approveSubmission(supabase, submissionId)
      onChanged()
      notice = 'Submission approved.'
    })

  // -------------------------------------------------------------------------
  // Captains.
  // -------------------------------------------------------------------------
  const membersByTeam = $derived.by(() => {
    const map = new Map<string, { id: string; name: string }[]>()
    for (const p of people) {
      if (!p.team_id) continue
      const list = map.get(p.team_id)
      if (list) list.push({ id: p.id, name: p.name })
      else map.set(p.team_id, [{ id: p.id, name: p.name }])
    }
    return map
  })

  let captainPick = $state<Record<string, string>>({})

  const doSetCaptain = (teamId: string) =>
    wrap(async () => {
      const personId = captainPick[teamId] ?? null
      const person = people.find((p) => p.id === personId)
      const current = teamById.get(teamId)?.captain_person_id
      if (personId === current) return
      if (
        current &&
        personId &&
        !confirm(`Make ${person?.name ?? 'this person'} captain? This replaces the current captain.`)
      ) {
        return
      }
      await setCaptain(supabase, teamId, personId)
      captainPick = { ...captainPick, [teamId]: '' }
      onChanged()
      notice = `Captain set for ${teamLabel(teamId)}.`
    })

  // -------------------------------------------------------------------------
  // Bonuses: add rows, open/close voting, award manual/judged/vote winners.
  // -------------------------------------------------------------------------
  let newBonusName = $state('')
  let newBonusPoints = $state(25)
  let newBonusRule = $state<'manual' | 'vote' | 'first_team' | 'sweep_category'>('manual')
  let newBonusDesc = $state('')
  let newBonusConfig = $state('')

  const doInsertBonus = wrap(async () => {
    if (!newBonusName.trim()) {
      error = 'Give the bonus a name.'
      return
    }
    let config: Record<string, unknown> | undefined
    if (newBonusConfig.trim()) {
      try {
        const parsed: unknown = JSON.parse(newBonusConfig)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new Error('not an object')
        }
        config = parsed as Record<string, unknown>
      } catch {
        error = 'Config must be a JSON object, e.g. {"task_id": "…"}'
        return
      }
    }
    await insertBonus(supabase, {
      name: newBonusName.trim(),
      description: newBonusDesc.trim(),
      points: Number(newBonusPoints) || 0,
      ruleType: newBonusRule,
      config,
    })
    const name = newBonusName.trim()
    newBonusName = ''
    newBonusDesc = ''
    newBonusConfig = ''
    onChanged()
    notice = `Bonus “${name}” added.`
  })

  const voteBonuses = $derived(bonuses.filter((b) => b.rule_type === 'vote'))
  const awardableBonuses = $derived(bonuses.filter((b) => b.active && (b.rule_type === 'manual' || (b.rule_type === 'vote' && isJudged(b)))))

  function isJudged(b: BonusRow): boolean {
    return Boolean((b.config as { judged?: unknown } | null)?.judged)
  }

  function voteTaskId(b: BonusRow): string | undefined {
    return (b.config as { task_id?: string } | null)?.task_id
  }

  const doToggleVoting = (b: BonusRow) =>
    wrap(async () => {
      if (b.active) {
        if (!confirm(`Close voting on “${b.name}”? The official result replaces any previous award.`)) return
        const result = await closeVote(supabase, b.id, b.vote_round)
        onChanged()
        notice = result.awarded
          ? `Voting closed — ${teamLabel(result.teamId!)} wins “${b.name}” (${result.votes} vote${result.votes === 1 ? '' : 's'}).`
          : result.reason === 'already closed' ? 'Voting was already closed.' : 'Voting closed — no eligible votes, no award.'
      } else {
        if (!confirm(`Open voting on “${b.name}”? The previous award stays until voting closes.`)) return
        await reopenVote(supabase, b.id, b.vote_round)
        onChanged()
        notice = `Voting open for “${b.name}”.`
      }
    })

  // Manual + judged awarding: pick bonus, team, optional submission.
  let awardBonusId = $state('')
  let awardTeamId = $state('')
  let awardSubmissionId = $state('')
  const selectedBonus = $derived(awardableBonuses.find((b) => b.id === awardBonusId))
  const awardCandidates = $derived(submissions.filter((s) => s.status === 'approved' && s.team_id === awardTeamId &&
    (!selectedBonus || selectedBonus.rule_type === 'manual' || s.task_id === voteTaskId(selectedBonus))))
  const awardReady = $derived(!!selectedBonus && !!awardTeamId &&
    (awardSubmissionId ? awardCandidates.some((s) => s.id === awardSubmissionId) : selectedBonus.rule_type === 'manual'))

  const doAward = wrap(async () => {
    const bonus = selectedBonus
    if (!bonus || !awardReady) {
      error = 'Pick an active bonus, a team, and a submission if required.'
      return
    }
    if (
      !confirm(
        `Award “${bonus.name}” (${bonus.points} pts) to ${teamLabel(awardTeamId)}${
          awardSubmissionId ? ' for their submission' : ''
        }?`,
      )
    ) {
      return
    }
    await awardBonus(supabase, {
      bonusId: awardBonusId,
      teamId: awardTeamId,
      submissionId: awardSubmissionId || null,
    })
    onChanged()
    notice = `Awarded “${bonus.name}” to ${teamLabel(awardTeamId)}.`
  })

  // -------------------------------------------------------------------------
  // Computed-award backfill (first_team): rows win over computed display, so
  // pushing persists what the board already shows. Sweeps stay live-computed
  // by design — persisting them would double-count.
  // -------------------------------------------------------------------------
  const pendingFirstTeam = $derived(
    (clockError ? [] : scoreboard?.firstTeams ?? []).flatMap((ft) =>
      ft.winners.map((w) => ({ bonusId: ft.bonusId, bonusName: ft.name, ...w })),
    ),
  )

  const doBackfill = wrap(async () => {
    if (pendingFirstTeam.length === 0) return
    const lines = pendingFirstTeam.map((p) => `${teamLabel(p.teamId)} → “${p.bonusName}”`)
    if (!confirm(`Record these bonus awards?\n${lines.join('\n')}`)) return
    const { inserted } = await awardComputed(
      supabase,
      pendingFirstTeam.map((p) => ({ bonusId: p.bonusId, teamId: p.teamId, submissionId: p.submissionId })),
    )
    onChanged()
    notice = `Recorded ${inserted} bonus award${inserted === 1 ? '' : 's'}.`
  })

  // -------------------------------------------------------------------------
  // Host proxy vote (backstop for non-app members).
  // -------------------------------------------------------------------------
  let proxyBonusId = $state('')
  let proxyVoter = $state('')
  let proxySubmissionId = $state('')

  const openVoteBonuses = $derived(voteBonuses.filter((b) => b.active && !isJudged(b)))
  const proxyCandidates = $derived.by(() => {
    const b = bonuses.find((x) => x.id === proxyBonusId)
    const taskId = b ? voteTaskId(b) : undefined
    if (!taskId) return []
    return submissions.filter((s) => s.task_id === taskId && s.status === 'approved')
  })

  const doProxyVote = wrap(async () => {
    const voter = proxyVoter.trim()
    if (!proxyBonusId || !proxySubmissionId || !voter) {
      error = 'Pick a vote bonus, a submission, and a voter name.'
      return
    }
    const candidate = proxyCandidates.find((c) => c.id === proxySubmissionId)
    if (candidate) {
      const voterTeam = people.find((p) => p.name === voter)?.team_id
      if (voterTeam && voterTeam === candidate.team_id) {
        error = `${voter} can't vote for their own team's submission.`
        return
      }
    }
    // M7: votes go through the cast-vote host-op action — anon INSERT on
    // bonus_votes is removed. The action upserts, so the proxy voter can
    // change their vote until the bonus closes.
    await castVote(supabase, {
      bonusId: proxyBonusId,
      submissionId: proxySubmissionId,
      voterKey: voter,
    })
    proxyVoter = ''
    proxySubmissionId = ''
    notice = `Vote recorded for ${voter}.`
  })

  // m9: a renamed/deleted task category leaves sweep bonuses pointing at a
  // category no task uses — surface it instead of silently zeroing sweeps.
  function sweepMissingCategory(b: BonusRow): string | null {
    if (b.rule_type !== 'sweep_category') return null
    const category = (b.config as { category?: unknown } | null)?.category
    if (typeof category !== 'string') return null
    return tasks.some((t) => t.category === category) ? null : category
  }

  const sweepConfigWarnings = $derived(
    bonuses
      .map((b) => ({ bonus: b, missing: sweepMissingCategory(b) }))
      .filter((w) => w.missing !== null),
  )

  // -------------------------------------------------------------------------
  // Task editor (m10) + difficulty/points coupling (C15/#24).
  // Changing difficulty sets the CONFIGURED canonical points (config/game.json
  // via lib/config — never literals) unless the custom-points toggle is on —
  // that decoupling is explicit, so a "hard" task can never silently submit
  // with easy points.
  // Server contract: needs a host-op `update-task { taskId, patch }` action
  // (no anon UPDATE on tasks).
  // -------------------------------------------------------------------------
  // DIFFICULTY_POINTS is imported from lib/config (configured values).

  interface TaskEdit {
    title: string
    category: string
    difficulty: 'easy' | 'medium' | 'hard'
    points: number
    customPoints: boolean
    dirty: boolean
  }

  let taskEdits = $state<Record<string, TaskEdit>>({})

  function taskEdit(taskId: string): TaskEdit | null {
    const t = taskById.get(taskId)
    if (!t) return null
    return (
      taskEdits[taskId] ?? {
        title: t.title,
        category: t.category,
        difficulty: t.difficulty,
        points: t.points,
        customPoints: t.points !== DIFFICULTY_POINTS[t.difficulty as TaskEdit['difficulty']],
        dirty: false,
      }
    )
  }

  function setTaskEdit(taskId: string, patch: Partial<TaskEdit>): void {
    const cur = taskEdit(taskId)
    if (!cur) return
    taskEdits = { ...taskEdits, [taskId]: { ...cur, ...patch, dirty: true } }
  }

  function setTaskDifficulty(taskId: string, difficulty: 'easy' | 'medium' | 'hard'): void {
    const cur = taskEdit(taskId)
    if (!cur) return
    // C15: difficulty drives the points field unless custom points is on.
    setTaskEdit(taskId, {
      difficulty,
      points: cur.customPoints ? cur.points : (DIFFICULTY_POINTS[difficulty] ?? cur.points),
    })
  }

  function setTaskCustomPoints(taskId: string, custom: boolean): void {
    const cur = taskEdit(taskId)
    if (!cur) return
    // Re-coupling snaps points back to the difficulty's canonical value.
    setTaskEdit(taskId, {
      customPoints: custom,
      points: custom ? cur.points : (DIFFICULTY_POINTS[cur.difficulty] ?? cur.points),
    })
  }

  let openTaskEditorId = $state<string | null>(null)

  const doSaveTask = (taskId: string) =>
    wrap(async () => {
      const edit = taskEdit(taskId)
      if (!edit) return
      const title = edit.title.trim()
      if (!title) {
        error = 'Task title cannot be empty.'
        return
      }
      const points = Number(edit.points)
      if (!Number.isInteger(points) || points < 0 || points > 1000) {
        error = 'Points must be a whole number between 0 and 1000.'
        return
      }
      await updateTask(supabase, taskId, {
        title,
        category: edit.category,
        difficulty: edit.difficulty,
        points,
      })
      taskEdits = { ...taskEdits, [taskId]: { ...edit, dirty: false } }
      onChanged()
      notice = `Task “${title}” updated.`
    })

  // -------------------------------------------------------------------------
  // Captain view — captains get their own ops card.
  // -------------------------------------------------------------------------
  const captainTeam = $derived.by(() => {
    if (!session.teamId || !session.personName) return null
    const me = people.find((p) => p.name === session.personName && p.team_id === session.teamId)
    if (!me) return null
    const team = teams.find((t) => t.id === session.teamId)
    return team?.captain_person_id === me.id ? team : null
  })

  let renameInput = $state('')

  const doRename = wrap(async () => {
    const name = renameInput.trim()
    if (!captainTeam || !name) return
    await renameTeam(supabase, captainTeam.id, name)
    onChanged()
    notice = `Team renamed to “${name}”.`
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
        error = result.conflict ? 'That person was already assigned.' : `Couldn't assign ${person?.name ?? 'them'} — try again.`
        return
      }
      onChanged()
      notice = `${person?.name ?? 'Teammate'} assigned to ${teamLabel(teamId)}.`
    })

  const teamMembers = $derived(
    captainTeam ? people.filter((p) => p.team_id === captainTeam.id) : [],
  )

  // Proxy submit media for a non-app teammate (same pipeline as TaskDetail).
  let subTeammate = $state('')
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
    const teamId = captainTeam?.id
    const owner = session.personName
    if (!teamId || !owner) return
    let current = true
    void restorePendingVideo(supabase, teamId, owner).then((restored) => {
      if (!current || !restored || restored.committed || subFile || subStage || subTeammate || subTaskId) return
      subTeammate = restored.personName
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

  const doProxySubmit = wrap(async () => {
    const proxyBy = session.personName
    if (!captainTeam || !proxyBy || !subFile || !subKind || !subTeammate || !subTaskId) {
      subError = 'Pick a teammate, a task, and a file.'
      return
    }
    if (clockError || gameStart == null) {
      subError = clockError ? 'Clock unavailable — submissions are paused.' : 'The game has not started yet.'
      return
    }
    if (ended || minutes >= activeLimits.hard) {
      subError = "Time's up — submissions are closed."
      return
    }
    subError = null
    const personName = subTeammate
    subStage = subKind === 'video' ? 'Uploading video…' : 'Uploading photo…'
    try {
      await submitEvidence(supabase, {
        teamId: captainTeam.id, taskId: subTaskId, personName, proxyBy, kind: subKind, file: subFile,
      })
    } catch (e) {
      subError = e instanceof Error ? e.message : "Couldn't submit evidence."
      return
    } finally {
      subStage = ''
    }

    resetProxyFile()
    subTeammate = ''
    onChanged()
    notice = `Submitted for ${personName}.`
  })

  // -------------------------------------------------------------------------
  // Setup (P-1452): teams, roster, pairs, categories, tasks, free names.
  // Categories/pairs/free-names are fetched here; teams/people/tasks flow in
  // via props and refresh through onChanged().
  // -------------------------------------------------------------------------
  let categories = $state<CategoryRow[]>([])
  let pairs = $state<Database['public']['Tables']['player_pairs']['Row'][]>([])
  let allowFreeNames = $state(false)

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

  function pairNames(pair: { person_a: string; person_b: string }): [string, string] {
    const nameById = new Map(people.map((p) => [p.id, p.name]))
    return [nameById.get(pair.person_a) ?? '?', nameById.get(pair.person_b) ?? '?']
  }

  async function loadSetup() {
    const [catsRes, pairsRes, gsRes] = await Promise.all([
      supabase.from('categories').select('*').order('display_order'),
      supabase.from('player_pairs').select('*').order('created_at'),
      supabase.from('game_state').select('allow_free_names').limit(1).maybeSingle(),
    ])
    categories = catsRes.data ?? []
    pairs = pairsRes.data ?? []
    allowFreeNames = Boolean(gsRes.data?.allow_free_names)
  }

  $effect(() => {
    loadSetup()
  })

  const doToggleFreeNames = wrap(async () => {
    const next = !allowFreeNames
    await setFreeNames(supabase, next)
    await loadSetup()
    onChanged()
    notice = next
      ? 'Free names on — the join screen will accept names not on the roster.'
      : 'Free names off — join is roster-only.'
  })

  // --- Teams ---
  let newTeamColor = $state('#374151')
  let newTeamName = $state('')
  let teamEdits = $state<Record<string, { color: string; name: string }>>({})

  // Team count bounds mirror the set-team-count validation in host-op.
  const MIN_TEAMS = 1
  const MAX_TEAMS = 8

  $effect.pre(() => {
    const current = untrack(() => teamEdits)
    const next: Record<string, { color: string; name: string }> = {}
    for (const t of teams) {
      next[t.id] = current[t.id] ?? { color: t.color, name: t.name ?? '' }
    }
    teamEdits = next
  })

  const doCreateTeam = wrap(async () => {
    await createTeam(supabase, { color: newTeamColor, name: newTeamName.trim() || null })
    newTeamName = ''
    onChanged()
    notice = 'Team added with a fresh 4-letter code.'
  })

  const doSaveTeam = (teamId: string) =>
    wrap(async () => {
      const edit = teamEdits[teamId]
      if (!edit) return
      await updateTeam(supabase, teamId, {
        color: edit.color,
        name: edit.name.trim() || null,
      })
      onChanged()
      notice = 'Team updated.'
    })

  const doDeleteTeam = (teamId: string) =>
    wrap(async () => {
      if (!confirm(`Delete ${teamLabel(teamId)}? Teams with members or submissions can't be deleted.`)) return
      await deleteTeam(supabase, teamId)
      onChanged()
      notice = 'Team deleted.'
    })

  const doGrowTeams = wrap(async () => {
    const result = await setTeamCount(supabase, teams.length + 1)
    onChanged()
    notice = `Team added — join code ${result.joinCodes.join(', ')}.`
  })

  const doShrinkTeams = wrap(async () => {
    const target = teams.length - 1
    if (
      !confirm(
        `Shrink to ${target} team${target === 1 ? '' : 's'}? The newest team is removed: teams with members, submissions, or awards block the change.`,
      )
    ) {
      return
    }
    const result = await setTeamCount(supabase, target)
    onChanged()
    notice = `Team removed — join code ${result.removedCodes.join(', ')}.`
  })

  // --- Roster ---
  let newPersonName = $state('')
  let personEdits = $state<Record<string, string>>({})

  $effect.pre(() => {
    const current = untrack(() => personEdits)
    const next: Record<string, string> = {}
    for (const p of people) {
      next[p.id] = current[p.id] ?? p.name
    }
    personEdits = next
  })

  const doCreatePerson = wrap(async () => {
    const name = newPersonName.trim()
    if (!name) return
    await createPerson(supabase, name)
    newPersonName = ''
    onChanged()
    notice = `${name} added to the roster.`
  })

  const doSavePerson = (personId: string) =>
    wrap(async () => {
      const name = (personEdits[personId] ?? '').trim()
      if (!name) return
      await updatePerson(supabase, personId, { name })
      onChanged()
      notice = 'Name updated.'
    })

  const doDeletePerson = (personId: string) =>
    wrap(async () => {
      const person = people.find((p) => p.id === personId)
      if (
        !confirm(
          `Remove ${person?.name ?? 'them'} from the roster? People with submissions can't be removed.`,
        )
      ) {
        return
      }
      await deletePerson(supabase, personId)
      onChanged()
      notice = 'Person removed.'
    })

  // --- Pairs ---
  let pairAId = $state('')
  let pairBId = $state('')
  let pairLabelInput = $state('')

  const doCreatePair = wrap(async () => {
    if (!pairAId || !pairBId || pairAId === pairBId) {
      error = 'Pick two different people.'
      return
    }
    await createPair(supabase, pairAId, pairBId, pairLabelInput.trim() || null)
    pairAId = ''
    pairBId = ''
    pairLabelInput = ''
    await loadSetup()
    notice = 'Pair created — they now share a team everywhere.'
  })

  const doDeletePair = (id: string) =>
    wrap(async () => {
      if (!confirm('Unpair these players? Existing teams stay as-is.')) return
      await deletePair(supabase, id)
      await loadSetup()
      notice = 'Pair removed.'
    })

  // --- Categories ---
  let newCategoryName = $state('')
  let categoryEdits = $state<Record<string, { name: string; display_order: number }>>({})

  $effect.pre(() => {
    const current = untrack(() => categoryEdits)
    const next: Record<string, { name: string; display_order: number }> = {}
    for (const c of categories) {
      next[c.id] = current[c.id] ?? { name: c.name, display_order: c.display_order }
    }
    categoryEdits = next
  })

  const categoryUseCount = $derived.by(() => {
    const counts = new Map<string, number>()
    for (const t of tasks) counts.set(t.category, (counts.get(t.category) ?? 0) + 1)
    return counts
  })

  const doCreateCategory = wrap(async () => {
    const name = newCategoryName.trim()
    if (!name) return
    await createCategory(supabase, { name })
    newCategoryName = ''
    await loadSetup()
    onChanged()
    notice = `Category “${name}” added.`
  })

  const doSaveCategory = (categoryId: string) =>
    wrap(async () => {
      const edit = categoryEdits[categoryId]
      if (!edit) return
      await updateCategory(supabase, categoryId, {
        name: edit.name.trim(),
        displayOrder: edit.display_order,
      })
      await loadSetup()
      onChanged()
      notice = 'Category updated — renames follow the tasks that use it.'
    })

  const doDeleteCategory = (categoryId: string) =>
    wrap(async () => {
      const cat = categories.find((c) => c.id === categoryId)
      if (!confirm(`Delete category “${cat?.name}”? Categories used by tasks can't be deleted.`)) return
      await deleteCategory(supabase, categoryId)
      await loadSetup()
      onChanged()
      notice = 'Category deleted.'
    })

  // --- Tasks ---
  let taskTitle = $state('')
  let taskDesc = $state('')
  let taskCategory = $state('')
  let taskDifficulty = $state<'easy' | 'medium' | 'hard'>('easy')
  let taskPoints = $state(DIFFICULTY_POINTS.easy)
  let taskCustomPoints = $state(false)
  let taskLat = $state('')
  let taskLng = $state('')
  let tasksJson = $state('')

  // #24: difficulty drives the CONFIGURED points unless custom points is on —
  // a "hard" task can never silently submit with easy points.
  function setNewTaskDifficulty(difficulty: 'easy' | 'medium' | 'hard'): void {
    taskDifficulty = difficulty
    if (!taskCustomPoints) taskPoints = DIFFICULTY_POINTS[difficulty]
  }

  function setNewTaskCustomPoints(custom: boolean): void {
    taskCustomPoints = custom
    // Re-coupling snaps points back to the difficulty's configured value.
    if (!custom) taskPoints = DIFFICULTY_POINTS[taskDifficulty]
  }

  const doCreateTask = wrap(async () => {
    if (!taskTitle.trim() || !taskCategory) {
      error = 'Give the task a title and category.'
      return
    }
    const lat = taskLat.trim() === '' ? null : Number(taskLat)
    const lng = taskLng.trim() === '' ? null : Number(taskLng)
    if ((lat !== null && !Number.isFinite(lat)) || (lng !== null && !Number.isFinite(lng))) {
      error = 'Lat/lng must be numbers (or blank).'
      return
    }
    const title = taskTitle.trim()
    const points = Number(taskPoints)
    if (!Number.isInteger(points) || points < 0 || points > 1000) {
      error = 'Points must be a whole number between 0 and 1000.'
      return
    }
    await createTask(supabase, {
      title,
      description: taskDesc.trim(),
      category: taskCategory,
      difficulty: taskDifficulty,
      points,
      lat,
      lng,
    })
    taskTitle = ''
    taskDesc = ''
    taskLat = ''
    taskLng = ''
    taskDifficulty = 'easy'
    taskPoints = DIFFICULTY_POINTS.easy
    taskCustomPoints = false
    onChanged()
    notice = `Task “${title}” added.`
  })

  const doDeleteTask = (taskId: string) =>
    wrap(async () => {
      const task = taskById.get(taskId)
      if (!confirm(`Delete task “${task?.title}”? Tasks with submissions can't be deleted.`)) return
      await deleteTask(supabase, taskId)
      onChanged()
      notice = 'Task deleted.'
    })

  const doReplaceTasks = wrap(async () => {
    let parsed: unknown
    try {
      parsed = JSON.parse(tasksJson)
    } catch {
      error = 'That isn’t valid JSON.'
      return
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      error =
        'Paste a JSON array of tasks, e.g. [{"title": "…", "category": "fetch", "difficulty": "easy", "points": 10}]'
      return
    }
    if (
      !confirm(
        `Replace the task list with ${parsed.length} tasks? Existing tasks not in the list are removed unless they already have submissions.`,
      )
    ) {
      return
    }
    const { inserted, updated, removed } = await replaceTasks(supabase, parsed as never)
    tasksJson = ''
    onChanged()
    notice = `Tasks replaced — ${inserted} added, ${updated} updated, ${removed} removed.`
  })

  // -------------------------------------------------------------------------
  // Derived labels.
  // -------------------------------------------------------------------------
  function mediaUrl(m: Media): string {
    return mediaPublicUrl(supabase, m)
  }

  function voteBonusTaskTitle(b: BonusRow): string {
    return taskById.get(voteTaskId(b) ?? '')?.title ?? 'unknown task'
  }
</script>

<section class="host-panel" aria-label="Host panel">
  {#if !unlocked}
    <div class="card gate">
      <h2>🔐 Host panel</h2>
      <p class="muted">Enter the host code to unlock game controls.</p>
      {#if gateError}<p class="error-box">{gateError}</p>{/if}
      <div class="gate-row">
        <input
          type="password"
          inputmode="text"
          autocomplete="off"
          placeholder="Host code"
          aria-label="Host code"
          minlength="12"
          disabled={checking}
          bind:value={codeInput}
          onkeydown={(e) => e.key === 'Enter' && unlock()}
        />
        <button class="btn btn-primary" type="button" disabled={checking || !codeInput.trim()} onclick={unlock}>
          {checking ? 'Checking…' : 'Unlock'}
        </button>
      </div>
    </div>
  {:else}
    {#if error}<p class="error-box">{error}</p>{/if}
    {#if notice}<p class="notice">{notice}</p>{/if}

    <!-- Game clock -->
    <div class="card">
      <h2>⏱ Game clock</h2>
      {#if clockError}
        <p class="error-box">Clock unavailable — clock controls and evidence uploads are paused.</p>
      {:else if ended}
        <p class="muted">🏁 Ended.</p>
        <!-- Restart-carries-limits (P-1503): optional new limits applied
             atomically with the fresh game_start; as-is keeps current. -->
        <p class="muted tiny">
          New limits for the restarted game (optional — leave as-is to keep
          {activeLimits.soft}/{activeLimits.hard}):
        </p>
        <div class="two-col">
          <label class="limit-field">
            <span class="muted tiny">Soft (decay starts)</span>
            <input type="number" min="1" max="599" bind:value={restartSoft} oninput={() => (restartLimitsTouched = true)} disabled={busy} />
          </label>
          <label class="limit-field">
            <span class="muted tiny">Hard (submissions close)</span>
            <input type="number" min="2" max="600" bind:value={restartHard} oninput={() => (restartLimitsTouched = true)} disabled={busy} />
          </label>
        </div>
        <button class="btn btn-danger" type="button" disabled={busy} onclick={doStartClock}>
          Restart clock (fresh {restartPreview.soft}/{restartPreview.hard})
        </button>
      {:else if gameStart == null}
        <p class="muted">Not started. Full points until the clock runs.</p>
        <button class="btn btn-primary" type="button" disabled={busy} onclick={doStartClock}>
          ▶ Start game
        </button>
      {:else if minutes >= activeLimits.hard}
        <p class="muted">⏱ Time's up — submissions closed.</p>
        <button class="btn btn-secondary" type="button" disabled={busy} onclick={doStopClock}>
          End game
        </button>
      {:else}
        <p class="muted">
          Running — {Math.floor(minutes)} min elapsed · decay starts at {activeLimits.soft}, hard
          stop at {activeLimits.hard}.
        </p>
        <button class="btn btn-danger" type="button" disabled={busy} onclick={doStopClock}>
          ⏹ End game
        </button>
      {/if}

      <!-- Time limits: host-configurable until the clock starts; locked for
           the rest of the game (P-1503). -->
      <h3 class="sub">Time limits (minutes)</h3>
      {#if limitsLocked}
        <p class="muted tiny">🔒 Locked — time limits can't change once the game starts.</p>
      {/if}
      <div class="two-col">
        <label class="limit-field">
          <span class="muted tiny">Soft (decay starts)</span>
          <input type="number" min="1" max="599" bind:value={limitsSoft} oninput={() => (limitsDirty = true)} disabled={limitsLocked} />
        </label>
        <label class="limit-field">
          <span class="muted tiny">Hard (submissions close)</span>
          <input type="number" min="2" max="600" bind:value={limitsHard} oninput={() => (limitsDirty = true)} disabled={limitsLocked} />
        </label>
      </div>
      <button
        class="btn btn-secondary"
        type="button"
        disabled={busy || limitsLocked}
        onclick={doSetLimits}
      >
        Save limits
      </button>
    </div>

    <!-- Flagged queue -->
    <div class="card">
      <h2>🚩 Flagged for review</h2>
      {#if flagged.length === 0}
        <p class="muted">Nothing flagged. 🎉</p>
      {:else}
        {#each flagged as f (f.id)}
          <div class="flagged-row">
            <div class="flagged-info">
              <strong>{teamLabel(f.team_id)}</strong>
              <span class="muted">{taskById.get(f.task_id)?.title ?? 'task'}</span>
              <span class="muted tiny">by {f.person_name}</span>
            </div>
            {#each flaggedMedia.get(f.id) ?? [] as m (m.id)}
              {#if m.type === 'image'}
                <img class="thumb" src={mediaUrl(m)} alt="" />
              {:else}
                <!-- svelte-ignore a11y_media_has_caption -->
                <!-- m5: flagged videos play with visible controls, no audio surprise -->
                <video class="thumb" src={mediaUrl(m)} controls playsinline preload="metadata"></video>
              {/if}
            {/each}
            <div class="flagged-actions">
              <button class="btn btn-primary" type="button" disabled={busy} onclick={doApprove(f.id)}>
                Approve
              </button>
              <button class="btn btn-danger" type="button" disabled={busy} onclick={doReject(f.id)}>
                Reject
              </button>
            </div>
          </div>
        {/each}
      {/if}
    </div>

    <BugReportQueue {supabase} {teamLabel} taskLabel={(id) => taskById.get(id)?.title ?? id} />

    <!-- Captains -->
    <div class="card">
      <h2>🎖 Captains</h2>
      {#each teams as team (team.id)}
        {@const members = membersByTeam.get(team.id) ?? []}
        <div class="captain-row">
          <span class="dot" style="background: {colorHex(team)}"></span>
          <span class="team-name">{colorName(team)}</span>
          {#if members.length === 0}
            <span class="muted tiny">no members yet</span>
          {:else}
            <label class="select-field">
              <span>Captain for {colorName(team)}</span>
              <select bind:value={captainPick[team.id]}>
                <option value="">
                  {team.captain_person_id
                    ? (people.find((p) => p.id === team.captain_person_id)?.name ?? 'Current captain')
                    : 'Pick captain…'}
                </option>
                {#each members as m (m.id)}
                  <option value={m.id}>{m.name}</option>
                {/each}
              </select>
            </label>
            <button
              class="btn btn-secondary"
              type="button"
              disabled={busy || !captainPick[team.id]}
              onclick={doSetCaptain(team.id)}
            >
              Set
            </button>
          {/if}
        </div>
      {/each}
    </div>

    <!-- Voting -->
    <div class="card">
      <h2>🗳 Voting</h2>
      {#if voteBonuses.length === 0}
        <p class="muted">No vote bonuses yet — add one below.</p>
      {:else}
        {#each voteBonuses as b (b.id)}
          <div class="bonus-row">
            <div class="bonus-info">
              <strong>{b.name}</strong>
              <span class="muted tiny">
                {voteBonusTaskTitle(b)}
                {#if isJudged(b)}· judged{:else}· voted{/if}
                · {b.active ? 'OPEN' : 'closed'}
              </span>
            </div>
            {#if !isJudged(b)}
              <button class="btn btn-secondary" type="button" disabled={busy} onclick={doToggleVoting(b)}>
                {b.active ? 'Close & award' : 'Open voting'}
              </button>
            {/if}
          </div>
        {/each}
      {/if}

      <!-- Judged / manual awarding -->
      <h3 class="sub">Award a bonus</h3>
      <label class="select-field">
        <span>Bonus to award</span>
        <select bind:value={awardBonusId} onchange={() => (awardSubmissionId = '')}>
          <option value="">Pick bonus…</option>
          {#each awardableBonuses as b (b.id)}
            <option value={b.id}>{b.name} ({b.points} pts)</option>
          {/each}
        </select>
      </label>
      <label class="select-field">
        <span>Team receiving award</span>
        <select bind:value={awardTeamId} onchange={() => (awardSubmissionId = '')}>
          <option value="">Pick team…</option>
          {#each teams as t (t.id)}
            <option value={t.id}>{colorName(t)}</option>
          {/each}
        </select>
      </label>
      <label class="select-field">
        <span>Award submission</span>
        <select bind:value={awardSubmissionId}>
          <option value="">{selectedBonus?.rule_type === 'vote' ? 'Pick submission…' : 'No specific submission'}</option>
          {#each awardCandidates as s (s.id)}
            <option value={s.id}>{teamLabel(s.team_id)} — {taskById.get(s.task_id)?.title ?? 'task'}</option>
          {/each}
        </select>
      </label>
      <button class="btn btn-primary" type="button" disabled={busy || !awardReady} onclick={doAward}>
        Award
      </button>
    </div>

    <!-- Proxy vote -->
    <div class="card">
      <h2>🙋 Proxy vote</h2>
      <p class="muted tiny">Cast a vote for someone not using the app.</p>
      <label class="select-field">
        <span>Bonus for proxy vote</span>
        <select bind:value={proxyBonusId}>
          <option value="">Open vote bonus…</option>
          {#each openVoteBonuses as b (b.id)}
            <option value={b.id}>{b.name} — {voteBonusTaskTitle(b)}</option>
          {/each}
        </select>
      </label>
      {#if proxyBonusId}
        <label class="select-field">
          <span>Submission for proxy vote</span>
          <select bind:value={proxySubmissionId}>
            <option value="">Submission…</option>
            {#each proxyCandidates as c (c.id)}
              <option value={c.id}>{teamLabel(c.team_id)} — {taskById.get(c.task_id)?.title}</option>
            {/each}
          </select>
        </label>
        <input type="text" placeholder="Voter's name" bind:value={proxyVoter} />
        <button
          class="btn btn-primary"
          type="button"
          disabled={busy || !proxySubmissionId || !proxyVoter.trim()}
          onclick={doProxyVote}
        >
          Vote
        </button>
      {/if}
    </div>

    <!-- Setup -->
    <div class="card">
      <h2>⚙️ Setup</h2>

      <div class="setup-row">
        <span>Allow names not on the roster at join</span>
        <button class="btn btn-secondary" type="button" disabled={busy} onclick={doToggleFreeNames}>
          {allowFreeNames ? 'Turn off free names' : 'Turn on free names'}
        </button>
      </div>

      <h3 class="sub">Teams</h3>
      <div class="setup-row">
        <span>Number of teams</span>
        <button
          class="btn btn-secondary"
          type="button"
          disabled={busy || teams.length <= MIN_TEAMS}
          aria-label="Remove a team"
          onclick={doShrinkTeams}
        >
          −
        </button>
        <span class="muted tiny team-count">{teams.length}</span>
        <button
          class="btn btn-secondary"
          type="button"
          disabled={busy || teams.length >= MAX_TEAMS}
          aria-label="Add a team"
          onclick={doGrowTeams}
        >
          +
        </button>
      </div>
      {#each teams as team (team.id)}
        <div class="setup-row">
          <input
            class="color-input"
            type="color"
            bind:value={teamEdits[team.id].color}
            aria-label="Team color"
          />
          <input type="text" placeholder="Team name" maxlength="40" bind:value={teamEdits[team.id].name} />
          <span class="muted tiny code-chip">{team.join_code}</span>
          <button class="btn btn-secondary" type="button" disabled={busy} onclick={doSaveTeam(team.id)}>Save</button>
          <button class="btn btn-danger" type="button" disabled={busy} aria-label={`Delete team ${colorName(team)}`} onclick={doDeleteTeam(team.id)}>✕</button>
        </div>
      {/each}
      <div class="setup-row">
        <input class="color-input" type="color" bind:value={newTeamColor} aria-label="New team color" />
        <input type="text" placeholder="New team name (optional)" maxlength="40" bind:value={newTeamName} />
        <button class="btn btn-secondary" type="button" disabled={busy} onclick={doCreateTeam}>Add team</button>
      </div>

      <h3 class="sub">Roster</h3>
      {#each people as p (p.id)}
        <div class="setup-row">
          <input type="text" maxlength="60" bind:value={personEdits[p.id]} aria-label="Person name" />
          <span class="muted tiny">{p.team_id ? teamLabel(p.team_id) : 'unassigned'}</span>
          <button class="btn btn-secondary" type="button" disabled={busy} onclick={doSavePerson(p.id)}>Save</button>
          <button class="btn btn-danger" type="button" disabled={busy} aria-label={`Delete ${p.name}`} onclick={doDeletePerson(p.id)}>✕</button>
        </div>
      {/each}
      <div class="setup-row">
        <input type="text" placeholder="New person's name" maxlength="60" bind:value={newPersonName} />
        <button
          class="btn btn-secondary"
          type="button"
          disabled={busy || !newPersonName.trim()}
          onclick={doCreatePerson}
        >
          Add person
        </button>
      </div>

      <h3 class="sub">Player pairs</h3>
      <p class="muted tiny">Paired players always share a team — assigning one seats the other, and they leave together.</p>
      {#each pairs as pair (pair.id)}
        {@const [nameA, nameB] = pairNames(pair)}
        <div class="setup-row">
          <span>{nameA} ↔ {nameB}{pair.label ? ` (${pair.label})` : ''}</span>
          <button class="btn btn-danger" type="button" disabled={busy} onclick={doDeletePair(pair.id)}>Unpair</button>
        </div>
      {/each}
      {#if pairs.length === 0}
        <p class="muted tiny">No pairs yet.</p>
      {/if}
      <div class="setup-row">
        <label class="select-field">
          <span>First person in pair</span>
          <select bind:value={pairAId}>
            <option value="">Person A…</option>
            {#each people as p (p.id)}
              <option value={p.id}>{p.name}</option>
            {/each}
          </select>
        </label>
        <label class="select-field">
          <span>Second person in pair</span>
          <select bind:value={pairBId}>
            <option value="">Person B…</option>
            {#each people as p (p.id)}
              <option value={p.id}>{p.name}</option>
            {/each}
          </select>
        </label>
        <input type="text" placeholder="Label (optional)" maxlength="40" bind:value={pairLabelInput} />
        <button
          class="btn btn-secondary"
          type="button"
          disabled={busy || !pairAId || !pairBId}
          onclick={doCreatePair}
        >
          Pair
        </button>
      </div>

      <h3 class="sub">Categories</h3>
      {#each categories as c (c.id)}
        <div class="setup-row">
          <input type="text" maxlength="40" bind:value={categoryEdits[c.id].name} aria-label="Category name" />
          <input
            class="order-input"
            type="number"
            min="0"
            bind:value={categoryEdits[c.id].display_order}
            aria-label="Display order"
          />
          <span class="muted tiny">{categoryUseCount.get(c.name) ?? 0} tasks</span>
          <button class="btn btn-secondary" type="button" disabled={busy} onclick={doSaveCategory(c.id)}>Save</button>
          <button class="btn btn-danger" type="button" disabled={busy} aria-label={`Delete category ${c.name}`} onclick={doDeleteCategory(c.id)}>✕</button>
        </div>
      {/each}
      <div class="setup-row">
        <input type="text" placeholder="New category name" maxlength="40" bind:value={newCategoryName} />
        <button
          class="btn btn-secondary"
          type="button"
          disabled={busy || !newCategoryName.trim()}
          onclick={doCreateCategory}
        >
          Add category
        </button>
      </div>

      <h3 class="sub">Tasks</h3>
      <div class="setup-row">
        <input type="text" placeholder="Task title" maxlength="80" bind:value={taskTitle} />
      </div>
      <div class="setup-row">
        <input type="text" placeholder="Description (optional)" maxlength="500" bind:value={taskDesc} />
      </div>
      <div class="setup-row">
        <label class="select-field">
          <span>New task category</span>
          <select bind:value={taskCategory}>
            <option value="">Category…</option>
            {#each categories as c (c.id)}
              <option value={c.name}>{c.name}</option>
            {/each}
          </select>
        </label>
        <label class="select-field">
          <span>New task difficulty</span>
          <select value={taskDifficulty} onchange={(e) => setNewTaskDifficulty((e.target as HTMLSelectElement).value as 'easy' | 'medium' | 'hard')}>
            <option value="easy">easy ({DIFFICULTY_POINTS.easy})</option>
            <option value="medium">medium ({DIFFICULTY_POINTS.medium})</option>
            <option value="hard">hard ({DIFFICULTY_POINTS.hard})</option>
          </select>
        </label>
        <input
          class="order-input"
          type="number"
          min="0"
          max="1000"
          bind:value={taskPoints}
          disabled={!taskCustomPoints}
          aria-label="Points"
        />
        <label class="custom-points">
          <input
            type="checkbox"
            checked={taskCustomPoints}
            onchange={(e) => setNewTaskCustomPoints((e.target as HTMLInputElement).checked)}
          />
          <span class="muted tiny">custom</span>
        </label>
      </div>
      <div class="setup-row">
        <input type="text" inputmode="decimal" placeholder="Lat (optional)" bind:value={taskLat} />
        <input type="text" inputmode="decimal" placeholder="Lng (optional)" bind:value={taskLng} />
        <button
          class="btn btn-secondary"
          type="button"
          disabled={busy || !taskTitle.trim() || !taskCategory}
          onclick={doCreateTask}
        >
          Add task
        </button>
      </div>
      {#each tasks as t (t.id)}
        <div class="setup-row">
          <span class="task-line">{t.title}</span>
          <span class="muted tiny">{t.category} · {t.points} pts</span>
          <button class="btn btn-danger" type="button" disabled={busy} aria-label={`Delete task ${t.title}`} onclick={doDeleteTask(t.id)}>✕</button>
        </div>
      {/each}

      <h3 class="sub">Replace tasks from JSON</h3>
      <p class="muted tiny">
        Paste a JSON array — same shape as <code>config/game.json</code> tasks: title, description,
        category, difficulty, points, optional lat/lng. Tasks are matched by title (updates) and
        missing ones removed unless they have submissions.
      </p>
      <div class="setup-row">
        <textarea
          rows="5"
          spellcheck="false"
          placeholder={'[{"title": "Big tree", "category": "landmark", "difficulty": "easy", "points": 10, "lat": 32.78, "lng": -96.8}]'}
          bind:value={tasksJson}
        ></textarea>
      </div>
      <button class="btn btn-primary" type="button" disabled={busy || !tasksJson.trim()} onclick={doReplaceTasks}>
        Replace tasks
      </button>
    </div>

    <!-- Add bonus row -->
    <div class="card">
      <h2>➕ Add bonus</h2>
      {#if sweepConfigWarnings.length > 0}
        <!-- m9: category renames can orphan sweep configs -->
        {#each sweepConfigWarnings as w (w.bonus.id)}
          <p class="error-box">
            ⚠️ Sweep “{w.bonus.name}” references category “{w.missing}”, which no task uses
            (renamed or removed?) — it will never complete.
          </p>
        {/each}
      {/if}
      <input type="text" placeholder="Name (e.g. Best Spirit)" bind:value={newBonusName} />
      <div class="two-col">
        <input type="number" min="0" bind:value={newBonusPoints} />
        <label class="select-field">
          <span>Bonus rule</span>
          <select bind:value={newBonusRule}>
            <option value="manual">manual</option>
            <option value="vote">vote</option>
            <option value="first_team">first_team</option>
            <option value="sweep_category">sweep_category</option>
          </select>
        </label>
      </div>
      <input type="text" placeholder="Description (optional)" bind:value={newBonusDesc} />
      <input type="text" placeholder={'Config JSON (optional, e.g. {"category":"fetch"})'} bind:value={newBonusConfig} />
      <button class="btn btn-secondary" type="button" disabled={busy || !newBonusName.trim()} onclick={doInsertBonus}>
        Add bonus
      </button>
    </div>

    <!-- Computed award backfill -->
    {#if pendingFirstTeam.length > 0}
      <div class="card">
        <h2>💾 Record computed awards</h2>
        <p class="muted tiny">
          First-team bonuses are computed live; record them so they persist. Sweeps stay live and need no row.
        </p>
        <ul class="pending">
          {#each pendingFirstTeam as p, i (i)}
            <li>{teamLabel(p.teamId)} → {p.bonusName}</li>
          {/each}
        </ul>
        <button class="btn btn-primary" type="button" disabled={busy} onclick={doBackfill}>
          Record {pendingFirstTeam.length} award{pendingFirstTeam.length === 1 ? '' : 's'}
        </button>
      </div>
    {/if}

    <!-- Task editor (m10 + C15) -->
    <div class="card">
      <h2>📝 Tasks</h2>
      {#each tasks as t (t.id)}
        {@const edit = taskEdit(t.id)}
        {#if edit}
          <div class="task-edit">
            <button
              class="task-edit-toggle"
              type="button"
              onclick={() => (openTaskEditorId = openTaskEditorId === t.id ? null : t.id)}
              aria-expanded={openTaskEditorId === t.id}
            >
              <span>{t.title}</span>
              <span class="muted tiny">{t.difficulty} · {t.points} pts {edit.dirty ? '·' : ''}</span>
            </button>
            {#if openTaskEditorId === t.id}
              <input
                type="text"
                value={edit.title}
                oninput={(e) => setTaskEdit(t.id, { title: (e.target as HTMLInputElement).value })}
              />
              <div class="two-col">
                <label class="select-field">
                  <span>Category for {t.title}</span>
                  <select
                    value={edit.category}
                    onchange={(e) => setTaskEdit(t.id, { category: (e.target as HTMLSelectElement).value })}
                  >
                    {#each categories as category (category.id)}
                      <option value={category.name}>{category.name}</option>
                    {/each}
                  </select>
                </label>
                <label class="select-field">
                  <span>Difficulty for {t.title}</span>
                  <select
                    value={edit.difficulty}
                    onchange={(e) =>
                      setTaskDifficulty(t.id, (e.target as HTMLSelectElement).value as 'easy' | 'medium' | 'hard')}
                  >
                    <option value="easy">easy ({DIFFICULTY_POINTS.easy})</option>
                    <option value="medium">medium ({DIFFICULTY_POINTS.medium})</option>
                    <option value="hard">hard ({DIFFICULTY_POINTS.hard})</option>
                  </select>
                </label>
              </div>
              <div class="two-col">
                <input
                  type="number"
                  min="0"
                  max="1000"
                  value={edit.points}
                  disabled={!edit.customPoints}
                  oninput={(e) => setTaskEdit(t.id, { points: Number((e.target as HTMLInputElement).value) })}
                />
                <label class="custom-points">
                  <input
                    type="checkbox"
                    checked={edit.customPoints}
                    onchange={(e) => setTaskCustomPoints(t.id, (e.target as HTMLInputElement).checked)}
                  />
                  <span class="muted tiny">custom points</span>
                </label>
              </div>
              <button class="btn btn-primary" type="button" disabled={busy || !edit.dirty} onclick={doSaveTask(t.id)}>
                Save task
              </button>
            {/if}
          </div>
        {/if}
      {/each}
      {#if tasks.length === 0}
        <p class="muted tiny">No tasks yet.</p>
      {/if}
    </div>

    <button class="btn btn-secondary lock" type="button" onclick={lock}>🔒 Lock host panel</button>
  {/if}

  <!-- Captain view -->
  {#if captainTeam}
    <div class="card captain-card">
      <h2>🧑‍✈️ Captain — {colorName(captainTeam)}</h2>

      <!-- M10: rename (and any captain op) failures were only rendered inside
           the host-gated section — locked captains saw a silent no-op. Show
           them here. -->
      {#if error}<p class="error-box">{error}</p>{/if}
      {#if notice}<p class="notice">{notice}</p>{/if}

      <h3 class="sub">Team name</h3>
      <p class="muted tiny">Renaming goes through the host-op function — it needs the host code unlocked above.</p>
      <div class="gate-row">
        <input
          type="text"
          placeholder={captainTeam.name ?? 'Team name'}
          bind:value={renameInput}
          onkeydown={(e) => e.key === 'Enter' && doRename()}
        />
        <button class="btn btn-secondary" type="button" disabled={busy || !renameInput.trim()} onclick={doRename}>
          Rename
        </button>
      </div>

      {#if unassigned.length > 0}
        <h3 class="sub">Assign teammates</h3>
        {#each unassigned as p (p.id)}
          <div class="assign-row">
            <span>{p.name}</span>
            <button
              class="btn btn-secondary"
              type="button"
              disabled={busy}
              onclick={doAssign(p.id, captainTeam.id)}
            >
              → My team
            </button>
          </div>
        {/each}
      {/if}

      <h3 class="sub">Submit for a teammate</h3>
      <label class="select-field">
        <span>Teammate receiving credit</span>
        <select bind:value={subTeammate} disabled={busy || restoredProxy}>
          <option value="">Who's it for?</option>
          {#each teamMembers as m (m.id)}
            <option value={m.name}>{m.name}</option>
          {/each}
        </select>
      </label>
      <label class="select-field">
        <span>Evidence task</span>
        <select bind:value={subTaskId} disabled={busy || restoredProxy}>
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
          <button class="btn btn-secondary" type="button" disabled={busy} onclick={() => photoInput!.click()}>
            📷 Photo
          </button>
          <button class="btn btn-secondary" type="button" disabled={busy} onclick={() => videoInput!.click()}>
            🎥 Video ≤{MAX_VIDEO_SECONDS}s
          </button>
        </div>
      {:else}
        <div class="two-col">
          <button class="btn btn-primary" type="button" disabled={busy || clockError || !gameStart || ended || minutes >= activeLimits.hard} onclick={doProxySubmit}>
            {busy ? subStage || 'Submitting…' : restoredProxy ? 'Resume video upload' : 'Submit ✅'}
          </button>
          <button class="btn btn-danger" type="button" disabled={busy} onclick={resetProxyFile}>
            Different file
          </button>
        </div>
      {/if}
      <input bind:this={photoInput} type="file" accept="image/*" hidden onchange={onProxyPhotoPick} />
      <input bind:this={videoInput} type="file" accept="video/*" hidden onchange={onProxyVideoPick} />
    </div>
  {/if}
</section>

<style>
  .host-panel {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
    padding-bottom: max(24px, env(safe-area-inset-bottom));
    container: host / inline-size;
  }

  /* Wide container: host cards flow into 2 columns on desktop. */
  @container host (min-width: 44rem) {
    .host-panel {
      display: grid;
      grid-template-columns: 1fr 1fr;
      align-content: start;
    }
  }

  .host-panel h2 {
    margin-bottom: 8px;
  }

  .sub {
    font-size: 0.8rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 14px 0 6px;
    font-weight: 800;
  }

  .gate input,
  .host-panel input,
  .host-panel select,
  .host-panel textarea {
    width: 100%;
    min-height: 48px;
    padding: 0 14px;
    border: 2px solid var(--border);
    border-radius: 12px;
    background: var(--card);
    color: var(--text);
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }

  .host-panel textarea {
    padding: 10px 12px;
    min-height: 88px;
  }

  .gate input:focus,
  .host-panel input:focus,
  .host-panel select:focus,
  .host-panel textarea:focus {
    border-color: var(--green);
    outline: none;
    box-shadow: 0 0 0 3px light-dark(rgb(20 83 45 / 0.15), rgb(34 197 94 / 0.25));
  }

  .gate-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .gate-row input {
    flex: 1;
    min-width: 0;
  }

  .gate-row .btn {
    width: auto;
    min-width: 110px;
  }

  .notice {
    background: var(--success-bg);
    color: var(--success-text);
    border: 1px solid var(--success-text);
    border-radius: 12px;
    padding: 12px 16px;
    font-weight: 600;
    margin: 0;
    text-wrap: pretty;
  }

  .flagged-row,
  .bonus-row,
  .captain-row,
  .assign-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 0;
    border-bottom: 1px dashed var(--border);
    flex-wrap: wrap;
  }

  .flagged-row:last-child,
  .bonus-row:last-child,
  .captain-row:last-child,
  .assign-row:last-child {
    border-bottom: none;
  }

  .flagged-info,
  .bonus-info {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 140px;
  }

  .thumb {
    width: 72px;
    height: 72px;
    object-fit: cover;
    border-radius: 10px;
    background: #000;
    aspect-ratio: 1;
    max-inline-size: 100%;
    block-size: auto;
  }

  .flagged-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .flagged-actions .btn {
    width: auto;
    min-height: 48px;
    padding: 0 16px;
    font-size: 0.95rem;
  }

  .captain-row select {
    flex: 1;
    min-width: 0;
  }

  .captain-row .btn {
    width: auto;
    min-height: 48px;
    padding: 0 16px;
  }

  .dot {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .team-name {
    font-weight: 700;
    flex: 1;
    min-width: 0;
    overflow-wrap: break-word;
  }

  .tiny {
    font-size: 0.8rem;
    text-wrap: pretty;
  }

  .center {
    text-align: center;
  }

  .two-col {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .two-col > * {
    flex: 1 1 8rem;
    min-width: 0;
  }

  .select-field {
    display: grid;
    min-width: 0;
    gap: 4px;
    font-size: 0.9rem;
    font-weight: 600;
  }

  .limit-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .pending {
    margin: 4px 0 10px;
    padding-left: 20px;
    font-size: 0.9rem;
    text-wrap: pretty;
  }

  .task-edit {
    border-bottom: 1px dashed var(--border);
    padding: 8px 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .task-edit:last-child {
    border-bottom: none;
  }

  .task-edit-toggle {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    background: none;
    border: none;
    color: var(--text);
    padding: 6px 4px;
    min-height: var(--target-size);
    font-weight: 600;
    text-align: left;
    border-radius: 8px;
  }

  .custom-points {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 48px;
    flex-wrap: wrap;
  }

  .custom-points input {
    width: auto;
    min-height: auto;
  }

  .preview img,
  .preview video {
    width: 100%;
    max-height: 30dvh;
    object-fit: contain;
    border-radius: 12px;
    background: #000;
    aspect-ratio: 4 / 3;
    max-inline-size: 100%;
    block-size: auto;
  }

  .lock {
    margin-top: 4px;
  }

  .setup-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 0;
    flex-wrap: wrap;
  }

  .setup-row > span:first-child {
    flex: 1;
    min-width: 0;
    overflow-wrap: break-word;
  }

  .setup-row input[type='text'],
  .setup-row input[type='number'],
  .setup-row select,
  .setup-row textarea {
    min-height: var(--target-size);
    padding: 0 10px;
    border: 2px solid var(--border);
    border-radius: 10px;
    background: var(--card);
    color: var(--text);
    flex: 1;
    min-width: 0;
  }

  .setup-row textarea {
    padding: 8px 10px;
    font-family: ui-monospace, monospace;
    font-size: 0.8rem;
    width: 100%;
    flex: 1 1 100%;
  }

  .setup-row button {
    flex-shrink: 0;
    min-height: var(--target-size);
    min-width: var(--target-size);
  }

  .color-input {
    width: 44px;
    height: 44px;
    padding: 2px;
    border: 2px solid var(--border);
    border-radius: 10px;
    background: var(--card);
    flex-shrink: 0;
  }

  .order-input {
    max-width: 84px;
  }

  .code-chip {
    font-weight: 700;
    letter-spacing: 0.1em;
    font-variant-numeric: tabular-nums;
  }

  .team-count {
    min-width: 1.5em;
    text-align: center;
  }

  .task-line {
    flex: 1;
    min-width: 140px;
  }
</style>
