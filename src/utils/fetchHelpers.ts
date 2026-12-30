import { supabase as defaultSupabase } from '../supabase-client';

export interface FetchAllQueryOptions {
  client?: any;
  select?: string;
  orderBy?: string | null;
  ascending?: boolean;
  /** Optional tie-breaker column for deterministic pagination (defaults to 'id' when orderBy !== 'id') */
  tieBreaker?: string | null;
  /** Optional callback to attach Supabase filters (.eq, .gte, .lte, .in, .neq, etc.) */
  applyFilters?: (query: any) => any;
  /** Optional safety cap on total rows fetched (undefined = fetch all pages) */
  maxRows?: number;
  pageSize?: number;
}

/**
 * Fetches all rows matching any Supabase filters without being capped by PostgREST's default 1,000-row limit.
 * Uses deterministic .range(from, to) pagination.
 */
export async function fetchAllWithQuery<T = any>(
  tableName: string,
  options: FetchAllQueryOptions = {}
): Promise<{ data: T[]; error: null }> {
  const {
    client = defaultSupabase,
    select = '*',
    orderBy = 'created_at',
    ascending = false,
    tieBreaker = 'id',
    applyFilters,
    maxRows,
    pageSize = 1000,
  } = options;

  let allRows: T[] = [];
  let from = 0;

  while (true) {
    const remaining = maxRows !== undefined ? maxRows - allRows.length : pageSize;
    if (remaining <= 0) break;
    const step = Math.min(pageSize, remaining);

    let query = client.from(tableName).select(select);
    if (applyFilters) {
      query = applyFilters(query);
    }
    if (orderBy) {
      query = query.order(orderBy, { ascending });
    }
    if (tieBreaker && tieBreaker !== orderBy) {
      query = query.order(tieBreaker, { ascending: true });
    }

    const { data, error } = await query.range(from, from + step - 1);

    if (error) {
      console.error(
        `❌ [fetchAllWithQuery] Error fetching ${tableName} range ${from} - ${from + step - 1}:`,
        error
      );
      throw error;
    }

    if (!data || data.length === 0) break;

    allRows = allRows.concat(data as T[]);
    if (data.length < step) break;
    from += step;
  }

  return { data: allRows, error: null };
}

/**
 * Fetches all inventory items without being capped by Supabase PostgREST default limit (1,000 rows).
 * Uses pagination with range(from, to) to retrieve the complete inventory list.
 */
export async function fetchAllItems(
  client: any = defaultSupabase,
  selectQuery: string = '*'
) {
  return fetchAllWithQuery('inventory_items', {
    client,
    select: selectQuery,
    orderBy: 'created_at',
    ascending: false,
    tieBreaker: 'id',
  });
}

/**
 * Generic helper to fetch all rows from any table using pagination.
 * Backwards-compatible signature with optional filter callback.
 */
export async function fetchAllRows(
  tableName: string,
  client: any = defaultSupabase,
  selectQuery: string = '*',
  orderBy: string | null = 'created_at',
  ascending: boolean = false,
  applyFilters?: (query: any) => any
) {
  return fetchAllWithQuery(tableName, {
    client,
    select: selectQuery,
    orderBy,
    ascending,
    tieBreaker: 'id',
    applyFilters,
  });
}
