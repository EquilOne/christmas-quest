// Browser probe for issue #15: scrollbars are hidden app-wide while every
// scroller still scrolls.
//
// It asserts, per engine/viewport/theme:
//   - the document overflows and `window.scrollTo` moves it (scrollY changes);
//   - no scrollbar takes layout width (clientWidth === offsetWidth), with a
//     restored-scrollbar control measuring whether the engine reports one at
//     all. Both engines here use overlay scrollbars, which report no width in
//     any configuration, so the zero is corroborated by the computed
//     `scrollbar-width: none` and, on Chromium, by the loaded stylesheet
//     carrying `::-webkit-scrollbar { display: none }`;
//   - an inner `overflow: auto` scroller scrolls and computes
//     `scrollbar-width: none` (the universal rule covers the feed header, the
//     map check-in list, dialogs and the host panel the same way);
//   - `html:has(dialog[open]) { overflow: hidden }` still applies: with the
//     report dialog open the document overflow is hidden and it cannot scroll.
//
// Fixture build (the harness intercepts Supabase; Vite base is './'):
//   VITE_SUPABASE_URL=http://127.0.0.1:46150 \
//   VITE_SUPABASE_PUBLISHABLE_KEY=fixture-anon-key \
//   pnpm build
// Run:
//   node tests/browser/scrollbars.browser.mjs
//   node tests/browser/scrollbars.browser.mjs --browser chromium|firefox
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, globSync } from 'node:fs'
import { extname, join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import os from 'node:os'

const repoRoot = (() => {
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir) && !existsSync(join(dir, 'package.json'))) dir = dirname(dir)
  if (!existsSync(join(dir, 'package.json'))) throw new Error('repo root not found')
  return dir
})()

const args = process.argv.slice(2)
const browserFilter = args.includes('--browser') ? args[args.indexOf('--browser') + 1] : null
if (browserFilter !== null && !['chromium', 'firefox'].includes(browserFilter)) {
  console.error('--browser requires chromium or firefox')
  process.exit(1)
}

const distDir = join(repoRoot, 'dist')
if (!existsSync(join(distDir, 'index.html'))) {
  console.error('dist/index.html missing: run the fixture-env pnpm build first (see file header)')
  process.exit(1)
}

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_PATH)
    return import(pathToFileURL(resolve(process.env.PLAYWRIGHT_PATH)).href)
  try {
    return await import('playwright')
  } catch {}
  for (const p of globSync(join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs'))) {
    try {
      return await import(pathToFileURL(p).href)
    } catch {}
  }
  throw new Error('playwright module not found')
}

const { chromium, firefox } = await loadPlaywright()

const APP_PATH = '/quest/'
const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}
const server = createServer(async (req, res) => {
  const path = req.url?.split('?')[0] ?? '/'
  if (path === '/') {
    res.writeHead(302, { location: APP_PATH })
    res.end()
    return
  }
  if (!path.startsWith(APP_PATH)) {
    res.writeHead(404)
    res.end('not found')
    return
  }
  const rel = path.slice(APP_PATH.length)
  const file = join(distDir, rel === '' ? 'index.html' : rel)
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
const appUrl = `${origin}${APP_PATH}`
const SUPABASE_ORIGIN = 'http://127.0.0.1:46150'

function check(name, value) {
  if (!value) throw new Error(name)
}

async function openFixture(browserType, browser, width, colorScheme) {
  const context = await browser.newContext({
    viewport: { width, height: 350 },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    colorScheme,
  })
  context.setDefaultTimeout(10_000)
  await context.route('**/*', async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    if (u.origin === origin) return route.continue()
    if (u.origin !== SUPABASE_ORIGIN) return route.abort()
    const h = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
    return route.fulfill({
      status: 200,
      headers: h,
      contentType: 'application/json',
      body: JSON.stringify([]),
    })
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', () => {})
  const page = await context.newPage()
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = '32px'
    })
    localStorage.removeItem('csh-session')
  })
  await page.goto(appUrl)
  await page.locator('main').first().waitFor()
  return { context, page }
}

function documentBarGap(page) {
  return page.evaluate(() => {
    const el = document.documentElement
    return {
      gap: el.offsetWidth - el.clientWidth,
      scrollHeight: el.scrollHeight,
      client: el.clientHeight,
    }
  })
}

