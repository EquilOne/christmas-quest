import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium, firefox } from 'playwright'
import { compile } from 'svelte/compiler'
import { trimChecks } from './fixtures/trim-checks.mjs'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const engine = process.argv[2] ?? 'chromium'
const launcher = { chromium, firefox }[engine]
if (!launcher) throw new Error('Expected chromium or firefox')

let active = 'startup'
const watchdog = setTimeout(() => {
  console.error(`Media browser suite exceeded 240s during: ${active}`)
  process.exit(1)
}, 240_000).unref()

async function bounded(promise, label, ms = 10_000) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

const stubPath = (name) => `fixture-stub:${name}`
active = 'building the fixture bundle'
const { outputFiles } = await build({
  absWorkingDir: repoRoot,
  entryPoints: [join(repoRoot, 'tests/browser/mediaProgress.fixture.mjs')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  outdir: 'fixture',
  write: false,
  entryNames: 'fixture',
  assetNames: 'asset-[name]-[hash]',
  loader: { '.webp': 'file' },
  define: { 'import.meta.env': '{}' },
  logLevel: 'warning',
  plugins: [
    {
      name: 'fixture-stubs',
      setup(build) {
        const stubNames = {
          media: 'media',
          capture: 'capture',
          game: 'game',
          'trim-media': 'trim-media',
        }
        build.onResolve({ filter: /^\.\.\/lib\/(media|capture|game|trim-media)$/ }, (args) => {
          if (!args.importer.includes(join('src', 'screens'))) return null
          const name = args.path.split('/').pop()
          return stubNames[name] ? { path: stubPath(name), namespace: 'fixture-stub' } : null
        })
        build.onLoad({ filter: /.*/, namespace: 'fixture-stub' }, ({ path }) => {
          const name = path.slice(stubPath('').length)
          const real = JSON.stringify(join(repoRoot, 'src/lib', name))
          const contents = {
            media: `
import * as real from ${real}
export * from ${real}
export const calls = []
let scenario = null
// Named fixture files use the real duration reader so trim fixtures get
// their true media duration; the legacy test files keep their fixed answers.
export const videoDurationSeconds = async (file, ...args) =>
  file.name === 'trim-fixture.webm' ? real.videoDurationSeconds(file, ...args) : 10
export function setScenario(next) {
  scenario = next
}
globalThis.__fixtureMedia = { calls, setScenario }
export async function submitEvidence(sb, evidence, options = {}) {
  const call = { evidence, options, aborted: () => options.signal?.aborted ?? false }
  calls.push(call)
  await scenario(call)
}`,
            capture: `
import * as real from ${real}
export * from ${real}
export function trimVideo(blob, start, end, options) {
  const run = globalThis.__trimCase?.encode
  return run ? run(blob, start, end, options) : real.trimVideo(blob, start, end, options)
}
`,
            'trim-media': `
import * as real from ${real}
export * from ${real}
export async function verifyVideoDuration(file, ...args) {
  return file.name === 'clip.mp4' || file.name === 'large.mp4' ? 10 : real.verifyVideoDuration(file, ...args)
}
`,
            game: `
export const DEFAULT_LIMITS = { soft: 60, hard: 90, maxPenalty: 50 }
export const elapsedMinutes = (start, now = Date.now()) =>
  start == null ? 0 : Math.max(0, (now - start) / 60000)
export const decayedPoints = (points) => points
export async function getGameState() {
  return { status: 'ok', gameStart: Date.now() - 5 * 60000, endedAt: null, limits: DEFAULT_LIMITS }
}
export function subscribeGameState() {
  return () => {}
}`,
          }[name]
          if (!contents) return null
          return { contents, resolveDir: repoRoot, loader: 'js' }
        })
        build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => ({
          contents: compile(await readFile(path, 'utf8'), {
            filename: path,
            generate: 'client',
            css: 'injected',
          }).js.code,
          loader: 'js',
        }))
      },
    },
  ],
})

