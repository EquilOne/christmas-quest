import type { Supabase } from './supabase'
import { callFn } from './host'

// P-1571: the player's own review — the submitted attempt resolved against
// the answer key. Responses are untrusted JSON; every field is checked.
interface TriviaReviewQuestion {
  id: string
  ordinal: number
  prompt: string
  picked: string | null
  correct: string
  isCorrect: boolean
}

export interface TriviaReview {
  cycle: number
  score: number
  total: number
  questions: TriviaReviewQuestion[]
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function optionText(v: unknown): string | null {
  if (typeof v === 'string') return v
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

export function toTriviaReview(raw: unknown): TriviaReview | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const cycle = num(r.cycle)
  const score = num(r.score)
  const total = num(r.total)
  if (cycle === null || score === null || total === null) return null
  if (!Array.isArray(r.questions)) return null
  const questions: TriviaReviewQuestion[] = []
  for (const entry of r.questions) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null
    const q = entry as Record<string, unknown>
    const id = str(q.id)
    const prompt = str(q.prompt)
    const correct = optionText(q.correct)
    const ordinal = num(q.ordinal)
    if (id === null || prompt === null || correct === null || ordinal === null) return null
    questions.push({
      id,
      ordinal,
      prompt,
      picked: optionText(q.picked),
      correct,
      isCorrect: q.isCorrect === true,
    })
  }
  return { cycle, score, total, questions }
}

export async function fetchTriviaReview(
  supabase: Supabase,
  personId: string
): Promise<TriviaReview> {
  const res = await callFn(supabase, { action: 'trivia-review', personId })
  const review = toTriviaReview(res)
  if (!review) throw new Error("Couldn't load your answers.")
  return review
}