async function scenarioScrollbars(env) {
  const { tag } = env
  const { context, page } = await openFixture(env.type, env.browser, env.width, env.theme)
  try {
    const before = await documentBarGap(page)
    check(
      `${tag}: the document overflows with a hidden scrollbar (${before.scrollHeight} > ${before.client})`,
      before.scrollHeight > before.client
    )
    check(`${tag}: no scrollbar takes layout width (gap ${before.gap})`, before.gap === 0)

    // Control: restore a classic scrollbar. If the engine then reports a gap,
    // the zero above is the app's doing, not an overlay-scrollbar artifact.
    const controlStyle = await page.addStyleTag({
      content:
        'html, body, * { scrollbar-width: auto !important; -ms-overflow-style: auto !important; }' +
        ' ::-webkit-scrollbar { display: block !important; width: 16px !important; height: 16px !important; }',
    })
    const control = await documentBarGap(page)
    const engineReports = control.gap > 0
    await controlStyle.evaluate((el) => el.remove())

    await page.evaluate(() => window.scrollTo(0, 400))
    const scrolled = await page.evaluate(() => window.scrollY)
    check(`${tag}: the document still scrolls (scrollY ${scrolled})`, scrolled > 0)

    const computed = await page.evaluate(
      () => getComputedStyle(document.documentElement).scrollbarWidth
    )
    check(`${tag}: the document computes scrollbar-width: none (${computed})`, computed === 'none')
    if (env.type === 'chromium') {
      const rule = await page.evaluate(() =>
        [...document.styleSheets]
          .flatMap((sheet) => {
            try {
              return [...sheet.cssRules]
            } catch {
              return []
            }
          })
          .some(
            (r) =>
              r.selectorText?.includes('::-webkit-scrollbar') && /display:\s*none/.test(r.cssText)
          )
      )
      check(`${tag}: the loaded CSS hides ::-webkit-scrollbar`, rule)
    }

    const inner = await page.evaluate(() => {
      const el = document.createElement('div')
      el.id = 'probe-scroller'
      el.style.cssText =
        'width: 12rem; height: 8rem; overflow: auto; position: fixed; top: 0; left: 0'
      el.innerHTML = '<div style="height: 40rem"></div>'
      document.body.appendChild(el)
      el.scrollTop = 200
      const style = getComputedStyle(el)
      return {
        scrollTop: el.scrollTop,
        gap: el.offsetWidth - el.clientWidth,
        scrollbarWidth: style.scrollbarWidth,
      }
    })
    check(
      `${tag}: an inner scroller still scrolls (scrollTop ${inner.scrollTop})`,
      inner.scrollTop > 0
    )
    check(
      `${tag}: the inner scroller hides its bar (${inner.scrollbarWidth})`,
      inner.scrollbarWidth === 'none'
    )
    if (engineReports) check(`${tag}: no inner scrollbar width (gap ${inner.gap})`, inner.gap === 0)
    await page.evaluate(() => document.querySelector('#probe-scroller')?.remove())

    // html:has(dialog[open]) must keep working.
    await page.getByRole('button', { name: 'Report a bug' }).first().click()
    const dialogOpen = await page.locator('dialog[open]').isVisible()
    check(`${tag}: the report dialog opens`, dialogOpen)
    const locked = await page.evaluate(() => getComputedStyle(document.documentElement).overflow)
    check(`${tag}: an open dialog still locks page scroll (${locked})`, locked === 'hidden')
    const openScroll = await page.evaluate(() => {
      window.scrollTo(0, 0)
      return window.scrollY
    })
    check(`${tag}: the locked page does not scroll`, openScroll === 0)

    return { engineReports }
  } finally {
    await context.close()
  }
}

let failed = 0
const engineReport = new Set()
for (const browserName of browserFilter ? [browserFilter] : ['chromium', 'firefox']) {
  const browserType = browserName === 'chromium' ? chromium : firefox
  const browser = await browserType.launch(
    browserName === 'chromium' ? { executablePath: '/usr/bin/chromium' } : {}
  )
  try {
    for (const width of [320, 393]) {
      for (const theme of ['light', 'dark']) {
        const env = {
          type: browserName,
          browser,
          width,
          theme,
          tag: `${browserName} ${width} ${theme}`,
        }
        try {
          const { engineReports } = await scenarioScrollbars(env)
          if (engineReports) engineReport.add(browserName)
          console.log(
            `✔ ${env.tag}: scrollbars hidden, scrolling works${engineReports ? '' : ' (overlay scrollbars: width unmeasurable)'}`
          )
        } catch (e) {
          failed += 1
          console.error(`✖ ${env.tag}: ${e.message}`)
        }
      }
    }
  } finally {
    await browser.close()
  }
}
server.close()
if (failed > 0) {
  console.error(`${failed} check(s) failed`)
  process.exit(1)
}
console.log(
  `scrollbars: all checks passed (scrollbar width measured on ${[...engineReport].join(', ') || 'no engine (overlay scrollbars)'})`
)
