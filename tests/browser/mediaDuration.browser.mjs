// P-1504 browser-level regression gate for videoDurationSeconds (real
// Chromium, real demuxer, real esbuild-bundled helper from src/lib/media.ts).
//
// Run: node tests/browser/mediaDuration.browser.mjs
// Needs: a Chromium binary (CHROME_BIN to override, default `chromium`) and
// ffmpeg (FFMPEG_BIN, default `ffmpeg`).
//
// NOT wired into `pnpm test`: the node test suite must run anywhere node
// runs, while this gate requires a browser binary and ffmpeg on the host —
// same precedent as the SQL suite's standalone harness. Run it manually (or
// on a device lab) whenever the duration logic, muxing, or target browsers
// change.
//
// Cases (generated on the fly into a temp dir, deterministic testsrc input):
//   1. streamed WebM, 30.2s @ 5fps, no Duration element → REJECT with
//      VideoDurationUnverifiedError. This is the motivating case for the
//      reject-uncertain semantics: the removed seek-to-end fallback resolved
//      this exact file to 30s (last block/GOP start), under the true 30.2s
//      end and inside the hard ≤30s gate.
//   2. finite MP4, exactly 30s → RESOLVE with a finite value ≈30.
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { globSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const chromeBin = process.env.CHROME_BIN ?? 'chromium'
const ffmpegBin = process.env.FFMPEG_BIN ?? 'ffmpeg'
const UNVERIFIED = "Video duration can't be verified — please re-record or pick a different clip"

function run(bin, args, opts = {}) {
  return new Promise((resolve_, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts })
    const chunks = []
    p.stdout.on('data', (d) => chunks.push(d))
    p.stderr.on('data', (d) => chunks.push(Buffer.concat([Buffer.from('\n'), d])))
    p.on('close', (code) => {
      const out = Buffer.concat(chunks)
      if (code === 0) resolve_(out)
      else reject(new Error(`${bin} exited ${code}:\n${out.toString()}`))
    })
  })
}

async function generateFixtures(dir) {
  const fx = join(dir, 'fixtures')
  await mkdir(fx)
  // Pipe output forces the matroska muxer into streaming mode: no seekable
  // header rewrite, so no Duration element (same as recorder output).
  await run(ffmpegBin, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=30.2:rate=5',
    '-c:v', 'libvpx', '-b:v', '100k', '-f', 'matroska', 'pipe:1'],
    { cwd: dir }).then((out) => writeFile(join(fx, 'streamed-30p2-5fps.webm'), out))
  // Finite MP4: prefer libx264, fall back to VP9-in-MP4 (no proprietary
  // codec dependency; both decode in Chromium).
  const encoders = await run(ffmpegBin, ['-hide_banner', '-encoders'])
  const mp4Codec = encoders.toString().includes(' libx264 ')
    ? ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']
    : ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p']
  await run(ffmpegBin, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=30:rate=30',
    ...mp4Codec, '-movflags', '+faststart', join(fx, 'finite-30s.mp4')])
}

async function bundleHelper(dir) {
  // Same esbuild location run-tests.mjs uses (transitive dep of vite).
  const esbuildPath = globSync(join(repoRoot, 'node_modules/.pnpm/esbuild@*/node_modules/esbuild/lib/main.js'))[0]
  if (!esbuildPath) throw new Error('esbuild not found in node_modules/.pnpm')
  const esbuild = await import('file://' + resolve(esbuildPath))
  await esbuild.build({
    entryPoints: [join(repoRoot, 'src/lib/media.ts')],
    bundle: true, format: 'esm', platform: 'browser',
    outfile: join(dir, 'helper.mjs'), logLevel: 'warning',
  })
}

const page = `<!doctype html><meta charset="utf-8"><script type="module">
import { videoDurationSeconds } from './helper.mjs'
const CASES = ['streamed-30p2-5fps.webm', 'finite-30s.mp4']
const results = []
for (const name of CASES) {
  const blob = await (await fetch('fixtures/' + name)).blob()
  try {
    const d = await videoDurationSeconds(blob)
    results.push({ name, outcome: 'RESOLVE', duration: String(d) })
  } catch (e) {
    results.push({ name, outcome: 'REJECT', error: e.message })
  }
}
window.__RESULTS = results
</script>`

const expected = [
  { name: 'streamed-30p2-5fps.webm', outcome: 'REJECT', error: UNVERIFIED },
  { name: 'finite-30s.mp4', outcome: 'RESOLVE' },
]

const dir = await mkdtemp(join(os.tmpdir(), 'p1504-browser-'))
try {
  await generateFixtures(dir)
  await bundleHelper(dir)
  await writeFile(join(dir, 'page.html'), page)
  for (const f of ['streamed-30p2-5fps.webm', 'finite-30s.mp4']) {
    await readFile(join(dir, 'fixtures', f)) // throws if generation failed
  }

  const srv = http.createServer((req, res) => {
    const p = join(dir, decodeURIComponent(req.url.split('?')[0]).replace(/^\//, '') || 'page.html')
    readFile(p).then((data) => {
      res.setHeader('Content-Type', p.endsWith('.mjs') ? 'text/javascript' : p.endsWith('.webm') ? 'video/webm' : p.endsWith('.mp4') ? 'video/mp4' : 'text/html')
      res.end(data)
    }, () => { res.statusCode = 404; res.end() })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port

  const userDataDir = join(dir, '.profile')
  const chrome = spawn(chromeBin, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--mute-audio', `--user-data-dir=${userDataDir}`, '--remote-debugging-port=0', 'about:blank',
  ], { stdio: 'ignore' })
  try {
    // --remote-debugging-port=0 picks a free port; Chromium writes it here.
    let cdpPort = null
    for (let i = 0; i < 50 && !cdpPort; i++) {
      await new Promise((r) => setTimeout(r, 200))
      try {
        cdpPort = parseInt((await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8')).split('\n')[0], 10)
      } catch { /* not ready yet */ }
    }
    if (!cdpPort) throw new Error('Chromium did not expose a DevTools port')

    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()
    const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
    await new Promise((r) => { ws.onopen = r })
    let id = 0
    const send = (method, params = {}) => new Promise((resolve_) => {
      const mid = ++id
      const onmsg = (ev) => {
        const m = JSON.parse(ev.data)
        if (m.id === mid) { ws.removeEventListener('message', onmsg); resolve_(m.result) }
      }
      ws.addEventListener('message', onmsg)
      ws.send(JSON.stringify({ id: mid, method, params }))
    })
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/page.html` })

    let raw = null
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 500))
      const check = await send('Runtime.evaluate', { expression: 'window.__RESULTS ? "READY" : "no"', returnByValue: true })
      if (check.result?.value === 'READY') {
        raw = (await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__RESULTS)', returnByValue: true })).result.value
        break
      }
    }
    if (!raw) throw new Error('Timed out waiting for browser results')

    const results = JSON.parse(raw)
    let ok = true
    for (const exp of expected) {
      const got = results.find((r) => r.name === exp.name)
      const pass = got
        && got.outcome === exp.outcome
        && (exp.error === undefined || got.error === exp.error)
        && (exp.outcome !== 'RESOLVE' || (Number.isFinite(Number(got.duration)) && Number(got.duration) > 0 && Number(got.duration) <= 30.5))
      console.log(`${pass ? '✔' : '✖'} ${exp.name}: ${got ? `${got.outcome} ${got.duration ?? got.error}` : 'missing'}`)
      ok = ok && pass
    }
    if (!ok) process.exitCode = 1
  } finally {
    chrome.kill('SIGKILL')
    srv.close()
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
