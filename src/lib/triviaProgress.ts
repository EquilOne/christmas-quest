import type { Supabase } from './supabase'
import { invoke } from './host'

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

// P-1569 / P-1574: host read of per-player trivia completion and score.
export interface TriviaProgressRow {
  personId: string
  name: string
  teamId: string | null
  smallTeam: boolean
  submitted: boolean
  score: number | null
  total: number
  rank: number | null
  place: number | null
}

export function toTriviaProgress(raw: unknown): TriviaProgressRow[] {
  if (!Array.isArray(raw)) return []
  const rows: TriviaProgressRow[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const r = entry as Record<string, unknown>
    const personId = str(r.personId)
    const name = str(r.name)
    if (personId === null || name === null) continue
    rows.push({
      personId,
      name,
      teamId: str(r.teamId),
      smallTeam: r.smallTeam === true,
      submitted: r.submitted === true,
      score: num(r.score),
      total: num(r.total) ?? 0,
      rank: num(r.rank),
      place: num(r.place),
    })
  }
  return rows
}

export async function fetchTriviaProgress(supabase: Supabase): Promise<TriviaProgressRow[]> {
  const res = await invoke(supabase, 'trivia-progress', {})
  return toTriviaProgress(res.progress)
}

// A failed poll (null) keeps the last rows the host saw: blanking them would
// read as "0 of 0 finished" and mark every player "Not played yet".
export function nextTriviaProgress(
  previous: TriviaProgressRow[] | null,
  fetched: TriviaProgressRow[] | null
): TriviaProgressRow[] | null {
  return fetched ?? previous
}

// "1st", "2nd", "3rd", "4th" … "11th" — display only; the server owns order.
export function triviaPlaceLabel(place: number | null): string {
  if (place === null || !Number.isInteger(place) || place < 1) return ''
  const tens = place % 100
  if (tens >= 11 && tens <= 13) return `${place}th`
  switch (place % 10) {
    case 1:
      return `${place}st`
    case 2:
      return `${place}nd`
    case 3:
      return `${place}rd`
    default:
      return `${place}th`
  }
}

// One host list row: the place and score of a submitted player, nothing for
// someone who has not played yet (the row's badge carries that marker).
export interface TriviaHostRow {
  rankLabel: string
  scoreLabel: string
  done: boolean
}

export function triviaHostRow(row: TriviaProgressRow | undefined): TriviaHostRow {
  if (!row || !row.submitted) return { rankLabel: '', scoreLabel: '', done: false }
  return {
    rankLabel: triviaPlaceLabel(row.rank ?? row.place),
    scoreLabel: `${row.score ?? 0}/${row.total}`,
    done: true,
  }
}

export function triviaProgressSummary(rows: TriviaProgressRow[]): { done: number; total: number } {
  return { done: rows.filter((r) => r.submitted).length, total: rows.length }
}

// P-1569: one trivia standing for the host's Pool and Seats list — submitted
// players first in place order, everyone else by name after them. Sorting the
// whole roster together (not pool and seats separately) is what makes the
// ranking readable before captains are chosen.
export function sortPlayersByTrivia<P extends { id: string; name: string }>(
  players: P[],
  progress: Map<string, TriviaProgressRow>
): P[] {
  const place = (row: TriviaProgressRow | undefined): number =>
    row?.submitted ? (row.place ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER
  return [...players].sort((a, b) => {
    const pa = place(progress.get(a.id))
    const pb = place(progress.get(b.id))
    if (pa !== pb) return pa - pb
    return a.name.localeCompare(b.name)
  })
}
