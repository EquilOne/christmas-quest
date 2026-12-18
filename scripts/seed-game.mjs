#!/usr/bin/env node
// Seed = reset (P-1517): the game definition is posted to reset_game(p_setup),
// which rebuilds teams/categories/tasks/bonuses in ONE transaction — setup
// AND scoring data are wiped first (fresh database is the only supported
// state; rehearsal data is disposable). People are never seeded — players
// join themselves at runtime. Vote bonuses reference their task by
// config.taskTitle; reset_game resolves it to task_id inside SQL.
//
// The same payload is then saved to public.game_setup via store_setup, so the
// host panel's single "Reset game" control can rebuild the game from this
// config later (reset_stored_game). The stored copy is the payload exactly as
// posted (mascot_key values already resolved), so names, mascots, and colors
// return byte-for-byte on every stored reset.
//
// P-1526: reset_game refuses to destroy a game that ended without an
// exported result. Pass --force (or GAME_RESET_FORCE=1) to override.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/seed-game.mjs [--force]
//
// Source of truth, in order:
//   1. GAME_CONFIG_JSON env — a JSON string, or a path to a JSON file
//      (overriding the checked-in file)
//   2. config/game.json — the Dec 23 event data, checked in
//
// Requires the service-role key; never commit it. Postgres errors print
// message, detail, and hint, then exit 1.

import { readFileSync } from 'node:fs'
import {
  isTeamMascot,
  MIN_TEAMS,
  nextTeamMascot,
  TEAM_MASCOT_LABELS,
} from '../supabase/functions/_shared/team-identity.ts'
import { seedTrivia } from './seed-trivia.mjs'

