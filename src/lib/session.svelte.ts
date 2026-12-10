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
      // P-1518: a pool player has no team yet, so teamId may be null; App
      // resyncs the person row against the server on boot.
      if (s && s.personId && s.personName) {
        return {
          teamCode: s.teamCode ?? null,
          teamId: s.teamId ?? null,
          personId: s.personId,
          personName: s.personName,
        }
      }
    }
  } catch {
    // fall through to empty session
  }
  return { teamCode: null, teamId: null, personId: null, personName: null }
}

export const session = $state<SessionData>(load())

export function setSession(next: Partial<SessionData>): void {
  // A person change re-locks the host panel; a team change must NOT — the
  // host is a player too, and the draft seating them while the panel is
  // unlocked would otherwise kill their host code mid-session.
  if ('personId' in next && next.personId !== session.personId) clearHostCode()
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
