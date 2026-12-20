import type { Item, InventorySlip, Requisition } from '../types/inventory';

export interface InventoryItemAnalytics {
  item: Item;
  stock: number;
  totalReceipts: number;
  totalIssues: number;
  issues30d: number;
  receipts30d: number;
  velocityPerDay: number;
  daysToDeplete: number;
  totalValue: number;
  isDeadStock: boolean;
  lastIssueDate: Date | null;
}

const normalizeCode = (code?: string | null): string => (code || '').trim().toLowerCase();

const isReceiptType = (type?: string | null): boolean => {
  const t = (type || '').trim().toLowerCase();
  return t === 'receipt' || t === 'nhập kho' || t === 'phiếu nhập';
};

const isIssueType = (type?: string | null): boolean => {
  const t = (type || '').trim().toLowerCase();
  return t === 'issue' || t === 'xuất kho' || t === 'phiếu xuất';
};

const isClosedReceiptStatus = (status?: string | null): boolean => {
  return status === 'Đã đóng' || status === 'Đã hoàn thành';
};

const parseValidDate = (value?: string | null): Date | null => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * Compute live inventory stock & analytics metrics matching InventoryItems.tsx rules:
 * - Receipts: count only closed/completed slips ('Đã đóng' | 'Đã hoàn thành')
 * - Issues: count immediately across all issue slips (open, locked, completed, closed)
 * - Sums ALL matching lines inside a slip (handles duplicate item lines in weekly slips)
 */
export function computeInventoryAnalytics(
  items: Item[],
  slips: InventorySlip[],
  now: Date = new Date()
): InventoryItemAnalytics[] {
  const thirtyDaysAgo = new Date(now);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  thirtyDaysAgo.setHours(0, 0, 0, 0);

  const ninetyDaysAgo = new Date(now);
  ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
  ninetyDaysAgo.setHours(0, 0, 0, 0);

  // Build fast lookup maps by item.id and normalized item.code -> index in items array
  const idToIndex = new Map<string, number>();
  const codeToIndex = new Map<string, number>();

  const states: InventoryItemAnalytics[] = items.map((item, idx) => {
    if (item.id) idToIndex.set(String(item.id), idx);
    const normCode = normalizeCode(item.code);
    if (normCode) codeToIndex.set(normCode, idx);

    return {
      item,
      stock: Number(item.initialStock || 0),
      totalReceipts: 0,
      totalIssues: 0,
      issues30d: 0,
      receipts30d: 0,
      velocityPerDay: 0,
      daysToDeplete: Infinity,
      totalValue: 0,
      isDeadStock: false,
      lastIssueDate: null,
    };
  });

  for (const slip of slips) {
    const receipt = isReceiptType(slip.type);
    const issue = isIssueType(slip.type);
    if (!receipt && !issue) continue;
    if (receipt && !isClosedReceiptStatus(slip.status)) continue;

    const slipItems = Array.isArray(slip.items) ? slip.items : [];
    const slipDate = parseValidDate(slip.date || (slip as any).createdAt || (slip as any).created_at);

    for (const rawLine of slipItems as any[]) {
      if (!rawLine || typeof rawLine !== 'object') continue;
      const lineItemId = rawLine.itemId ?? rawLine.item_id;
      const lineItemCode = normalizeCode(rawLine.itemCode ?? rawLine.item_code);

      let idx: number | undefined;
      if (lineItemId !== undefined && lineItemId !== null && idToIndex.has(String(lineItemId))) {
        idx = idToIndex.get(String(lineItemId));
      } else if (lineItemCode && codeToIndex.has(lineItemCode)) {
        idx = codeToIndex.get(lineItemCode);
      }

      if (idx === undefined) continue;

      const qty = Number(rawLine.quantity || 0);
      if (!Number.isFinite(qty) || qty === 0) continue;

      const state = states[idx];
      const lineDate =
        parseValidDate(rawLine.issueDate ?? rawLine.issue_date) || slipDate;

      if (receipt) {
        state.totalReceipts += qty;
        state.stock += qty;
        if (lineDate && lineDate >= thirtyDaysAgo) {
          state.receipts30d += qty;
        }
      } else if (issue) {
        state.totalIssues += qty;
        state.stock -= qty;
        if (lineDate && lineDate >= thirtyDaysAgo) {
          state.issues30d += qty;
        }
        if (lineDate && (!state.lastIssueDate || lineDate > state.lastIssueDate)) {
          state.lastIssueDate = lineDate;
        }
      }
    }
  }

  // Finalize derived metrics
  for (const state of states) {
    const unitPrice = Number(state.item.unitPrice || 0);
    state.velocityPerDay = state.issues30d / 30;
    state.daysToDeplete =
      state.velocityPerDay > 0 ? Math.max(0, state.stock) / state.velocityPerDay : Infinity;
    state.totalValue = Math.max(0, state.stock) * unitPrice;
    state.isDeadStock =
      state.stock > 0 && (!state.lastIssueDate || state.lastIssueDate < ninetyDaysAgo);
  }

  return states;
}

/**
 * Count active requisitions that still have unfulfilled items.
 */
export function countPendingRequisitions(requisitions: Requisition[]): number {
  return requisitions.filter((req) => {
    if (req.status === 'Từ chối' || req.status === 'Đã đóng' || req.status === 'Đã nhập đủ') {
      return false;
    }
    const reqItems = Array.isArray(req.items) ? req.items : [];
    if (reqItems.length === 0) return false;
    const completedItems = reqItems.filter(
      (item: any) =>
        Number(item.receivedQuantity ?? item.received_quantity ?? 0) >=
        Number(item.requestedQuantity ?? item.requested_quantity ?? 0)
    ).length;
    return completedItems < reqItems.length;
  }).length;
}
