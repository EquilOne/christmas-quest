// One-shot esbuild bundler for tests/bugReports.test.ts.
// Redirects the Svelte-runes module './session.svelte' to the shared stub and
// injects import.meta.env values, then runs the bundle with node.
import { createRequire } from 'node:module'
import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const require = createRequire(repoRoot + '/package.json')
// esbuild lives under .pnpm (transitive dep of vite) — locate it.
const { globSync } = await import('node:fs').then((m) => m)
const candidates = globSync(
  join(repoRoot, 'node_modules/.pnpm/esbuild@*/node_modules/esbuild/lib/main.js')
)
if (candidates.length === 0) throw new Error('esbuild not found in node_modules/.pnpm')
const esbuild = await import(candidates[0].replace(/^file:/, ''))

const outfile = join(repoRoot, 'node_modules/.cache/bugReports.test.mjs')
await esbuild.build({
  entryPoints: [join(repoRoot, 'tests/bugReports.test.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  logLevel: 'warning',
  define: {
    'import.meta.env.VITE_BUILD_ID': '"test-build"',
    'import.meta.env.PROD': 'false',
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
const res = spawnSync(process.execPath, [outfile], { stdio: 'inherit' })
process.exit(res.status ?? 1)
