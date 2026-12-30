import React, { useState, useEffect, useMemo } from 'react';
import {
  Plus,
  Search,
  Eye,
  Edit,
  Trash2,
  Printer,
  CheckCircle2,
  Clock,
  ExternalLink,
  Copy,
  Check,
  AlertTriangle,
  Recycle,
  ArrowUpDown,
  FileSpreadsheet,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { supabase } from '../supabase-client';
import { usePermission } from '../hooks/usePermission';
import { AccessDenied } from '../components/AccessDenied';
import { DisposalSlip, DisposalPerson } from '../types/inventory';
import { disposalSlipFromDatabase } from '../utils/dataTransform';
import { fetchAllWithQuery } from '../utils/fetchHelpers';
import { DISPOSAL_SQL_MIGRATION } from '../utils/disposalHelpers';
import { DisposalSlipModal } from '../components/inventory/DisposalSlipModal';
import { DetailDisposalModal } from '../components/inventory/DetailDisposalModal';
import { PrintDisposalReportModal } from '../components/inventory/PrintDisposalReportModal';
import { logActivity } from '../utils/activityLogger';

type SortOption = 'date_desc' | 'date_asc' | 'code_asc' | 'code_desc';

export const InventoryDisposals: React.FC = () => {
  const { can, isOwner: isCurrentOwner } = usePermission();

  const [slips, setSlips] = useState<DisposalSlip[]>([]);
  const [loading, setLoading] = useState(true);
  const [missingTable, setMissingTable] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);

  // Filters & sorting
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [monthFilter, setMonthFilter] = useState<string>('');
  const [sortBy, setSortBy] = useState<SortOption>('date_desc');

  // Modals
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingSlip, setEditingSlip] = useState<DisposalSlip | null>(null);
  const [detailSlip, setDetailSlip] = useState<DisposalSlip | null>(null);
  const [printSlip, setPrintSlip] = useState<DisposalSlip | null>(null);

  const canView = can('inventory_disposals', 'view');
  const canCreate = can('inventory_disposals', 'create');
  const canEditOpen = can('inventory_disposals', 'edit');
  const canUnlockCompleted = isCurrentOwner || can('inventory_disposals', 'unlock');
  const canDelete = can('inventory_disposals', 'delete');
  const canExport = can('inventory_disposals', 'export');

  const fetchSlips = async () => {
    try {
      setLoading(true);
      const { data, error } = await fetchAllWithQuery('inventory_disposal_slips', {
        client: supabase,
        orderBy: 'date',
        ascending: false,
      });

      if (error) {
        if (
          error.code === '42P01' ||
          error.code === 'PGRST205' ||
          error.message?.includes('inventory_disposal_slips')
        ) {
          setMissingTable(true);
          setSlips([]);
          return;
        }
        throw error;
      }

      setMissingTable(false);
      setSlips((data || []).map((row: any) => disposalSlipFromDatabase(row)) as DisposalSlip[]);
    } catch (err) {
      console.error('Error fetching disposal slips:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!canView) return;
    fetchSlips();

    const channel = supabase
      .channel(`inventory_disposal_slips_${Math.random()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'inventory_disposal_slips' },
        () => {
          fetchSlips();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [canView]);

  // Collect historical receivers & custom groups to suggest in DisposalSlipModal
  const existingReceivers: DisposalPerson[] = useMemo(() => {
    const map = new Map<string, DisposalPerson>();
    slips.forEach((s) => {
      if (s.receiverName?.trim()) {
        map.set(s.receiverName.trim().toLowerCase(), {
          name: s.receiverName.trim(),
          department: s.receiverDepartment?.trim() || 'Tài Chính Kế Toán',
        });
      }
    });
    return Array.from(map.values());
  }, [slips]);

  const existingGroups: string[] = useMemo(() => {
    const set = new Set<string>();
    slips.forEach((s) => {
      (s.items || []).forEach((it) => {
        if (it.groupName?.trim()) set.add(it.groupName.trim());
      });
    });
    return Array.from(set);
  }, [slips]);

  const filteredSlips = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = slips.filter((slip) => {
      if (statusFilter !== 'all' && slip.status !== statusFilter) return false;
      if (monthFilter && !(slip.date || '').startsWith(monthFilter)) return false;

      if (!q) return true;
      const inCode = (slip.code || '').toLowerCase().includes(q);
      const inReceiver = (slip.receiverName || '').toLowerCase().includes(q);
      const inHandover = (slip.handoverPeople || []).some((p) =>
        (p.name || '').toLowerCase().includes(q)
      );
      const inNotes = (slip.notes || '').toLowerCase().includes(q);
      const inItems = (slip.items || []).some(
        (it) =>
          (it.itemName || '').toLowerCase().includes(q) ||
          (it.itemCode || '').toLowerCase().includes(q) ||
          (it.groupName || '').toLowerCase().includes(q)
      );
      return inCode || inReceiver || inHandover || inNotes || inItems;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'date_asc') return (a.date || '').localeCompare(b.date || '');
      if (sortBy === 'code_asc') return (a.code || '').localeCompare(b.code || '', 'vi');
      if (sortBy === 'code_desc') return (b.code || '').localeCompare(a.code || '', 'vi');
      return (b.date || '').localeCompare(a.date || '');
    });
  }, [slips, searchTerm, statusFilter, monthFilter, sortBy]);

  const stats = useMemo(() => {
    const total = slips.length;
    const open = slips.filter((s) => s.status !== 'Đã bàn giao').length;
    const completed = slips.filter((s) => s.status === 'Đã bàn giao').length;
    const totalItems = slips.reduce((sum, s) => sum + (s.items?.length || 0), 0);
    return { total, open, completed, totalItems };
  }, [slips]);

  const handleDelete = async (slip: DisposalSlip) => {
    if (!canDelete) {
      alert('Bạn không có quyền xóa phiếu vật tư hỏng/hủy!');
      return;
    }
    if (slip.status === 'Đã bàn giao' && !canUnlockCompleted) {
      alert('Phiếu đã bàn giao chỉ có Owner hoặc tài khoản có quyền Mở khóa mới được xóa!');
      return;
    }
    if (!window.confirm(`Bạn có chắc chắn muốn xóa phiếu "${slip.code}"?`)) return;

    try {
      const { error } = await supabase
        .from('inventory_disposal_slips')
        .delete()
        .eq('id', slip.id);
      if (error) throw error;

      logActivity({
        action: 'delete_disposal_slip',
        entityType: 'inventory_disposal_slip',
        entityId: slip.id,
        details: { code: slip.code },
      });
      await fetchSlips();
    } catch (err: any) {
      console.error('Error deleting disposal slip:', err);
      alert(`❌ Lỗi khi xóa phiếu: ${err?.message || ''}`);
    }
  };

  const handleExportSummaryExcel = () => {
    if (filteredSlips.length === 0) {
      alert('Không có dữ liệu để xuất Excel.');
      return;
    }
    const rows: Record<string, any>[] = [];
    filteredSlips.forEach((slip) => {
      const handoverStr = (slip.handoverPeople || []).map((p) => p.name).join(', ');
      (slip.items || []).forEach((item, idx) => {
        rows.push({
          'Số Biên Bản': slip.code,
          'Ngày Lập': slip.date ? new Date(slip.date).toLocaleDateString('vi-VN') : '',
          'Trạng Thái': slip.status,
          'Bên Bàn Giao': handoverStr,
          'Bên Nhận': slip.receiverName,
          'TT': idx + 1,
          'Hệ / Nhóm': item.groupName,
          'Tên Vật Tư': item.itemName,
          'Mã Vật Tư': item.itemCode || '',
          'ĐVT': item.unit || '',
          'Số Lượng': item.quantity,
          'Tình Trạng': item.condition || 'Hỏng, huỷ',
          'Ghi Chú': item.notes || '',
          'Link Biên Bản': slip.signedDocumentUrl || '',
        });
      });
    });

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'TongHopVatTuHong');
    XLSX.writeFile(wb, `Tong_Hop_Vat_Tu_Hong_${monthFilter || 'TatCa'}.xlsx`);
  };

  const handleCopySql = () => {
    navigator.clipboard.writeText(DISPOSAL_SQL_MIGRATION);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 3000);
  };

  if (!canView) {
    return <AccessDenied title="Quản lý Vật tư Hỏng / Hủy" />;
  }

  return (
    <div className="p-4 sm:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Recycle className="w-6 h-6 text-rose-600" />
            Vật tư Hỏng / Hủy
          </h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Quản lý bàn giao vật tư hư hỏng hàng tháng cho kế toán tiêu hủy (không ảnh hưởng tồn kho & đối soát Bravo)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canExport && filteredSlips.length > 0 && (
            <button
              type="button"
              onClick={handleExportSummaryExcel}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-white border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 text-sm font-medium shadow-2xs"
            >
              <FileSpreadsheet size={16} className="text-emerald-600" />
              Xuất Excel tổng hợp
            </button>
          )}
          {canCreate && !missingTable && (
            <button
              type="button"
              onClick={() => {
                setEditingSlip(null);
                setIsFormOpen(true);
              }}
              className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors shadow-sm text-sm font-medium"
            >
              <Plus size={18} />
              Tạo phiếu hỏng/hủy
            </button>
          )}
        </div>
      </div>

      {/* Missing SQL Table Setup Banner */}
      {missingTable && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-5 space-y-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
            <div className="flex-1 space-y-2">
              <h3 className="font-bold text-amber-900 text-base">
                Cần khởi tạo bảng dữ liệu trên Supabase (1 lần duy nhất)
              </h3>
              <p className="text-sm text-amber-800">
                Bảng <code className="px-1.5 py-0.5 bg-amber-100 rounded font-mono text-xs">inventory_disposal_slips</code> chưa tồn tại trên Supabase. Hãy sao chép đoạn SQL bên dưới (hoặc mở file <code className="font-mono text-xs">supabase-migration/36-create-inventory-disposals.sql</code>) và chạy trong <strong>Supabase SQL Editor</strong>, sau đó tải lại trang.
              </p>
              <pre className="p-3 bg-white border border-amber-200 rounded-lg text-xs font-mono text-gray-800 overflow-x-auto max-h-48">
                {DISPOSAL_SQL_MIGRATION}
              </pre>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleCopySql}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-amber-700 text-white rounded-lg hover:bg-amber-800 text-xs font-medium"
                >
                  {copiedSql ? <Check size={14} /> : <Copy size={14} />}
                  {copiedSql ? 'Đã sao chép SQL!' : 'Sao chép lệnh SQL'}
                </button>
                <button
                  type="button"
                  onClick={fetchSlips}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-amber-300 text-amber-900 rounded-lg hover:bg-amber-100 text-xs font-medium"
                >
                  Kiểm tra lại kết nối
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Summary Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white rounded-xl border border-gray-100 shadow-2xs p-4">
          <div className="text-xs font-medium text-gray-500">Tổng số phiếu</div>
          <div className="text-2xl font-bold text-gray-900 mt-1">{stats.total}</div>
        </div>
        <div className="bg-white rounded-xl border border-amber-100 shadow-2xs p-4">
          <div className="text-xs font-medium text-amber-700 flex items-center gap-1">
            <Clock size={14} /> Đang mở (Chờ ký/link)
          </div>
          <div className="text-2xl font-bold text-amber-700 mt-1">{stats.open}</div>
        </div>
        <div className="bg-white rounded-xl border border-emerald-100 shadow-2xs p-4">
          <div className="text-xs font-medium text-emerald-700 flex items-center gap-1">
            <CheckCircle2 size={14} /> Đã bàn giao
          </div>
          <div className="text-2xl font-bold text-emerald-700 mt-1">{stats.completed}</div>
        </div>
        <div className="bg-white rounded-xl border border-rose-100 shadow-2xs p-4">
          <div className="text-xs font-medium text-rose-700">Tổng mục VT hỏng</div>
          <div className="text-2xl font-bold text-rose-700 mt-1">{stats.totalItems}</div>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="bg-white rounded-xl shadow-2xs border border-gray-200 p-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5 relative">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Tìm số biên bản, tên/mã vật tư, người bàn giao..."
              className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
            />
          </div>
          <div className="md:col-span-2">
            <input
              type="month"
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              title="Lọc theo tháng"
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
            />
          </div>
          <div className="md:col-span-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
            >
              <option value="all">Tất cả trạng thái</option>
              <option value="Đang mở">Đang mở</option>
              <option value="Đã bàn giao">Đã bàn giao</option>
            </select>
          </div>
          <div className="md:col-span-3 flex items-center gap-1.5">
            <ArrowUpDown size={15} className="text-gray-400 shrink-0" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-indigo-500 outline-none"
            >
              <option value="date_desc">Ngày lập: Mới nhất</option>
              <option value="date_asc">Ngày lập: Cũ nhất</option>
              <option value="code_asc">Số biên bản: A → Z</option>
              <option value="code_desc">Số biên bản: Z → A</option>
            </select>
          </div>
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <div className="bg-white rounded-xl border border-gray-200 p-10 text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mx-auto" />
          <p className="text-sm text-gray-500 mt-3">Đang tải danh sách phiếu vật tư hỏng/hủy...</p>
        </div>
      ) : filteredSlips.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 p-10 text-center">
          <Recycle className="w-12 h-12 text-gray-300 mx-auto mb-3" />
          <h3 className="text-base font-semibold text-gray-900">Chưa có phiếu vật tư hỏng/hủy nào</h3>
          <p className="text-sm text-gray-500 mt-1">
            Bấm &quot;Tạo phiếu hỏng/hủy&quot; để lập biên bản bàn giao vật tư hỏng cho kế toán.
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden md:block bg-white rounded-xl shadow-2xs border border-gray-200 overflow-x-auto overflow-y-auto max-h-[calc(100vh-240px)]">
            <table className="w-full text-sm text-left relative">
              <thead className="bg-gray-100 border-b border-gray-200 text-xs uppercase text-gray-600 sticky top-0 z-10 shadow-sm">
                <tr>
                  <th className="px-4 py-3">Số biên bản</th>
                  <th className="px-4 py-3">Ngày lập</th>
                  <th className="px-4 py-3">Bên bàn giao</th>
                  <th className="px-4 py-3">Bên nhận</th>
                  <th className="px-4 py-3 text-center">Số mục / Tổng SL</th>
                  <th className="px-4 py-3 text-center">Trạng thái</th>
                  <th className="px-4 py-3 text-center">Biên bản ký</th>
                  <th className="px-4 py-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filteredSlips.map((slip) => {
                  const isCompleted = slip.status === 'Đã bàn giao';
                  const canEditThisSlip = isCompleted ? canUnlockCompleted : canEditOpen;
                  const totalQty = (slip.items || []).reduce(
                    (s, it) => s + Number(it.quantity || 0),
                    0
                  );
                  return (
                    <tr key={slip.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 font-semibold text-indigo-700 whitespace-nowrap">
                        {slip.code}
                      </td>
                      <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                        {slip.date ? new Date(slip.date).toLocaleDateString('vi-VN') : '-'}
                      </td>
                      <td className="px-4 py-3 text-gray-800">
                        {(slip.handoverPeople || []).map((p) => p.name).filter(Boolean).join(', ') ||
                          slip.createdBy ||
                          '-'}
                      </td>
                      <td className="px-4 py-3 text-gray-800">
                        <div>{slip.receiverName}</div>
                        <div className="text-xs text-gray-400">{slip.receiverDepartment}</div>
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        <span className="font-semibold text-gray-900">{slip.items?.length || 0}</span>
                        <span className="text-gray-400 text-xs"> mục / </span>
                        <span className="font-semibold text-rose-700">{totalQty}</span>
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                            isCompleted
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {slip.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        {slip.signedDocumentUrl ? (
                          <a
                            href={slip.signedDocumentUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
                          >
                            Xem file <ExternalLink size={12} />
                          </a>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setDetailSlip(slip)}
                            className="text-xs text-amber-700 hover:underline font-medium"
                          >
                            Chưa có link
                          </button>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setDetailSlip(slip)}
                            className="p-1.5 text-gray-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg"
                            title="Xem chi tiết & Xác nhận bàn giao"
                          >
                            <Eye size={17} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setPrintSlip(slip)}
                            className="p-1.5 text-gray-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg"
                            title="In / Tải Word biên bản"
                          >
                            <Printer size={17} />
                          </button>
                          {canEditThisSlip && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSlip(slip);
                                setIsFormOpen(true);
                              }}
                              className={`p-1.5 rounded-lg ${
                                isCompleted
                                  ? 'text-amber-600 hover:text-amber-700 hover:bg-amber-50'
                                  : 'text-gray-500 hover:text-blue-600 hover:bg-blue-50'
                              }`}
                              title={
                                isCompleted
                                  ? 'Sửa phiếu đã bàn giao (Quyền mở khóa)'
                                  : 'Chỉnh sửa phiếu'
                              }
                            >
                              <Edit size={17} />
                            </button>
                          )}
                          {canDelete && (!isCompleted || canUnlockCompleted) && (
                            <button
                              type="button"
                              onClick={() => handleDelete(slip)}
                              className="p-1.5 text-gray-500 hover:text-red-600 hover:bg-red-50 rounded-lg"
                              title="Xóa phiếu"
                            >
                              <Trash2 size={17} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden space-y-3">
            {filteredSlips.map((slip) => {
              const isCompleted = slip.status === 'Đã bàn giao';
              const canEditThisSlip = isCompleted ? canUnlockCompleted : canEditOpen;
              const totalQty = (slip.items || []).reduce(
                (s, it) => s + Number(it.quantity || 0),
                0
              );
              return (
                <div
                  key={slip.id}
                  className="bg-white rounded-xl border border-gray-200 p-4 shadow-2xs space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-indigo-700">{slip.code}</div>
                      <div className="text-xs text-gray-500 mt-0.5">
                        Ngày: {slip.date ? new Date(slip.date).toLocaleDateString('vi-VN') : '-'}
                      </div>
                    </div>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-xs font-semibold shrink-0 ${
                        isCompleted
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {slip.status}
                    </span>
                  </div>

                  <div className="text-xs text-gray-700 space-y-1">
                    <div>
                      <span className="text-gray-500">Bên giao:</span>{' '}
                      <strong>
                        {(slip.handoverPeople || []).map((p) => p.name).filter(Boolean).join(', ') ||
                          '-'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-gray-500">Bên nhận:</span>{' '}
                      <strong>{slip.receiverName}</strong> ({slip.receiverDepartment})
                    </div>
                    <div>
                      <span className="text-gray-500">Số lượng:</span>{' '}
                      <strong>{slip.items?.length || 0} mục</strong> ({totalQty} tổng SL)
                    </div>
                    {slip.signedDocumentUrl && (
                      <div>
                        <a
                          href={slip.signedDocumentUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-indigo-600 font-medium hover:underline"
                        >
                          Mở biên bản đã ký <ExternalLink size={12} />
                        </a>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-2 pt-2 border-t border-gray-100">
                    <button
                      type="button"
                      onClick={() => setDetailSlip(slip)}
                      className="flex-1 inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-medium"
                    >
                      <Eye size={14} /> Chi tiết
                    </button>
                    <button
                      type="button"
                      onClick={() => setPrintSlip(slip)}
                      className="flex-1 inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-medium"
                    >
                      <Printer size={14} /> Biên bản
                    </button>
                    {canEditThisSlip && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSlip(slip);
                          setIsFormOpen(true);
                        }}
                        className={`inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium ${
                          isCompleted
                            ? 'bg-amber-50 text-amber-700'
                            : 'bg-blue-50 text-blue-700'
                        }`}
                      >
                        <Edit size={14} /> Sửa
                      </button>
                    )}
                    {canDelete && (!isCompleted || canUnlockCompleted) && (
                      <button
                        type="button"
                        onClick={() => handleDelete(slip)}
                        className="inline-flex items-center justify-center px-2.5 py-1.5 rounded-lg bg-red-50 text-red-600 text-xs font-medium"
                        title="Xóa"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Modals */}
      <DisposalSlipModal
        isOpen={isFormOpen}
        onClose={() => {
          setIsFormOpen(false);
          setEditingSlip(null);
        }}
        slip={editingSlip}
        existingReceivers={existingReceivers}
        existingGroups={existingGroups}
        onSuccess={() => fetchSlips()}
      />

      <DetailDisposalModal
        isOpen={Boolean(detailSlip)}
        onClose={() => setDetailSlip(null)}
        slip={detailSlip}
        onUpdated={() => fetchSlips()}
      />

      <PrintDisposalReportModal
        isOpen={Boolean(printSlip)}
        onClose={() => setPrintSlip(null)}
        slip={printSlip}
      />
    </div>
  );
};
