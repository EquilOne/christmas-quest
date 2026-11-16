import type { Supabase } from './supabase'

// PostgREST caps a single response at 1000 rows (max-rows server setting) —
// every list read must page with .range() until exhausted or a scoreboard or
// feed silently truncates (C20). Callers supply a query factory returning a
// builder already filtered and stably ordered:
//   .order('created_at', { ascending: true }).order('id')
// Stable ordering is required — range paging without a total order can skip or
// repeat rows between pages.

export const PAGE_SIZE = 1000

export type PagedPage<T> = { data: T[] | null; error: { message: string } | null }

// Structural subset of supabase-js PostgrestTransformBuilder: paged with
// .range() and awaitable to a { data, error } response.
export interface PagedQuery<T> {
  range(from: number, to: number): PromiseLike<PagedPage<T>>
}

export interface PagedResult<T> {
  data: T[]
  error: string | null
}

export async function pagedAll<T>(makeQuery: () => PagedQuery<T>): Promise<PagedResult<T>> {
  const out: T[] = []
  let from = 0
  for (;;) {
    const { data, error } = await makeQuery().range(from, from + PAGE_SIZE - 1)
    if (error) return { data: [], error: error.message }
    const rows = data ?? []
    out.push(...rows)
    if (rows.length < PAGE_SIZE) return { data: out, error: null }
    from += PAGE_SIZE
  }
}

// Convenience for the common unfiltered full-table read with the canonical
// stable order. Table/columns arrive as plain strings; the row type is
// supplied by the caller.
export function pagedTable<T>(
  sb: Supabase,
  table: string,
  columns = '*',
): Promise<PagedResult<T>> {
  return pagedAll<T>(() =>
    sb.from(table as never)
      .select(columns)
      .order('created_at', { ascending: true })
      .order('id') as unknown as PagedQuery<T>,
  )
}
