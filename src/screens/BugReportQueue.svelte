<script lang="ts">
  import { onMount } from 'svelte'
  import {
    BUG_REPORT_SCREENS,
    listBugReports,
    retryBugReportGithub,
    triageBugReport,
    type BugReportCursor,
    type BugReportRow,
    type BugReportStatus,
  } from '../lib/bugReports'
  import type { Supabase } from '../lib/supabase'

  let {
    supabase,
    taskLabel,
    teamLabel,
  }: {
    supabase: Supabase
    taskLabel: (id: string) => string
    teamLabel: (id: string) => string
  } = $props()

  const filters = { new: 'New', resolved: 'Resolved', dismissed: 'Dismissed' } as const
  const statuses = Object.keys(filters) as BugReportStatus[]
  let status = $state<BugReportStatus>('new')
  let rows = $state<BugReportRow[]>([])
  let nextCursor = $state<BugReportCursor | null>(null)
  let newCount = $state<number | null>(null)
  let loading = $state(false)
  let pendingId = $state<string | null>(null)
  let loadError = $state('')
  let rowErrors = $state<Record<string, string>>({})
  let notice = $state('')
  const busy = $derived(loading || pendingId !== null)
  const formatDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

  async function load(cursor: BugReportCursor | null = null) {
    if (busy) return
    loading = true
    loadError = ''
    try {
      const page = await listBugReports(supabase, status, cursor)
      rows = cursor ? [...rows, ...page.rows] : page.rows
      newCount = page.newCount
      nextCursor = page.nextCursor
    } catch (e) {
      loadError = e instanceof Error ? e.message : "Couldn't load bug reports. Try again."
    } finally {
      loading = false
    }
  }

  onMount(() => {
    void load()
  })

  function filter(next: BugReportStatus) {
    if (busy || status === next) return
    status = next
    rows = []
    nextCursor = null
    notice = ''
    void load()
  }

  async function changeReport(id: string, action: Exclude<BugReportStatus, 'new'> | 'retry') {
    if (busy) return
    pendingId = id
    rowErrors[id] = ''
    notice = ''
    try {
      if (action === 'retry') {
        const delivery = await retryBugReportGithub(supabase, id)
        rows = rows.map((row) => (row.id === id ? { ...row, ...delivery } : row))
        notice = 'GitHub issue created.'
      } else {
        newCount = await triageBugReport(supabase, id, action)
        rows = rows.filter((row) => row.id !== id)
        notice = `Report ${action}.`
      }
    } catch (e) {
      rowErrors[id] = e instanceof Error ? e.message : "Couldn't update the report. Try again."
    } finally {
      pendingId = null
    }
  }
</script>

<section class="card queue" aria-labelledby="bug-reports-heading">
  <div class="queue-header">
    <h2 id="bug-reports-heading">Bug reports{newCount !== null ? ` · ${newCount} new` : ''}</h2>
    <button class="btn btn-secondary" type="button" disabled={busy} onclick={() => load()}>
      Refresh
    </button>
  </div>
  <div class="filters" role="group" aria-label="Bug report status">
    {#each statuses as option (option)}
      <button
        class="btn"
        class:btn-primary={status === option}
        class:btn-secondary={status !== option}
        type="button"
        aria-pressed={status === option}
        disabled={busy}
        onclick={() => filter(option)}
      >
        {filters[option]}
      </button>
    {/each}
  </div>
  <div role="status">
    {#if loading}<p>Loading bug reports…</p>
    {:else if notice}<p>{notice}</p>{/if}
  </div>
  {#if loadError}<p class="error-box" role="alert">{loadError}</p>{/if}
  {#if !loading && !loadError && rows.length === 0 && !nextCursor}
    <p class="muted">No {status} reports.</p>
  {/if}
  {#each rows as report (report.id)}
    <article class="report">
      <h3>{BUG_REPORT_SCREENS[report.screen]}</h3>
      <time datetime={report.created_at}>{formatDate.format(new Date(report.created_at))}</time>
      {#if report.task_id}<p>Task: {taskLabel(report.task_id)}</p>{/if}
      <p class="description">{report.description}</p>
      <p class="metadata">
        {report.reporter_name ?? 'Anonymous'}{report.team_id
          ? ` · ${teamLabel(report.team_id)}`
          : ' · Unassigned'}{report.build_id ? ` · Build ${report.build_id}` : ''}
      </p>
      <p class="metadata">Ref: {report.id} · GitHub ref: {report.ref}</p>
      {#if report.github_issue_url}
        <a href={report.github_issue_url} target="_blank" rel="noopener noreferrer">
          GitHub issue #{report.github_issue_number}
        </a>
      {:else if report.github_status === 'sending'}
        <p>GitHub delivery unconfirmed. Refresh, or search GitHub for the GitHub ref above.</p>
      {:else if report.github_status === 'failed' || report.github_status === 'pending'}
        {#if report.github_status === 'failed'}
          <p>GitHub delivery failed. Check GitHub for the GitHub ref above before retrying.</p>
        {/if}
        <button
          class="btn btn-secondary"
          type="button"
          disabled={busy}
          onclick={() => changeReport(report.id, 'retry')}
        >
          {report.github_status === 'failed' ? 'Retry GitHub' : 'Send to GitHub'}
        </button>
      {/if}
      {#if rowErrors[report.id]}<p class="error-box" role="alert">{rowErrors[report.id]}</p>{/if}
      {#if status === 'new'}
        <div class="actions">
          <button
            class="btn btn-secondary"
            type="button"
            disabled={busy}
            onclick={() => changeReport(report.id, 'resolved')}
          >
            Resolve
          </button>
          <button
            class="btn btn-danger"
            type="button"
            disabled={busy}
            onclick={() => changeReport(report.id, 'dismissed')}
          >
            Dismiss
          </button>
        </div>
      {/if}
    </article>
  {/each}
  {#if nextCursor}
    <button
      class="btn btn-secondary"
      type="button"
      disabled={busy}
      onclick={() => load(nextCursor)}
    >
      Load more
    </button>
  {/if}
</section>

<style>
  .queue,
  .report {
    display: grid;
    gap: 8px;
  }
  .queue-header,
  .filters,
  .actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .queue-header {
    justify-content: space-between;
  }
  .queue-header .btn {
    width: auto;
  }
  .report {
    border-top: 1px solid var(--border);
    padding-top: 12px;
    overflow-wrap: anywhere;
  }
  h3 {
    font-size: 1rem;
  }
  p {
    margin: 0;
    text-wrap: pretty;
  }
  .metadata,
  time {
    font-size: 0.85rem;
    color: var(--muted);
  }
  .description {
    white-space: pre-wrap;
    overflow-wrap: break-word;
  }
  .btn {
    min-height: 48px;
    padding: 4px 8px;
    font-size: 0.9rem;
  }
  .btn:disabled {
    opacity: 0.65;
    cursor: default;
  }
  a {
    display: inline-flex;
    align-items: center;
    min-height: var(--target-size);
    justify-self: start;
    color: var(--green-text);
    border-radius: 8px;
  }
</style>
