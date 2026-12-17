<script lang="ts">
  import type { Supabase } from '../../lib/supabase'
  import {
    archiveMedia,
    exportResults,
    acknowledgeResultsExport,
    mediaZip,
    HostOpError,
  } from '../../lib/host'
  import { downloadResults } from '../../lib/results'
  import {
    archivedFilename,
    archivedMediaUrl,
    archivedMediaZipUrl,
    formatBytes,
    isArchivedVideo,
    saveArchive,
    type MediaArchiveResult,
  } from '../../lib/mediaArchive'
  import type { HostCtx, HostOps } from './context'

  // P-1567: one tap for the post-game dump. The host ticks what they want and
  // presses Download once: JSON results go through the P-1526 protocol
  // (export → download → acknowledge), and Media sweeps the evidence buckets
  // into a dated folder (P-1566) then saves that folder as ONE zip (P-1611).
  // Both steps report separately — a media hiccup never blocks the results
  // export or its acknowledgement, and vice versa.
  let {
    supabase,
    ctx,
    wrap,
    onexported,
    clockRunning = false,
  }: {
    supabase: Supabase
    ctx: HostCtx
    wrap: HostOps['wrap']
    /** Fires after an acknowledged results download (the reset guard is met). */
    onexported?: (() => void) | null
    /** The game clock is running: media must not be moved mid-game (P-1566). */
    clockRunning?: boolean
  } = $props()

  let includeResults = $state(true)
  let includeMedia = $state(true)
  let progress = $state<string | null>(null)
  let notes = $state<string[]>([])
  let problems = $state<string[]>([])
  let media = $state<MediaArchiveResult | null>(null)

  // Sweeping moves every evidence blob out of the live paths, which breaks
  // every feed and task URL for the rest of the game — so the option is off
  // until the clock stops (the server refuses it too).
  const mediaAvailable = $derived(!clockRunning)
  const wantsMedia = $derived(includeMedia && mediaAvailable)
  const nothingSelected = $derived(!includeResults && !wantsMedia)

  function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
  }

  // A stale host code must re-gate the panel (wrap's 401 path), so that one
  // keeps propagating; everything else is reported in place.
  function rethrowAuth(error: unknown): void {
    if (error instanceof HostOpError && error.status === 401) throw error
  }

  async function downloadResultsStep(): Promise<void> {
    const doc = await exportResults(supabase)
    // Hand the file to the browser BEFORE acknowledging: the guard only
    // counts an archive the host actually received (P-1526).
    const name = downloadResults(doc)
    await acknowledgeResultsExport(supabase, doc.fingerprint)
    notes.push(
      doc.scoreboard
        ? `Results saved to ${name}.`
        : `Results saved to ${name}, but the standings could not be computed.`
    )
    onexported?.()
  }

  async function downloadMediaStep(): Promise<void> {
    progress = 'Archiving media…'
    const sweep = await archiveMedia(supabase)
    media = sweep
    if (sweep.failed.length) {
      problems.push(`${sweep.failed.length} media file(s) could not be archived and stay in place.`)
    }
    if (!sweep.folder || !sweep.files.length) {
      notes.push(
        sweep.failed.length
          ? 'No media was archived — the files above stay where they are.'
          : 'No media has been uploaded yet.'
      )
      return
    }
    if (sweep.moved) notes.push(`${sweep.moved} file(s) archived to ${sweep.folder}.`)
    // P-1611: ONE download. The zip is streamed by the edge function, so the
    // phone never buffers it and never sees a prompt per file. Planning it
    // first keeps a broken archive out of the navigation.
    progress = 'Preparing one archive…'
    const plan = await mediaZip(supabase, sweep.folder)
    if (plan.failed.length) {
      problems.push(`${plan.failed.length} archived folder(s) could not be read into the zip.`)
    }
    const bytes = plan.files.reduce<number | null>(
      (total, file) => (total == null || file.size == null ? null : total + file.size),
      0
    )
    const size = bytes == null ? '' : `, ${formatBytes(bytes)}`
    saveArchive(
      archivedMediaZipUrl(import.meta.env.VITE_SUPABASE_URL ?? '', plan.folder),
      plan.filename
    )
    notes.push(
      `One download for the whole archive: ${plan.filename} (${plan.files.length} file(s)${size}).`
    )
  }

  function download(): void {
    if (nothingSelected) return
    void wrap(async () => {
      notes = []
      problems = []
      progress = null
      if (includeResults) {
        try {
          await downloadResultsStep()
        } catch (e) {
          rethrowAuth(e)
          problems.push(`Results: ${message(e)}`)
        }
      }
      if (wantsMedia) {
        try {
          await downloadMediaStep()
        } catch (e) {
          rethrowAuth(e)
          problems.push(`Media: ${message(e)}`)
        } finally {
          progress = null
        }
      }
      progress = null
    })()
  }
</script>

<div class="export-options">
  <label class="export-option">
    <input type="checkbox" bind:checked={includeMedia} disabled={ctx.busy || !mediaAvailable} />
    Media
  </label>
  <label class="export-option">
    <input type="checkbox" bind:checked={includeResults} disabled={ctx.busy} />
    JSON
  </label>
</div>
<button
  class="btn btn-sm btn-secondary"
  type="button"
  disabled={ctx.busy || nothingSelected}
  onclick={download}
>
  Download
</button>
{#if mediaAvailable}
  <p class="muted tiny">
    Media sweeps every photo and video into one dated folder, then saves it here as a single zip.
  </p>
{:else}
  <p class="muted tiny">
    Media: available after the game ends — archiving moves the game's photos and videos out of the
    live feed.
  </p>
{/if}

{#if progress}<p class="muted tiny" role="status">{progress}</p>{/if}
{#each notes as note}<p class="notice" role="status">{note}</p>{/each}
{#each problems as problem}<p class="error-box">{problem}</p>{/each}

{#if media?.files.length}
  <p class="muted tiny">
    One download holds the whole archive. Individual files are listed below if you need one on its
    own. Archived in {media.folder ?? 'the archive folder'}.
  </p>
  <details class="media-list">
    <summary class="muted tiny">{media.files.length} media file(s)</summary>
    <ul>
      {#each media.files as file (file.bucket + file.path)}
        <li>
          <a
            href={archivedMediaUrl(supabase, file)}
            target="_blank"
            rel="noopener noreferrer"
            download={archivedFilename(file.path, file.contentType)}
          >
            {archivedFilename(file.path, file.contentType)}{isArchivedVideo(file) ? ' (video)' : ''}
          </a>
          <span class="muted tiny">{formatBytes(file.size)}</span>
        </li>
      {/each}
    </ul>
  </details>
{/if}

<style>
  .export-options {
    display: flex;
    gap: 14px;
    flex-wrap: wrap;
    margin-block: 0.25rem 0.5rem;
  }

  .export-option {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    min-height: 44px;
    font-weight: 700;
  }

  .export-option input {
    width: 1.15em;
    height: 1.15em;
    min-height: 0;
    padding: 0;
    margin: 0;
  }

  .media-list ul {
    margin: 0.4rem 0 0;
    padding-inline-start: 1.1rem;
    display: grid;
    gap: 0.3rem;
  }

  .media-list a {
    overflow-wrap: anywhere;
  }
</style>
