// Run: node tests/browser/mediaDuration.browser.mjs
// Requires Chromium and ffmpeg with libvpx/libvpx-vp9 (CHROME_BIN and FFMPEG_BIN
// can override the executables). Not part of pnpm test: needs host binaries.
// Set MEDIA_LAB_DIR to the external lab's fixtures directory to run its table too.
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { constants, globSync } from 'node:fs'
import { lstat, mkdtemp, open, rm, readFile, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { compile } from 'svelte/compiler'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const chromeBin = process.env.CHROME_BIN ?? 'chromium'
const ffmpegBin = process.env.FFMPEG_BIN ?? 'ffmpeg'
const unverified = "Video duration can't be verified — please re-record or pick a different clip"
const unreadable = 'Could not read that video — try a different file'
const exec = promisify(execFile)
const ffmpeg = (...args) =>
  exec(ffmpegBin, ['-v', 'error', ...args], {
    encoding: 'buffer',
    maxBuffer: 8 * 1024 * 1024,
    timeout: 30_000,
  })
const dir = await mkdtemp(join(tmpdir(), 'p1504-browser-'))
const routes = new Map()
const expected = new Map()
const fixture = (name, bytes, result) => {
  routes.set(`/fixtures/${name}`, [bytes, name.endsWith('.mp4') ? 'video/mp4' : 'video/webm'])
  expected.set(name, result)
}

async function generateFixtures() {
  const common = ['-c:v', 'libvpx', '-pix_fmt', 'yuv420p', '-f', 'webm']
  const source = (rate) => ['-f', 'lavfi', '-i', `testsrc=size=160x90:rate=${rate}`]
  const streamed = await ffmpeg(...source(5), '-frames:v', '151', ...common, 'pipe:1')
  fixture('streamed-30p2-5fps.webm', streamed.stdout, unverified)

  const mp4 = join(dir, 'finite-30s.mp4')
  await ffmpeg(
    ...source(5),
    '-frames:v',
    '150',
    '-c:v',
    'libvpx-vp9',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    mp4
  )
  fixture('finite-30s.mp4', await readFile(mp4), 30)

  const webm = join(dir, 'actual32.webm')
  await ffmpeg(...source(5), '-frames:v', '160', ...common, webm)
  const bytes = await readFile(webm)
  const durationElement = Buffer.from([0x44, 0x89, 0x88, 0, 0, 0, 0, 0, 0, 0, 0])
  durationElement.writeDoubleBE(32_000, 3)
  const offset = bytes.indexOf(durationElement)
  assert.ok(offset >= 0 && offset < 4096, 'Expected ffmpeg WebM Duration in the header')
  bytes.writeDoubleBE(29_000, offset + 3)
  fixture('header29-actual32.webm', bytes, 29)
}

async function addLabFixtures(root) {
  assert.ok(
    (await lstat(root)).isDirectory(),
    `${root}: expected a fixture directory, not a symlink`
  )
  for (const [name, result] of Object.entries({
    'lowfps-30p2-5fps.webm': unverified,
    'lowfps-32s-0p5fps.webm': unverified,
    'overlap-30s010-streamed.webm': unverified,
    'streamed-60s.webm': unverified,
    'truncated-mid.webm': unverified,
    'normal-30s.webm': 30.008,
    'overlap-30s010-seekable.webm': 30.018,
    'fmp4-30s010.mp4': 30.076667,
    'fmp4-60s.mp4': 60.071667,
    'exact-30s.mp4': 30,
    'overlap-30s010.mp4': 30.01,
    'malformed-magic-only.webm': unreadable,
    'malformed-trunc-head.webm': unreadable,
    'garbage.mp4': unreadable,
  })) {
    const path = join(root, name)
    assert.ok(
      (await lstat(path)).isFile(),
      `${name}: expected a regular fixture file, not a symlink`
    )
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      assert.ok((await file.stat()).isFile(), `${name}: fixture is no longer a regular file`)
      fixture(name, await file.readFile(), result)
    } finally {
      await file.close()
    }
  }
}