export async function seedGame(definition, { baseUrl, apiKey, force = false, transport } = {}) {
  // reset_game wipes everything it is given and seeds from the payload — a
  // bare JSON array parses fine and would WIPE the active game while seeding
  // nothing. Refuse non-objects and missing teams before the RPC.
  if (
    definition == null ||
    typeof definition !== 'object' ||
    Array.isArray(definition) ||
    !Array.isArray(definition.teams)
  ) {
    return {
      ok: false,
      error: {
        message:
          'The game definition must be a JSON object with a "teams" array (a bare JSON array is not a game definition). Nothing was reset.',
      },
    }
  }
  if (definition.teams.length < MIN_TEAMS) {
    return {
      ok: false,
      error: {
        message: `The game definition must include at least ${MIN_TEAMS} teams. Nothing was reset.`,
      },
    }
  }
  if (
    !Array.isArray(definition.tasks) ||
    definition.tasks.filter((task) => task?.is_return === true).length !== 1
  ) {
    return {
      ok: false,
      error: {
        message:
          'The game definition must include exactly one task with is_return: true. Nothing was reset.',
      },
    }
  }
  // P-1528: first_team bonus rows are retired — first-mover is a per-task
  // toggle (tasks.first_team), not a bonus row. Reject before the RPC; the
  // DB CHECK is the backstop for direct RPC callers.
  if (Array.isArray(definition.bonuses)) {
    const retired = definition.bonuses.find(
      (b) =>
        b != null &&
        typeof b === 'object' &&
        (b.ruleType === 'first_team' || b.rule_type === 'first_team')
    )
    if (retired) {
      return {
        ok: false,
        error: {
          message:
            `Bonus "${retired.name ?? ''}" uses ruleType "first_team", which is retired — ` +
            'first-mover is a per-task toggle (tasks.first_team), not a bonus row. ' +
            'Set the task flag instead. Nothing was reset.',
        },
      }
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
  // A team with no configured name is labelled by its mascot, so the teams
  // table and the stored snapshot never hold a null name. An explicit name
  // always wins; the mascot resolves once and drives both fields.
  //
  // Mascots are assigned in catalog order, skipping any key another team
  // already claims: the Nth team without a configured mascot gets mascot N,
  // so a reseed is reproducible and no two seeded teams share a mascot. A
  // configured value (mascot_key, or the legacy mascot alias) is used as-is —
  // an explicit choice always wins, and an invalid one is left for the
  // teams.mascot_key CHECK to reject.
  const usedMascots = new Set(
    definition.teams
      .map((team) => team?.mascot_key ?? team?.mascot)
      .filter((key) => typeof key === 'string')
  )
  const definitionPayload = {
    ...definition,
    teams: definition.teams.map((team) => {
      const { mascot, mascot_key, ...rest } = team
      const configured = mascot_key ?? mascot
      const mascotKey = configured ?? nextTeamMascot(usedMascots)
      if (isTeamMascot(mascotKey)) usedMascots.add(mascotKey)
      return {
        ...rest,
        name: team.name ?? TEAM_MASCOT_LABELS[mascotKey],
        mascot_key: mascotKey,
      }
    }),
  }
  const res = await post('/rest/v1/rpc/reset_game', undefined, {
    p_setup: definitionPayload,
    p_force: force,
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
  // The snapshot is what the host panel's full reset rebuilds from: without
  // it, a reset fails with "No stored setup". A failed save is a seed error
  // even though the game itself was rebuilt.
  const stored = await post('/rest/v1/rpc/store_setup', undefined, { p_game: definitionPayload })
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
        message: `Game reset succeeded, but saving the setup snapshot failed: ${storeBody?.message ?? `HTTP ${stored.status}`}`,
        details: storeBody?.details,
        hint: storeBody?.hint,
      },
    }
  }
  return { ok: true, counts: body }
}

async function seedConfiguredTrivia(options) {
  let json
  try {
    json = readFileSync(new URL('../config/trivia.json', import.meta.url), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, counts: null }
    throw error
  }
  return seedTrivia(JSON.parse(json), options)
}

// Main block: skip when bundled for tests (run-tests.mjs defines the marker)
// or when imported by anything else — only `node scripts/seed-game.mjs` seeds.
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
  const force = process.argv.includes('--force') || process.env.GAME_RESET_FORCE === '1'

  let definition
  try {
    const env = process.env.GAME_CONFIG_JSON
    // Inline JSON (an env var starting with { or [ after trim) is parsed
    // directly — a JSON array payload is never mistaken for a filename.
    definition = env
      ? /^[{[]/.test(env.trim())
        ? JSON.parse(env)
        : JSON.parse(readFileSync(env, 'utf8'))
      : JSON.parse(readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'))
  } catch (e) {
    console.error(`SEED ERROR: could not load the game definition — ${e.message}`)
    process.exit(1)
  }

  const result = await seedGame(definition, { baseUrl: url, apiKey: key, force })
  if (!result.ok) {
    console.error(`SEED ERROR: ${result.error.message}`)
    if (result.error.details) console.error(`DETAIL: ${result.error.details}`)
    if (result.error.hint) console.error(`HINT: ${result.error.hint}`)
    process.exit(1)
  }

  const trivia = await seedConfiguredTrivia({ baseUrl: url, apiKey: key }).catch((error) => ({
    ok: false,
    error,
  }))
  if (!trivia.ok) {
    console.error(
      `SEED ERROR: Game reset succeeded, but trivia seeding failed: ${trivia.error.message}`
    )
    if (trivia.error.details) console.error(`DETAIL: ${trivia.error.details}`)
    if (trivia.error.hint) console.error(`HINT: ${trivia.error.hint}`)
    console.error(
      'Fix the error, then run node scripts/seed-trivia.mjs to retry trivia without another game reset.'
    )
    process.exit(1)
  }

  const c = result.counts ?? {}
  const triviaSummary =
    trivia.counts == null ? '' : `, trivia: ${trivia.counts.questions ?? 0} questions`
  console.log(
    `Seed complete (reset) — teams: ${c.teams ?? 0}, categories: ${c.categories ?? 0}, ` +
      `tasks: ${c.tasks ?? 0}, bonuses: ${c.bonuses ?? 0}${triviaSummary}. ` +
      `Source: ${process.env.GAME_CONFIG_JSON ? 'GAME_CONFIG_JSON' : 'config/game.json'}`
  )
}
