// P-1551: the allowed emoji reaction set for feed posts. One source for the
// client picker and the host-op validation; the SQL CHECK in
// 20270114000001_emoji_reactions.sql mirrors it by hand, so an edit here needs
// the same edit there (and a migration, since a CHECK change is a table
// rebuild of the constraint).
export const REACTION_EMOJIS = ['👍', '❤️', '🎉', '🔥', '👏', '😮'] as const

export type ReactionEmoji = (typeof REACTION_EMOJIS)[number]

// Spoken names for the picker buttons and the top-pill summary.
const REACTION_LABELS: Record<ReactionEmoji, string> = {
  '👍': 'thumbs up',
  '❤️': 'heart',
  '🎉': 'party',
  '🔥': 'fire',
  '👏': 'clap',
  '😮': 'wow',
}

export function reactionLabel(emoji: string): string {
  return REACTION_LABELS[emoji as ReactionEmoji] ?? emoji
}

export function isReactionEmoji(value: unknown): value is ReactionEmoji {
  return typeof value === 'string' && (REACTION_EMOJIS as readonly string[]).includes(value)
}
