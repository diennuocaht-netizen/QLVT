import type { SupabaseClient } from '@supabase/supabase-js';

export interface ItemMetadataSyncTarget {
  id: string;
  code: string;
  name: string;
  unit: string;
  previousCode?: string;
}

export interface ItemMetadataSyncOptions {
  syncCode: boolean;
  syncName: boolean;
  syncUnit: boolean;
  includeReceipts: boolean;
  includeIssues: boolean;
  includeRequisitions: boolean;
  dateMode: 'all' | 'range';
  startDate?: string; // YYYY-MM-DD
  endDate?: string;   // YYYY-MM-DD
}

export interface ItemMetadataSyncPreview {
  receipts: number;
  issues: number;
  requisitions: number;
  totalRecords: number;
  totalLines: number;
}

export interface ItemMetadataSyncResult {
  updatedReceipts: number;
  updatedIssues: number;
  updatedRequisitions: number;
  updatedLines: number;
  failedCount: number;
}

const normalizeCode = (value?: string | null): string =>
  (value || '').trim().toLowerCase();

/**
 * Extract YYYY-MM-DD from a date / ISO timestamp string.
 */
export function normalizeDateOnly(value?: string | null): string {
  if (!value) return '';
  const trimmed = String(value).trim();
  const isoMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return '';
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Check whether a record date falls within the selected sync date filter.
 */
export function isRecordInDateRange(
  recordDate: string | null | undefined,
  dateMode: 'all' | 'range',
  startDate?: string,
  endDate?: string
): boolean {
  if (dateMode === 'all') return true;
  const normalized = normalizeDateOnly(recordDate);
  if (!normalized) return false;
  if (startDate && normalized < startDate) return false;
  if (endDate && normalized > endDate) return false;
  return true;
}

/**
 * Determine whether a JSONB line inside inventory_slips.items or inventory_requisitions.items
 * refers to the target inventory item.
 */
export function doesLineMatchItem(
  line: Record<string, any>,
  target: ItemMetadataSyncTarget
): boolean {
  if (!line || typeof line !== 'object') return false;
  const lineItemId = line.item_id ?? line.itemId;
  if (lineItemId && target.id && String(lineItemId) === String(target.id)) {
    return true;
  }

  // Fallback by unique item code (covers legacy lines without item_id or re-created master items)
  const lineCode = normalizeCode(line.item_code ?? line.itemCode);
  if (!lineCode) return false;

  const candidateCodes = new Set<string>();
  if (target.previousCode) candidateCodes.add(normalizeCode(target.previousCode));
  if (target.code) candidateCodes.add(normalizeCode(target.code));
  return candidateCodes.has(lineCode);
}

/**
 * Apply selected metadata updates (code / name / unit) to a raw JSONB items array.
 * Supports both snake_case (standard DB format) and camelCase (legacy rows).
 */
export function applyItemMetadataSyncToLines(
  rawItems: any,
  target: ItemMetadataSyncTarget,
  options: Pick<ItemMetadataSyncOptions, 'syncCode' | 'syncName' | 'syncUnit'>
): {
  updatedItems: any[];
  changedLineCount: number;
  matchedLineCount: number;
} {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { updatedItems: Array.isArray(rawItems) ? rawItems : [], changedLineCount: 0, matchedLineCount: 0 };
  }

  let changedLineCount = 0;
  let matchedLineCount = 0;

  const updatedItems = rawItems.map((line) => {
    if (!doesLineMatchItem(line, target)) {
      return line;
    }

    matchedLineCount += 1;
    const nextLine = { ...line };
    let lineChanged = false;

    if (options.syncCode) {
      const currentSnake = nextLine.item_code;
      const currentCamel = nextLine.itemCode;
      if (currentSnake !== target.code) {
        nextLine.item_code = target.code;
        lineChanged = true;
      }
      if ('itemCode' in nextLine && currentCamel !== target.code) {
        nextLine.itemCode = target.code;
        lineChanged = true;
      }
    }

    if (options.syncName) {
      const currentSnake = nextLine.item_name;
      const currentCamel = nextLine.itemName;
      if (currentSnake !== target.name) {
        nextLine.item_name = target.name;
        lineChanged = true;
      }
      if ('itemName' in nextLine && currentCamel !== target.name) {
        nextLine.itemName = target.name;
        lineChanged = true;
      }
    }

    if (options.syncUnit) {
      if (nextLine.unit !== target.unit) {
        nextLine.unit = target.unit;
        lineChanged = true;
      }
    }

    if (lineChanged) {
      changedLineCount += 1;
      return nextLine;
    }
    return line;
  });

  return { updatedItems, changedLineCount, matchedLineCount };
}

