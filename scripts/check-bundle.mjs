import { globSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = fileURLToPath(new URL('..', import.meta.url))
const dist = resolve(root, process.argv[2] ?? 'dist')
const { entry, chunks } = JSON.parse(readFileSync(join(dist, '.vite/chunks.json'), 'utf8'))
// P-1620: Sentry is loaded after first paint (src/lib/errorReporting.ts), so the
// entry chunk carries the P-1511 payload and nothing of the SDK.
const rawLimit = 410_000
const gzipLimit = 121_000
const svgLimit = 32_000
const deferred = [
  /\/node_modules\/leaflet\//,
  // Mediabunny is a large, lazily imported trim engine: it must stay in its own
  // chunk and out of the initial graph.
  /\/node_modules\/mediabunny\//,
  // Sentry is error reporting, not gameplay: a phone joins and plays before it
  // is ever requested (P-1620).
  /\/node_modules\/@sentry\//,
  /^src\/lib\/sentry-sdk\.ts$/,
  /^src\/lib\/(?:NotificationSettings|NotificationPrompt|web-push)\.(?:svelte|ts)$/,
  ...[
    'Map',
    'Feed',
    'Scoreboard',
    'HostPanel',
    'TeamCard',
    'Draft',
    'CaptainOffer',
    'TaskDetail',
    'VideoTrim',
    // P-1571: the submitted review list is only reachable after a submission,
    // and the entry chunk has no room for it (P-1511 budget). The affordance
    // and the panel keep the same state and fetch out of the entry graph.
    'TriviaReview',
    'TriviaReviewPanel',
    'ReviewAffordance',
  ].map((name) => new RegExp(`^src/screens/${name}\\.svelte(?:\\?|$)`)),
]

const errors = []
const initial = new Set()
function visit(file) {
  if (initial.has(file)) return
  if (!chunks[file]) throw new Error(`Missing emitted chunk metadata: ${file}`)
  initial.add(file)
  for (const dependency of chunks[file].imports) visit(dependency)
}
if (entry.length === 0) throw new Error('No JS entry chunk in build output')
for (const file of entry) visit(file)

for (const pattern of deferred) {
  const owners = Object.entries(chunks).filter(([, chunk]) =>
    chunk.modules.some((id) => pattern.test(id))
  )
  if (!owners.length) errors.push(`Missing deferred module: ${pattern}`)
  for (const [file] of owners) {
    if (initial.has(file)) errors.push(`${file}: initial JS includes ${pattern}`)
  }
}

// Isolation: the trim engine must never be pulled into the capture screen's
// chunk (that would load it with the first video capture, not on trim).
const mediabunny = /\/node_modules\/mediabunny\//
for (const [file, chunk] of Object.entries(chunks)) {
  if (!chunk.modules.some((id) => mediabunny.test(id))) continue
  const mediaScreens = chunk.modules.filter((id) => /^src\/screens\/VideoTrim\.svelte/.test(id))
  if (mediaScreens.length) {
    errors.push(`${file}: Mediabunny is bundled with ${mediaScreens.join(', ')}`)
  }
}

// P-1620: the initial graph may reach Sentry only through import(). A static
// edge would put the SDK back on the first-paint path, which the tests above
// would then catch as a size regression; this names the actual cause.
const dynamic = new Set([...initial].flatMap((file) => chunks[file].dynamicImports ?? []))
const sentryChunks = Object.entries(chunks).filter(([, chunk]) =>
  chunk.modules.some((id) => /\/node_modules\/@sentry\//.test(id))
)
let sentryRaw = 0
let sentryGzip = 0
for (const [file] of sentryChunks) {
  if (dynamic.has(file)) {
    const code = readFileSync(join(dist, file), 'utf8')
    sentryRaw += Buffer.byteLength(code)
    sentryGzip += gzipSync(code).length
    continue
  }
  errors.push(`${file}: Sentry is not dynamically imported from the initial graph`)
}

let raw = 0
let gzip = 0
for (const file of globSync('**/*.{js,mjs}', { cwd: dist }).sort()) {
  const code = readFileSync(join(dist, file), 'utf8')
  const hasAuthSdk = chunks[file]?.modules.some((id) =>
    id.includes('/node_modules/@supabase/auth-js/')
  )
  const checked = hasAuthSdk
    ? code.replace(/data:image\/svg\+xml;utf-8,\$\{[\w$]+\.totp\.qr_code\}/, '')
    : code
  if (/data:image\//i.test(checked)) errors.push(`${file}: inline image data URI`)
  if (initial.has(file)) {
    raw += Buffer.byteLength(code)
    gzip += gzipSync(code).length
  }
}
if (raw > rawLimit || gzip > gzipLimit) {
  errors.push(`Initial JS exceeds ${rawLimit} raw / ${gzipLimit} gzip bytes`)
}

const publicDir = join(root, 'public')
for (const file of globSync('**/*.[sS][vV][gG]', { cwd: publicDir }).sort()) {
  const { size } = statSync(join(publicDir, file))
  if (size > svgLimit) errors.push(`public/${file}: ${size} bytes exceeds ${svgLimit}`)
}

console.log(
  `check-bundle: ${raw}/${rawLimit} raw, ${gzip}/${gzipLimit} gzip bytes of initial JS ` +
    `(deferred Sentry ${sentryRaw} raw / ${sentryGzip} gzip)`
)
for (const error of errors) console.error(error)
if (errors.length) process.exitCode = 1
