import { clearHostCode } from './host'

export interface SessionData {
  teamCode: string | null
  teamId: string | null
  personId: string | null
  personName: string | null
}

const KEY = 'csh-session'

function load(): SessionData {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const s = JSON.parse(raw) as Partial<SessionData> | null
      // P-1517: identity is personId — a session without it is not a session.
      if (s && s.teamId && s.personId && s.personName) return s as SessionData
    }
  } catch {
    // fall through to empty session
  }
  return { teamCode: null, teamId: null, personId: null, personName: null }
}

export const session = $state<SessionData>(load())

export function setSession(next: Partial<SessionData>): void {
  if (('teamId' in next && next.teamId !== session.teamId) ||
    ('personId' in next && next.personId !== session.personId)) clearHostCode()
  Object.assign(session, next)
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...session }))
  } catch {
    // Safari private mode throws on setItem — session stays in-memory only.
  }
}

export function clearSession(): void {
  Object.assign(session, { teamCode: null, teamId: null, personId: null, personName: null })
  clearHostCode()
  try {
    localStorage.removeItem(KEY)
  } catch {
    return
  }
}