async function fetchAllRows<T = any>(
  supabase: SupabaseClient,
  table: string,
  columns: string
): Promise<T[]> {
  const PAGE_SIZE = 1000;
  const allRows: T[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .range(from, from + PAGE_SIZE - 1);

    if (error) throw error;
    if (!data || data.length === 0) break;

    allRows.push(...(data as T[]));
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return allRows;
}

const normalizeType = (type?: string | null): string =>
  (type || '').trim().toLowerCase();

const isReceiptType = (type?: string | null): boolean => {
  const t = normalizeType(type);
  return t === 'receipt' || t === 'nhập kho' || t === 'phiếu nhập';
};

const isIssueType = (type?: string | null): boolean => {
  const t = normalizeType(type);
  return t === 'issue' || t === 'xuất kho' || t === 'phiếu xuất';
};

/**
 * Preview how many slips and requisitions would be updated by the sync options.
 */
export async function previewItemMetadataSync(
  supabase: SupabaseClient,
  target: ItemMetadataSyncTarget,
  options: ItemMetadataSyncOptions
): Promise<ItemMetadataSyncPreview> {
  const hasAnyField = options.syncCode || options.syncName || options.syncUnit;
  const hasAnyTarget =
    options.includeReceipts || options.includeIssues || options.includeRequisitions;

  if (!hasAnyField || !hasAnyTarget) {
    return { receipts: 0, issues: 0, requisitions: 0, totalRecords: 0, totalLines: 0 };
  }

  let receipts = 0;
  let issues = 0;
  let requisitions = 0;
  let totalLines = 0;

  if (options.includeReceipts || options.includeIssues) {
    const slips = await fetchAllRows<{
      id: string;
      type?: string;
      date?: string;
      created_at?: string;
      items?: any[];
    }>(supabase, 'inventory_slips', 'id, type, date, created_at, items');

    for (const slip of slips) {
      const receipt = isReceiptType(slip.type);
      const issue = isIssueType(slip.type);
      if (receipt && !options.includeReceipts) continue;
      if (issue && !options.includeIssues) continue;
      if (!receipt && !issue) continue;

      const effectiveDate = slip.date || slip.created_at;
      if (!isRecordInDateRange(effectiveDate, options.dateMode, options.startDate, options.endDate)) {
        continue;
      }

      const { changedLineCount } = applyItemMetadataSyncToLines(slip.items, target, options);
      if (changedLineCount > 0) {
        if (receipt) receipts += 1;
        else if (issue) issues += 1;
        totalLines += changedLineCount;
      }
    }
  }

  if (options.includeRequisitions) {
    const reqs = await fetchAllRows<{
      id: string;
      date?: string;
      created_at?: string;
      items?: any[];
    }>(supabase, 'inventory_requisitions', 'id, date, created_at, items');

    for (const req of reqs) {
      const effectiveDate = req.date || req.created_at;
      if (!isRecordInDateRange(effectiveDate, options.dateMode, options.startDate, options.endDate)) {
        continue;
      }

      const { changedLineCount } = applyItemMetadataSyncToLines(req.items, target, options);
      if (changedLineCount > 0) {
        requisitions += 1;
        totalLines += changedLineCount;
      }
    }
  }

  return {
    receipts,
    issues,
    requisitions,
    totalRecords: receipts + issues + requisitions,
    totalLines,
  };
}

/**
 * Execute metadata synchronization across matching slips and requisitions in Supabase.
 */
export async function executeItemMetadataSync(
  supabase: SupabaseClient,
  target: ItemMetadataSyncTarget,
  options: ItemMetadataSyncOptions
): Promise<ItemMetadataSyncResult> {
  const hasAnyField = options.syncCode || options.syncName || options.syncUnit;
  const hasAnyTarget =
    options.includeReceipts || options.includeIssues || options.includeRequisitions;

  if (!hasAnyField || !hasAnyTarget) {
    return {
      updatedReceipts: 0,
      updatedIssues: 0,
      updatedRequisitions: 0,
      updatedLines: 0,
      failedCount: 0,
    };
  }

  let updatedReceipts = 0;
  let updatedIssues = 0;
  let updatedRequisitions = 0;
  let updatedLines = 0;
  let failedCount = 0;

  if (options.includeReceipts || options.includeIssues) {
    const slips = await fetchAllRows<{
      id: string;
      type?: string;
      date?: string;
      created_at?: string;
      items?: any[];
    }>(supabase, 'inventory_slips', 'id, type, date, created_at, items');

    for (const slip of slips) {
      const receipt = isReceiptType(slip.type);
      const issue = isIssueType(slip.type);
      if (receipt && !options.includeReceipts) continue;
      if (issue && !options.includeIssues) continue;
      if (!receipt && !issue) continue;

      const effectiveDate = slip.date || slip.created_at;
      if (!isRecordInDateRange(effectiveDate, options.dateMode, options.startDate, options.endDate)) {
        continue;
      }

      const { updatedItems, changedLineCount } = applyItemMetadataSyncToLines(
        slip.items,
        target,
        options
      );
      if (changedLineCount === 0) continue;

      const { error } = await supabase
        .from('inventory_slips')
        .update({ items: updatedItems })
        .eq('id', slip.id);

      if (error) {
        console.error(`Failed to sync slip ${slip.id}:`, error);
        failedCount += 1;
      } else {
        if (receipt) updatedReceipts += 1;
        else if (issue) updatedIssues += 1;
        updatedLines += changedLineCount;
      }
    }
  }

  if (options.includeRequisitions) {
    const reqs = await fetchAllRows<{
      id: string;
      date?: string;
      created_at?: string;
      items?: any[];
    }>(supabase, 'inventory_requisitions', 'id, date, created_at, items');

    for (const req of reqs) {
      const effectiveDate = req.date || req.created_at;
      if (!isRecordInDateRange(effectiveDate, options.dateMode, options.startDate, options.endDate)) {
        continue;
      }

      const { updatedItems, changedLineCount } = applyItemMetadataSyncToLines(
        req.items,
        target,
        options
      );
      if (changedLineCount === 0) continue;

      const { error } = await supabase
        .from('inventory_requisitions')
        .update({ items: updatedItems })
        .eq('id', req.id);

      if (error) {
        console.error(`Failed to sync requisition ${req.id}:`, error);
        failedCount += 1;
      } else {
        updatedRequisitions += 1;
        updatedLines += changedLineCount;
      }
    }
  }

  return {
    updatedReceipts,
    updatedIssues,
    updatedRequisitions,
    updatedLines,
    failedCount,
  };
}
