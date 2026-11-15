const KEY = 'csh-session'

function load() {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const s = JSON.parse(raw)
      if (s && s.teamId && s.personName) return s
    }
  } catch {
    // fall through to empty session
  }
  return { teamCode: null, teamId: null, personName: null }
}

export const session = $state(load())

export function setSession(next) {
  Object.assign(session, next)
  localStorage.setItem(KEY, JSON.stringify({ ...session }))
}

export function clearSession() {
  localStorage.removeItem(KEY)
  Object.assign(session, { teamCode: null, teamId: null, personName: null })
}
