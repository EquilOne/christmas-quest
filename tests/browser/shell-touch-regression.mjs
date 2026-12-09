// Browser-level regression for the P-1507 re-review findings (branch
// p-1507-mobile-shell) — see tests/browser/README.md for prerequisites.
//
//   node tests/browser/shell-touch-regression.mjs
//   node tests/browser/shell-touch-regression.mjs --browser chromium
//   node tests/browser/shell-touch-regression.mjs --mutate --expect-fail
//
// Serves ./dist (fixture build), mocks Supabase REST + realtime + OSM tiles,
// and asserts per viewport (320/360/393 × 350 @ 32px root font):
//   1. landmark hierarchy: one <main>, none nested in section/main, one
//      banner (role selector; Chromium AX tree too), h1 per screen
//   2. the map floor applies: .screen-body-map min-height ===
//      min(12rem, 50dvh) and the map canvas never exceeds ~55% of the
//      viewport, so a non-map touch surface always exists
//   3. touch-drag from mid-map pans the Leaflet map; a follow-up drag over
//      non-map content scrolls the page and reveals the bottom nav
//      (Chromium: real compositor touch via CDP; Firefox: geometry +
//      mouse-drag pan + programmatic scroll reachability — see README)
// With --mutate, a later equal-specificity `.screen-body { min-height: 0 }`
// (repeating Svelte's scoping class) is injected into the served CSS, and
// --expect-fail turns the run into the mutation spot-check (exit 0 iff at
// least one assertion fails).
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, globSync } from 'node:fs'
import { extname, join, resolve, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import os from 'node:os'

const repoRoot = (() => {
  let dir = dirname(new URL(import.meta.url).pathname)
  while (dir !== dirname(dir) && !existsSync(join(dir, 'package.json'))) {
    dir = dirname(dir)
  }
  if (!existsSync(join(dir, 'package.json'))) throw new Error('repo root not found')
  return dir
})()

const args = process.argv.slice(2)
const mutate = args.includes('--mutate')
const expectFail = args.includes('--expect-fail')
if (mutate && !expectFail) {
  console.error('--mutate requires --expect-fail (the injected rule must fail the harness)')
  process.exit(1)
}
const browserFilter = args.includes('--browser') ? args[args.indexOf('--browser') + 1] : null

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_PATH) {
    return import(pathToFileURL(resolve(process.env.PLAYWRIGHT_PATH)).href)
  }
  try {
    return await import('playwright')
  } catch {}
  const candidates = globSync(join(os.homedir(), '.npm/_npx/*/node_modules/playwright/index.mjs'))
  for (const p of candidates) {
    try {
      return await import(pathToFileURL(p).href)
    } catch {}
  }
  throw new Error(
    'playwright module not found — set PLAYWRIGHT_PATH to a playwright/index.mjs ' +
      '(e.g. from `npm i -g playwright`) or install it resolvable from the repo',
  )
}

const { chromium, firefox } = await loadPlaywright()

const dist = resolve(repoRoot, 'dist')
if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/index.html missing — build first (README: fixture-env pnpm build)')
  process.exit(1)
}

const team = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Fixture Team',
  color: '#14532d',
  join_code: 'DEMO',
}
const tasks = Array.from({ length: 24 }, (_, i) => ({
  id: `${String(i + 1).padStart(8, '0')}-1111-4111-8111-111111111111`,
  title: `Task ${String(i + 1).padStart(2, '0')}`,
  description: 'Find a Christmas decoration.',
  category: 'sightings',
  difficulty: 'easy',
  points: 10,
}))
const tables = {
  teams: [team],
  tasks,
  categories: [{ name: 'sightings', display_order: 1 }],
  game_state: [{ game_start: null, ended_at: null, soft_limit_minutes: 60, hard_limit_minutes: 90 }],
}
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR2oAAAAASUVORK5CYII=',
  'base64',
)

function mutateCss(bytes) {
  // Svelte scopes component styles (.screen-body.svelte-hash), so the
  // injected rule repeats the scoping class to stay equal-specificity.
  const scoped = [...bytes.toString().matchAll(/\.screen-body(\.[a-zA-Z][\w-]*)/g)].map((m) =>
    m[0].replace(/\\/g, ''),
  )
  const selectors = scoped.length > 0 ? scoped : ['.screen-body']
  return Buffer.concat([bytes, Buffer.from('\n' + selectors.map((s) => `${s}{min-height:0}`).join('\n') + '\n')])
}

