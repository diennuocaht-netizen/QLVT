import type { Item, InventorySlip, Requisition } from '../types/inventory';

export interface TraceabilityRecord {
  id: string;
  type: 'receipt' | 'issue' | 'requisition';
  slipId: string;
  code: string;
  date: string;
  quantity: number;
  status: string;
  countsInStock: boolean;
  details: string;
}

export interface TraceabilitySummary {
  records: TraceabilityRecord[];
  initialStock: number;
  totalReceived: number;      // Only closed/completed receipts (matches InventoryItems.tsx)
  pendingReceiptQty: number;  // Open receipts not yet counted in stock
  totalIssued: number;        // All issue lines (open, locked, completed, closed)
  totalRequisitioned: number;
  currentStock: number;       // initialStock + totalReceived - totalIssued
  relatedSlipIds: Set<string>;
  relatedReqIds: Set<string>;
}

export interface ItemActivityLogEntry {
  id: string;
  createdAt: string;
  userName: string;
  action: string;
  actionLabel: string;
  category: 'item' | 'slip' | 'sync' | 'other';
  summary: string;
  changes: string[];
  rawDetails?: Record<string, any> | null;
}

const normalizeCode = (value?: string | null): string =>
  (value || '').trim().toLowerCase();

const isReceiptType = (type?: string | null): boolean => {
  const t = (type || '').trim().toLowerCase();
  return t === 'receipt' || t === 'nhập kho' || t === 'phiếu nhập';
};

const isIssueType = (type?: string | null): boolean => {
  const t = (type || '').trim().toLowerCase();
  return t === 'issue' || t === 'xuất kho' || t === 'phiếu xuất';
};

const isClosedReceiptStatus = (status?: string | null): boolean =>
  status === 'Đã đóng' || status === 'Đã hoàn thành';

const doesLineMatchItem = (line: any, item: Item): boolean => {
  if (!line || typeof line !== 'object') return false;
  const lineId = line.itemId ?? line.item_id;
  if (lineId !== undefined && lineId !== null && String(lineId) === String(item.id)) {
    return true;
  }
  const targetCode = normalizeCode(item.code);
  const lineCode = normalizeCode(line.itemCode ?? line.item_code);
  return Boolean(targetCode && lineCode && targetCode === lineCode);
};

/**
 * Build complete traceability records & stock summary matching InventoryItems.tsx rules 100%:
 * - Expands ALL matching lines inside each slip / requisition (fixes .find() dropping duplicate lines)
 * - Only counts closed/completed receipts in totalReceived & currentStock (tracks open receipts separately)
 * - Counts all issue lines immediately
 */
