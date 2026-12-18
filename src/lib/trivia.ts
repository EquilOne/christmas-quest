import type { Supabase } from './supabase'
import { callFn, invoke } from './host'

export type OnboardingPhase = 'none' | 'idle' | 'offers' | 'draft' | 'complete'

export interface OnboardingAttempt {
  startedAt: string | null
  submittedAt: string | null
  score?: number
  total?: number
  rank?: number | null
}

export interface OnboardingOffer {
  // 'passed' is a settled decline: it stays readable so the waiting copy
  // survives a reload (P-1594).
  status: 'pending' | 'accepted' | 'passed'
  teamId: string | null
  offeredAt: string
}

interface AutoCaptain {
  personId: string
  teamId: string | null
}

export interface OnboardingState {
  cycle: number | null
  phase: OnboardingPhase
  version?: number
  teamCount?: number
  currentPickIndex?: number
  clockRunning: boolean
  attempt: OnboardingAttempt | null
  offer: OnboardingOffer | null
  candidatesExhausted?: boolean
  offerLoop?: number
  autoCaptains?: AutoCaptain[]
}

// P-1571: a submitted review is cached per person AND per attempt. A restart
// reuses the cycle (restart_captains keeps it), so the cycle alone would hand
// the previous round's, or another player's, review back on the same device;
// null means "nothing submitted, no review to show".
export function triviaReviewKey(
  personId: string | null,
  attempt: OnboardingAttempt | null
): string | null {
  if (!personId || !attempt?.submittedAt) return null
  return `${personId}:${attempt.startedAt ?? ''}:${attempt.submittedAt}`
}

export interface TriviaQuestion {
  id: string
  ordinal: number
  prompt: string
  options: (string | number)[]
}

const PHASES: OnboardingPhase[] = ['none', 'idle', 'offers', 'draft', 'complete']

export function toOnboardingState(raw: unknown): OnboardingState | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const phase = r.phase
  if (typeof phase !== 'string' || !PHASES.includes(phase as OnboardingPhase)) return null
  const attempt = r.attempt
  const offer = r.offer
  return {
    cycle: typeof r.cycle === 'number' ? r.cycle : null,
    phase: phase as OnboardingPhase,
    version: typeof r.version === 'number' ? r.version : undefined,
    teamCount: typeof r.teamCount === 'number' ? r.teamCount : undefined,
    currentPickIndex: typeof r.currentPickIndex === 'number' ? r.currentPickIndex : undefined,
    clockRunning: r.clockRunning === true,
    attempt:
      attempt && typeof attempt === 'object' && !Array.isArray(attempt)
        ? (attempt as OnboardingAttempt)
        : null,
    offer:
      offer && typeof offer === 'object' && !Array.isArray(offer)
        ? (offer as OnboardingOffer)
        : null,
    candidatesExhausted: r.candidatesExhausted === true,
    offerLoop: typeof r.offerLoop === 'number' ? r.offerLoop : undefined,
    autoCaptains: Array.isArray(r.autoCaptains) ? (r.autoCaptains as AutoCaptain[]) : undefined,
  }
}

// Anon RPC (granted to anon in the P-1519 migration) — no host code.
export async function getOnboardingState(
  supabase: Supabase,
  personId?: string | null
): Promise<OnboardingState | null> {
  try {
    const { data, error } = await supabase.rpc('get_onboarding_state', {
      ...(personId ? { p_person: personId } : {}),
    })
    return error ? null : toOnboardingState(data)
  } catch {
    return null
  }
}

export interface TriviaRound {
  cycle: number
  startedAt: string | null
  questions: TriviaQuestion[]
}

export interface TriviaSubmission {
  status: string
  submittedAt?: string
  score?: number
  total?: number
}

