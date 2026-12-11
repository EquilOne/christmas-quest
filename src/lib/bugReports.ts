import { callFn, getHostCode, HostOpError, invoke, type HostOpResponse } from './host'
import { session } from './session.svelte'
import type { Supabase } from './supabase'

export const BUG_REPORT_SCREENS = {
  join: 'Join',
  team_load: 'Team loading',
  tasks: 'Tasks',
  task_detail: 'Task detail',
  feed: 'Feed',
  map: 'Map',
  scoreboard: 'Scoreboard',
  team: 'Team',
} as const

export type BugReportScreen = keyof typeof BUG_REPORT_SCREENS
export type BugReportStatus = 'new' | 'resolved' | 'dismissed'

export interface BugReportContext {
  screen: BugReportScreen
  taskId?: string | null
  taskTitle?: string
  teamId?: string | null
  reporterName?: string | null
}

export interface BugReportDraft {
  id: string
  description: string
}

export interface BugReportReceipt extends HostOpResponse {
  id: string
  createdAt: string
  githubIssueUrl: string | null
  githubFailed: boolean
}

interface GitHubDelivery {
  github_status: 'pending' | 'sending' | 'created' | 'failed'
  github_issue_number: number | null
  github_issue_url: string | null
}

export interface BugReportRow extends GitHubDelivery {
  id: string
  ref: string
  created_at: string
  status: BugReportStatus
  triaged_at: string | null
  description: string
  screen: BugReportScreen
  task_id: string | null
  team_id: string | null
  reporter_name: string | null
  build_id: string | null
}

export interface BugReportCursor {
  createdAt: string
  id: string
}

interface ReportPage extends HostOpResponse {
  rows: BugReportRow[]
  newCount: number
  nextCursor: BugReportCursor | null
}

export function prepareBugReport(
  description: string,
  previous: BugReportDraft | null
): BugReportDraft {
  let text = description.replace(/\r\n?/g, '\n').trim()
  const hostCode = getHostCode()
  if (hostCode) text = text.replaceAll(hostCode, '[redacted]')
  const teamCode = session.teamCode?.toUpperCase()
  if (teamCode) {
    text = text.replace(/[A-Za-z]+/g, (run) =>
      run.length === 4 && run.toUpperCase() === teamCode ? '[redacted]' : run
    )
  }
  text = text.replace(
    /(\b(?:join|team|host)[ \t_-]*code\b[ \t]*[:=][ \t]*)["'`]?[^"'`\s,;]+["'`]?/gi,
    '$1[redacted]'
  )
  text = text.trim()
  return previous?.description === text ? previous : { id: crypto.randomUUID(), description: text }
}

export async function submitBugReport(
  supabase: Supabase,
  draft: BugReportDraft,
  context: BugReportContext
): Promise<BugReportReceipt> {
  if (Array.from(draft.description).length > 2000) {
    throw new HostOpError(
      'Your report exceeds 2000 characters after codes are redacted. Shorten it and try again.',
      400
    )
  }
  const buildId =
    import.meta.env.VITE_BUILD_ID ??
    (import.meta.env.PROD ? new URL(import.meta.url).pathname.split('/').at(-1) : null)
  return callFn<BugReportReceipt>(
    supabase,
    {
      action: 'submit-bug-report',
      id: draft.id,
      description: draft.description,
      screen: context.screen,
      taskId: context.screen === 'task_detail' ? (context.taskId ?? null) : null,
      teamId: context.teamId ?? null,
      reporterName: context.reporterName ?? null,
      buildId:
        typeof buildId === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(buildId) ? buildId : null,
    },
    {},
    15000
  )
}

export function listBugReports(
  supabase: Supabase,
  status: BugReportStatus,
  cursor: BugReportCursor | null = null
): Promise<ReportPage> {
  return invoke<ReportPage>(supabase, 'list-bug-reports', { status, cursor, pageSize: 20 })
}

export async function triageBugReport(
  supabase: Supabase,
  id: string,
  status: Exclude<BugReportStatus, 'new'>
): Promise<number> {
  const result = await invoke<HostOpResponse & { newCount: number }>(
    supabase,
    status === 'resolved' ? 'resolve-bug-report' : 'dismiss-bug-report',
    { id }
  )
  return result.newCount
}

export function retryBugReportGithub(supabase: Supabase, id: string): Promise<GitHubDelivery> {
  return invoke<HostOpResponse & GitHubDelivery>(supabase, 'retry-bug-report-github', { id })
}