export function buildItemTraceability(
  item: Item,
  slips: InventorySlip[],
  requisitions: Requisition[]
): TraceabilitySummary {
  const records: TraceabilityRecord[] = [];
  const relatedSlipIds = new Set<string>();
  const relatedReqIds = new Set<string>();

  let totalReceived = 0;
  let pendingReceiptQty = 0;
  let totalIssued = 0;
  let totalRequisitioned = 0;

  for (const slip of slips) {
    const slipItems = Array.isArray(slip.items) ? slip.items : [];
    const matchingLines = slipItems.filter((line) => doesLineMatchItem(line, item));
    if (matchingLines.length === 0) continue;

    relatedSlipIds.add(slip.id);

    if (isReceiptType(slip.type)) {
      const closed = isClosedReceiptStatus(slip.status);
      matchingLines.forEach((line: any, idx: number) => {
        const qty = Number(line.quantity || 0);
        if (closed) totalReceived += qty;
        else pendingReceiptQty += qty;

        const parts = [`Phiếu nhập - Loại: ${slip.receiptType || 'N/A'}`];
        if (!closed) parts.push('Chưa cộng tồn (chờ đóng phiếu)');
        if (line.notes) parts.push(`Ghi chú: ${line.notes}`);

        records.push({
          id: `receipt-${slip.id}-${idx}`,
          type: 'receipt',
          slipId: slip.id,
          code: slip.code,
          date: slip.date,
          quantity: qty,
          status: slip.status || 'Đang mở',
          countsInStock: closed,
          details: parts.join(' • '),
        });
      });
    } else if (isIssueType(slip.type)) {
      matchingLines.forEach((line: any, idx: number) => {
        const qty = Number(line.quantity || 0);
        totalIssued += qty;

        const lineDate = line.issueDate || (line as any).issue_date || slip.date;
        const parts = [
          `Người xuất: ${line.handler || 'N/A'}`,
          `Hệ thống: ${line.subsystem || 'N/A'}`,
        ];
        if (line.purpose) parts.push(`Mục đích: ${line.purpose}`);
        if (line.notes) parts.push(`Ghi chú: ${line.notes}`);

        records.push({
          id: `issue-${slip.id}-${idx}`,
          type: 'issue',
          slipId: slip.id,
          code: slip.code,
          date: lineDate,
          quantity: qty,
          status: slip.status || 'Đang mở',
          countsInStock: true,
          details: parts.join(' • '),
        });
      });
    }
  }

  for (const req of requisitions) {
    const reqItems = Array.isArray(req.items) ? req.items : [];
    const matchingLines = reqItems.filter((line) => doesLineMatchItem(line, item));
    if (matchingLines.length === 0) continue;

    relatedReqIds.add(req.id);

    matchingLines.forEach((line: any, idx: number) => {
      const requestedQty = Number(line.requestedQuantity ?? line.requested_quantity ?? 0);
      const receivedQty = Number(line.receivedQuantity ?? line.received_quantity ?? 0);
      totalRequisitioned += requestedQty;

      const parts = [
        `Tờ trình - Loại: ${req.type || 'N/A'}`,
        `Đã nhập: ${receivedQty}/${requestedQty}`,
      ];
      if (line.subsystem) parts.push(`Hệ thống: ${line.subsystem}`);
      if (line.notes) parts.push(`Ghi chú: ${line.notes}`);

      records.push({
        id: `req-${req.id}-${idx}`,
        type: 'requisition',
        slipId: req.id,
        code: req.code,
        date: req.date,
        quantity: requestedQty,
        status: req.status || 'Mới tạo',
        countsInStock: false,
        details: parts.join(' • '),
      });
    });
  }

  records.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const initialStock = Number(item.initialStock || 0);
  const currentStock = initialStock + totalReceived - totalIssued;

  return {
    records,
    initialStock,
    totalReceived,
    pendingReceiptQty,
    totalIssued,
    totalRequisitioned,
    currentStock,
    relatedSlipIds,
    relatedReqIds,
  };
}

const ITEM_FIELD_LABELS: Record<string, string> = {
  code: 'Mã VT',
  name: 'Tên VT',
  unit: 'Đơn vị tính',
  category: 'Danh mục',
  initialStock: 'Tồn đầu kỳ',
  unitPrice: 'Đơn giá',
  warningThresholdLower: 'Ngưỡng dưới',
  warningThresholdUpper: 'Ngưỡng trên',
  locationId: 'Vị trí kệ',
  priceUpdateDate: 'Ngày cập nhật giá',
  notes: 'Ghi chú',
};

const ACTION_META: Record<
  string,
  { label: string; category: ItemActivityLogEntry['category'] }
