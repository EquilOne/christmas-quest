import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'

const root = fileURLToPath(new URL('..', import.meta.url))
const {
  values: { fast, json },
} = parseArgs({ options: { fast: { type: 'boolean' }, json: { type: 'boolean' } } })
const run = promisify(execFile)
const cache = join(root, 'node_modules/.cache')
mkdirSync(cache, { recursive: true })
const dist = mkdtempSync(join(cache, 'verify-'))
const start = performance.now()

function skipped(name, reason) {
  return { name, status: 'skip', ms: 0, reason }
}

async function lane(name, [command, ...args], { after, env, full = false } = {}) {
  if (full && fast) return skipped(name, 'fast mode')
  if (after && (await after).status !== 'pass') return skipped(name, 'build failed')
  const started = performance.now()
  try {
    await run(command, args, {
      cwd: root,
      env: { ...process.env, NO_COLOR: '1', ...env },
      maxBuffer: 8 * 1024 * 1024,
    })
    return { name, status: 'pass', ms: Math.round(performance.now() - started) }
  } catch (error) {
    return {
      name,
      status: 'fail',
      ms: Math.round(performance.now() - started),
      output:
        [error.stdout?.trim(), error.stderr?.trim()].filter(Boolean).join('\n') || error.message,
    }
  }
}

const build = lane('build', ['pnpm', 'build', '--outDir', dist], {
  env: {
    QUEST_DEPLOY: '0',
    QUEST_BUNDLE_REPORT: '1',
    VITE_SUPABASE_URL: 'http://127.0.0.1:46150',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'verify-fixture',
    // The shared dist doubles as the push-prompt suite's keyless mount
    // (QUEST_TEST_DIST), so a VAPID key in .env must not leak into it.
    VITE_VAPID_PUBLIC_KEY: '',
  },
})
const edge = [
  'supabase/functions/host-op',
  'supabase/functions/frostbyte',
  'supabase/functions/push-notify',
]
const denoConfig = ['--config', 'supabase/functions/deno.json']

try {
  const lanes = await Promise.all([
    lane('svelte-check', ['pnpm', 'check']),
    build,
    lane('identity', ['node', 'scripts/check-identity.mjs']),
    lane('contracts', ['node', 'scripts/check-contracts.mjs', '--static-only']),
    lane('bundle', ['node', 'scripts/check-bundle.mjs', dist], { after: build }),
    lane('knip', ['pnpm', 'exec', 'knip', '--check-suppressions']),
    lane('prettier', ['pnpm', 'exec', 'prettier', '--check', '.']),
    lane('unit', ['node', 'scripts/run-tests.mjs']),
    lane('deno-check', [
      'deno',
      'check',
      ...denoConfig,
      '--no-lock',
      ...edge.map((dir) => `${dir}/index.ts`),
    ]),
    lane('deno-lint', ['deno', 'lint', ...edge]),
    lane('deno-tests', ['deno', 'test', '-A', ...denoConfig, '--no-lock', ...edge]),
    lane('sql', ['bash', 'tests/run-sql.sh'], { full: true }),
    lane('browser', ['node', 'tests/browser/shell-touch-regression.mjs'], {
      after: build,
      env: { QUEST_TEST_DIST: dist },
      full: true,
    }),
    lane('browser-ballot', ['node', 'tests/browser/ballot.browser.mjs'], {
      after: build,
      env: { QUEST_TEST_DIST: dist },
      full: true,
    }),
    lane('browser-scoring', ['node', 'tests/browser/scoring.browser.mjs'], {
      after: build,
      env: { QUEST_TEST_DIST: dist },
      full: true,
    }),
    lane('browser-push-prompt', ['node', 'tests/browser/push-prompt.browser.mjs'], {
      after: build,
      env: { QUEST_TEST_DIST: dist },
      full: true,
    }),
    lane('browser-flagged-viewer', ['node', 'tests/browser/flagged-viewer.browser.mjs'], {
      after: build,
      env: { QUEST_TEST_DIST: dist },
      full: true,
    }),
    lane('browser-host-code', ['node', 'tests/browser/host-code.browser.mjs'], {
      after: build,
      env: { QUEST_TEST_DIST: dist },
      full: true,
    }),
    ...['chromium', 'firefox'].map((engine) =>
      lane(`browser-media-${engine}`, ['node', 'tests/browser/mediaProgress.browser.mjs', engine], {
        full: true,
      })
    ),
  ])
  const ok = lanes.every(({ status }) => status !== 'fail')
  const ms = Math.round(performance.now() - start)
  const mode = fast ? 'fast' : 'full'

  if (json) {
    console.log(JSON.stringify({ mode, ok, ms, lanes }))
  } else {
    for (const { name, output } of lanes) {
      if (output) console.error(`\n${name}:\n${output}`)
    }
    for (const result of lanes) {
      console.log(
        `${result.status.toUpperCase().padEnd(4)} ${result.name}: ${result.reason ?? `${result.ms} ms`}`
      )
    }
    console.log(`verify (${mode}): ${ok ? 'PASS' : 'FAIL'} (${ms} ms)`)
  }
  if (!ok) process.exitCode = 1
} finally {
  rmSync(dist, { recursive: true, force: true })
}