const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname
    const file = resolve(join(dist, path === '/' ? 'index.html' : path.slice(1)))
    if (!file.startsWith(dist + '/')) {
      res.writeHead(400).end()
      return
    }
    const bytes = await readFile(file)
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp' }[
      extname(file)
    ]
    const body = mutate && extname(file) === '.css' ? mutateCss(bytes) : bytes
    res.writeHead(200, { 'content-type': mime ?? 'application/octet-stream' }).end(body)
  } catch {
    res.writeHead(404).end()
  }
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const origin = `http://127.0.0.1:${server.address().port}`
const SUPABASE_ORIGIN = 'http://127.0.0.1:46150' // baked into the fixture build

const widths = mutate && expectFail ? [320] : [320, 360, 393]
const viewportHeight = 350

const state = (page) =>
  page.evaluate(() => {
    const rect = (el) => el.getBoundingClientRect().toJSON()
    const body = document.querySelector('.screen-body-map')
    const canvas = document.querySelector('.map-canvas')
    const pane = document.querySelector('.leaflet-map-pane')
    const footer = document.querySelector('.bottom-nav')
    const bar = document.querySelector('.top-bar')
    return {
      y: scrollY,
      max: document.documentElement.scrollHeight - innerHeight,
      rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
      mapMin: body ? parseFloat(getComputedStyle(body).minHeight) : null,
      map: canvas ? rect(canvas) : null,
      pane: pane ? getComputedStyle(pane).transform : null,
      footer: footer ? rect(footer) : null,
      bar: bar ? rect(bar) : null,
      mainCount: document.querySelectorAll('main').length,
      nestedMain: document.querySelectorAll('section main, main main').length,
    }
  })

function check(name, value) {
  if (!value) throw new Error(name)
}

// Chromium only: real compositor touch via CDP.
async function cdpSwipe(cdp, x, start, end, delay = 20) {
  const point = (y) => ({ x, y, id: 1, radiusX: 1, radiusY: 1, force: 1 })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(start)] })
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [point(Math.round(start + (end - start) * (i / 12)))],
    })
    await new Promise((r) => setTimeout(r, delay))
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

// Mouse drag pans the Leaflet map in engines without CDP touch.
async function mouseSwipe(page, x, start, end) {
  await page.mouse.move(x, start)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(x, Math.round(start + (end - start) * (i / 12)))
    await new Promise((r) => setTimeout(r, 20))
  }
  await page.mouse.up()
}

