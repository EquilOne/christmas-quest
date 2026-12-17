import { defineConfig, loadEnv } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { relative } from 'node:path'
import { sentryVitePlugin } from '@sentry/bundler-plugins/vite'

function leafletTileAsset() {
  return {
    name: 'leaflet-tile-asset',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!/\/leaflet\/dist\/leaflet-src(?:\.esm)?\.js$/.test(id)) return
      return code.replace(/'data:image\/gif;base64,([^']+)'/, (_, base64) => {
        const ref = this.emitFile({
          type: 'asset',
          name: 'leaflet-empty.gif',
          source: Buffer.from(base64, 'base64'),
        })
        return `import.meta.ROLLUP_FILE_URL_${ref}`
      })
    },
  }
}

function chunkReport() {
  return {
    name: 'chunk-report',
    apply: 'build',
    generateBundle(_, bundle) {
      const entry = []
      const chunks = {}
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue
        if (chunk.isEntry) entry.push(chunk.fileName)
        chunks[chunk.fileName] = {
          imports: chunk.imports,
          dynamicImports: chunk.dynamicImports,
          modules: Object.keys(chunk.modules).map((id) => relative(process.cwd(), id)),
        }
      }
      this.emitFile({
        type: 'asset',
        fileName: '.vite/chunks.json',
        source: JSON.stringify({ entry, chunks }),
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  if (process.env.QUEST_DEPLOY === '1') {
    if (
      !env.VITE_SUPABASE_URL?.trim() ||
      !env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ||
      !env.VITE_SENTRY_DSN?.trim()
    ) {
      throw new Error(
        'Set VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, and VITE_SENTRY_DSN before deploying.'
      )
    }
  }
  const buildId = env.VITE_BUILD_ID || process.env.VITE_BUILD_ID || 'christmas-quest-unknown'
  process.env.VITE_BUILD_ID = buildId
  return {
    base: './',
    plugins: [
      svelte(),
      leafletTileAsset(),
      process.env.QUEST_BUNDLE_REPORT === '1' && chunkReport(),
      sentryVitePlugin({
        org: 'equildev',
        project: 'christmas-quest',
        authToken: env.SENTRY_AUTH_TOKEN,
        release: {
          create: true,
          name: buildId,
        },
      }),
    ],
  }
})
