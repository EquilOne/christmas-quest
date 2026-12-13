import {
  isOpenVoteBonus,
  isVoteEligible,
  type SubmissionLike,
  type VoteBonusLike,
} from './engagement'

export interface SlideMedia {
  id: string
  type: string
}

export interface MediaSlide<M extends SlideMedia = SlideMedia> {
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

export function buildMediaSlides<M extends SlideMedia>(
  submissions: readonly { id: string; media: readonly M[] }[]
): MediaSlide<M>[] {
  const slides: MediaSlide<M>[] = []
  for (const submission of submissions) {
    for (const media of submission.media) {
      if (media.type !== 'image' && media.type !== 'photo' && media.type !== 'video') continue
      slides.push({ submissionId: submission.id, media })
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
