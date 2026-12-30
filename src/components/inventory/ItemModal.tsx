import React, { useState, useEffect, useRef } from 'react';
import { X, RefreshCw, Calendar, AlertCircle, CheckCircle2 } from 'lucide-react';
import { Item } from '../../types/inventory';
import { supabase } from '../../supabase-client';
import { itemToDatabase, itemFromDatabase } from '../../utils/dataTransform';
import { logActivity } from '../../utils/activityLogger';
import { computeItemFieldChanges } from '../../utils/itemTraceability';
import {
  previewItemMetadataSync,
  executeItemMetadataSync,
  type ItemMetadataSyncPreview,
  type ItemMetadataSyncOptions,
} from '../../utils/itemMetadataSync';

interface ItemModalProps {
  isOpen: boolean;
  onClose: () => void;
  item?: Item | null;
  onSuccess?: (savedItem: Item) => void;
}

const toLocalDateStr = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

export const ItemModal: React.FC<ItemModalProps> = ({ isOpen, onClose, item, onSuccess }) => {
  const [formData, setFormData] = useState<Partial<Item>>({
    code: '',
    name: '',
    unit: '',
    category: '',
    initialStock: 0,
    unitPrice: 0,
    warningThresholdLower: 0,
    warningThresholdUpper: 0,
    priceUpdateDate: '',
    notes: '',
    locationId: '',
  });
  const [locations, setLocations] = useState<{ id: string; name: string; code: string }[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const initialLoadRef = useRef(false);

  // Sync metadata to historical slips / requisitions (Option 2)
  const [syncEnabled, setSyncEnabled] = useState(false);
  const [syncFields, setSyncFields] = useState({ code: false, name: false, unit: false });
  const [syncTargets, setSyncTargets] = useState({
    receipts: true,
    issues: true,
    requisitions: true,
  });
  const [dateMode, setDateMode] = useState<'all' | 'range'>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [preview, setPreview] = useState<ItemMetadataSyncPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      initialLoadRef.current = false;
      return;
    }

    if (!initialLoadRef.current) {
      initialLoadRef.current = true;
      if (item) {
        setFormData(item);
      } else {
        setFormData({
          code: '',
          name: '',
          unit: '',
          category: '',
          initialStock: 0,
          unitPrice: 0,
          warningThresholdLower: 0,
          warningThresholdUpper: 0,
          priceUpdateDate: '',
          notes: '',
          locationId: '',
        });
      }

      // Reset sync controls on modal open
      setSyncEnabled(false);
      setSyncFields({ code: false, name: false, unit: false });
      setSyncTargets({ receipts: true, issues: true, requisitions: true });
      setDateMode('all');
      setStartDate('');
      setEndDate('');
      setPreview(null);
      setPreviewError(null);

      // Fetch locations
      const fetchLocations = async () => {
        try {
          const { data, error } = await supabase.from('inventory_locations').select('*');
          if (!error && data) {
            setLocations(data);
          }
        } catch (err) {
          console.error('Error fetching locations:', err);
        }
      };

      fetchLocations();
    }
  }, [item?.id, isOpen]);

  const codeChanged = Boolean(item?.id && (formData.code || '').trim() !== (item.code || '').trim());
  const nameChanged = Boolean(item?.id && (formData.name || '').trim() !== (item.name || '').trim());
  const unitChanged = Boolean(item?.id && (formData.unit || '').trim() !== (item.unit || '').trim());
  const hasMetadataChanged = codeChanged || nameChanged || unitChanged;
  const isDateRangeInvalid = dateMode === 'range' && Boolean(startDate && endDate && startDate > endDate);

  // Debounced preview of affected slips when sync is enabled
  useEffect(() => {
    if (!isOpen || !item?.id || !syncEnabled) {
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }

    if (isDateRangeInvalid) {
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }

    const hasAnyField = syncFields.code || syncFields.name || syncFields.unit;
    const hasAnyTarget = syncTargets.receipts || syncTargets.issues || syncTargets.requisitions;
    if (!hasAnyField || !hasAnyTarget) {
      setPreview({ receipts: 0, issues: 0, requisitions: 0, totalRecords: 0, totalLines: 0 });
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }

    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);

    const timer = setTimeout(async () => {
      try {
        const result = await previewItemMetadataSync(
          supabase,
          {
            id: item.id,
            code: (formData.code || '').trim(),
            name: (formData.name || '').trim(),
            unit: (formData.unit || '').trim(),
            previousCode: item.code,
          },
          {
            syncCode: syncFields.code,
            syncName: syncFields.name,
            syncUnit: syncFields.unit,
            includeReceipts: syncTargets.receipts,
            includeIssues: syncTargets.issues,
            includeRequisitions: syncTargets.requisitions,
            dateMode,
            startDate: dateMode === 'range' ? startDate || undefined : undefined,
            endDate: dateMode === 'range' ? endDate || undefined : undefined,
          }
        );
        if (!cancelled) {
          setPreview(result);
        }
      } catch (err: any) {
        console.error('Error previewing metadata sync:', err);
        if (!cancelled) {
          setPreviewError('Không thể kiểm tra danh sách phiếu cần đồng bộ.');
        }
      } finally {
        if (!cancelled) {
          setPreviewLoading(false);
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    isOpen,
    item?.id,
    item?.code,
    syncEnabled,
    syncFields.code,
    syncFields.name,
    syncFields.unit,
    syncTargets.receipts,
    syncTargets.issues,
    syncTargets.requisitions,
    dateMode,
    startDate,
    endDate,
    formData.code,
    formData.name,
    formData.unit,
    isDateRangeInvalid,
  ]);

  if (!isOpen) return null;

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: ['initialStock', 'unitPrice', 'warningThresholdLower', 'warningThresholdUpper'].includes(name)
        ? Number(value)
        : value,
    }));

    // Auto-select the corresponding sync field when the user edits code / name / unit on an existing item
    if (item?.id && (name === 'code' || name === 'name' || name === 'unit')) {
      const originalValue = (item[name] || '').trim();
      if (value.trim() !== originalValue) {
        setSyncFields((prev) => ({ ...prev, [name]: true }));
      }
    }
  };

  const handleToggleSyncEnabled = (checked: boolean) => {
    setSyncEnabled(checked);
    if (checked) {
      setSyncFields((prev) => {
        // If user already edited specific fields, keep those; otherwise default to all 3 so already-edited items can be synced immediately
        if (prev.code || prev.name || prev.unit) return prev;
        return { code: true, name: true, unit: true };
      });
    }
  };

  const applyQuickDateRange = (preset: 'this_month' | 'last_30_days' | 'this_year' | 'clear') => {
    const now = new Date();
    if (preset === 'clear') {
      setStartDate('');
      setEndDate('');
      return;
    }
    if (preset === 'this_month') {
      const first = new Date(now.getFullYear(), now.getMonth(), 1);
      setStartDate(toLocalDateStr(first));
      setEndDate(toLocalDateStr(now));
      return;
    }
    if (preset === 'last_30_days') {
      const from = new Date(now);
      from.setDate(now.getDate() - 30);
      setStartDate(toLocalDateStr(from));
      setEndDate(toLocalDateStr(now));
      return;
    }
    if (preset === 'this_year') {
      const first = new Date(now.getFullYear(), 0, 1);
      setStartDate(toLocalDateStr(first));
      setEndDate(toLocalDateStr(now));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    try {
      // Validate required fields
      if (!formData.code?.trim()) {
        alert('❌ Mã vật tư là bắt buộc');
        setIsSubmitting(false);
        return;
      }
      if (!formData.name?.trim()) {
        alert('❌ Tên vật tư là bắt buộc');
        setIsSubmitting(false);
        return;
      }
      if (!formData.unit?.trim()) {
        alert('❌ Đơn vị tính là bắt buộc');
        setIsSubmitting(false);
        return;
      }
      if (!formData.category?.trim()) {
        alert('❌ Danh mục là bắt buộc');
        setIsSubmitting(false);
        return;
      }

      if (item?.id && syncEnabled) {
        if (!syncFields.code && !syncFields.name && !syncFields.unit) {
          alert('❌ Vui lòng chọn ít nhất 1 thông tin cần đồng bộ (Mã vật tư, Tên vật tư hoặc Đơn vị tính).');
          setIsSubmitting(false);
          return;
        }
        if (!syncTargets.receipts && !syncTargets.issues && !syncTargets.requisitions) {
          alert('❌ Vui lòng chọn ít nhất 1 loại phiếu cần đồng bộ.');
          setIsSubmitting(false);
          return;
        }
        if (isDateRangeInvalid) {
          alert('❌ "Từ ngày" không được lớn hơn "Đến ngày".');
          setIsSubmitting(false);
          return;
        }
      }

      // Convert camelCase to snake_case for database
      const dbData = itemToDatabase(formData);

      console.log('📤 [ItemModal] Saving item data:', {
        original: formData,
        transformed: dbData,
        userId: (await supabase.auth.getUser()).data?.user?.id,
      });

      let syncSummaryMessage = '';

      if (item?.id) {
        console.log('📝 [ItemModal] Updating existing item:', item.id);
        const { data, error } = await supabase
          .from('inventory_items')
          .update(dbData)
          .eq('id', item.id)
          .select();

        if (error) {
          console.error('❌ [ItemModal] Update failed with error:', {
            code: error.code,
            message: error.message,
            details: error.details,
            hint: error.hint,
            status: (error as any).status,
          });
          throw error;
        }
        console.log('✅ [ItemModal] Update successful:', data);
        if (data && data.length > 0) {
          const savedItem = itemFromDatabase(data[0]) as Item;

          if (syncEnabled) {
            const syncOptions: ItemMetadataSyncOptions = {
              syncCode: syncFields.code,
              syncName: syncFields.name,
              syncUnit: syncFields.unit,
              includeReceipts: syncTargets.receipts,
              includeIssues: syncTargets.issues,
              includeRequisitions: syncTargets.requisitions,
              dateMode,
              startDate: dateMode === 'range' ? startDate || undefined : undefined,
              endDate: dateMode === 'range' ? endDate || undefined : undefined,
            };

            const syncResult = await executeItemMetadataSync(
              supabase,
              {
                id: savedItem.id,
                code: savedItem.code,
                name: savedItem.name,
                unit: savedItem.unit,
                previousCode: item.code,
              },
              syncOptions
            );

            const totalSynced =
              syncResult.updatedReceipts +
              syncResult.updatedIssues +
              syncResult.updatedRequisitions;

            if (totalSynced > 0) {
              logActivity({
                action: 'sync_item_metadata',
                entityType: 'inventory_item',
                entityId: savedItem.id,
                details: {
                  code: savedItem.code,
                  name: savedItem.name,
                  unit: savedItem.unit,
                  fields: syncFields,
                  targets: syncTargets,
                  dateMode,
                  startDate: dateMode === 'range' ? startDate || null : null,
                  endDate: dateMode === 'range' ? endDate || null : null,
                  result: syncResult,
                },
              });
            }

            if (totalSynced > 0) {
              syncSummaryMessage =
                `\n\n🔄 Đã đồng bộ ${totalSynced} phiếu (${syncResult.updatedLines} dòng vật tư):` +
                `\n• Phiếu nhập: ${syncResult.updatedReceipts}` +
                `\n• Phiếu xuất: ${syncResult.updatedIssues}` +
                `\n• Tờ trình mua sắm: ${syncResult.updatedRequisitions}`;
            } else {
              syncSummaryMessage = '\n\nℹ️ Không có phiếu nào cần thay đổi trong phạm vi đã chọn.';
            }

            if (syncResult.failedCount > 0) {
              syncSummaryMessage += `\n⚠️ Có ${syncResult.failedCount} phiếu cập nhật thất bại (xem console để biết chi tiết).`;
            }
          }

          onSuccess?.(savedItem);
          // Log activity with structured before -> after diff
          const changes = computeItemFieldChanges(item, savedItem);
          logActivity({
            action: 'update_item',
            entityType: 'inventory_item',
            entityId: savedItem.id,
            details: {
              code: savedItem.code,
              name: savedItem.name,
              unit: savedItem.unit,
              changes,
            },
          });
        }
      } else {
        console.log('✨ [ItemModal] Creating new item');
        const { data, error } = await supabase
          .from('inventory_items')
          .insert([dbData])
          .select();

        if (error) {
          console.error('❌ [ItemModal] Insert failed with error:', {
            code: error.code,
            message: error.message,
            details: error.details,
            hint: error.hint,
            status: (error as any).status,
          });
          throw error;
        }
        console.log('✅ [ItemModal] Insert successful:', data);
        if (data && data.length > 0) {
          const savedItem = itemFromDatabase(data[0]) as Item;
          onSuccess?.(savedItem);
          // Log activity
          logActivity({
            action: 'create_item',
            entityType: 'inventory_item',
            entityId: savedItem.id,
            details: {
              code: savedItem.code,
              name: savedItem.name,
              unit: savedItem.unit,
              initialStock: savedItem.initialStock,
            },
          });
        }
      }
      alert(`✅ Lưu vật tư thành công!${syncSummaryMessage}`);
      onClose();
    } catch (error: any) {
      console.error('❌ [ItemModal] Error saving item:', error);

      let errorMessage = 'Không biết lỗi gì';
      let errorCode = '';

      if (error) {
        errorMessage = error.message || String(error);
        errorCode = error.code || '';

        console.error('❌ [ItemModal] Full error object:', error);

        if (errorCode === 'PGRST116' || errorMessage.includes('PGRST116')) {
          errorMessage +=
            '\n\n💡 Gợi ý: User profile không tìm thấy. Bạn cần tạo user profile trong Supabase trước. Xem DEBUG_GUIDE.md';
        } else if (errorCode === 'PGRST301' || errorMessage.includes('PGRST301')) {
          errorMessage +=
            '\n\n💡 Gợi ý: RLS policy không cho phép. Hãy chạy SQL script 06-quick-rls-fix.sql';
        } else if (
          errorMessage.includes('permission denied') ||
          errorMessage.includes('violates row-level security policy')
        ) {
          errorMessage +=
            '\n\n💡 Gợi ý: Bạn không có quyền (RLS block). Hãy vào Supabase SQL Editor chạy file "05-fix-inventory-rls.sql" để cấp quyền nhé.';
        } else if (errorCode === '23505' || errorMessage.includes('duplicate key value')) {
          errorMessage +=
            '\n\n💡 Gợi ý: Mã vật tư này đã tồn tại trong hệ thống. Vui lòng nhập mã khác.';
        }
      }

      alert(`❌ Lỗi lưu vật tư:\n${errorMessage}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const changedBadges: string[] = [];
  if (codeChanged) changedBadges.push('Mã VT');
  if (nameChanged) changedBadges.push('Tên VT');
  if (unitChanged) changedBadges.push('Đơn vị tính');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-0 md:p-4">
      <div className="bg-white w-full h-full md:h-auto md:rounded-xl shadow-xl md:max-w-2xl md:max-h-[92vh] flex flex-col overflow-hidden">
        <div className="flex justify-between items-center p-4 md:p-6 border-b border-gray-100 shrink-0">
          <h2 className="text-lg md:text-xl font-bold text-gray-900">
            {item ? 'Cập nhật Vật tư' : 'Thêm Vật tư mới'}
          </h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 transition-colors p-1">
            <X size={24} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 md:p-6 space-y-6 flex flex-col">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Mã Vật tư</label>
              <input
                type="text"
                name="code"
                required
                value={formData.code}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                placeholder="VD: VT001"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Tên Vật tư</label>
              <input
                type="text"
                name="name"
                required
                value={formData.name}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                placeholder="VD: Ống nhựa PVC"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Đơn vị tính</label>
              <input
                type="text"
                name="unit"
                required
                value={formData.unit}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                placeholder="VD: Cái, Mét, Hộp"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Danh mục</label>
              <input
                type="text"
                name="category"
                required
                value={formData.category}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                placeholder="VD: Vật tư nước"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Vị trí lưu trữ</label>
              <select
                name="locationId"
                value={formData.locationId || ''}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all bg-white"
              >
                <option value="">-- Chọn vị trí (Không bắt buộc) --</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.code} - {loc.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Tồn đầu kỳ</label>
              <input
                type="number"
                name="initialStock"
                required
                min="0"
                value={formData.initialStock}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Đơn giá (VNĐ)</label>
              <input
                type="number"
                name="unitPrice"
                required
                min="0"
                value={formData.unitPrice}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Ngưỡng cảnh báo dưới</label>
              <input
                type="number"
                name="warningThresholdLower"
                required
                min="0"
                value={formData.warningThresholdLower}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Ngưỡng cảnh báo trên</label>
              <input
                type="number"
                name="warningThresholdUpper"
                required
                min="0"
                value={formData.warningThresholdUpper}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Ngày update giá</label>
              <input
                type="date"
                name="priceUpdateDate"
                value={formData.priceUpdateDate || ''}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-2">Ghi chú</label>
              <input
                type="text"
                name="notes"
                value={formData.notes || ''}
                onChange={handleChange}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                placeholder="Nhập ghi chú (nếu có)"
              />
            </div>
          </div>

          {/* Option 2: Selective sync of Code / Name / Unit to existing slips & requisitions */}
          {item?.id && (
            <div
              className={`rounded-xl border p-4 transition-colors ${
                syncEnabled
                  ? 'bg-indigo-50/60 border-indigo-300'
                  : hasMetadataChanged
                  ? 'bg-amber-50/60 border-amber-200'
                  : 'bg-gray-50 border-gray-200'
              }`}
            >
              <label className="flex items-start gap-3 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={syncEnabled}
                  onChange={(e) => handleToggleSyncEnabled(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-gray-900 flex items-center gap-1.5">
                      <RefreshCw className="w-4 h-4 text-indigo-600 shrink-0" />
                      Đồng bộ Mã / Tên / Đơn vị tính sang các phiếu cũ
                    </span>
                    {hasMetadataChanged && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 text-amber-800 border border-amber-300">
                        Vừa đổi: {changedBadges.join(', ')}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-600 mt-1">
                    Tùy chọn cập nhật lại thông tin vật tư trong các Phiếu nhập, Phiếu xuất và Tờ trình mua sắm đã lập (có thể chọn theo khoảng thời gian).
                  </p>
                </div>
              </label>

              {syncEnabled && (
                <div className="mt-4 pt-4 border-t border-indigo-200/70 space-y-4">
                  {/* 1. Fields to sync */}
                  <div>
                    <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2">
                      1. Thông tin cần đồng bộ
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-gray-200 text-xs font-medium text-gray-800 cursor-pointer hover:border-indigo-300">
                        <input
                          type="checkbox"
                          checked={syncFields.code}
                          onChange={(e) => setSyncFields((p) => ({ ...p, code: e.target.checked }))}
                          className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>
                          Mã VT{' '}
                          <span className="text-indigo-700 font-semibold">
                            ({(formData.code || '').trim() || '-'})
                          </span>
                        </span>
                      </label>
                      <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-gray-200 text-xs font-medium text-gray-800 cursor-pointer hover:border-indigo-300">
                        <input
                          type="checkbox"
                          checked={syncFields.name}
                          onChange={(e) => setSyncFields((p) => ({ ...p, name: e.target.checked }))}
                          className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>Tên VT</span>
                      </label>
                      <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-gray-200 text-xs font-medium text-gray-800 cursor-pointer hover:border-indigo-300">
                        <input
                          type="checkbox"
                          checked={syncFields.unit}
                          onChange={(e) => setSyncFields((p) => ({ ...p, unit: e.target.checked }))}
                          className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>
                          Đơn vị tính{' '}
                          <span className="text-indigo-700 font-semibold">
                            ({(formData.unit || '').trim() || '-'})
                          </span>
                        </span>
                      </label>
                    </div>
                  </div>

                  {/* 2. Target document types */}
                  <div>
                    <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2">
                      2. Áp dụng cho loại phiếu
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-gray-200 text-xs font-medium text-gray-800 cursor-pointer hover:border-indigo-300">
                        <input
                          type="checkbox"
                          checked={syncTargets.receipts}
                          onChange={(e) =>
                            setSyncTargets((p) => ({ ...p, receipts: e.target.checked }))
                          }
                          className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>Phiếu nhập kho</span>
                      </label>
                      <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-gray-200 text-xs font-medium text-gray-800 cursor-pointer hover:border-indigo-300">
                        <input
                          type="checkbox"
                          checked={syncTargets.issues}
                          onChange={(e) =>
                            setSyncTargets((p) => ({ ...p, issues: e.target.checked }))
                          }
                          className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>Phiếu xuất kho</span>
                      </label>
                      <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-gray-200 text-xs font-medium text-gray-800 cursor-pointer hover:border-indigo-300">
                        <input
                          type="checkbox"
                          checked={syncTargets.requisitions}
                          onChange={(e) =>
                            setSyncTargets((p) => ({ ...p, requisitions: e.target.checked }))
                          }
                          className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>Tờ trình mua sắm</span>
                      </label>
                    </div>
                  </div>

                  {/* 3. Date range filter */}
                  <div>
                    <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2 flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-indigo-600" />
                      3. Phạm vi thời gian phiếu (theo ngày lập phiếu)
                    </p>
                    <div className="flex flex-wrap gap-3 mb-2">
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-gray-800 cursor-pointer">
                        <input
                          type="radio"
                          name="syncDateMode"
                          checked={dateMode === 'all'}
                          onChange={() => setDateMode('all')}
                          className="text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>Tất cả thời gian</span>
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-gray-800 cursor-pointer">
                        <input
                          type="radio"
                          name="syncDateMode"
                          checked={dateMode === 'range'}
                          onChange={() => setDateMode('range')}
                          className="text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>Theo khoảng thời gian</span>
                      </label>
                    </div>

                    {dateMode === 'range' && (
                      <div className="space-y-2 bg-white p-3 rounded-lg border border-indigo-200">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs text-gray-600 mb-1">Từ ngày</label>
                            <input
                              type="date"
                              value={startDate}
                              onChange={(e) => setStartDate(e.target.value)}
                              className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-gray-600 mb-1">Đến ngày</label>
                            <input
                              type="date"
                              value={endDate}
                              onChange={(e) => setEndDate(e.target.value)}
                              className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                            />
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="text-[11px] text-gray-500 mr-1">Chọn nhanh:</span>
                          <button
                            type="button"
                            onClick={() => applyQuickDateRange('this_month')}
                            className="px-2 py-0.5 text-[11px] rounded bg-gray-100 hover:bg-indigo-100 text-gray-700 hover:text-indigo-700 transition-colors"
                          >
                            Tháng này
                          </button>
                          <button
                            type="button"
                            onClick={() => applyQuickDateRange('last_30_days')}
                            className="px-2 py-0.5 text-[11px] rounded bg-gray-100 hover:bg-indigo-100 text-gray-700 hover:text-indigo-700 transition-colors"
                          >
                            30 ngày qua
                          </button>
                          <button
                            type="button"
                            onClick={() => applyQuickDateRange('this_year')}
                            className="px-2 py-0.5 text-[11px] rounded bg-gray-100 hover:bg-indigo-100 text-gray-700 hover:text-indigo-700 transition-colors"
                          >
                            Năm nay
                          </button>
                          {(startDate || endDate) && (
                            <button
                              type="button"
                              onClick={() => applyQuickDateRange('clear')}
                              className="px-2 py-0.5 text-[11px] rounded bg-red-50 hover:bg-red-100 text-red-600 transition-colors"
                            >
                              Xóa ngày
                            </button>
                          )}
                        </div>
                        <p className="text-[11px] text-gray-500">
                          Có thể để trống một đầu (chỉ chọn &quot;Từ ngày&quot; hoặc chỉ chọn &quot;Đến ngày&quot;).
                        </p>
                        {isDateRangeInvalid && (
                          <div className="flex items-center gap-1.5 text-xs text-red-600 font-medium">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>&quot;Từ ngày&quot; phải nhỏ hơn hoặc bằng &quot;Đến ngày&quot;.</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 4. Live Preview Summary */}
                  <div className="rounded-lg bg-white border border-indigo-200 px-3 py-2.5 text-xs">
                    {previewLoading ? (
                      <div className="flex items-center gap-2 text-indigo-700">
                        <div className="w-3.5 h-3.5 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                        <span>Đang kiểm tra các phiếu khớp điều kiện...</span>
                      </div>
                    ) : previewError ? (
                      <div className="flex items-center gap-1.5 text-red-600">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{previewError}</span>
                      </div>
                    ) : preview ? (
                      preview.totalRecords > 0 ? (
                        <div className="flex items-start gap-2 text-indigo-900">
                          <CheckCircle2 className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-semibold">
                              Sẽ đồng bộ {preview.totalRecords} phiếu ({preview.totalLines} dòng vật tư):
                            </span>{' '}
                            <span>
                              {preview.receipts} Phiếu nhập • {preview.issues} Phiếu xuất •{' '}
                              {preview.requisitions} Tờ trình
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div className="text-gray-500">
                          Không tìm thấy phiếu nào có sự khác biệt cần đồng bộ trong phạm vi đã chọn.
                        </div>
                      )
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-3 pt-4 border-t border-gray-100 shrink-0 mt-auto bg-white sticky bottom-0">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors text-sm font-medium"
              disabled={isSubmitting}
            >
              Hủy
            </button>
            <button
              type="submit"
              className="px-5 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors disabled:opacity-50 text-sm font-medium"
              disabled={isSubmitting || (syncEnabled && isDateRangeInvalid)}
            >
              {isSubmitting
                ? syncEnabled
                  ? 'Đang lưu & đồng bộ...'
                  : 'Đang lưu...'
                : syncEnabled
                ? 'Lưu & Đồng bộ phiếu'
                : 'Lưu Vật tư'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
