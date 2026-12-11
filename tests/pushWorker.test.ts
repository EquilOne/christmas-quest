import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const code = readFileSync('public/sw.js', 'utf8')
const scope = 'https://example.org/quest/'

function worker(
  windows: {
    url: string
    focus: () => Promise<void>
    navigate: (url: string) => Promise<null>
  }[] = []
) {
  const handlers = new Map<string, (event: unknown) => void>()
  const displayed: { title: string; data: { url: string }; tag: string }[] = []
  const opened: string[] = []
  runInNewContext(code, {
    URL,
    self: {
      clients: {
        matchAll: () => Promise.resolve(windows),
        openWindow: (url: string) => opened.push(url),
      },
      registration: {
        scope,
        showNotification: (title: string, options: (typeof displayed)[0]) =>
          displayed.push({ ...options, title }),
      },
      addEventListener: (name: string, handler: (event: unknown) => void) =>
        handlers.set(name, handler),
    },
  })
  return {
    displayed,
    opened,
    async dispatch(name: string, event: unknown) {
      let work
      handlers.get(name)!({
        ...(event as object),
        waitUntil: (result: Promise<void>) => {
          work = result
        },
      })
      await work
    },
  }
}

test('push worker displays the message and deep-links from a cold start under the app base', async () => {
  const sw = worker()
  await sw.dispatch('push', {
    data: { json: () => ({ title: 'Your turn', url: '#/draft', tag: 'draft-turn' }) },
  })
  const [message] = sw.displayed
  assert.equal(message.title, 'Your turn')
  assert.equal(message.tag, 'draft-turn')
  await sw.dispatch('notificationclick', { notification: { data: message.data, close() {} } })
  assert.deepEqual(sw.opened, [scope + '#/draft'])
})

test('push worker focuses the existing app and refuses a route outside it', async () => {
  const focused: string[] = []
  const messages: unknown[] = []
  const existing = {
    url: scope + '#/map',
    focus: async () => {
      focused.push('app')
    },
    navigate: async () => null,
    postMessage: (message: unknown) => messages.push(message),
  }
  const sw = worker([{ ...existing, url: 'https://example.org/other/' }, existing])
  await sw.dispatch('notificationclick', {
    notification: { data: { url: 'https://example.com/' }, close() {} },
  })
  assert.deepEqual(focused, ['app'])
  assert.equal((messages[0] as { hash: string }).hash, '#/tasks')
  assert.deepEqual(sw.opened, [])
})