> = {
  create_item: { label: 'Tạo mới vật tư', category: 'item' },
  update_item: { label: 'Chỉnh sửa vật tư', category: 'item' },
  delete_item: { label: 'Xóa vật tư', category: 'item' },
  sync_item_metadata: { label: 'Đồng bộ thông tin xuống phiếu', category: 'sync' },
  quick_issue: { label: 'Xuất nhanh vật tư', category: 'slip' },
  create_issue_slip: { label: 'Tạo phiếu xuất', category: 'slip' },
  update_issue_slip: { label: 'Sửa phiếu xuất', category: 'slip' },
  delete_issue_slip: { label: 'Xóa phiếu xuất', category: 'slip' },
  create_receipt_slip: { label: 'Tạo phiếu nhập', category: 'slip' },
  update_receipt_slip: { label: 'Sửa phiếu nhập', category: 'slip' },
  close_receipt_slip: { label: 'Đóng phiếu nhập', category: 'slip' },
  delete_receipt_slip: { label: 'Xóa phiếu nhập', category: 'slip' },
  create_requisition: { label: 'Tạo tờ trình', category: 'slip' },
  update_requisition: { label: 'Sửa tờ trình', category: 'slip' },
  delete_requisition: { label: 'Xóa tờ trình', category: 'slip' },
};

/**
 * Compute structured field diff when updating an inventory item (used by ItemModal.tsx)
 */
export function computeItemFieldChanges(
  before: Partial<Item> | null | undefined,
  after: Partial<Item>
): Record<string, { from: any; to: any }> {
  if (!before) return {};
  const trackedFields: (keyof Item)[] = [
    'code',
    'name',
    'unit',
    'category',
    'initialStock',
    'unitPrice',
    'warningThresholdLower',
    'warningThresholdUpper',
    'locationId',
    'priceUpdateDate',
    'notes',
  ];

  const changes: Record<string, { from: any; to: any }> = {};
  for (const field of trackedFields) {
    const oldVal = before[field] ?? '';
    const newVal = after[field] ?? '';
    if (String(oldVal).trim() !== String(newVal).trim()) {
      changes[field] = { from: before[field] ?? null, to: after[field] ?? null };
    }
  }
  return changes;
}

const formatDisplayVal = (val: any, field?: string): string => {
  if (val === null || val === undefined || val === '') return '(trống)';
  if (field === 'unitPrice' && !Number.isNaN(Number(val))) {
    return `${Number(val).toLocaleString('vi-VN')} đ`;
  }
  return String(val);
};

const parseLogDetails = (row: any): Record<string, any> | null => {
  if (row?.details && typeof row.details === 'object') return row.details;
  if (row?.new_values && typeof row.new_values === 'object') return row.new_values;
  if (typeof row?.description === 'string') {
    try {
      const parsed = JSON.parse(row.description);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      return { message: row.description };
    }
  }
  return null;
};

const arrayContainsItem = (arr: any, item: Item): boolean => {
  if (!Array.isArray(arr)) return false;
  return arr.some((entry) => doesLineMatchItem(entry, item));
};

const sumQtyInArray = (arr: any, item: Item): number => {
  if (!Array.isArray(arr)) return 0;
  return arr
    .filter((entry) => doesLineMatchItem(entry, item))
    .reduce((sum: number, entry: any) => sum + Number(entry.quantity ?? entry.requestedQuantity ?? 0), 0);
};

interface ItemLinesSignature {
  count: number;
  totalQty: number;
  signature: string;
}

const getItemLinesSignature = (arr: any, item: Item): ItemLinesSignature => {
  if (!Array.isArray(arr)) return { count: 0, totalQty: 0, signature: '' };
  const matched = arr.filter((entry) => doesLineMatchItem(entry, item));
  if (matched.length === 0) return { count: 0, totalQty: 0, signature: '' };

  let totalQty = 0;
  const parts = matched
    .map((entry: any) => {
      const qty = Number(entry.quantity ?? entry.requestedQuantity ?? 0);
      totalQty += qty;
      return JSON.stringify([
        qty,
        Number(entry.receivedQuantity ?? entry.received_quantity ?? 0),
        (entry.unit || '').trim(),
        (entry.handler || '').trim(),
        (entry.subsystem || '').trim(),
        (entry.purpose || '').trim(),
        (entry.notes || '').trim(),
        (entry.issueDate ?? entry.issue_date ?? '').trim(),
      ]);
    })
    .sort();

  return {
    count: matched.length,
    totalQty,
    signature: parts.join('|'),
  };
};

