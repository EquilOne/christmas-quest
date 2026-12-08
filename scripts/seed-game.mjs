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
// categories by name, pairs by (person_a, person_b), tasks and bonuses (when
// present in the definition) by a deterministic uuidv5 of the title / of
// `bonus:<name>`. Only fills gaps —
// existing rows are left alone unless the definition supplies a value for a
// nullable field the row lacks (team color/name; person team via
// `teamAssignments` — set on insert, filled only when the row's team_id is
// null, never overriding a team the host already set). Tasks that already have
// submissions are frozen (DB trigger); identical definitions are skipped, and
// a genuine change to a frozen task fails the seed.
//
// Team count is data: the `teams` array length is the default (4 for the Dec 23
// event). After seeding, the host resizes via the panel (host-op
// `set-team-count`, 1–8); re-seeding never resurrects removed teams.
//
// Requires the service-role key (RLS blocks anon writes to most tables); never
// commit it. Works against a local stack (supabase start → URL/key from
// `supabase status`) or a hosted project.
//
// Every response is checked: any REST error (HTTP != 2xx or a PostgREST error
// body) aborts with a non-zero exit and the failing row + server message.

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

let failed = false
function fail(message) {
  failed = true
  console.error(`SEED ERROR: ${message}`)
}

async function rest(path, { method = 'GET', body, prefer } = {}) {
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  }
  if (prefer) headers.Prefer = prefer
  const res = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers,
    body: body != null ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  if (!res.ok) {
    fail(`${method} ${path}: HTTP ${res.status} ${text || '(no body)'}`)
    return null
  }
  // PostgREST can return 200 with an error object on some RPC paths — check.
  if (text) {
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      fail(`${method} ${path}: non-JSON response: ${text.slice(0, 200)}`)
      return null
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.message && parsed.code) {
      fail(`${method} ${path}: ${parsed.message}${parsed.details ? ` — ${parsed.details}` : ''}`)
      return null
    }
    return parsed
  }
  return []
}

const def = loadDefinition()
const created = { teams: 0, people: 0, assignments: 0, categories: 0, pairs: 0, tasks: 0, bonuses: 0, updated: 0, skippedFrozen: 0 }

// --- categories -------------------------------------------------------------
const categories = def.categories ?? []
if (categories.length > 0) {
  await rest(`categories?on_conflict=name`, {
    method: 'POST',
    body: categories.map((name, i) => ({ name, display_order: i + 1 })),
    prefer: 'resolution=merge-duplicates',
  })
  created.categories = categories.length
}

// --- teams ------------------------------------------------------------------
const teams = def.teams ?? []
for (const t of teams) {
  const existing = await rest(`teams?join_code=eq.${encodeURIComponent(t.join_code)}`)
  if (existing === null) continue
  if (existing.length === 0) {
    await rest('teams', {
      method: 'POST',
      body: { join_code: t.join_code, color: t.color ?? '#374151', name: t.name ?? null },
      prefer: 'return=representation',
    })
    created.teams++
  } else if ((t.color && existing[0].color !== t.color) || (t.name != null && existing[0].name == null)) {
    const patch = {
      ...(t.color ? { color: t.color } : {}),
      ...(t.name != null && existing[0].name == null ? { name: t.name } : {}),
    }
    await rest(`teams?id=eq.${existing[0].id}`, { method: 'PATCH', body: patch })
    created.updated++
  }
}

// --- people -----------------------------------------------------------------
const roster = def.roster ?? []
const teamAssignments = def.teamAssignments ?? {}
const rosterNames = new Set(roster)
for (const name of Object.keys(teamAssignments)) {
  if (!rosterNames.has(name)) fail(`teamAssignments references name not in roster: ${name}`)
}

// Resolve assigned join codes to team ids (teams were upserted above).
const teamIdByCode = new Map()
if (Object.keys(teamAssignments).length > 0) {
  const teamRows = await rest('teams')
  if (teamRows === null) {
    fail('Cannot apply teamAssignments: teams fetch failed')
  } else {
    for (const t of teamRows) teamIdByCode.set(t.join_code, t.id)
    for (const code of Object.values(teamAssignments)) {
      if (!teamIdByCode.has(code)) fail(`teamAssignments references unknown join_code: ${code}`)
    }
  }
}

for (const name of roster) {
  const existing = await rest(`people?name=eq.${encodeURIComponent(name)}`)
  if (existing === null) continue
  const assignedCode = teamAssignments[name]
  const teamId = assignedCode ? teamIdByCode.get(assignedCode) : undefined
  if (existing.length === 0) {
    const body = { name, ...(teamId ? { team_id: teamId } : {}) }
    const ok = await rest('people', { method: 'POST', body, prefer: 'return=representation' })
    if (ok !== null) {
      created.people++
      if (teamId) created.assignments++
    }
  } else if (teamId && existing[0].team_id == null) {
    // Fill the gap only — never override a team the host already set.
    const ok = await rest(`people?id=eq.${existing[0].id}`, {
      method: 'PATCH',
      body: { team_id: teamId },
    })
    if (ok !== null) created.assignments++
  }
}

// --- pairs ------------------------------------------------------------------
const pairs = def.pairs ?? []
const peopleRows = await rest('people')
if (peopleRows !== null) {
  const idByName = new Map(peopleRows.map((p) => [p.name, p.id]))
  const existingPairs = await rest('player_pairs')
  if (existingPairs !== null) {
    const pairKey = (a, b) => [a, b].sort().join('|')
    const seenPairs = new Set(existingPairs.map((p) => pairKey(p.person_a, p.person_b)))
    for (const pair of pairs) {
      const a = idByName.get(pair.a)
      const b = idByName.get(pair.b)
      if (!a || !b) {
        fail(`Pair references unknown name: ${pair.a} / ${pair.b}`)
        continue
      }
      if (a === b) {
        fail(`Pair must be two different people: ${pair.a}`)
        continue
      }
      const k = pairKey(a, b)
      if (seenPairs.has(k)) continue
      const ok = await rest('player_pairs', {
        method: 'POST',
        body: { person_a: a, person_b: b, label: pair.label ?? null },
        prefer: 'return=representation',
      })
      if (ok !== null) {
        seenPairs.add(k)
        created.pairs++
      }
    }
  }
}

