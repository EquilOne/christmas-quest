// VENDORED from src/lib/paged.ts — keep in sync (Frostbyte's list reads must
// page exactly like the client's, #22). Sync check: diff against
// src/lib/paged.ts; only the import specifier differs.
import type { Supabase } from './supabase.ts'

// Every list read pages. Two hard constraints (C20, re-review #22/#20):
//   1. PostgREST caps a single response (max-rows server setting — 1000 on
//      hosted Supabase, but configurable LOWER), so "fetch once" or
//      "fetch 1000 and stop on a short page" silently truncates.
//   2. Offset paging skips rows deleted between pages (offsets slide).
// pagedAll therefore uses KEYSET paging: each request filters past the last
// row's (order columns) tuple with an `or=` lexicographic condition and
// continues until a page comes back EMPTY — never "until a short page". The
// requested page size is thus decoupled from the server cap: a lower max-rows
// setting just yields smaller pages, and deletions between pages cannot skip
// unvisited rows because the cursor anchors on row content, not position.
//
// The order spec must be a TOTAL order over NOT NULL columns (unique `id`
// last); the cursor columns must be included in the caller's select list.

export const PAGE_SIZE = 1000

export interface OrderCol {
  column: string
  ascending?: boolean
}

// Canonical stable order per table. Tables without created_at (bonuses)
// order by their stable natural key: tasks.title is UNIQUE and bonuses.name
// is always present and host-set. people.name is NOT unique (P-1517 — it is
// a display label; people.name_key is the identity), so people keeps the
// (name, id) pair — name for readable order, id making the order total.
// teams orders by the unique join_code (seeded teams share one created_at,
// so created_at,id is not deterministic for them).
export const TABLE_ORDER: Record<string, OrderCol[]> = {
  teams: [{ column: 'join_code' }, { column: 'id' }],
  people: [{ column: 'name' }, { column: 'id' }],
  tasks: [{ column: 'title' }, { column: 'id' }],
  submissions: [{ column: 'created_at' }, { column: 'id' }],
  media: [{ column: 'created_at' }, { column: 'id' }],
  bonuses: [{ column: 'name' }, { column: 'id' }],
  bonus_awards: [{ column: 'awarded_at' }, { column: 'id' }],
  bonus_votes: [{ column: 'created_at' }, { column: 'id' }],
  narrator_posts: [{ column: 'created_at' }, { column: 'id' }],
}

export function tableOrder(table: string): OrderCol[] {
  return TABLE_ORDER[table] ?? [{ column: 'id' }]
}

export type PagedPage<T> = { data: T[] | null; error: { message: string } | null }

// Structural subset of supabase-js PostgrestFilterBuilder/TransformBuilder:
// pagedAll applies the cursor filter (.or), the order chain (.order) and
// .range itself — callers only supply select + static filters.
export interface PagedQuery<T> {
  or(condition: string, options?: { referencedTable?: string }): PagedQuery<T>
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): PagedQuery<T>
  range(from: number, to: number): PromiseLike<PagedPage<T>>
}

export interface PagedResult<T> {
  data: T[]
  error: string | null
}

// PostgREST or= value literal: numbers/booleans bare; everything else
// double-quoted with backslash-quote escaping (commas and parens inside team
// or person names must not split the expression).
function orLiteral(v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  return `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

// Lexicographic tuple comparison for the keyset cursor:
//   (c1,c2) > (v1,v2)  ==  c1 > v1 OR (c1 = v1 AND c2 > v2)
// expressed as PostgREST `or=(c1.gt.v1,and(c1.eq.v1,c2.gt.v2))`.
function cursorCondition(order: OrderCol[], row: Record<string, unknown>): string | null {
  const alts: string[] = []
  for (let i = 0; i < order.length; i++) {
    const exprs: string[] = []
    for (let j = 0; j <= i; j++) {
      const v = row[order[j].column]
      if (v == null) return null
      const op = j === i ? (order[j].ascending === false ? 'lt' : 'gt') : 'eq'
      exprs.push(`${order[j].column}.${op}.${orLiteral(v)}`)
    }
    alts.push(exprs.length === 1 ? exprs[0] : `and(${exprs.join(',')})`)
  }
  return alts.join(',')
}

function applyQuery<T>(q: PagedQuery<T>, order: OrderCol[], cursor: string | null): PagedQuery<T> {
  let b = q
  if (cursor) b = b.or(cursor)
  for (const o of order) b = b.order(o.column, { ascending: o.ascending ?? true })
  return b
}

// Keyset-paged full read. makeQuery returns the builder with select + static
// filters already applied (no .order — the order spec below is authoritative).
export async function pagedAll<T>(
  makeQuery: () => PagedQuery<T>,
  order: OrderCol[]
): Promise<PagedResult<T>> {
  const out: T[] = []
  let cursor: string | null = null
  for (;;) {
    const { data, error } = await applyQuery(makeQuery(), order, cursor).range(0, PAGE_SIZE - 1)
    if (error) return { data: [], error: error.message }
    const rows = data ?? []
    // Empty page = exhausted. A page shorter than PAGE_SIZE is NOT an exit
    // condition: the server max-rows cap may be lower than PAGE_SIZE (#22).
    if (rows.length === 0) return { data: out, error: null }
    out.push(...rows)
    const next = cursorCondition(order, rows[rows.length - 1] as Record<string, unknown>)
    if (next === null) {
      return {
        data: out,
        error:
          'pagedAll: order columns missing from the select list — include them for keyset paging',
      }
    }
    if (next === cursor) return { data: out, error: null } // no progress; don't spin
    cursor = next
  }
}

// Convenience for the common unfiltered full-table read with the canonical
// stable order. Table/columns arrive as plain strings; the row type is
// supplied by the caller.
export function pagedTable<T>(sb: Supabase, table: string, columns = '*'): Promise<PagedResult<T>> {
  return pagedAll<T>(
    () => sb.from(table as never).select(columns) as unknown as PagedQuery<T>,
    tableOrder(table)
  )
}