/**
 * Compute IDs of inventory items whose lines actually changed between previousItems and nextItems.
 * Used when logging slip updates so unrelated items in the same weekly slip are not spammed.
 */
export function computeAffectedItemIds(
  previousItems: any[] | undefined | null,
  nextItems: any[] | undefined | null,
  includeAllOnStatusChange: boolean = false
): string[] {
  const prevArr = Array.isArray(previousItems) ? previousItems : [];
  const nextArr = Array.isArray(nextItems) ? nextItems : [];

  const allIds = new Set<string>();
  const collectIds = (arr: any[]) => {
    for (const line of arr) {
      const id = line?.itemId ?? line?.item_id;
      if (id !== undefined && id !== null && String(id).trim() !== '') {
        allIds.add(String(id));
      }
    }
  };
  collectIds(prevArr);
  collectIds(nextArr);

  if (includeAllOnStatusChange) {
    return Array.from(allIds);
  }

  const affected: string[] = [];
  for (const id of allIds) {
    const pseudoItem = { id, code: '' } as Item;
    const prevSig = getItemLinesSignature(prevArr, pseudoItem);
    const nextSig = getItemLinesSignature(nextArr, pseudoItem);
    if (prevSig.signature !== nextSig.signature) {
      affected.push(id);
    }
  }
  return affected;
}

const WHOLE_SLIP_ACTIONS = new Set([
  'close_receipt_slip',
  'delete_receipt_slip',
  'delete_issue_slip',
  'delete_requisition',
]);

/**
 * Filter raw activity_logs rows for everything genuinely related to a specific inventory item
 * and format each entry into readable Vietnamese descriptions & change badges.
 *
 * Strict noise elimination:
 * 1. Logs with explicit details.itemId / item_id (e.g. quick_issue) MUST match this exact item
 *    (never fall through to relatedSlipIds).
 * 2. Slip updates with affectedItemIds or previousItems/items only match when THIS item's lines
 *    or stock-affecting slip status actually changed.
 * 3. Legacy slip logs (without previousItems) are diffed chronologically per slip so repeated saves
 *    for OTHER items in the same weekly slip are suppressed.
 */
