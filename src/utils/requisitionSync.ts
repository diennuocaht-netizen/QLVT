import { SupabaseClient } from '@supabase/supabase-js';
import {
  InventorySlip,
  Requisition,
  RequisitionItem,
  RequisitionItemStatus,
  RequisitionStatus,
  SlipType,
} from '../types/inventory';
import {
  requisitionFromDatabase,
  requisitionToDatabase,
  slipFromDatabase,
  slipToDatabase,
} from './dataTransform';
import { fetchAllWithQuery } from './fetchHelpers';

/**
 * Tìm item tương ứng trong danh sách items của tờ trình cho 1 dòng vật tư trong phiếu nhập.
 * Ưu tiên khớp theo requisitionItemId -> khớp theo index cũ -> khớp theo itemId -> khớp theo itemCode.
 */
export function matchSlipItemToRequisitionItem(
  slipItem: {
    itemId?: string;
    itemCode?: string;
    requisitionItemId?: string;
  },
  reqItems: RequisitionItem[]
): RequisitionItem | undefined {
  if (!reqItems || reqItems.length === 0) return undefined;

  if (slipItem.requisitionItemId) {
    const byId = reqItems.find(ri => ri.id && ri.id === slipItem.requisitionItemId);
    if (byId) return byId;

    // Legacy index-based id (only small non-negative integers like "0", "1", "2")
    if (/^\d{1,4}$/.test(slipItem.requisitionItemId)) {
      const idx = parseInt(slipItem.requisitionItemId, 10);
      if (idx >= 0 && idx < reqItems.length) {
        const candidate = reqItems[idx];
        if (!slipItem.itemId || candidate.itemId === slipItem.itemId) {
          return candidate;
        }
      }
    }
  }

  if (slipItem.itemId) {
    const byItemId = reqItems.find(ri => ri.itemId === slipItem.itemId);
    if (byItemId) return byItemId;
  }

  if (slipItem.itemCode) {
    const byCode = reqItems.find(ri => ri.itemCode && ri.itemCode === slipItem.itemCode);
    if (byCode) return byCode;
  }

  return undefined;
}

/**
 * Chuẩn hóa & đồng bộ lại liên kết giữa một tờ trình mua sắm và tất cả các phiếu nhập liên quan.
 *
 * Đảm bảo:
 * 1. Khi chỉnh sửa/cập nhật tờ trình, mọi phiếu nhập đang liên kết với tờ trình đó
 *    vẫn giữ nguyên loại "Theo tờ trình" và giữ nguyên `requisition_id` / `requisition_ids`.
 * 2. Nếu dòng vật tư trong tờ trình bị xóa rồi thêm lại (đổi `id`), tự động re-map
 *    `requisition_item_id` trên phiếu nhập theo `item_id` / `item_code` để không bị mất liên kết.
 * 3. Tính toán lại chính xác `receivedQuantity`, `itemStatus`, và `status` của tờ trình
 *    từ tất cả các phiếu nhập hiện có trong CSDL.
 */
