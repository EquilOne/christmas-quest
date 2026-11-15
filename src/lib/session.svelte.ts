export interface SessionData {
  teamCode: string | null
  teamId: string | null
  personName: string | null
}

const KEY = 'csh-session'

function load(): SessionData {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const s = JSON.parse(raw) as Partial<SessionData> | null
      if (s && s.teamId && s.personName) return s as SessionData
    }
  } catch {
    // fall through to empty session
  }
  return { teamCode: null, teamId: null, personName: null }
}

export const session = $state<SessionData>(load())

export function setSession(next: Partial<SessionData>): void {
  Object.assign(session, next)
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...session }))
  } catch {
    // Safari private mode throws on setItem — session stays in-memory only.
  }
}

export function clearSession(): void {
  localStorage.removeItem(KEY)
  Object.assign(session, { teamCode: null, teamId: null, personName: null })
}
