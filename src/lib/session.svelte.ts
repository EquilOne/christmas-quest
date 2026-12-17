import { clearPushPrompt } from './pushPrompt'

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
  // #16: a person or team change never touches the host code — host identity
  // is independent of the player session, and a draft seating the host must
  // not re-lock their panel.
  Object.assign(session, next)
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...session }))
  } catch {
    // Safari private mode throws on setItem — session stays in-memory only.
  }
}

export function clearSession(): void {
  // P-1613: a cleared session asks about notifications again on the next join.
  if (session.personId) clearPushPrompt(session.personId)
  Object.assign(session, { teamCode: null, teamId: null, personId: null, personName: null })
  try {
    localStorage.removeItem(KEY)
  } catch {
    return
  }
}
