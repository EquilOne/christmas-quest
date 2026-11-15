#!/usr/bin/env node
// Seed a game definition into Supabase — the injectable-data replacement for
// the old hardcoded config/roster.js + config/teams.js seeding.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/seed-game.mjs
//
// Source of truth, in order:
//   1. GAME_CONFIG_JSON env — a JSON string, or a path to a JSON file
//      (overriding the checked-in file)
//   2. config/game.json — the Dec 23 event data, checked in
//
// Idempotent: safe to re-run. Teams upsert by join_code, people by name,
// categories by name, pairs by (person_a, person_b), tasks (when present in
// the definition) by a deterministic uuidv5 of the title. Only fills gaps —
// existing rows are left alone unless the definition supplies a value for a
// nullable field the row lacks (team color/name).
//
// Requires the service-role key (RLS blocks anon writes to most tables); never
// commit it. Works against a local stack (supabase start → URL/key from
// `supabase status`) or a hosted project.

import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const url = (process.env.SUPABASE_URL ?? '').replace(/\/$/, '')
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_KEY ?? ''
if (!url || !key) {
  console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see header comment).')
  process.exit(1)
}

function loadDefinition() {
  const env = process.env.GAME_CONFIG_JSON
  if (env) {
    try {
      return JSON.parse(env)
    } catch {
      // Not inline JSON — treat as a file path.
      return JSON.parse(readFileSync(env, 'utf8'))
    }
  }
  return JSON.parse(readFileSync(new URL('../config/game.json', import.meta.url), 'utf8'))
}

// Deterministic UUIDv5 (SHA-1, DNS namespace) so task upserts are stable
// across runs without adding a dependency.
const DNS_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
function uuidv5(name) {
  const nsBytes = Buffer.from(DNS_NAMESPACE.replace(/-/g, ''), 'hex')
  const hash = createHash('sha1').update(nsBytes).update(Buffer.from(name, 'utf8')).digest()
  const bytes = [...hash.subarray(0, 16)]
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const h = bytes.map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

async function rest(path, body) {
  const res = await fetch(`${url}/rest/v1/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: body ? 'return=representation,resolution=merge-duplicates' : 'count=exact',
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${path}: ${res.status} ${text}`)
  return text ? JSON.parse(text) : []
}

const def = loadDefinition()
const created = { teams: 0, people: 0, categories: 0, pairs: 0, tasks: 0, updated: 0 }

// --- categories -------------------------------------------------------------
const categories = def.categories ?? []
if (categories.length > 0) {
  await rest('categories?on_conflict=name', categories.map((name, i) => ({ name, display_order: i + 1 })))
  created.categories = categories.length
}

// --- teams ------------------------------------------------------------------
const teams = def.teams ?? []
for (const t of teams) {
  const existing = await rest(`teams?join_code=eq.${encodeURIComponent(t.join_code)}`)
  if (existing.length === 0) {
    await rest('teams', { join_code: t.join_code, color: t.color ?? '#374151', name: t.name ?? null })
    created.teams++
  } else if ((t.color && existing[0].color !== t.color) || (t.name != null && existing[0].name == null)) {
    await fetch(`${url}/rest/v1/teams?id=eq.${existing[0].id}`, {
      method: 'PATCH',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(t.color ? { color: t.color } : {}),
        ...(t.name != null && existing[0].name == null ? { name: t.name } : {}),
      }),
    })
    created.updated++
  }
}

// --- people -----------------------------------------------------------------
const roster = def.roster ?? []
for (const name of roster) {
  const existing = await rest(`people?name=eq.${encodeURIComponent(name)}`)
  if (existing.length === 0) {
    await rest('people', { name })
    created.people++
  }
}

// --- pairs ------------------------------------------------------------------
const pairs = def.pairs ?? []
const peopleRows = await rest('people')
const idByName = new Map(peopleRows.map((p) => [p.name, p.id]))
const existingPairs = await rest('player_pairs')
const pairKey = (a, b) => [a, b].sort().join('|')
const seenPairs = new Set(existingPairs.map((p) => pairKey(p.person_a, p.person_b)))
for (const pair of pairs) {
  const a = idByName.get(pair.a)
  const b = idByName.get(pair.b)
  if (!a || !b) throw new Error(`Pair references unknown name: ${pair.a} / ${pair.b}`)
  if (a === b) throw new Error(`Pair must be two different people: ${pair.a}`)
  const k = pairKey(a, b)
  if (seenPairs.has(k)) continue
  await rest('player_pairs', { person_a: a, person_b: b, label: pair.label ?? null })
  seenPairs.add(k)
  created.pairs++
}

// --- tasks (optional in the definition) --------------------------------------
const tasks = def.tasks ?? []
if (tasks.length > 0) {
  const catRows = await rest('categories')
  const validCats = new Set(catRows.map((c) => c.name))
  const rows = tasks.map((t) => {
    if (!validCats.has(t.category)) throw new Error(`Task "${t.title}" references unknown category "${t.category}"`)
    return {
      id: uuidv5(t.title),
      title: t.title,
      description: t.description ?? '',
      category: t.category,
      difficulty: t.difficulty,
      points: t.points,
      lat: t.lat ?? null,
      lng: t.lng ?? null,
    }
  })
  const before = new Set((await rest('tasks?select=id')).map((r) => r.id))
  await rest('tasks?on_conflict=id', rows)
  created.tasks = rows.filter((r) => !before.has(r.id)).length
  created.updated += rows.length - created.tasks
}

// --- game_state setting -------------------------------------------------------
if (def.allowFreeNames != null) {
  await fetch(`${url}/rest/v1/game_state?id=eq.1`, {
    method: 'PATCH',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ allow_free_names: Boolean(def.allowFreeNames) }),
  })
}

console.log(
  `Seed complete — categories: ${created.categories}, teams: +${created.teams}, ` +
    `people: +${created.people}, pairs: +${created.pairs}, tasks: +${created.tasks}, ` +
    `updated rows: ${created.updated}. ` +
    `Source: ${process.env.GAME_CONFIG_JSON ? 'GAME_CONFIG_JSON' : 'config/game.json'}`,
)
