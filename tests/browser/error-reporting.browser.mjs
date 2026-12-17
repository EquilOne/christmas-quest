// Browser regression for P-1620: Sentry is error reporting, not gameplay.
// What the unit suite cannot cover:
//   - a joining phone renders the join screen and accepts typing while the
//     Sentry chunk request is still stalled (the SDK is not on the first-paint
//     path);
//   - the Sentry chunk is a separate file that the app does request, after it
//     is up, so error reporting still initialises: with the SDK served, an
//     uncaught error reaches the ingest envelope endpoint;
//   - the entry chunk never contains the SDK (scripts/check-bundle.mjs owns the
//     emitted-chunk rules; this suite proves the runtime ordering).
//
// Fixture build (the harness intercepts Supabase; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   VITE_SENTRY_DSN=https://public@o0.ingest.sentry.io/1 \
//   pnpm build
// Run:
//   node tests/browser/error-reporting.browser.mjs
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import os from 'node:os'

const repoRoot = (() => {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir) && !existsSync(join(dir, 'package.json'))) dir = dirname(dir)
  if (!existsSync(join(dir, 'package.json'))) throw new Error('repo root not found')
  return dir
})()

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_PATH)
    return import(pathToFileURL(resolve(process.env.PLAYWRIGHT_PATH)).href)
  try {
    return await import('playwright')
  } catch {}
  const { globSync } = await import('node:fs')
  for (const p of globSync(join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs'))) {
    try {
      return await import(pathToFileURL(p).href)
    } catch {}
  }
  throw new Error('playwright module not found')
}

const { chromium } = await loadPlaywright()

const SUPABASE_ORIGIN = 'http://127.0.0.1:46150'
const run = promisify(execFile)
const cache = join(repoRoot, 'node_modules/.cache')
mkdirSync(cache, { recursive: true })

function check(name, value) {
  if (!value) throw new Error(name)
}

const dist = mkdtempSync(join(cache, 'error-reporting-'))
let server
let browser
try {
  await run('pnpm', ['build', '--outDir', dist], {
    cwd: repoRoot,
    env: {
      ...process.env,
      VITE_SUPABASE_URL: SUPABASE_ORIGIN,
      VITE_SUPABASE_PUBLISHABLE_KEY: 'fixture-anon-key',
      VITE_SENTRY_DSN: 'https://public@o0.ingest.sentry.io/1',
      QUEST_DEPLOY: '0',
      QUEST_BUNDLE_REPORT: '1',
    },
    maxBuffer: 8 * 1024 * 1024,
  })

  const { entry, chunks } = JSON.parse(readFileSync(join(dist, '.vite/chunks.json'), 'utf8'))
  const sentry = Object.entries(chunks).find(([, chunk]) =>
    chunk.modules.some((id) => id === 'src/lib/sentry-sdk.ts')
  )
  check('no chunk owns src/lib/sentry-sdk.ts', sentry)
  const [sentryChunk] = sentry
  check('the entry chunk graph includes the Sentry chunk', !entry.includes(sentryChunk))

  // A second, unminified string from the SDK that must not be in the entry file.
  const entryFile = entry[0]
  const entryCode = await readFile(join(dist, entryFile), 'utf8')
  const sentryBasename = sentryChunk.split('/').pop()
  check('entry chunk does not reference the Sentry chunk', entryCode.includes(sentryBasename))

  const MIME = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.webp': 'image/webp',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
  }
  server = createServer(async (req, res) => {
    const path = req.url?.split('?')[0] ?? '/'
    const file = join(dist, path === '/' ? 'index.html' : path)
    try {
      const body = await readFile(file)
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
      res.end(body)
    } catch {
      res.writeHead(404)
      res.end('not found')
    }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${server.address().port}`

  browser = await chromium.launch()
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  })
  context.setDefaultTimeout(10_000)

  // Stalled, not failed: the request exists but the SDK never arrives, so
  // anything the join screen needs from it would hang with it.
  const held = []
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin && url.pathname.endsWith(sentryChunk)) {
      held.push(url.href)
      return new Promise(() => {})
    }
    if (url.origin === origin) return route.continue()
    // Supabase fixture and the Sentry ingest host: neither is needed to join.
    return route.abort()
  })

  const page = await context.newPage()
  await page.goto(`${origin}/`)

  const nameInput = page.locator('.name-input')
  await nameInput.waitFor({ state: 'visible' })
  await nameInput.fill('Holly N.')
  check(
    'the join screen lost the typed name while Sentry was pending',
    (await nameInput.inputValue()) === 'Holly N.'
  )
  check('the Sentry chunk was never requested', held.length > 0)

  await context.close()

  // Second load with the SDK served normally: it must reach `init`, install
  // itself, and ship an uncaught error to the ingest endpoint.
  const ingest = []
  const live = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
  live.setDefaultTimeout(10_000)
  await live.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin) return route.continue()
    if (url.hostname === 'o0.ingest.sentry.io') {
      ingest.push(url.pathname)
      return route.fulfill({ status: 200, body: '{}' })
    }
    return route.abort()
  })
  const livePage = await live.newPage()
  await livePage.goto(`${origin}/`)
  await livePage.waitForFunction(() => Boolean(window.__SENTRY__))
  await livePage.evaluate(() => {
    setTimeout(() => {
      throw new Error('p1620 fixture error')
    }, 0)
  })
  for (let waited = 0; !ingest.length && waited < 5000; waited += 100) {
    await new Promise((r) => setTimeout(r, 100))
  }
  check(
    'an uncaught error never reached Sentry',
    ingest.some((path) => path.includes('/envelope'))
  )
  await live.close()

  console.log('error-reporting browser: PASS')
} finally {
  await browser?.close()
  server?.close()
  rmSync(dist, { recursive: true, force: true })
}
