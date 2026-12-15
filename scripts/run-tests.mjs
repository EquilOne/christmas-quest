// Usage: node scripts/run-tests.mjs [tests/foo.test.ts ...]
//        (no args: every tests/*.test.ts)
import { globSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { promisify } from 'node:util'
import { build } from 'esbuild'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2).map((p) => resolve(repoRoot, p))
const testFiles = args.length > 0 ? args : globSync(join(repoRoot, 'tests/*.test.ts')).sort()
if (testFiles.length === 0) throw new Error('No test files found')

const cache = join(repoRoot, 'node_modules/.cache')
mkdirSync(cache, { recursive: true })
const outdir = mkdtempSync(join(cache, 'unit-'))
const run = promisify(execFile)

try {
  await build({
    entryPoints: testFiles.map((entry, index) => ({ in: entry, out: String(index) })),
    bundle: true,
    platform: 'node',
    format: 'esm',
    external: ['tus-js-client'],
    outdir,
    outExtension: { '.js': '.mjs' },
    logLevel: 'warning',
    define: {
      'import.meta.env.VITE_BUILD_ID': '"test-build"',
      'import.meta.env.PROD': 'false',
      'import.meta.env.TEST_REPO_ROOT': JSON.stringify(repoRoot),
      'import.meta.env.VITE_SUPABASE_URL': '"http://127.0.0.1:46150"',
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '"fixture-anon-key"',
      // The web-push module reads the key at import time; no test configures it.
      'import.meta.env.VITE_VAPID_PUBLIC_KEY': 'undefined',
      'globalThis.TEST_BUNDLED': 'true',
    },
    plugins: [
      {
        name: 'stub-svelte-session',
        setup(build) {
          build.onResolve({ filter: /^\.\/session\.svelte$/ }, () => ({
            path: join(repoRoot, 'tests/__mocks__/session.svelte.ts'),
          }))
        },
      },
    ],
  })

  let next = 0
  const results = new Array(testFiles.length)
  await Promise.all(
    Array.from({ length: Math.min(availableParallelism(), testFiles.length) }, async () => {
      while (next < testFiles.length) {
        const index = next++
        try {
          results[index] = await run(process.execPath, [join(outdir, `${index}.mjs`)], {
            cwd: repoRoot,
          })
        } catch (error) {
          results[index] = { ...error, failure: error.message }
        }
      }
    })
  )

  let failed = 0
  for (const [index, result] of results.entries()) {
    console.log(`▶ ${relative(repoRoot, testFiles[index])}`)
    if (result.stdout) process.stdout.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
    if (!result.failure) continue
    if (!result.stderr) console.error(result.failure)
    failed++
  }
  if (failed) {
    console.error(`\n${failed} test file(s) failed`)
    process.exitCode = 1
  }
} finally {
  rmSync(outdir, { recursive: true, force: true })
}
