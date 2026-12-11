<script lang="ts">
  import { tick } from 'svelte'
  import {
    BUG_REPORT_SCREENS,
    prepareBugReport,
    submitBugReport,
    type BugReportContext,
    type BugReportDraft,
    type BugReportReceipt,
  } from '../lib/bugReports'
  import { HostOpError } from '../lib/host'
  import type { Supabase } from '../lib/supabase'

  let { supabase }: { supabase: Supabase } = $props()
  let dialog: HTMLDialogElement
  let heading: HTMLHeadingElement
  let reference = $state<HTMLInputElement>()
  let trigger: HTMLElement | null = null
  let context = $state<BugReportContext>({ screen: 'join' })
  let description = $state('')
  let attempt: BugReportDraft | null = null
  let sending = $state(false)
  let receipt = $state<BugReportReceipt | null>(null)
  let error = $state('')
  let announcement = $state('')
  let viewportHeight = $state<number>()

  $effect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const resize = () => {
      viewportHeight = viewport.height
    }
    resize()
    viewport.addEventListener('resize', resize)
    return () => viewport.removeEventListener('resize', resize)
  })

  export async function open(snapshot: BugReportContext, opener: HTMLElement) {
    if (dialog.open) return
    if (
      receipt ||
      snapshot.screen !== context.screen ||
      snapshot.taskId !== context.taskId ||
      snapshot.teamId !== context.teamId ||
      snapshot.reporterName !== context.reporterName
    ) {
      description = ''
      attempt = null
    }
    trigger = opener
    context = snapshot
    receipt = null
    error = ''
    announcement = ''
    await tick()
    if (!dialog.open) dialog.showModal()
    heading.focus()
  }

  async function send(event: SubmitEvent) {
    event.preventDefault()
    if (sending || receipt) return
    error = ''
    if (!description.trim() || description.length > 2000) {
      error = 'Enter 1–2000 characters about what went wrong.'
      return
    }
    attempt = prepareBugReport(description, attempt)
    sending = true
    announcement = 'Sending report…'
    try {
      receipt = await submitBugReport(supabase, attempt, context)
      announcement = 'Report saved.'
      await tick()
      heading.focus()
    } catch (e) {
      announcement = ''
      error =
        e instanceof HostOpError && e.status
          ? e.message
          : "Couldn't confirm your report was saved. Check your connection and retry, or tell the game host."
    } finally {
      sending = false
    }
  }

  async function copyReference() {
    if (!receipt) return
    try {
      await navigator.clipboard.writeText(receipt.id)
      announcement = 'Reference copied.'
    } catch {
      reference?.focus()
      reference?.select()
      announcement = 'Reference selected. Use your device’s Copy command.'
    }
  }

  function restoreFocus() {
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    trigger = null
  }
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="report-heading"
  style:--report-height={viewportHeight ? `${viewportHeight}px` : '100dvh'}
  oncancel={(event) => {
    if (sending) event.preventDefault()
  }}
  onclose={restoreFocus}
>
  <h2 id="report-heading" bind:this={heading} tabindex="-1">
    {receipt ? 'Report saved' : 'Report a bug'}
  </h2>
  {#if receipt}
    <p>Share this reference with the host.</p>
    <label for="report-reference">Report reference</label>
    <input id="report-reference" bind:this={reference} readonly value={receipt.id} />
    <button class="btn btn-secondary" type="button" onclick={copyReference}>Copy reference</button>
    <button class="btn btn-primary" type="button" onclick={() => dialog.close()}>
      Back to game
    </button>
  {:else}
    <p class="context">
      {BUG_REPORT_SCREENS[context.screen]}{context.taskTitle ? ` · ${context.taskTitle}` : ''}
    </p>
    <form onsubmit={send}>
      <label for="report-description">What went wrong</label>
      <p id="report-prompt">What did you try, and what happened?</p>
      <textarea
        id="report-description"
        aria-describedby="report-prompt report-privacy"
        bind:value={description}
        required
        maxlength="2000"
        rows="4"
        readonly={sending}></textarea>
      <p id="report-privacy">
        Reports may appear on GitHub. Don’t include codes, private details, or logs.
      </p>
      {#if error}<p class="error-box" role="alert">{error}</p>{/if}
      <button class="btn btn-primary" type="submit" disabled={sending}>
        {sending ? 'Sending…' : error ? 'Retry report' : 'Send report'}
      </button>
      <button
        class="btn btn-secondary"
        type="button"
        disabled={sending}
        onclick={() => dialog.close()}
      >
        Back to game
      </button>
    </form>
  {/if}
  <p class="announcement" role="status">{announcement}</p>
</dialog>

<style>
  dialog {
    color: var(--text);
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 20px;
    width: min(calc(100% - 24px), 440px);
    max-height: calc(var(--report-height) - 24px);
    margin: 12px auto auto;
    padding: 20px;
    overflow: auto;
    overscroll-behavior: contain;
    box-shadow: var(--shadow-md);
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 55%);
  }
  h2 {
    font-size: 1.25rem;
    text-wrap: balance;
  }
  form {
    display: grid;
    gap: 8px;
  }
  label {
    font-weight: 700;
  }
  p {
    margin: 0;
    text-wrap: pretty;
  }
  dialog > p:not(.announcement) {
    margin: 8px 0 12px;
  }
  dialog > .btn {
    margin-top: 8px;
  }
  #report-prompt,
  #report-privacy,
  .context {
    font-size: 0.9rem;
    color: var(--muted);
  }

  textarea,
  input {
    display: block;
    width: 100%;
    font: inherit;
    color: var(--text);
    background: var(--bg);
    border: 2px solid var(--border);
    border-radius: 12px;
    padding: 10px 12px;
  }

  textarea:focus,
  input:focus {
    border-color: var(--green-text);
    outline: none;
    box-shadow: 0 0 0 3px light-dark(rgb(20 83 45 / 0.15), rgb(162 198 174 / 0.25));
  }

  textarea {
    resize: vertical;
    min-height: 96px;
  }
  .btn,
  input {
    min-height: 48px;
  }
  .announcement {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
</style>
