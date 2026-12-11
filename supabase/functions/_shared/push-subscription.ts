export function pushEndpoint(input: unknown): input is string {
  if (typeof input !== 'string' || input.length > 2_048) return false
  try {
    const url = new URL(input)
    const host = url.hostname
    return (
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (host === 'fcm.googleapis.com' ||
        host === 'updates.push.services.mozilla.com' ||
        host === 'push.services.mozilla.com' ||
        host.endsWith('.push.apple.com') ||
        host.endsWith('.notify.windows.com'))
    )
  } catch {
    return false
  }
}

export function parsePushSubscription(value: unknown) {
  if (!value || typeof value !== 'object') return null
  const { endpoint, keys } = value as { endpoint?: unknown; keys?: Record<string, unknown> }
  const p256dh = keys?.p256dh
  const auth = keys?.auth
  if (
    !pushEndpoint(endpoint) ||
    typeof p256dh !== 'string' ||
    !/^B[A-Za-z0-9_-]{86}$/.test(p256dh) ||
    typeof auth !== 'string' ||
    !/^[A-Za-z0-9_-]{22}$/.test(auth)
  )
    return null
  return { endpoint, p256dh, auth }
}
