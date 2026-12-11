// Unit tests for src/lib/bugReports.ts (client side): redaction, the
// post-redaction 2000-character boundary (regression: previously truncated),
// and submit payload shaping.
//
// The repo has no JS test runner installed, so this runs via esbuild (already
// in node_modules as a vite dependency) + node's built-in test runner.
// From the repo root:
//
//   ESBUILD=$(ls -d node_modules/.pnpm/esbuild@*/node_modules/esbuild/bin/esbuild | head -1)
//   "$ESBUILD" tests/bugReports.test.ts --bundle --platform=node --format=esm \
//     --alias:./session.svelte="$PWD/tests/__mocks__/session.svelte.ts" \
//     --define:import.meta.env.VITE_BUILD_ID='"test-build"' \
//     --define:import.meta.env.PROD=false \
//     --outfile=node_modules/.cache/bugReports.test.mjs
//   node node_modules/.cache/bugReports.test.mjs
//
// (--alias swaps the Svelte-runes session module for the shared stub; the
// --define flags stand in for Vite's import.meta.env injection.)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clearHostCode, setHostCode, HostOpError } from '../src/lib/host'
import { session } from './__mocks__/session.svelte.ts'
import { prepareBugReport, submitBugReport, type BugReportReceipt } from '../src/lib/bugReports'

function fakeSupabase() {
  const calls: Array<{ body: Record<string, unknown>; headers: Record<string, string> }> = []
  const supabase = {
    functions: {
      invoke: async (
        _name: string,
        opts: { body: Record<string, unknown>; headers: Record<string, string> }
      ) => {
        calls.push(opts)
        return {
          data: {
            ok: true,
            id: opts.body.id,
            createdAt: '2026-12-24T00:00:00Z',
            githubIssueUrl: null,
            githubFailed: false,
          } satisfies BugReportReceipt,
          error: null,
        }
      },
    },
  }
  return { supabase, calls }
}

test('prepareBugReport redacts host code, team code, and labeled code values; normalizes CRLF', () => {
  clearHostCode()
  setHostCode('SECRET-CODE-99')
  session.teamCode = 'TEAM'
  const draft = prepareBugReport(
    'host code: SECRET-CODE-99\r\nTeam code = TEAM\r\njoin code: XXXX broken',
    null
  )
  assert.equal(
    draft.description,
    'host code: [redacted]\n[redacted] code = [redacted]\njoin code: [redacted] broken'
  )
})

test('prepareBugReport redacts the team code embedded in identifiers (adjacent to _ and digits)', () => {
  clearHostCode()
  setHostCode('SECRET-CODE-99')
  session.teamCode = 'SNOW'
  const draft = prepareBugReport('err SNOW_42 / 42SNOW / keep snowy', null)
  assert.equal(draft.description, 'err [redacted]_42 / 42[redacted] / keep snowy')
})

test('prepareBugReport reuses the draft when text is unchanged, new id when changed', () => {
  clearHostCode()
  session.teamCode = null
  const first = prepareBugReport('  same text  ', null)
  assert.equal(prepareBugReport('same text', first), first) // identical object
  const changed = prepareBugReport('different text', first)
  assert.notEqual(changed.id, first.id)
  assert.equal(changed.description, 'different text')
})

test('submitBugReport throws 400 when redaction growth pushes text past 2000 (no silent truncation)', async () => {
  clearHostCode()
  session.teamCode = 'abcd'
  // 1990 + ' abcd' = 1995 chars pre-redaction → 2001 after 'abcd' → '[redacted]'.
  const draft = prepareBugReport('a'.repeat(1990) + ' abcd', null)
  const { supabase, calls } = fakeSupabase()
  await assert.rejects(
    submitBugReport(supabase as never, draft, { screen: 'tasks' }),
    (err: unknown) => {
      assert.ok(err instanceof HostOpError)
      assert.equal((err as HostOpError).status, 400)
      assert.match((err as Error).message, /exceeds 2000 characters after codes are redacted/)
      return true
    }
  )
  assert.equal(calls.length, 0) // nothing sent to the server
})

test('submitBugReport accepts exactly 2000 codepoints after redaction and sends the payload', async () => {
  clearHostCode()
  session.teamCode = 'abcd'
  // 1989 + ' abcd' = 1994 pre-redaction → exactly 2000 after redaction.
  const draft = prepareBugReport('a'.repeat(1989) + ' abcd', null)
  const { supabase, calls } = fakeSupabase()
  const receipt = await submitBugReport(supabase as never, draft, { screen: 'tasks' })
  assert.equal(receipt.ok, true)
  assert.equal(receipt.id, draft.id)
  assert.equal(receipt.githubFailed, false)
  assert.equal(calls.length, 1)
  const body = calls[0].body
  assert.equal(body.action, 'submit-bug-report')
  assert.equal(Array.from(String(body.description)).length, 2000)
  assert.ok(String(body.description).includes('[redacted]'))
  assert.equal(body.screen, 'tasks')
  assert.equal(body.buildId, 'test-build') // import.meta.env.VITE_BUILD_ID, sanitized
})

test('submitBugReport rejects more than 2000 raw codepoints', async () => {
  clearHostCode()
  session.teamCode = null
  const { supabase, calls } = fakeSupabase()
  await assert.rejects(
    submitBugReport(
      supabase as never,
      { id: 'x', description: 'a'.repeat(2001) },
      { screen: 'map' }
    ),
    (err: unknown) => {
      assert.ok(err instanceof HostOpError)
      assert.equal((err as HostOpError).status, 400)
      return true
    }
  )
  assert.equal(calls.length, 0)
})

test('submitBugReport sends taskId only for task_detail screen', async () => {
  clearHostCode()
  session.teamCode = null
  const { supabase, calls } = fakeSupabase()
  const ctx = { taskId: 'task-1', screen: 'tasks' as const }
  await submitBugReport(supabase as never, { id: 'i1', description: 'ok' }, ctx)
  assert.equal(calls[0].body.taskId, null)
  await submitBugReport(
    supabase as never,
    { id: 'i2', description: 'ok' },
    { ...ctx, screen: 'task_detail' }
  )
  assert.equal(calls[1].body.taskId, 'task-1')
})
