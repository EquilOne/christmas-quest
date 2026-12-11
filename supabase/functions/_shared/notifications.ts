export type AlertLevel = 'all' | 'important' | 'muted'

export interface NotificationEvent {
  id: number
  kind: string
  title: string
  body: string
  route: string
  audience: string
  person_id: string | null
  team_id: string | null
  exclude_person_id: string | null
  important: boolean
  sticky: boolean
  created_at: string
  expires_at: string
}

export interface Recipient {
  personId: string
  teamId: string | null
  isHost: boolean
}

export function intendedRecipient(event: NotificationEvent, recipient: Recipient): boolean {
  return (
    (!event.person_id || event.person_id === recipient.personId) &&
    (!event.team_id || event.team_id === recipient.teamId) &&
    event.exclude_person_id !== recipient.personId &&
    (event.audience !== 'host' || recipient.isHost) &&
    (event.audience !== 'pool' || recipient.teamId === null) &&
    (event.audience !== 'seated' || recipient.teamId !== null)
  )
}

export function allowsAlert(event: NotificationEvent, level: AlertLevel): boolean {
  return level === 'all' || (level === 'important' && event.important)
}

export function activeAlert(event: NotificationEvent, now: number): boolean {
  return event.expires_at === 'infinity' || Date.parse(event.expires_at) > now
}