// --- tasks (optional in the definition) --------------------------------------
// Frozen-task aware: a task with submissions is compared against the
// definition; identical rows are skipped, changed rows are rejected by the
// DB (the error surfaces with the exact task and reason).
const tasks = def.tasks ?? []
if (tasks.length > 0) {
  const catRows = await rest('categories')
  const existingTasks = await rest('tasks?select=id,title,description,category,difficulty,points,lat,lng')
  if (catRows !== null && existingTasks !== null) {
    const validCats = new Set(catRows.map((c) => c.name))
    const byId = new Map(existingTasks.map((t) => [t.id, t]))
    for (const t of tasks) {
      if (!validCats.has(t.category)) {
        fail(`Task "${t.title}" references unknown category "${t.category}"`)
        continue
      }
      const row = {
        id: uuidv5(t.title),
        title: t.title,
        description: t.description ?? '',
        category: t.category,
        difficulty: t.difficulty,
        points: t.points,
        lat: t.lat ?? null,
        lng: t.lng ?? null,
      }
      const existing = byId.get(row.id)
      if (existing) {
        const same =
          existing.title === row.title &&
          existing.description === row.description &&
          existing.category === row.category &&
          existing.difficulty === row.difficulty &&
          existing.points === row.points &&
          Number(existing.lat ?? null) === Number(row.lat ?? null) &&
          Number(existing.lng ?? null) === Number(row.lng ?? null)
        if (same) continue
        const ok = await rest(`tasks?id=eq.${row.id}`, { method: 'PATCH', body: row })
        if (ok !== null) created.updated++
        continue
      }
      const ok = await rest('tasks', { method: 'POST', body: row, prefer: 'return=representation' })
      if (ok !== null) created.tasks++
    }
  }
}

// --- bonuses (optional in the definition) --------------------------------------
// A `vote` bonus may reference its task by title (`config.taskTitle`); the
// seeder resolves it to the same deterministic task uuid used above. Rows are
// addressed by uuidv5('bonus:' + name) so re-runs are idempotent. active and
// vote_round stay host-owned: identical definitions are skipped, changed ones
// are patched only while the bonus has no awards (after that it is frozen).
const bonuses = def.bonuses ?? []
if (bonuses.length > 0) {
  const defTaskTitles = new Set(tasks.map((t) => t.title))
  const canon = (v) => {
    if (Array.isArray(v)) return v.map(canon)
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]))
    }
    return v
  }
  const stable = (v) => JSON.stringify(canon(v))
  for (const b of bonuses) {
    if (!['manual', 'vote', 'first_team', 'sweep_category'].includes(b.ruleType)) {
      fail(`Bonus "${b.name}" has unknown ruleType "${b.ruleType}"`)
      continue
    }
    let config = { ...(b.config ?? {}) }
    if (b.ruleType === 'vote') {
      const taskTitle = config.taskTitle
      if (typeof taskTitle !== 'string' || !defTaskTitles.has(taskTitle)) {
        fail(`Vote bonus "${b.name}" references unknown taskTitle: ${String(taskTitle)}`)
        continue
      }
      delete config.taskTitle
      config = { task_id: uuidv5(taskTitle), ...config }
    }
    const row = {
      id: uuidv5(`bonus:${b.name}`),
      name: b.name,
      description: b.description ?? '',
      points: b.points,
      rule_type: b.ruleType,
      config,
    }
    const existing = await rest(`bonuses?id=eq.${row.id}&select=name,description,points,rule_type,config`)
    if (existing === null) continue
    if (existing.length > 0) {
      const e = existing[0]
      const same =
        e.name === row.name &&
        e.description === row.description &&
        e.points === row.points &&
        e.rule_type === row.rule_type &&
        stable(e.config) === stable(row.config)
      if (same) continue
      const awards = await rest(`bonus_awards?bonus_id=eq.${row.id}&select=id`)
      if (awards === null) continue
      if (awards.length > 0) {
        fail(`Bonus "${b.name}" has awards and cannot change — delete its awards first`)
        continue
      }
      const ok = await rest(`bonuses?id=eq.${row.id}`, { method: 'PATCH', body: row })
      if (ok !== null) created.updated++
      continue
    }
    const ok = await rest('bonuses', { method: 'POST', body: row, prefer: 'return=representation' })
    if (ok !== null) created.bonuses++
  }
}

// --- game_state setting -------------------------------------------------------
if (def.allowFreeNames != null) {
  await rest(`game_state?id=eq.1`, {
    method: 'PATCH',
    body: { allow_free_names: Boolean(def.allowFreeNames) },
  })
}

if (failed) {
  console.error('Seed FAILED — see errors above. Exiting non-zero.')
  process.exit(1)
}

console.log(
  `Seed complete — categories: ${created.categories}, teams: +${created.teams}, ` +
    `people: +${created.people}, team assignments: +${created.assignments}, ` +
    `pairs: +${created.pairs}, tasks: +${created.tasks}, bonuses: +${created.bonuses}, ` +
    `updated rows: ${created.updated}. ` +
    `Source: ${process.env.GAME_CONFIG_JSON ? 'GAME_CONFIG_JSON' : 'config/game.json'}`,
)
