import { preciseTimestamp } from './game'
import type { SweepResult, TeamScore } from './scoring'

export interface ResultsScoreboard {
  teams: TeamScore[]
  sweeps: SweepResult[]
}

export interface ResultsExport {
  schema_version: string
  exported_at: string
  fingerprint: string
  game: { test_mode?: boolean; [field: string]: unknown }
  scoreboard: ResultsScoreboard | null
  scoreboard_error?: string
  [section: string]: unknown
}

export function resultsFilename(exportedAt: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `christmas-quest-${exportedAt.getFullYear()}-${pad(exportedAt.getMonth() + 1)}-${pad(exportedAt.getDate())}.json`
}

export function downloadResults(doc: ResultsExport): string {
  const stamped = new Date(preciseTimestamp(doc.exported_at))
  const name = resultsFilename(Number.isNaN(stamped.getTime()) ? new Date() : stamped)
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' })
  )
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return name
}
