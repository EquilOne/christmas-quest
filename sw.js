const routes = new Set(['#/tasks', '#/draft', '#/team', '#/feed', '#/scoreboard', '#/scoreboard?host=1'])

self.addEventListener('push', (event) => {
  let payload
  try {
    payload = event.data?.json()
  } catch {
    payload = null
  }
  const url = routes.has(payload?.url) ? payload.url : '#/tasks'
  event.waitUntil(
    self.registration.showNotification(payload?.title || 'Christmas Quest', {
      body: payload?.body || 'Open the app to see the latest.',
      icon: new URL('quest-192.png', self.registration.scope).href,
      tag: payload?.tag || 'christmas-quest',
      requireInteraction: payload?.urgent === true,
      data: { url },
    })
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil((async () => {
    const hash = event.notification.data?.url
    const scope = new URL(self.registration.scope)
    const target = new URL(routes.has(hash) ? hash : '#/tasks', scope)
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const match = windows.find((client) => {
      const current = new URL(client.url)
      return current.origin === scope.origin &&
        (current.pathname === scope.pathname || current.pathname === `${scope.pathname}index.html`)
    })
    if (match) {
      await match.focus()
      if (new URL(match.url).hash !== target.hash) {
        const navigated = await match.navigate(target.href).catch(() => null)
        if (!navigated) match.postMessage({ type: 'quest-notification', hash: target.hash })
      }
    } else {
      await self.clients.openWindow(target.href)
    }
  })())
})