const assets = new Map(outputFiles.map(({ path, contents }) => [`/${basename(path)}`, contents]))
assets.set('/app.css', await readFile(join(repoRoot, 'src/app.css')))
const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.webp': 'image/webp',
}
const server = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0]
  if (path === '/') {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app.css">
<div id="app"><div id="fixture"></div></div>
<script type="module">
  import * as fixture from '/fixture.js'
  window.fixture = fixture
  window.ready = true
</script>`)
    return
  }
  const body = assets.get(path)
  if (body) res.writeHead(200, { 'content-type': MIME[extname(path)] }).end(body)
  else res.writeHead(404).end('not found')
})
let browser
let failures = 0
const samePosition = (a, b) => Math.abs(a - b) < 0.5
function check(name, value, detail) {
  const ok = !!value
  if (!ok) failures++
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`
  )
}
try {
  await bounded(once(server.listen(0, '127.0.0.1'), 'listening'), 'fixture server')
  const origin = `http://127.0.0.1:${server.address().port}`
  active = 'launching the browser'
  browser = await launcher.launch({ headless: true, timeout: 60_000 })
  const page = await bounded(
    browser.newPage({
      viewport: { width: 320, height: 720 },
      userAgent: 'Mozilla/5.0 (Linux; Android 15) Mobile',
    }),
    'new page',
    30_000
  )
  // Two-core hosts take several seconds to compile the fixture bundle and
  // start each engine; these limits stay far below the watchdog.
  page.setDefaultTimeout(10_000)
  const probe = (name) => {
    active = name
    return bounded(
      page.evaluate((name) => window.fixture[name](), name),
      name
    )
  }
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.addInitScript(() => {
    window.inAppCameraRequests = 0
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          window.inAppCameraRequests++
          throw new DOMException('No camera', 'NotFoundError')
        },
      },
    })
  })
  await page.goto(`${origin}/`)
  await page.waitForFunction(() => window.ready)
  await page.addStyleTag({ content: 'html { font-size: 200% }' })

  const video = await probe('probeVideoProgress')
  check(
    'video progress advances 0→25→60→100',
    JSON.stringify(video.seen.map((s) => s.value)) === JSON.stringify([0, 25, 60, 100]),
    video.seen
  )
  check(
    'percent text tracks the bar',
    video.seen.map((s) => s.percent).join('|') === '0%|25%|60%|100%',
    video.seen.map((s) => s.percent)
  )
  check(
    'video bar is determinate',
    video.seen.every((s) => s.value !== null)
  )
  check(
    'video progress does not move the cancel action',
    video.states.every(
      (state) =>
        samePosition(state.slotHeight, video.idle.slotHeight) &&
        samePosition(state.cancelTop, video.idle.cancelTop)
    ),
    video.states.map(({ cancelTop, slotHeight }) => ({ cancelTop, slotHeight }))
  )
  check(
    'stage label tracks the transfer',
    video.during.stage === 'Uploading video…' || video.during.stage === 'Posting video…',
    video.during.stage
  )
  check(
    'busy state clears after submit',
    video.busyLog.at(-1).active === false,
    video.busyLog.at(-1)
  )
  check('captured video submits unchanged', video.done === true)

  const photo = await probe('probePhotoIndeterminate')
  check('captured photo submits as compressed JPEG', photo.submittedJpeg === true)
  check('photo bar is indeterminate during the PUT', photo.during.indeterminate === true)
  check('photo bar visible', photo.during.barVisible === true)
  check(
    'photo stage names the upload',
    photo.during.stage === 'Uploading photo…',
    photo.during.stage
  )
  check(
    'photo cancel disabled while posting is irreversible',
    photo.during.cancelDisabled === true && photo.during.cancelLabel === 'Posting submission…',
    photo.during.cancelLabel
  )
  check(
    'photo progress does not move the cancel action',
    samePosition(photo.idle.slotHeight, photo.during.slotHeight) &&
      samePosition(photo.idle.cancelTop, photo.during.cancelTop)
  )

  const cancel = await probe('probeCancel')
  check('cancel aborts the upload signal', cancel.aborted === true)
  check(
    'cancel restores the resume action',
    cancel.after.submitLabel.startsWith('Resume video upload'),
    cancel.after.submitLabel
  )
  check('cancel hides the bar', cancel.after.barVisible === false)
  check(
    'cancel keeps the paused stage',
    cancel.after.stage === 'Upload paused.',
    cancel.after.stage
  )
  check('cancel clears busy state', cancel.busyLog.active === false, cancel.busyLog)
  check('cancel is not an error', cancel.error === null, cancel.error)
  check(
    'cancel keeps the slot height',
    samePosition(cancel.during.slotHeight, cancel.after.slotHeight),
    {
      during: cancel.during.slotHeight,
      after: cancel.after.slotHeight,
    }
  )
  check('retry begins at the resumed offset', cancel.resumed.value === 40, cancel.resumed)
  check(
    'failed retry clears the progress bar',
    !cancel.failed.barVisible && cancel.failedError,
    cancel.failed
  )
  check('record again clears the preview and progress', cancel.reset)

  const unmount = await probe('probeUnmount')
  check('unmount aborts tus even at 100% before server acknowledgment', unmount.aborted === true)

  const pickers = await probe('probeDetailPickers')
  const [android, iphone, desktop] = pickers.results
  check(
    'Android uses native capture and iPhone opens the recorder without a video picker',
    android.inputs === 2 &&
      android.clicks.join() === 'image/*,video/*' &&
      iphone.inputs === 1 &&
      iphone.clicks.join() === 'image/*' &&
      android.actions.join() === 'Take a photo,Record video' &&
      iphone.actions.join() === 'Take a selfie,Record video' &&
      android.captures.join() === 'environment,environment' &&
      iphone.captures.join() === 'user' &&
      iphone.iphoneError &&
      iphone.iphoneNoPicker &&
      iphone.noPromptUntilOpen &&
      pickers.inAppRequests === 1,
    [android, iphone]
  )
  check(
    'desktop has normal file pickers and explains the exception',
    desktop.desktopHint &&
      desktop.inputs === 2 &&
      desktop.clicks.join() === 'image/*,video/*' &&
      desktop.captures.every((hint) => hint === null),
    desktop
  )
  check(
    'canceling mobile capture leaves both actions usable',
    android.recovered && iphone.recovered
  )
  check(
    'Android Firefox never opens its library chooser and gives recovery steps',
    pickers.firefoxRecovery
  )
  const recorder = await probe('probeIPhoneRecorder')
  check(
    'iPhone flips before and during one recording with stable audio and video tracks',
    recorder.stable,
    recorder
  )
  check(
    'iPhone starts the prepared recorder inside the record click',
    recorder.startInsideClick && recorder.noEarlyMicrophone,
    recorder
  )
  check(
    'iPhone oversized recording opens mandatory trim and produces an acceptable clip',
    recorder.oversized,
    recorder
  )
  check('iPhone recorder cleanup stops all mock tracks', recorder.cleaned, recorder)
  if (engine === 'chromium') {
    const audio = await bounded(
      page.evaluate(() => window.fixture.probeAudibleTrimFallback()),
      'audible trim fallback',
      30000
    )
    check(
      'trim fallback preserves a decoded audible tone without media-element captureStream',
      audio.source.every((level) => level > 0.01) && audio.output.every((level) => level > 0.01),
      audio
    )
    const synthetic = await bounded(
      page.evaluate(() => window.fixture.probeSyntheticCameraSwitch()),
      'synthetic camera switch',
      30000
    )
    check(
      'real canvas and recorder preserve changing camera frames and decoded tone across a flip',
      synthetic.before[0] > synthetic.before[2] * 2 &&
        synthetic.after[2] > synthetic.after[0] * 2 &&
        synthetic.levels.every((level) => level > 0.01),
      synthetic
    )
  }
  const trimSizeError = await bounded(
    page.evaluate(() => window.fixture.probeTrimSizeErrorWithoutRecorder()),
    'trim size error without recorder',
    30000
  )
  check(
    'trim keeps the over-50MB error when recorder fallback is unavailable',
    trimSizeError.every((message) => /over 50 MB/.test(message)),
    trimSizeError
  )
  const limits = await probe('probeVideoLimits')
  check(
    '60s video is uploaded unchanged',
    limits.acceptedUntrimmed && limits.uploadedOriginal,
    limits
  )
  check(
    '65s capture cannot submit raw, keeps rejection copy, and submits after trimming',
    limits.rawBlocked &&
      limits.firstError === 'That video is 1:05 — please trim it to 60s or less and retry.' &&
      limits.trimmedDuration > 0 &&
      limits.trimmedDuration <= 60,
    limits
  )
  check(
    'over-50MB capture cannot submit and can be discarded',
    limits.sizeBlocked && limits.recovered
  )
  check(
    'underdeclared WebM packet duration cannot be submitted raw',
    limits.underdeclaredBlocked,
    limits
  )
  check('unsupported video is rejected with a recoverable error', limits.unsupportedBlocked, limits)
  check(
    'trim actions fit with a 12px gap at 320px and 200% text',
    limits.inViewport && samePosition(limits.gap, 12),
    limits.gap
  )

  await trimChecks(page, engine, async (name, run) => {
    active = name
    try {
      await bounded(run(), name, 15_000)
      check(name, true)
    } catch (error) {
      check(name, false, error.stack)
    }
  })

  check('no page errors', pageErrors.length === 0, pageErrors)
} finally {
  try {
    if (browser) await bounded(browser.close(), 'browser shutdown', 30_000)
  } finally {
    if (server.listening) {
      await bounded(
        new Promise((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
          server.closeAllConnections()
        }),
        'fixture shutdown',
        15_000
      )
    }
  }
}
clearTimeout(watchdog)
if (failures) {
  console.error(`\n${failures} check(s) failed`)
  process.exitCode = 1
}