export function filterAndFormatItemActivityLogs(
  rawLogs: any[],
  item: Item,
  relatedSlipIds: Set<string>,
  relatedReqIds: Set<string>,
  locations: { id: string; code: string; name: string }[] = []
): ItemActivityLogEntry[] {
  const targetCode = normalizeCode(item.code);
  const locationMap = new Map(locations.map((l) => [l.id, `${l.code} - ${l.name}`]));

  // Process chronologically ASC so legacy slip logs can be diffed against the previous save of the same slip
  const chronologicalLogs = [...(rawLogs || [])].sort(
    (a, b) => new Date(a?.created_at || 0).getTime() - new Date(b?.created_at || 0).getTime()
  );

  const lastItemSigBySlipId = new Map<string, ItemLinesSignature>();
  const results: ItemActivityLogEntry[] = [];

  for (const row of chronologicalLogs) {
    if (!row || typeof row !== 'object') continue;
    const details = parseLogDetails(row);
    const entityType = String(row.entity_type || '').toLowerCase();
    const entityId = row.entity_id ? String(row.entity_id) : '';
    const action = String(row.action || '');

    let isMatch = false;
    let inferredPrevQty: number | null = null;
    let inferredNextQty: number | null = null;

    // 1. Direct inventory item log
    if (entityType === 'inventory_item') {
      if (entityId === String(item.id)) {
        isMatch = true;
      } else if (targetCode && details?.code && normalizeCode(details.code) === targetCode) {
        isMatch = true;
      }

      // Skip zero-effect sync logs
      if (isMatch && action === 'sync_item_metadata') {
        const r = details?.result || {};
        const total =
          Number(r.updatedReceipts || 0) +
          Number(r.updatedIssues || 0) +
          Number(r.updatedRequisitions || 0);
        if (total === 0) continue;
      }
    } else if (
      action === 'quick_issue' ||
      (details && (details.itemId !== undefined || details.item_id !== undefined))
    ) {
      // 2. Explicit single-item action (e.g. quick_issue) -> MUST match this exact item; NEVER fall through to slip ID!
      const detailItemId = details?.itemId ?? details?.item_id;
      const detailItemCode = normalizeCode(details?.itemCode ?? details?.item_code);
      if (detailItemId !== undefined && detailItemId !== null && String(detailItemId) !== '') {
        if (String(detailItemId) === String(item.id)) {
          isMatch = true;
        }
      } else if (targetCode && detailItemCode && detailItemCode === targetCode) {
        isMatch = true;
      }
      if (!isMatch) continue;
    } else if (entityType === 'inventory_slip' || entityType === 'inventory_requisition') {
      // 3. Slip / requisition logs
      const hasAffectedIds = Array.isArray(details?.affectedItemIds);
      const hasPrevAndNext =
        Array.isArray(details?.previousItems) && Array.isArray(details?.items);
      const hasOnlyNext = !hasPrevAndNext && Array.isArray(details?.items);
      const statusChanged = Boolean(
        details?.previousStatus && details?.status && details.previousStatus !== details.status
      );

      if (hasAffectedIds) {
        const affectedSet = new Set(details!.affectedItemIds.map((id: any) => String(id)));
        const nextSig = getItemLinesSignature(details?.items, item);
        const prevSig = Array.isArray(details?.previousItems)
          ? getItemLinesSignature(details?.previousItems, item)
          : null;
        if (entityId) lastItemSigBySlipId.set(entityId, nextSig);

        if (affectedSet.has(String(item.id))) {
          isMatch = true;
          inferredPrevQty = prevSig ? prevSig.totalQty : null;
          inferredNextQty = nextSig.totalQty;
        }
      } else if (hasPrevAndNext) {
        const prevSig = getItemLinesSignature(details!.previousItems, item);
        const nextSig = getItemLinesSignature(details!.items, item);
        if (entityId) lastItemSigBySlipId.set(entityId, nextSig);

        const involvesThisItem = prevSig.count > 0 || nextSig.count > 0;
        if (involvesThisItem && (prevSig.signature !== nextSig.signature || statusChanged)) {
          isMatch = true;
          inferredPrevQty = prevSig.totalQty;
          inferredNextQty = nextSig.totalQty;
        }
      } else if (hasOnlyNext) {
        const nextSig = getItemLinesSignature(details!.items, item);
        const prevSig = (entityId ? lastItemSigBySlipId.get(entityId) : undefined) || {
          count: 0,
          totalQty: 0,
          signature: '',
        };
        if (entityId) lastItemSigBySlipId.set(entityId, nextSig);

        const involvesThisItem = prevSig.count > 0 || nextSig.count > 0;
        if (
          involvesThisItem &&
          (nextSig.signature !== prevSig.signature ||
            statusChanged ||
            WHOLE_SLIP_ACTIONS.has(action))
        ) {
          isMatch = true;
          inferredPrevQty = prevSig.count > 0 ? prevSig.totalQty : null;
          inferredNextQty = nextSig.totalQty;
        }
      } else if (WHOLE_SLIP_ACTIONS.has(action)) {
        if (
          (entityType === 'inventory_slip' && relatedSlipIds.has(entityId)) ||
          (entityType === 'inventory_requisition' && relatedReqIds.has(entityId))
        ) {
          isMatch = true;
        }
      }
    }

    if (!isMatch) continue;

    const meta = ACTION_META[action] || {
      label: action || 'Thao tác khác',
      category: 'other' as const,
    };

    const changes: string[] = [];
    let summary = '';

    if (action === 'update_item' && details?.changes && typeof details.changes === 'object') {
      for (const [field, diff] of Object.entries<any>(details.changes)) {
        const label = ITEM_FIELD_LABELS[field] || field;
        const fromRaw =
          field === 'locationId' && diff?.from ? locationMap.get(diff.from) || diff.from : diff?.from;
        const toRaw =
          field === 'locationId' && diff?.to ? locationMap.get(diff.to) || diff.to : diff?.to;
        changes.push(`${label}: ${formatDisplayVal(fromRaw, field)} → ${formatDisplayVal(toRaw, field)}`);
      }
      summary =
        changes.length > 0 ? `Đã thay đổi ${changes.length} trường thông tin` : 'Lưu cập nhật vật tư';
    } else if (action === 'update_item') {
      summary = `Cập nhật vật tư ${details?.code || item.code}${
        details?.unit ? ` (ĐVT: ${details.unit})` : ''
      }`;
    } else if (action === 'create_item') {
      summary = `Tạo mới vật tư ${details?.code || item.code} - ${details?.name || item.name}`;
      if (details?.initialStock !== undefined) {
        changes.push(`Tồn đầu kỳ: ${details.initialStock}`);
      }
    } else if (action === 'sync_item_metadata') {
      const r = details?.result || {};
      const total =
        Number(r.updatedReceipts || 0) +
        Number(r.updatedIssues || 0) +
        Number(r.updatedRequisitions || 0);
      summary = `Đồng bộ sang ${total} phiếu (${r.updatedLines || 0} dòng)`;
      if (details?.dateMode === 'range') {
        changes.push(`Khoảng ngày: ${details.startDate || '...'} → ${details.endDate || '...'}`);
      } else {
        changes.push('Phạm vi: Tất cả thời gian');
      }
      const syncedFields: string[] = [];
      if (details?.fields?.code) syncedFields.push(`Mã (${details.code})`);
      if (details?.fields?.name) syncedFields.push('Tên VT');
      if (details?.fields?.unit) syncedFields.push(`ĐVT (${details.unit})`);
      if (syncedFields.length > 0) changes.push(`Trường: ${syncedFields.join(', ')}`);
    } else if (action === 'quick_issue') {
      summary = `Xuất nhanh số lượng ${details?.quantity ?? '?'} ${item.unit}`;
      if (details?.slipCode) changes.push(`Phiếu: ${details.slipCode}`);
    } else if (action.includes('slip') || action.includes('requisition')) {
      const slipCode = details?.code || entityId;
      const newQty = inferredNextQty !== null ? inferredNextQty : sumQtyInArray(details?.items, item);
      const oldQty =
        inferredPrevQty !== null
          ? inferredPrevQty
          : details?.previousItems
          ? sumQtyInArray(details.previousItems, item)
          : null;

      summary = `Phiếu ${slipCode}`;
      if (oldQty !== null && oldQty !== newQty) {
        changes.push(`Số lượng VT này: ${oldQty} → ${newQty} ${item.unit}`);
      } else if (oldQty !== null && oldQty === newQty) {
        changes.push(`Cập nhật thông tin dòng VT này (SL: ${newQty} ${item.unit})`);
      } else if (newQty > 0) {
        changes.push(`Số lượng VT này: ${newQty} ${item.unit}`);
      }
      if (details?.previousStatus && details?.status && details.previousStatus !== details.status) {
        changes.push(`Trạng thái: ${details.previousStatus} → ${details.status}`);
      } else if (details?.status) {
        changes.push(`Trạng thái: ${details.status}`);
      }
    } else {
      summary = details?.message || details?.code || meta.label;
    }

    results.push({
      id: row.id || `${action}-${row.created_at}-${results.length}`,
      createdAt: row.created_at || '',
      userName: row.user_name || row.user_email || 'Hệ thống',
      action,
      actionLabel: meta.label,
      category: meta.category,
      summary,
      changes,
      rawDetails: details,
    });
  }

  // Return newest first
  results.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  return results;
}