function openBrowser(onEvent = () => {}) {
  const chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-dev-shm-usage',
      '--mute-audio',
      ...(process.env.CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
      `--user-data-dir=${join(dir, 'profile')}`,
      '--remote-debugging-pipe',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] }
  )
  const closed = new Promise((resolve) => chrome.once('close', () => resolve(true)))
  const waitForClose = () => Promise.race([closed, delay(5000, false, { ref: false })])
  const pending = new Map()
  let lastId = 0
  let buffer = Buffer.alloc(0)
  let pipeError
  const fail = (e) => {
    pipeError = e
    for (const { reject } of pending.values()) reject(e)
  }
  chrome.on('error', fail)
  chrome.stdio[3].on('error', fail)
  chrome.stdio[4].on('error', fail)
  chrome.stdio[4].on('close', () => fail(new Error('Chromium debugging pipe closed')))
  chrome.stdio[4].on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    for (let end; (end = buffer.indexOf(0)) !== -1;) {
      const { id, result, error, method, params, sessionId } = JSON.parse(
        buffer.subarray(0, end).toString()
      )
      buffer = buffer.subarray(end + 1)
      if (method) {
        onEvent?.(method, params, sessionId)
        continue
      }
      const request = pending.get(id)
      if (error) request?.reject(new Error(error.message))
      else request?.resolve(result)
    }
  })
  return {
    async send(method, params = {}, sessionId) {
      if (pipeError) throw pipeError
      const id = ++lastId
      let timer
      try {
        return await new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject })
          timer = setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 5000)
          chrome.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`)
        })
      } finally {
        clearTimeout(timer)
        pending.delete(id)
      }
    },
    async close() {
      void this.send('Browser.close').catch(() => chrome.kill())
      if (await waitForClose()) return
      chrome.kill('SIGKILL')
      if (await waitForClose()) return
      chrome.stdio[3].destroy()
      chrome.stdio[4].destroy()
      chrome.unref()
      throw new Error('Chromium did not close after SIGKILL')
    },
  }
}

const server = http.createServer((req, res) => {
  const entry = req.method === 'GET' ? routes.get(req.url) : undefined
  if (!entry) return res.writeHead(404).end()
  res.writeHead(200, { 'Content-Type': entry[1] }).end(entry[0])
})
try {
  await generateFixtures()
  if (process.env.MEDIA_LAB_DIR) await addLabFixtures(process.env.MEDIA_LAB_DIR)
  const [path] = globSync(
    join(repo, 'node_modules/.pnpm/esbuild@*/node_modules/esbuild/lib/main.js')
  )
  assert.ok(path, 'Install repository dependencies first')
  const esbuild = await import(pathToFileURL(path).href)
  const define = { 'import.meta.env.VITE_SUPABASE_URL': '"http://127.0.0.1:46150"' }
  const bundle = await esbuild.build({
    entryPoints: [join(repo, 'src/lib/media.ts')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    define,
  })
  routes.set('/helper.mjs', [bundle.outputFiles[0].contents, 'text/javascript'])
  const captureBundle = await esbuild.build({
    entryPoints: [join(repo, 'tests/browser/capture.browser.mjs')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    define,
    loader: { '.webp': 'dataurl' },
    plugins: [
      {
        name: 'capture-component-fixtures',
        setup(build) {
          build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => ({
            contents: compile(await readFile(path, 'utf8'), { filename: path, generate: 'client' })
              .js.code,
          }))
          build.onResolve({ filter: /^\.\.\/lib\/(?:capture|media)$/ }, ({ path, importer }) => {
            if (importer === join(repo, 'src/screens/VideoCapture.svelte')) {
              return { path: path.split('/').at(-1), namespace: 'capture-fixture' }
            }
          })
          build.onLoad({ filter: /.*/, namespace: 'capture-fixture' }, ({ path }) => ({
            contents: `export * from './src/lib/${path}'
            export { ${
              path === 'capture'
                ? 'captureSupported, openCameraPreview, startCameraRecorder, trimVideo'
                : 'videoDurationSeconds'
            } } from './tests/browser/capture.browser.mjs'`,
            resolveDir: repo,
          }))
        },
      },
    ],
  })
  routes.set('/capture.mjs', [captureBundle.outputFiles[0].contents, 'text/javascript'])
  routes.set('/', [
    `<!doctype html><meta charset="utf-8"><script type="module">
    import { MAX_VIDEO_SECONDS, VideoDurationUnverifiedError, videoDurationSeconds } from '/helper.mjs'
    import { probeCapture } from '/capture.mjs'
    window.probeCapture = probeCapture
    window.probe = async (name) => {
      const response = await fetch('/fixtures/' + name)
      if (!response.ok) throw new Error('Fixture fetch failed')
      const blob = await response.blob()
      const start = performance.now()
      try {
        const duration = await videoDurationSeconds(blob)
        return { duration, passesPickedGate: duration <= MAX_VIDEO_SECONDS, ms: Math.round(performance.now() - start) }
      } catch (e) {
        return { error: e.message, unverified: e instanceof VideoDurationUnverifiedError, ms: Math.round(performance.now() - start) }
      }
    }
  </script>`,
    'text/html',
  ])
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  const status = await new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/fixtures/%2e%2e%2fhelper.mjs' }, (res) => {
        res.resume()
        resolve(res.statusCode)
      })
      .on('error', reject)
  })
  assert.equal(status, 404)
  console.log(`TRAVERSAL_PROBE ${status}`)

  const url = `http://127.0.0.1:${port}/`
  let sessionId
  let loaded = false
  const diagnostics = []
  const chrome = openBrowser((method, params, eventSessionId) => {
    if (sessionId && eventSessionId !== sessionId) return
    if (method === 'Page.loadEventFired') loaded = true
    if (method === 'Runtime.exceptionThrown') {
      const { exception, text } = params.exceptionDetails
      diagnostics.push(exception?.description ?? text)
    }
    if (method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(params.type)) {
      diagnostics.push(params.args.map((arg) => arg.description ?? arg.value).join(' '))
    }
  })
  try {
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' })
    const session = await chrome.send('Target.attachToTarget', { targetId, flatten: true })
    sessionId = session.sessionId
    await chrome.send('Page.enable', {}, sessionId)
    await chrome.send('Runtime.enable', {}, sessionId)
    loaded = false
    const { errorText } = await chrome.send('Page.navigate', { url }, sessionId)
    assert.ok(!errorText, `Fixture navigation failed: ${errorText}`)
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await chrome.send(
        'Runtime.evaluate',
        {
          expression,
          awaitPromise: true,
          returnByValue: true,
        },
        sessionId
      )
      if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text)
      return result.value
    }
    let ready = false
    for (let i = 0; i < 50 && !ready; i++) {
      ready =
        loaded &&
        (await evaluate(
          'document.readyState === "complete" && typeof window.probe === "function" && typeof window.probeCapture === "function"'
        ))
      if (!ready) await delay(100)
    }
    if (!ready) {
      const state = await evaluate(`(async () => ({
        url: location.href,
        readyState: document.readyState,
        probe: typeof window.probe,
        probeCapture: typeof window.probeCapture,
        modules: await Promise.all(['/helper.mjs', '/capture.mjs'].map(async (path) => {
          try {
            const response = await fetch(path, { signal: AbortSignal.timeout(1000) })
            return [path, response.status, response.headers.get('content-type')]
          } catch (error) {
            return [path, error.message]
          }
        }))
      }))()`).catch((error) => ({ error: error.message }))
      throw new Error(
        `Browser did not load the fixture page: ${JSON.stringify({ loaded, state, diagnostics })}`
      )
    }
    for (const [name, wanted] of expected) {
      const result = await evaluate(`window.probe(${JSON.stringify(name)})`)
      if (typeof wanted === 'number') {
        const tolerance = name === 'finite-30s.mp4' ? 0.1 : 0.001
        assert.ok(
          Number.isFinite(result.duration) && Math.abs(result.duration - wanted) <= tolerance,
          `${name}: expected ${wanted} ± ${tolerance}, received ${JSON.stringify(result)}`
        )
      } else {
        assert.equal(result.error, wanted, name)
        assert.equal(result.unverified, wanted === unverified, name)
      }
      const residual = name === 'header29-actual32.webm'
      const passesGate = residual || name === 'finite-30s.mp4' || name === 'exact-30s.mp4'
      if (passesGate) assert.equal(result.passesPickedGate, true, name)
      console.log(
        `${name}: ${result.error ? `REJECT ${result.error}` : `RESOLVE ${result.duration}`} (${result.ms}ms)${passesGate ? ' [passesPickedGate=true]' : ''}${residual ? ' [documented 29s header / 32s packets residual]' : ''}`
      )
    }
    for (const [elapsed, metadata, want, trimRange] of [
      [32, 29, 'trimmed', [0, 30]],
      [8, null, 'trimmed', [0, 8]],
      [8, 8, 'raw', null],
    ]) {
      const label = `capture elapsed=${elapsed}s metadata=${metadata ?? 'unverified'}`
      const result = await evaluate(`window.probeCapture(${elapsed}, ${metadata})`)
      assert.deepEqual(result, { delivered: [want], trimRange, error: null }, label)
      console.log(
        `${label}: ondone delivered ${want}${trimRange ? ` (${trimRange.join('–')}s)` : ''}`
      )
    }
  } finally {
    await chrome.close()
  }
} finally {
  server.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
}
