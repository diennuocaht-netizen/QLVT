import React, { useState, useEffect } from 'react';
import {
  X,
  FileText,
  Download,
  Printer,
  CheckCircle2,
  ExternalLink,
  Link2,
  LockOpen,
  AlertCircle,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { DisposalSlip } from '../../types/inventory';
import { supabase } from '../../supabase-client';
import { useAuth } from '../../contexts/AuthContext';
import { usePermission } from '../../hooks/usePermission';
import { groupDisposalItems, isValidHttpUrl } from '../../utils/disposalHelpers';
import { logActivity } from '../../utils/activityLogger';
import { PrintDisposalReportModal } from './PrintDisposalReportModal';

interface DetailDisposalModalProps {
  isOpen: boolean;
  onClose: () => void;
  slip: DisposalSlip | null;
  onUpdated?: () => void;
}

export const DetailDisposalModal: React.FC<DetailDisposalModalProps> = ({
  isOpen,
  onClose,
  slip,
  onUpdated,
}) => {
  const { profile } = useAuth();
  const { can, isOwner: isCurrentOwner } = usePermission();

  const [isPrintOpen, setIsPrintOpen] = useState(false);
  const [linkInput, setLinkInput] = useState('');
  const [savingStatus, setSavingStatus] = useState(false);

  useEffect(() => {
    if (isOpen && slip) {
      setLinkInput(slip.signedDocumentUrl || '');
    }
  }, [isOpen, slip?.id, slip?.signedDocumentUrl]);

  if (!isOpen || !slip) return null;

  const grouped = groupDisposalItems(slip.items || []);
  const totalQuantity = (slip.items || []).reduce((sum, it) => sum + Number(it.quantity || 0), 0);
  const isCompleted = slip.status === 'Đã bàn giao';
  const canConfirmHandover = !isCompleted && can('inventory_disposals', 'edit');
  const canUnlockCompleted = isCompleted && (isCurrentOwner || can('inventory_disposals', 'unlock'));

  const handleConfirmComplete = async () => {
    const trimmed = linkInput.trim();
    if (!trimmed) {
      alert('❌ Vui lòng dán link biên bản đã ký để xác nhận hoàn thành bàn giao.');
      return;
    }
    if (!isValidHttpUrl(trimmed)) {
      alert('❌ Link biên bản không hợp lệ (cần bắt đầu bằng http:// hoặc https://).');
      return;
    }

    setSavingStatus(true);
    try {
      const nowIso = new Date().toISOString();
      const confirmedBy = profile?.display_name || profile?.email || 'Unknown';
      const { error } = await supabase
        .from('inventory_disposal_slips')
        .update({
          status: 'Đã bàn giao',
          signed_document_url: trimmed,
          completed_at: slip.completedAt || nowIso,
          completed_by: slip.completedBy || confirmedBy,
        })
        .eq('id', slip.id);

      if (error) throw error;

      logActivity({
        action: 'complete_disposal_slip',
        entityType: 'inventory_disposal_slip',
        entityId: slip.id,
        details: { code: slip.code, signedDocumentUrl: trimmed },
      });

      alert('✅ Đã xác nhận hoàn thành bàn giao vật tư hỏng/hủy!');
      onUpdated?.();
      onClose();
    } catch (err: any) {
      console.error('Error completing disposal slip:', err);
      alert(`❌ Lỗi xác nhận bàn giao: ${err?.message || 'Không thể cập nhật'}`);
    } finally {
      setSavingStatus(false);
    }
  };

  const handleReopenSlip = async () => {
    if (!canUnlockCompleted) return;
    if (!window.confirm('Mở khóa phiếu đã bàn giao để chuyển về trạng thái "Đang mở"?')) return;

    setSavingStatus(true);
    try {
      const { error } = await supabase
        .from('inventory_disposal_slips')
        .update({ status: 'Đang mở' })
        .eq('id', slip.id);
      if (error) throw error;

      logActivity({
        action: 'reopen_disposal_slip',
        entityType: 'inventory_disposal_slip',
        entityId: slip.id,
        details: { code: slip.code },
      });

      alert('✅ Đã mở khóa phiếu về trạng thái "Đang mở".');
      onUpdated?.();
      onClose();
    } catch (err: any) {
      console.error('Error reopening disposal slip:', err);
      alert(`❌ Lỗi mở khóa phiếu: ${err?.message || 'Không thể cập nhật'}`);
    } finally {
      setSavingStatus(false);
    }
  };

  const handleExportExcel = () => {
    const generalInfo = [
      { A: 'BIÊN BẢN BÀN GIAO VẬT TƯ HỎNG / HỦY' },
      { A: 'Số biên bản:', B: slip.code },
      { A: 'Ngày lập:', B: new Date(slip.date).toLocaleDateString('vi-VN') },
      {
        A: 'Bên bàn giao:',
        B: (slip.handoverPeople || [])
          .map((p) => `${p.name} (${p.department})`)
          .join('; '),
      },
      { A: 'Bên nhận bàn giao:', B: `${slip.receiverName} (${slip.receiverDepartment})` },
      { A: 'Lý do bàn giao:', B: slip.reason },
      { A: 'Trạng thái:', B: slip.status },
      { A: 'Link biên bản đã ký:', B: slip.signedDocumentUrl || '-' },
      {},
    ];

    const headerRow = {
      A: 'TT',
      B: 'Hệ / Nhóm',
      C: 'Tên vật tư',
      D: 'Mã vật tư',
      E: 'ĐVT',
      F: 'Số lượng',
      G: 'Tình trạng',
      H: 'Ghi chú',
    };

    const itemRows: Record<string, any>[] = [];
    grouped.forEach((group) => {
      itemRows.push({
        A: group.roman,
        B: group.groupName,
        C: '',
        D: '',
        E: '',
        F: '',
        G: '',
        H: '',
      });
      group.items.forEach((item, idx) => {
        itemRows.push({
          A: idx + 1,
          B: group.groupName,
          C: item.itemName,
          D: item.itemCode || '',
          E: item.unit || '',
          F: item.quantity,
          G: item.condition || 'Hỏng, huỷ',
          H: item.notes || '',
        });
      });
    });

    const ws = XLSX.utils.json_to_sheet([...generalInfo, headerRow, ...itemRows], {
      skipHeader: true,
    });
    ws['!cols'] = [
      { wch: 8 },
      { wch: 18 },
      { wch: 36 },
      { wch: 22 },
      { wch: 10 },
      { wch: 10 },
      { wch: 14 },
      { wch: 24 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'VatTuHong');
    const safeName = (slip.code || 'Phieu').replace(/[^a-zA-Z0-9_-]/g, '_');
    XLSX.writeFile(wb, `Vat_Tu_Hong_${safeName}.xlsx`);
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4">
        <div className="bg-white rounded-xl shadow-xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-gray-200 bg-gray-50 shrink-0 gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2.5 rounded-lg bg-rose-50 text-rose-600 shrink-0">
                <FileText className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg sm:text-xl font-bold text-gray-900 truncate">
                    Chi tiết Phiếu Vật tư Hỏng: {slip.code}
                  </h2>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                      isCompleted
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {slip.status}
                  </span>
                </div>
                <p className="text-xs text-gray-500 mt-0.5">
                  Ngày lập: {new Date(slip.date).toLocaleDateString('vi-VN')} • Người lập: {slip.createdBy || '-'}
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-200/70 rounded-lg shrink-0"
            >
              <X size={22} />
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
            {/* Parties & General Info */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-gray-50 p-4 rounded-xl border border-gray-200 text-sm">
              <div className="space-y-1.5">
                <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                  1. Bên bàn giao
                </div>
                {(slip.handoverPeople || []).map((p, i) => (
                  <div key={i} className="text-gray-900">
                    • <strong>{p.name}</strong>{' '}
                    <span className="text-gray-500">({p.department || 'Đội Điện Nước'})</span>
                  </div>
                ))}
              </div>
              <div className="space-y-1.5">
                <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                  2. Bên nhận bàn giao
                </div>
                <div className="text-gray-900">
                  • <strong>{slip.receiverName}</strong>{' '}
                  <span className="text-gray-500">({slip.receiverDepartment})</span>
                </div>
                <div className="text-xs text-gray-600 pt-1">
                  <strong>Lý do:</strong> {slip.reason}
                </div>
              </div>
              {slip.notes && (
                <div className="md:col-span-2 pt-2 border-t border-gray-200 text-xs text-gray-600">
                  <strong>Ghi chú phiếu:</strong> {slip.notes}
                </div>
              )}
            </div>

            {/* Signed Document / Completion Confirmation Box */}
            <div
              className={`p-4 rounded-xl border ${
                isCompleted
                  ? 'bg-emerald-50/70 border-emerald-200'
                  : 'bg-indigo-50/60 border-indigo-200'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                  {isCompleted ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <Link2 className="w-4 h-4 text-indigo-600" />
                  )}
                  <span>
                    {isCompleted
                      ? 'Biên bản đã ký xác nhận hoàn thành bàn giao'
                      : 'Import link biên bản đã ký để xác nhận hoàn thành'}
                  </span>
                </div>
                {isCompleted && slip.completedAt && (
                  <span className="text-xs text-emerald-700">
                    Xác nhận lúc {new Date(slip.completedAt).toLocaleString('vi-VN')}
                    {slip.completedBy ? ` bởi ${slip.completedBy}` : ''}
                  </span>
                )}
              </div>

              {isCompleted && slip.signedDocumentUrl && (
                <div className="flex flex-wrap items-center justify-between gap-2 bg-white px-3.5 py-2.5 rounded-lg border border-emerald-200 text-sm mb-2">
                  <a
                    href={slip.signedDocumentUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-indigo-600 hover:text-indigo-800 hover:underline truncate flex-1 flex items-center gap-1.5 font-medium"
                  >
                    <ExternalLink size={15} className="shrink-0" />
                    <span className="truncate">{slip.signedDocumentUrl}</span>
                  </a>
                </div>
              )}

              {(canConfirmHandover || canUnlockCompleted) && (
                <div className="flex flex-col sm:flex-row gap-2 mt-2">
                  <input
                    type="url"
                    value={linkInput}
                    onChange={(e) => setLinkInput(e.target.value)}
                    placeholder="Dán link biên bản đã ký (Google Drive, PDF...) — https://..."
                    className="flex-1 px-3.5 py-2 border border-gray-300 rounded-lg bg-white text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleConfirmComplete}
                    disabled={savingStatus}
                    className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 text-sm font-medium disabled:opacity-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <CheckCircle2 size={16} />
                    {savingStatus
                      ? 'Đang lưu...'
                      : isCompleted
                      ? 'Cập nhật link biên bản'
                      : 'Xác nhận hoàn thành'}
                  </button>
                  {canUnlockCompleted && (
                    <button
                      type="button"
                      onClick={handleReopenSlip}
                      disabled={savingStatus}
                      className="px-3.5 py-2 bg-amber-100 text-amber-800 border border-amber-300 rounded-lg hover:bg-amber-200 text-sm font-medium disabled:opacity-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <LockOpen size={15} />
                      Mở khóa
                    </button>
                  )}
                </div>
              )}

              {!isCompleted && !canConfirmHandover && (
                <p className="text-xs text-gray-600 flex items-center gap-1.5 mt-1">
                  <AlertCircle size={14} /> Bạn chỉ có quyền xem phiếu này.
                </p>
              )}
            </div>

            {/* Grouped Items Display */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-semibold text-gray-900">
                  Danh sách vật tư bàn giao ({slip.items?.length || 0} mục • Tổng SL: {totalQuantity})
                </h3>
              </div>

              {/* Desktop Table */}
              <div className="hidden md:block border border-gray-200 rounded-xl overflow-auto max-h-[52vh]">
                <table className="w-full text-sm text-left relative">
                  <thead className="bg-gray-100 border-b border-gray-200 text-xs uppercase text-gray-700 sticky top-0 z-10 shadow-sm">
                    <tr>
                      <th className="px-3 py-2.5 text-center w-12">TT</th>
                      <th className="px-3 py-2.5">Tên vật tư</th>
                      <th className="px-3 py-2.5 text-center">Mã vật tư</th>
                      <th className="px-3 py-2.5 text-center w-20">ĐVT</th>
                      <th className="px-3 py-2.5 text-center w-16">SL</th>
                      <th className="px-3 py-2.5 text-center w-28">Tình trạng</th>
                      <th className="px-3 py-2.5">Ghi chú</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {grouped.map((group) => (
                      <React.Fragment key={group.groupName}>
                        <tr className="bg-indigo-50/60 font-semibold text-indigo-950">
                          <td className="px-3 py-2 text-center">{group.roman}</td>
                          <td colSpan={6} className="px-3 py-2">
                            {group.groupName} ({group.items.length} mục)
                          </td>
                        </tr>
                        {group.items.map((item, idx) => (
                          <tr key={item.id || `${group.groupName}-${idx}`} className="hover:bg-gray-50">
                            <td className="px-3 py-2.5 text-center text-gray-500">{idx + 1}</td>
                            <td className="px-3 py-2.5 font-medium text-gray-900">
                              {item.itemName}
                            </td>
                            <td className="px-3 py-2.5 text-center font-mono text-xs text-gray-600">
                              {item.itemCode || <span className="text-gray-400 italic">Ngoài DM</span>}
                            </td>
                            <td className="px-3 py-2.5 text-center text-gray-600">
                              {item.unit || '-'}
                            </td>
                            <td className="px-3 py-2.5 text-center font-bold text-gray-900">
                              {item.quantity}
                            </td>
                            <td className="px-3 py-2.5 text-center">
                              <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 text-xs font-medium">
                                {item.condition || 'Hỏng, huỷ'}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-gray-600 text-xs">
                              {item.notes || '-'}
                            </td>
                          </tr>
                        ))}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards */}
              <div className="md:hidden space-y-4">
                {grouped.map((group) => (
                  <div key={group.groupName} className="space-y-2">
                    <div className="px-3 py-1.5 bg-indigo-50 border border-indigo-100 rounded-lg text-xs font-bold text-indigo-900">
                      {group.roman}. {group.groupName} ({group.items.length})
                    </div>
                    {group.items.map((item, idx) => (
                      <div
                        key={item.id || `${group.groupName}-${idx}`}
                        className="p-3 rounded-lg border border-gray-200 bg-white space-y-1 text-sm"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-semibold text-gray-900">
                            {idx + 1}. {item.itemName}
                          </div>
                          <span className="px-2 py-0.5 rounded bg-gray-100 text-gray-800 text-xs font-bold shrink-0">
                            {item.quantity} {item.unit}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
                          <span className="font-mono">
                            {item.itemCode || 'Ngoài danh mục'}
                          </span>
                          <span>•</span>
                          <span className="text-rose-700 font-medium">
                            {item.condition || 'Hỏng, huỷ'}
                          </span>
                        </div>
                        {item.notes && (
                          <div className="text-xs text-gray-600 pt-1">Ghi chú: {item.notes}</div>
                        )}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Footer actions */}
          <div className="px-4 sm:px-6 py-4 border-t border-gray-200 bg-gray-50 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setIsPrintOpen(true)}
                className="flex items-center gap-1.5 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 text-sm font-medium shadow-xs"
              >
                <Printer size={16} />
                Xuất / In Biên Bản
              </button>
              {can('inventory_disposals', 'export') && (
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="flex items-center gap-1.5 px-4 py-2 bg-white border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-100 text-sm font-medium"
                >
                  <Download size={16} />
                  Xuất Excel
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 bg-white border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-100 text-sm font-medium ml-auto"
            >
              Đóng
            </button>
          </div>
        </div>
      </div>

      <PrintDisposalReportModal
        isOpen={isPrintOpen}
        onClose={() => setIsPrintOpen(false)}
        slip={slip}
      />
    </>
  );
};
