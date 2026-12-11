import type { AlertLevel } from '../../supabase/functions/_shared/notifications'
import { callFn, getHostCode } from './host'
import type { Supabase } from './supabase'

const publicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY?.trim()

export function pushAvailability() {
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const standalone =
    matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone
  if (ios && !standalone) return 'install'
  if (!publicKey) return 'unconfigured'
  if (!isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window))
    return 'unsupported'
  return 'available'
}

export async function registerPushWorker() {
  await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
  return navigator.serviceWorker.ready
}

export function subscribeForPush(registration: ServiceWorkerRegistration) {
  if (!publicKey) throw new Error('Background alerts are not configured.')
  if (Notification.permission === 'denied')
    throw new Error('Allow notifications in your browser settings to use background alerts.')
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: publicKey,
  })
}

export async function savePush(
  supabase: Supabase,
  personId: string,
  subscription: PushSubscription,
  level: Exclude<AlertLevel, 'muted'>,
  host: boolean
) {
  await callFn(
    supabase,
    {
      action: 'save-push-subscription',
      personId,
      subscription: subscription.toJSON(),
      level,
      host,
    },
    { 'x-host-code': host ? (getHostCode() ?? '') : '' },
    10_000
  )
}

export async function removePush(supabase: Supabase, personId: string, sub?: PushSubscription) {
  if (!('serviceWorker' in navigator)) return
  const registration = await navigator.serviceWorker.getRegistration()
  const subscription = sub ?? (await registration?.pushManager.getSubscription())
  if (!subscription) return
  await subscription.unsubscribe()
  await callFn(
    supabase,
    {
      action: 'remove-push-subscription',
      personId,
      endpoint: subscription.endpoint,
    },
    {},
    10_000
  ).catch(() => {})
}