export async function syncRequisitionWithReceiptSlips(
  supabase: SupabaseClient,
  requisitionId: string,
  options?: {
    overrideItems?: RequisitionItem[];
    overrideStatus?: RequisitionStatus;
    excludeSlipId?: string;
  }
): Promise<{
  items: RequisitionItem[];
  status: RequisitionStatus;
  updatedSlipCount: number;
} | null> {
  // 1. Lấy bản mới nhất của tờ trình (nếu không truyền overrideItems)
  let reqItems = options?.overrideItems;
  let currentStatus = options?.overrideStatus;

  if (!reqItems || !currentStatus) {
    const { data: reqRow, error: reqErr } = await supabase
      .from('inventory_requisitions')
      .select('*')
      .eq('id', requisitionId)
      .single();

    if (reqErr || !reqRow) {
      console.error('❌ [syncRequisition] Cannot fetch requisition:', requisitionId, reqErr);
      return null;
    }

    const req = requisitionFromDatabase(reqRow) as Requisition;
    if (!reqItems) reqItems = req.items || [];
    if (!currentStatus) currentStatus = req.status;
  }

  // Đảm bảo mọi item trong tờ trình đều có id duy nhất
  const normalizedReqItems: RequisitionItem[] = (reqItems || []).map((item, idx) => ({
    ...item,
    id: item.id || `${Date.now()}-${idx}`,
  }));

  // 2. Lấy tất cả các phiếu nhập từ CSDL (phân trang, không bị giới hạn 1.000 dòng)
  const { data: rawSlips, error: slipsErr } = await fetchAllWithQuery('inventory_slips', {
    client: supabase,
    applyFilters: (q) => q.eq('type', SlipType.Receipt),
  });

  if (slipsErr) {
    console.error('❌ [syncRequisition] Cannot fetch receipt slips:', slipsErr);
    throw slipsErr;
  }

  const allReceiptSlips = (rawSlips || [])
    .map(s => slipFromDatabase(s) as InventorySlip)
    .filter(s => s.id !== options?.excludeSlipId);

  // 3. Lọc ra các phiếu nhập có liên quan đến tờ trình này
  const linkedSlips = allReceiptSlips.filter(slip => {
    const hasInIds = Array.isArray(slip.requisitionIds) && slip.requisitionIds.includes(requisitionId);
    const hasInItems = Array.isArray(slip.items) && slip.items.some(i => i.requisitionId === requisitionId);
    return hasInIds || hasInItems;
  });

  // 4. Kiểm tra và bảo toàn liên kết trên từng phiếu nhập, đồng thời cộng dồn số lượng đã nhận
  const receivedByReqItemId: Record<string, number> = {};
  let updatedSlipCount = 0;

  for (const slip of linkedSlips) {
    let slipNeedsUpdate = false;
    const slipItems = Array.isArray(slip.items) ? slip.items : [];

    const updatedSlipItems = slipItems.map(sItem => {
      // Nếu dòng này thuộc tờ trình đang xử lý, hoặc phiếu chỉ gắn duy nhất tờ trình này mà dòng chưa gắn reqId
      const belongsToThisReq =
        sItem.requisitionId === requisitionId ||
        (!sItem.requisitionId &&
          slip.receiptType === 'Theo tờ trình' &&
          Array.isArray(slip.requisitionIds) &&
          slip.requisitionIds.length === 1 &&
          slip.requisitionIds[0] === requisitionId);

      if (!belongsToThisReq) return sItem;

      const matchedReqItem = matchSlipItemToRequisitionItem(sItem, normalizedReqItems);
      if (matchedReqItem) {
        receivedByReqItemId[matchedReqItem.id] =
          (receivedByReqItemId[matchedReqItem.id] || 0) + Number(sItem.quantity || 0);

        if (sItem.requisitionId !== requisitionId || sItem.requisitionItemId !== matchedReqItem.id) {
          slipNeedsUpdate = true;
          return {
            ...sItem,
            requisitionId,
            requisitionItemId: matchedReqItem.id,
          };
        }
      } else if (sItem.requisitionId !== requisitionId) {
        // Vẫn giữ liên kết với tờ trình để không bị biến thành "Nhận ngoài"
        slipNeedsUpdate = true;
        return {
          ...sItem,
          requisitionId,
        };
      }

      return sItem;
    });

    const itemReqIds = Array.from(
      new Set(updatedSlipItems.map(i => i.requisitionId).filter(Boolean) as string[])
    );
    const existingReqIds = Array.isArray(slip.requisitionIds) ? slip.requisitionIds : [];
    const mergedReqIds = Array.from(new Set([...existingReqIds, ...itemReqIds]));

    const expectedReceiptType = mergedReqIds.length > 0 ? 'Theo tờ trình' : slip.receiptType;
    const reqIdsChanged =
      mergedReqIds.length !== existingReqIds.length ||
      mergedReqIds.some(id => !existingReqIds.includes(id));

    if (slipNeedsUpdate || reqIdsChanged || slip.receiptType !== expectedReceiptType) {
      const dbSlipUpdate = slipToDatabase({
        items: updatedSlipItems,
        requisitionIds: mergedReqIds,
        receiptType: expectedReceiptType,
      });

      const { error: updateSlipErr } = await supabase
        .from('inventory_slips')
        .update(dbSlipUpdate)
        .eq('id', slip.id);

      if (updateSlipErr) {
        console.error(`❌ [syncRequisition] Failed to preserve slip ${slip.code}:`, updateSlipErr);
      } else {
        updatedSlipCount++;
      }
    }
  }

  // 5. Cập nhật lại receivedQuantity và itemStatus cho từng dòng vật tư của tờ trình
  let allCompleted = normalizedReqItems.length > 0;
  let anyReceived = false;

  const syncedReqItems: RequisitionItem[] = normalizedReqItems.map(reqItem => {
    const receivedQty = receivedByReqItemId[reqItem.id] || 0;
    const isDone = reqItem.requestedQuantity > 0 && receivedQty >= reqItem.requestedQuantity;
    if (!isDone) allCompleted = false;
    if (receivedQty > 0) anyReceived = true;

    return {
      ...reqItem,
      receivedQuantity: receivedQty,
      itemStatus: isDone ? RequisitionItemStatus.Completed : RequisitionItemStatus.Pending,
    };
  });

  // 6. Tính lại trạng thái tờ trình (giữ nguyên nếu đang Từ chối hoặc Đã đóng)
  let syncedStatus: RequisitionStatus = currentStatus || RequisitionStatus.New;
  if (
    currentStatus !== RequisitionStatus.Rejected &&
    currentStatus !== RequisitionStatus.Closed
  ) {
    if (allCompleted && syncedReqItems.length > 0) {
      syncedStatus = RequisitionStatus.Fulfilled;
    } else if (anyReceived) {
      syncedStatus = RequisitionStatus.PartiallyFulfilled;
    } else if (currentStatus === RequisitionStatus.Approved) {
      syncedStatus = RequisitionStatus.Approved;
    } else {
      syncedStatus = RequisitionStatus.New;
    }
  }

  // 7. Ghi kết quả đồng bộ vào inventory_requisitions (chỉ khi gọi độc lập không qua caller save)
  if (!options?.overrideItems) {
    const dbUpdate = requisitionToDatabase({
      items: syncedReqItems,
      status: syncedStatus,
    });
    const { error: updateReqErr } = await supabase
      .from('inventory_requisitions')
      .update(dbUpdate)
      .eq('id', requisitionId);

    if (updateReqErr) {
      console.error('❌ [syncRequisition] Failed to update requisition:', updateReqErr);
      throw updateReqErr;
    }
  }

  return {
    items: syncedReqItems,
    status: syncedStatus,
    updatedSlipCount,
  };
}
