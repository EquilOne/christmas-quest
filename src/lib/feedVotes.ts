import {
  isOpenVoteBonus,
  isVoteEligible,
  type SubmissionLike,
  type VoteBonusLike,
} from './engagement'

// Vote-card carousel (P-1529 redesign): which submissions on a thread can be
// voted on, which slides they contribute, and which slide is on screen.
// Pure so the mapping stays unit-testable; Feed.svelte owns the scroll
// container, the chrome, and the cast-vote call.
//
// Eligibility stays in engagement.ts (it mirrors cast_bonus_vote on the
// server): approved submission, open non-judged vote bonus on the same task,
// viewer seated on a different team.

export interface VoteSlideMedia {
  id: string
  type: string
}

export interface VoteSlide<M extends VoteSlideMedia = VoteSlideMedia> {
  submissionId: string
  media: M
}

/**
 * Approved rival-team submissions the viewer may vote for, in row order. The
 * bonus is re-checked here, so a closed, judged or wrong-task bonus yields no
 * ballot and the card falls back to the normal layout.
 */
export function voteCandidates<T extends SubmissionLike>(
  submissions: readonly T[],
  bonus: VoteBonusLike | null,
  viewerTeamId: string | null
): T[] {
  if (!bonus) return []
  return submissions.filter(
    (s) => isOpenVoteBonus(bonus, s.task_id) && isVoteEligible(bonus, s, viewerTeamId)
  )
}

/** One slide per photo/video of every candidate, in submission then media order. */
export function buildVoteSlides<M extends VoteSlideMedia>(
  candidates: readonly { id: string; media: readonly M[] }[]
): VoteSlide<M>[] {
  const slides: VoteSlide<M>[] = []
  for (const candidate of candidates) {
    for (const media of candidate.media) {
      if (media.type !== 'photo' && media.type !== 'video') continue
      slides.push({ submissionId: candidate.id, media })
    }
  }
  return slides
}

export function clampSlideIndex(index: number, count: number): number {
  if (!Number.isFinite(index) || count <= 0) return 0
  return Math.min(count - 1, Math.max(0, Math.round(index)))
}

/**
 * Scroll offset → slide index. Every slide is exactly one track width wide, so
 * a partial swipe rounds to the nearest slide.
 */
export function slideIndexFromScroll(
  scrollLeft: number,
  slideWidth: number,
  count: number
): number {
  if (!(slideWidth > 0)) return 0
  return clampSlideIndex(scrollLeft / slideWidth, count)
}

/** The submission whose slide is displayed; the ballot target when voting. */
export function currentSubmissionId(
  slides: readonly { submissionId: string }[],
  index: number
): string | null {
  if (slides.length === 0) return null
  return slides[clampSlideIndex(index, slides.length)].submissionId
}
