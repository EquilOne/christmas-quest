#!/usr/bin/env node
// Trivia seed (P-1519): the question set is posted to reset_trivia(p_questions),
// which validates the whole payload FIRST (exactly 12 questions, ordinal 1..12 in
// order, 2–6 options, answer ∈ options) and only then replaces the questions +
// answer keys and wipes the onboarding chain (attempts, offers, draft state) in
// ONE transaction. The answers travel in the same checked-in file — a spoiler
// risk in the repo, accepted for a family party — but they NEVER leave SQL at
// runtime: the key table is RLS deny-all with no anon grant.
//
// The payload is then saved to public.game_setup via store_setup (with a null
// game, so the stored game config is preserved), so a full reset from the host
// panel reopens this exact question cycle.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/seed-trivia.mjs
//
// Source of truth, in order:
//   1. TRIVIA_CONFIG_JSON env — a JSON string, or a path to a JSON file
//      (overriding the checked-in file)
//   2. config/trivia.json — the Dec 23 event questions, checked in
//
// Requires the service-role key; never commit it. Postgres errors print
// message, detail, and hint, then exit 1.

import { readFileSync } from 'node:fs'

export async function seedTrivia(definition, { baseUrl, apiKey, transport } = {}) {
  if (definition == null || typeof definition !== 'object' || Array.isArray(definition)) {
    return {
      ok: false,
      error: {
        message:
          'The trivia definition must be a JSON object like {"questions": [...]}. Nothing was reset.',
      },
    }
  }
  const post =
    transport ??
    (async (path, headers, body) =>
      fetch(`${baseUrl.replace(/\/$/, '')}${path}`, {
        method: 'POST',
        headers: {
          apikey: apiKey,
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }))
  const res = await post('/rest/v1/rpc/reset_trivia', undefined, {
    p_questions: definition,
  })
  const text = await res.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    return {
      ok: false,
      error: { message: `Non-JSON response: HTTP ${res.status} ${text.slice(0, 200)}` },
    }
  }
  if (!res.ok) {
    return {
      ok: false,
      error: {
        message: body?.message ?? `HTTP ${res.status}`,
        details: body?.details,
        hint: body?.hint,
      },
    }
  }
  // Snapshot the payload for reset_stored_game. p_game stays null so the
  // stored game config is preserved (only the questions are replaced).
  const stored = await post('/rest/v1/rpc/store_setup', undefined, {
    p_game: null,
    p_trivia: definition,
  })
  if (!stored.ok) {
    const storeText = await stored.text()
    let storeBody = null
    try {
      storeBody = storeText ? JSON.parse(storeText) : null
    } catch {
      storeBody = null
    }
    return {
      ok: false,
      error: {
        message: `Trivia seeding succeeded, but saving the setup snapshot failed: ${storeBody?.message ?? `HTTP ${stored.status}`}`,
        details: storeBody?.details,
        hint: storeBody?.hint,
      },
    }
  }
  return { ok: true, counts: body }
}

// Main block: skip when bundled for tests (run-tests.mjs defines the marker).
// globalThis (not a local const) so the esbuild define can rewrite it.
import { pathToFileURL } from 'node:url'
const isMain =
  !globalThis.TEST_BUNDLED &&
  !!process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const url = process.env.SUPABASE_URL ?? ''
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_KEY ?? ''
  if (!url || !key) {
    console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see header comment).')
    process.exit(1)
  }

  let definition
  try {
    const env = process.env.TRIVIA_CONFIG_JSON
    definition = env
      ? /^\{/.test(env.trim())
        ? JSON.parse(env)
        : JSON.parse(readFileSync(env, 'utf8'))
      : JSON.parse(readFileSync(new URL('../config/trivia.json', import.meta.url), 'utf8'))
  } catch (e) {
    console.error(`SEED ERROR: could not load the trivia definition — ${e.message}`)
    process.exit(1)
  }

  const result = await seedTrivia(definition, { baseUrl: url, apiKey: key })
  if (!result.ok) {
    console.error(`SEED ERROR: ${result.error.message}`)
    if (result.error.details) console.error(`DETAIL: ${result.error.details}`)
    if (result.error.hint) console.error(`HINT: ${result.error.hint}`)
    process.exit(1)
  }
  const c = result.counts ?? {}
  console.log(
    `Trivia seed complete (reset) — questions: ${c.questions ?? 0}. ` +
      `Source: ${process.env.TRIVIA_CONFIG_JSON ? 'TRIVIA_CONFIG_JSON' : 'config/trivia.json'}`
  )
}
