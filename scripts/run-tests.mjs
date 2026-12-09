// One-shot esbuild bundler + runner for tests/*.test.ts.
// Same approach as run-bug-report-tests.mjs (which stays pinned to the bug
// report suite for its documented command): redirect the Svelte-runes module
// './session.svelte' to the shared stub and inject import.meta.env values,
// then run each bundle with node.
//
// Usage: node scripts/run-tests.mjs [tests/foo.test.ts ...]
//        (no args: every tests/*.test.ts)
import { createRequire } from 'node:module'
import { globSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2).map((p) => resolve(repoRoot, p))
const testFiles = args.length > 0 ? args : globSync(join(repoRoot, 'tests/*.test.ts')).sort()
if (testFiles.length === 0) throw new Error('No test files found')

const require = createRequire(repoRoot + '/package.json')
// esbuild lives under .pnpm (transitive dep of vite) — locate it.
const candidates = globSync(join(repoRoot, 'node_modules/.pnpm/esbuild@*/node_modules/esbuild/lib/main.js'))
if (candidates.length === 0) throw new Error('esbuild not found in node_modules/.pnpm')
const esbuild = await import(candidates[0].replace(/^file:/, ''))

let failed = 0
for (const entry of testFiles) {
  const outfile = join(repoRoot, 'node_modules/.cache', `${basename(entry, '.ts')}.mjs`)
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'warning',
    define: {
      'import.meta.env.VITE_BUILD_ID': '"test-build"',
      'import.meta.env.PROD': 'false',
    },
    plugins: [{
      name: 'stub-svelte-session',
      setup(build) {
        build.onResolve({ filter: /^\.\/session\.svelte$/ }, () => ({
          path: join(repoRoot, 'tests/__mocks__/session.svelte.ts'),
        }))
      },
    }],
  })
  console.log(`▶ ${basename(entry)}`)
  const res = spawnSync(process.execPath, [outfile], { stdio: 'inherit' })
  if (res.status !== 0) failed++
}
if (failed > 0) {
  console.error(`\n${failed} test file(s) failed`)
  process.exit(1)
}