// Player action (no host code) — also starts the attempt on first fetch.
export async function fetchTriviaQuestions(
  supabase: Supabase,
  personId: string
): Promise<TriviaRound> {
  const res = await callFn(supabase, { action: 'trivia-questions', personId })
  const rawQuestions = Array.isArray(res.questions) ? res.questions : []
  return {
    cycle: typeof res.cycle === 'number' ? res.cycle : 1,
    startedAt: typeof res.startedAt === 'string' ? res.startedAt : null,
    questions: rawQuestions.filter(
      (q): q is TriviaQuestion =>
        !!q && typeof q === 'object' && typeof (q as TriviaQuestion).id === 'string'
    ),
  }
}

// Answers submit ALL AT ONCE: { questionId: optionValue }. An identical
// retry after a lost response is recognized server-side (idempotent), so the
// client may safely re-submit the same payload.
export async function submitTriviaAnswers(
  supabase: Supabase,
  personId: string,
  answers: Record<string, string | number>
): Promise<TriviaSubmission> {
  const res = await callFn(supabase, { action: 'submit-trivia', personId, answers })
  return {
    status: typeof res.status === 'string' ? res.status : 'submitted',
    submittedAt: typeof res.submittedAt === 'string' ? res.submittedAt : undefined,
    score: typeof res.score === 'number' ? res.score : undefined,
    total: typeof res.total === 'number' ? res.total : undefined,
  }
}

export interface RespondOfferResult {
  status: string
}

export async function respondToCaptainOffer(
  supabase: Supabase,
  personId: string,
  accept: boolean
): Promise<RespondOfferResult> {
  const res = await callFn(supabase, { action: 'respond-captain-offer', personId, accept })
  return {
    status: typeof res.status === 'string' ? res.status : 'none',
  }
}

// -------------------------------------------------------------------------
// Host controls (host code required — `invoke` enforces it client-side).
// -------------------------------------------------------------------------

export interface StartTriviaResult {
  status: 'created' | 'already_started' | string
  cycle?: number
  phase?: string
  teamCount?: number
}

export async function startTrivia(supabase: Supabase): Promise<StartTriviaResult> {
  const res = await invoke(supabase, 'start-trivia', {})
  return {
    status: typeof res.status === 'string' ? res.status : 'created',
    cycle: typeof res.cycle === 'number' ? res.cycle : undefined,
    phase: typeof res.phase === 'string' ? res.phase : undefined,
    teamCount: typeof res.teamCount === 'number' ? res.teamCount : undefined,
  }
}

export async function closeTrivia(
  supabase: Supabase
): Promise<{ ranked?: number; phase?: string }> {
  const res = await invoke(supabase, 'close-trivia', {})
  return {
    ranked: typeof res.ranked === 'number' ? res.ranked : undefined,
    phase: typeof res.phase === 'string' ? res.phase : undefined,
  }
}

interface TriviaStanding {
  personId: string
  name: string
  rank: number
  score: number
  total: number
}

export async function fetchTriviaScores(supabase: Supabase): Promise<TriviaStanding[]> {
  const res = await invoke(supabase, 'get-trivia-scores', {})
  return res.scores as TriviaStanding[]
}

export async function restartCaptains(supabase: Supabase): Promise<StartTriviaResult> {
  const res = await invoke(supabase, 'restart-captains', {})
  return {
    status: typeof res.status === 'string' ? res.status : 'restarted',
    cycle: typeof res.cycle === 'number' ? res.cycle : undefined,
    phase: typeof res.phase === 'string' ? res.phase : undefined,
    teamCount: typeof res.teamCount === 'number' ? res.teamCount : undefined,
  }
}

export async function skipCurrentOffer(supabase: Supabase, personId: string): Promise<void> {
  await invoke(supabase, 'skip-current-offer', { personId })
}

export function finalizeCaptains(supabase: Supabase) {
  return invoke<{ ok: true; autoAssigned: number; captainlessTeams: string[] }>(
    supabase,
    'finalize-captains',
    {}
  )
}

export async function setSmallTeam(
  supabase: Supabase,
  personId: string,
  small: boolean
): Promise<void> {
  await invoke(supabase, 'set-small-team', { personId, small })
}
