import type { Supabase } from './supabase'
import { callFn, invoke } from './host'

// -------------------------------------------------------------------------
// P-1519 server contracts, consumed by the P-1520 UI. The onboarding chain
// is lazy: every get_onboarding_state call expires overdue captain offers
// and issues the next ranked candidate, so the poll is doing real work.
// -------------------------------------------------------------------------

export type OnboardingPhase = 'none' | 'idle' | 'offers' | 'draft' | 'complete'

// Scores and ranks surface only AFTER the host closes the round (phase
// 'idle' hides them so a submission can never leak correctness).
export interface OnboardingAttempt {
  startedAt: string | null
  submittedAt: string | null
  score?: number | null
  rank?: number | null
}

export interface OnboardingOffer {
  status: 'pending' | 'accepted'
  teamId: string | null
  offeredAt: string
  expiresAt: string
}

export interface OnboardingState {
  cycle: number | null
  phase: OnboardingPhase
  version?: number
  teamCount?: number
  currentPickIndex?: number
  serverTime: string
  clockRunning: boolean
  attempt: OnboardingAttempt | null
  offer: OnboardingOffer | null
  candidatesExhausted?: boolean
}

export interface TriviaQuestion {
  id: string
  ordinal: number
  prompt: string
  options: (string | number)[]
}

const PHASES: OnboardingPhase[] = ['none', 'idle', 'offers', 'draft', 'complete']

// Polls land whatever the endpoint returns (an error body, an empty array
// from a mocking layer, a partial row) — anything that does not shape-match
// reads as "no state" and the app falls back to the waiting card.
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
    serverTime: typeof r.serverTime === 'string' ? r.serverTime : new Date().toISOString(),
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
  }
}

// Anon RPC (granted to anon in the P-1519 migration) — no host code.
export async function getOnboardingState(
  supabase: Supabase,
  personId?: string | null,
): Promise<OnboardingState | null> {
  const { data, error } = await supabase.rpc('get_onboarding_state', {
    ...(personId ? { p_person: personId } : {}),
  })
  if (error) return null
  return toOnboardingState(data)
}

export interface TriviaRound {
  cycle: number
  questions: TriviaQuestion[]
}

// Player action (no host code) — also starts the attempt on first fetch.
export async function fetchTriviaQuestions(supabase: Supabase, personId: string): Promise<TriviaRound> {
  const res = await callFn(supabase, { action: 'trivia-questions', personId })
  const rawQuestions = Array.isArray(res.questions) ? res.questions : []
  return {
    cycle: typeof res.cycle === 'number' ? res.cycle : 1,
    questions: rawQuestions.filter(
      (q): q is TriviaQuestion =>
        !!q && typeof q === 'object' && typeof (q as TriviaQuestion).id === 'string',
    ),
  }
}

// Answers submit ALL AT ONCE: { questionId: optionValue }. An identical
// retry after a lost response is recognized server-side (idempotent), so the
// client may safely re-submit the same payload.
export async function submitTriviaAnswers(
  supabase: Supabase,
  personId: string,
  answers: Record<string, string | number>,
): Promise<{ status: string; submittedAt?: string }> {
  const res = await callFn(supabase, { action: 'submit-trivia', personId, answers })
  return { status: typeof res.status === 'string' ? res.status : 'submitted', submittedAt: typeof res.submittedAt === 'string' ? res.submittedAt : undefined }
}

export interface RespondOfferResult {
  status: 'none' | 'expired' | 'accepted' | 'passed' | 'full' | string
  teamId?: string | null
  phase?: string
}

export async function respondToCaptainOffer(
  supabase: Supabase,
  personId: string,
  accept: boolean,
): Promise<RespondOfferResult> {
  const res = await callFn(supabase, { action: 'respond-captain-offer', personId, accept })
  return {
    status: typeof res.status === 'string' ? res.status : 'none',
    teamId: typeof res.teamId === 'string' ? res.teamId : null,
    phase: typeof res.phase === 'string' ? res.phase : undefined,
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

export async function closeTrivia(supabase: Supabase): Promise<{ ranked?: number; phase?: string }> {
  const res = await invoke(supabase, 'close-trivia', {})
  return {
    ranked: typeof res.ranked === 'number' ? res.ranked : undefined,
    phase: typeof res.phase === 'string' ? res.phase : undefined,
  }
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

export interface OfferChainSummary {
  expired?: number
  offered?: number
  pending?: number
  captainless?: number
  phase?: string
  candidatesExhausted?: boolean
}

// Advance the lazy chain without waiting for a 30s expiry ("skip this
// candidate" for an AFK player). expire-captain-offers is the documented
// host entry point.
export async function skipCurrentOffer(supabase: Supabase): Promise<OfferChainSummary> {
  const res = await invoke(supabase, 'expire-captain-offers', {})
  return {
    expired: typeof res.expired === 'number' ? res.expired : undefined,
    offered: typeof res.offered === 'number' ? res.offered : undefined,
    pending: typeof res.pending === 'number' ? res.pending : undefined,
    captainless: typeof res.captainless === 'number' ? res.captainless : undefined,
    phase: typeof res.phase === 'string' ? res.phase : undefined,
    candidatesExhausted: res.candidatesExhausted === true,
  }
}

// Small-team flag (people.small_team): shapes the draft's team-size math
// (5-max vs 4-max). Host-only; safe to flip any time.
export async function setSmallTeam(supabase: Supabase, personId: string, small: boolean): Promise<void> {
  await invoke(supabase, 'set-small-team', { personId, small })
}