async function runViewport(browserType, browser, w) {
  const context = await browser.newContext({
    viewport: { width: w, height: viewportHeight },
    isMobile: browserType === 'chromium',
    hasTouch: true,
    permissions: ['geolocation'],
    geolocation: { latitude: 47.6062, longitude: -122.3321, accuracy: 12 },
  })
  await context.route('**/*', async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    if (u.origin === origin) return route.continue()
    if (u.origin === SUPABASE_ORIGIN) {
      const h = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
      }
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
      const list = u.searchParams.has('or') ? [] : (tables[u.pathname.split('/').pop()] ?? [])
      const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
      return route.fulfill({
        status: 200,
        headers: h,
        contentType: 'application/json',
        body: JSON.stringify(single ? (list[0] ?? null) : list),
      })
    }
    if (u.hostname === 'tile.openstreetmap.org') {
      return route.fulfill({ status: 200, contentType: 'image/png', body: pixel })
    }
    return route.abort()
  })
  await context.routeWebSocket('**/realtime/v1/websocket*', (ws) => {
    ws.onMessage((raw) => {
      const m = JSON.parse(raw)
      if (Array.isArray(m)) {
        const [j, r, t] = m
        ws.send(JSON.stringify([j, r, t, 'phx_reply', { status: 'ok', response: { postgres_changes: [] } }]))
      } else if (m.event) {
        ws.send(
          JSON.stringify({
            topic: m.topic,
            ref: m.ref,
            join_ref: m.join_ref,
            event: 'phx_reply',
            payload: { status: 'ok', response: { postgres_changes: [] } },
          }),
        )
      }
    })
  })

  const page = await context.newPage()
  await page.addInitScript((t) => {
    localStorage.setItem('csh-session', JSON.stringify({ teamId: t.id, teamCode: t.join_code, personName: 'Fixture Player' }))
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = '32px' // 200% text
    })
  }, team)
  await page.goto(origin)
  await page.locator('.task-open').last().waitFor()
  const h1 = await page.locator('h1').first().textContent()
  check(`tasks h1 present (${w})`, h1 && h1.trim().length > 0)

  const cdp = browserType === 'chromium' ? await context.newCDPSession(page) : null

  // Landmarks on the tasks screen (one shell main, screen-local header
  // non-banner, top bar as the only banner).
  {
    const s = await state(page)
    check(`one main (${w})`, s.mainCount === 1)
    check(`no nested/section main (${w})`, s.nestedMain === 0)
    check(`one banner (${w})`, (await page.getByRole('banner').count()) === 1)
    if (cdp) {
      const { nodes } = await cdp.send('Accessibility.getFullAXTree')
      const banners = nodes.filter((n) => !n.ignored && n.role?.value === 'banner').length
      check(`chromium AX banners (${w})`, banners === 1)
    }
  }

  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await page.locator('.screen-body-map').waitFor({ state: 'attached' })
  await page.waitForTimeout(100)

  // Landmarks + floor on the map screen (before the lazy map bundle, so the
  // mutation spot-check fails on the floor, not on a load timeout).
  {
    const s = await state(page)
    check(`one main on map (${w})`, s.mainCount === 1)
    check(`no nested main on map (${w})`, s.nestedMain === 0)
    const expected = Math.min(12 * s.rootFont, 0.5 * viewportHeight)
    check(
      `map floor min(12rem,50dvh) (${w}): ${s.mapMin} vs ${expected}`,
      s.mapMin !== null && Math.abs(s.mapMin - expected) <= 1 && s.mapMin > 0,
    )
  }

  await page.locator('.map-canvas.leaflet-container').waitFor()
  await page.waitForTimeout(500)

  // Rendered geometry: the map canvas never fills the viewport, so a
  // non-map touch surface and page scroll area always exist.
  {
    const s = await state(page)
    check(`map fills viewport (${w}): ${s.map && s.map.height}`, s.map && s.map.height <= 0.55 * viewportHeight)
    check(`page scroll area exists (${w}): max=${s.max}`, s.max > 0)
  }

  const x = Math.round(w / 2)

  // Touch-action on the Leaflet container is `none`, so drags that START on
  // the map pan it and can never scroll the page. Not-stranded therefore
  // means: a non-map touch surface always exists in the viewport, and
  // dragging over it reaches the nav and, reversing, the top bar.
  const nonMapY = (page) =>
    page.evaluate((vh) => {
      const x0 = Math.round(innerWidth / 2)
      for (const y of [vh - 20, vh - 60, vh - 110, vh - 160, 30, 70, 110, 150]) {
        if (y > vh - 5 || y < 5) continue
        const el = document.elementFromPoint(x0, y)
        if (el && !el.closest('.screen-body-map')) return y
      }
      return -1
    }, viewportHeight)
  // Same, but for a downward drag it must leave room below the start point.
  const nonMapYDown = (page) =>
    page.evaluate((vh) => {
      const x0 = Math.round(innerWidth / 2)
      for (const y of [30, 70, 110, 150, vh - 160, vh - 110]) {
        if (y > vh - 70 || y < 5) continue
        const el = document.elementFromPoint(x0, y)
        if (el && !el.closest('.screen-body-map')) return y
      }
      return -1
    }, viewportHeight)

  // Drag the map: the Leaflet pane must pan (map stays usable). The drag
  // point avoids the control container (zoom buttons, attribution) so the
  // gesture reaches the tiles/panes.
  await page.evaluate(() => scrollTo(0, 0))
  await page.waitForTimeout(200)
  const atTop = await state(page)
  check(`top bar visible at y=0 (${w}): ${JSON.stringify(atTop)}`, atTop.y === 0 && atTop.bar && atTop.bar.bottom > 0)
  const before = await state(page)
  const pt = await page.evaluate((vh) => {
    const r = document.querySelector('.map-canvas').getBoundingClientRect()
    const top = Math.max(r.top, 0)
    const bottom = Math.min(r.bottom, vh)
    for (const [fx, fy] of [[0.5, 0.35], [0.4, 0.25], [0.6, 0.2], [0.3, 0.45], [0.7, 0.3]]) {
      const px = Math.round(r.left + r.width * fx)
      const py = Math.round(top + (bottom - top) * fy)
      const el = document.elementFromPoint(px, py)
      if (el && !el.closest('.leaflet-control-container')) return { px, py }
    }
    return null
  }, viewportHeight)
  check(`draggable map point (${w})`, pt)
  if (cdp) await cdpSwipe(cdp, pt.px, pt.py, pt.py - 100)
  else await mouseSwipe(page, pt.px, pt.py, pt.py - 100)
  await page.waitForTimeout(300)
  const panned = await state(page)
  check(`map pan on mid-map drag (${w})`, panned.pane && panned.pane !== before.pane)

  // …and the user must not be stranded: drags over non-map content scroll
  // the page down to the nav and, reversing, back up to the top bar.
  await page.evaluate(() => scrollTo(0, 0))
  await page.waitForTimeout(200)

  if (cdp) {
    let reached = false
    for (let i = 0; i < 8 && !reached; i++) {
      const s = await state(page)
      if (s.max === 0 || s.y >= s.max) {
        reached = true
        break
      }
      const y0 = await nonMapY(page)
      check(`non-map touch point (${w})`, y0 > 0)
      await cdpSwipe(cdp, x, y0, Math.max(10, y0 - 220))
      await page.waitForTimeout(350)
    }
    const sNav = await state(page)
    check(`touch reaches the nav (${w}): y=${sNav.y} max=${sNav.max}`, reached || (sNav.max > 0 && sNav.y >= sNav.max))
    check(`nav fully visible after touch (${w})`, sNav.max === 0 || sNav.footer.bottom <= viewportHeight + 1)

    let back = false
    for (let i = 0; i < 8 && !back; i++) {
      const s = await state(page)
      if (s.y === 0 || s.max === 0) {
        back = true
        break
      }
      const y0 = await nonMapYDown(page)
      check(`non-map touch point (${w})`, y0 > 0)
      await cdpSwipe(cdp, x, y0, Math.min(viewportHeight - 10, y0 + 220))
      await page.waitForTimeout(350)
    }
    const sTop = await state(page)
    check(`touch scrolls back to the top bar (${w}): y=${sTop.y}`, back || sTop.y === 0)
  } else {
    // No CDP on firefox: assert reachability geometrically + programmatically.
    check(`non-map touch surface in view at y=0 (${w})`, (await nonMapY(page)) > 0)
    await page.evaluate(() => scrollTo(0, 999999))
    await page.waitForTimeout(200)
    const bottom = await state(page)
    check(`nav reachable by scroll (${w})`, bottom.y > 0 && bottom.footer.bottom <= viewportHeight + 1)
    check(`top bar reachable again (${w})`, (await page.evaluate(() => (scrollTo(0, 0), scrollY))) === 0)
  }

  await context.close()
  return `w=${w} floor=${'ok'} touch=${cdp ? 'cdp' : 'mouse+programmatic'}`
}

let exitCode = 0
const launchers = [
  ['chromium', chromium, '/usr/bin/chromium'],
  ['firefox', firefox, null],
].filter(([type]) => !browserFilter || browserFilter === type)

try {
  for (const [type, impl, executablePath] of launchers) {
    let browser
    try {
      browser = await impl.launch(executablePath ? { executablePath } : {})
    } catch (e) {
      if (!executablePath) throw e
      console.log(`SKIP ${type}: ${executablePath} unavailable (${e.message.split('\n')[0]})`)
      continue
    }
    try {
      for (const w of widths) {
        const line = await runViewport(type, browser, w)
        console.log(`PASS ${type} ${line}`)
      }
      if (mutate && expectFail) {
        console.error('MUTATION NOT DETECTED: assertions passed with the injected min-height:0 rule')
        exitCode = 1
      }
    } catch (e) {
      if (mutate && expectFail) {
        console.log(`MUTATION DETECTED (${type}): ${e.message}`)
      } else {
        console.error(`FAIL ${type}: ${e.message}`)
        exitCode = 1
      }
    } finally {
      await browser.close()
    }
  }
  if (launchers.length === 0) exitCode = 1
} finally {
  server.closeAllConnections()
  server.close()
}
process.exit(exitCode)
