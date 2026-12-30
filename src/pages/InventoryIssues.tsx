import React, { useState, useEffect } from 'react';
import { supabase } from '../supabase-client';
import { InventorySlip, SlipType, Requisition, Item } from '../types/inventory';
import { Plus, Search, Trash2, FileText, Download, Printer, Edit, CheckCircle, ArrowUpDown, ArrowUp, ArrowDown } from 'lucide-react';
import * as XLSX from 'xlsx';
import { SlipModal } from '../components/inventory/SlipModal';
import { DetailSlipModal } from '../components/inventory/DetailSlipModal';
import { PrintCompletionReportModal } from '../components/inventory/PrintCompletionReportModal';
import { GlobalCompletionModal } from '../components/inventory/GlobalCompletionModal';
import { useAuth } from '../contexts/AuthContext';
import { slipFromDatabase, itemFromDatabase } from '../utils/dataTransform';
import { fetchAllItems, fetchAllWithQuery } from '../utils/fetchHelpers';
import { usePermission } from '../hooks/usePermission';
import { AccessDenied } from '../components/AccessDenied';

export const InventoryIssues: React.FC = () => {
  const { profile } = useAuth();
  const { can } = usePermission();
  const [slips, setSlips] = useState<InventorySlip[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingSlip, setEditingSlip] = useState<InventorySlip | null>(null);
  const [detailSlip, setDetailSlip] = useState<InventorySlip | null>(null);
  const [printSlip, setPrintSlip] = useState<InventorySlip | null>(null);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [isGlobalCompleteModalOpen, setIsGlobalCompleteModalOpen] = useState(false);
  
  const [globalPrintItems, setGlobalPrintItems] = useState<any[]>([]);
  const [globalSourceSlipCodes, setGlobalSourceSlipCodes] = useState<string[]>([]);
  
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const loadData = async () => {
      setLoading(true);
      try {
        // Fetch Issue slips (paginated)
        const { data: slipsData, error: slipsError } = await fetchAllWithQuery('inventory_slips', {
          client: supabase,
          applyFilters: (q) => q.eq('type', 'Issue'),
        });

        if (slipsError) throw slipsError;
        setSlips((slipsData || []).map(slip => slipFromDatabase(slip)) as InventorySlip[]);

        // Fetch items for reference
        const { data: itemsData, error: itemsError } = await fetchAllItems(supabase);

        if (itemsError) throw itemsError;
        setItems((itemsData || []).map(item => itemFromDatabase(item)) as Item[]);
      } catch (error) {
        console.error('Error loading data:', error);
        alert('Lỗi tải dữ liệu: ' + (error instanceof Error ? error.message : 'Unknown error'));
      } finally {
        setLoading(false);
      }
    };

    loadData();

    // Subscribe to real-time changes
    const slipsChannel = supabase
      .channel('inventory_slips_issue_changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'inventory_slips', filter: 'type=eq.Issue' },
        (payload) => {
          if (payload.eventType === 'INSERT') {
            setSlips(prev => [...prev, slipFromDatabase(payload.new) as InventorySlip]);
          } else if (payload.eventType === 'UPDATE') {
            setSlips(prev =>
              prev.map(slip => (slip.id === payload.new.id ? (slipFromDatabase(payload.new) as InventorySlip) : slip))
            );
          } else if (payload.eventType === 'DELETE') {
            setSlips(prev => prev.filter(slip => slip.id !== payload.old.id));
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(slipsChannel);
    };
  }, []);

  const handleDelete = async (id: string) => {
    if (!can('inventory_issues', 'delete')) {
      alert('Bạn không có quyền xóa phiếu xuất. Vui lòng liên hệ Quản trị viên.');
      return;
    }

    const slipToDelete = slips.find(s => s.id === id);

    if (window.confirm(`Bạn có chắc chắn muốn xóa phiếu "${slipToDelete?.code}"?`)) {
      try {
        // Step 1: Restore inventory quantities before deleting
        if (slipToDelete?.items && slipToDelete.items.length > 0) {
          console.log(`📦 [InventoryIssues] Restoring warehouse quantities...`);
          
          for (const slipItem of slipToDelete.items) {
            if (slipItem.itemId && slipItem.quantity > 0) {
              try {
                console.log(`📈 [InventoryIssues] Adding back ${slipItem.quantity} to item ${slipItem.itemId}`);
                
                // Fetch current quantity
                const { data: itemData, error: fetchError } = await supabase
                  .from('inventory_items')
                  .select('quantity')
                  .eq('id', slipItem.itemId)
                  .single();
                
                if (fetchError) {
                  console.error(`❌ [InventoryIssues] Error fetching item ${slipItem.itemId}:`, fetchError);
                  throw fetchError;
                }
                
                // Calculate new quantity
                const currentQuantity = itemData?.quantity || 0;
                const newQuantity = currentQuantity + slipItem.quantity;
                
                console.log(`   Current: ${currentQuantity}, Adding back: ${slipItem.quantity}, New: ${newQuantity}`);
                
                // Update inventory
                const { error: updateError } = await supabase
                  .from('inventory_items')
                  .update({ quantity: newQuantity })
                  .eq('id', slipItem.itemId);
                
                if (updateError) {
                  console.error(`❌ [InventoryIssues] Error updating item ${slipItem.itemId}:`, updateError);
                  console.error(`   Error code: ${updateError.code}`);
                  console.error(`   Error message: ${updateError.message}`);
                  console.error(`   Full error:`, JSON.stringify(updateError, null, 2));
                  throw updateError;
                }
                
                // Verify the update by reading back
                const { data: verifyData, error: verifyError } = await supabase
                  .from('inventory_items')
                  .select('quantity')
                  .eq('id', slipItem.itemId)
                  .single();
                
                if (verifyError) {
                  console.warn(`⚠️ [InventoryIssues] Could not verify item ${slipItem.itemId}:`, verifyError);
                } else {
                  console.log(`🔍 [InventoryIssues] Verified - Item ${slipItem.itemId} now has quantity: ${verifyData?.quantity}`);
                }
                
                console.log(`✅ [InventoryIssues] Item ${slipItem.itemId} quantity restored to ${newQuantity}`);
              } catch (err) {
                console.error(`❌ [InventoryIssues] Error processing item ${slipItem.itemId}:`, err);
                throw err;
              }
            }
          }
          console.log(`✅ [InventoryIssues] All warehouse quantities restored`);
        }

        // Step 2: Delete the slip
        const { error } = await supabase
          .from('inventory_slips')
          .delete()
          .eq('id', id);

        if (error) throw error;

        try {
          import('../utils/activityLogger').then((mod) =>
            mod.logActivity({
              action: 'delete_issue_slip',
              entityType: 'inventory_slip',
              entityId: id,
              details: {
                code: slipToDelete.code,
                status: slipToDelete.status,
                items: slipToDelete.items || [],
              },
            })
          );
        } catch (logErr) {
          console.warn('activity log failed (delete_issue_slip):', logErr);
        }

        setSlips(prev => prev.filter(slip => slip.id !== id));
        alert('Xóa phiếu và phục hồi kho thành công');
      } catch (error) {
        console.error('Error deleting slip:', error);
        alert('Lỗi xóa phiếu: ' + (error instanceof Error ? error.message : 'Unknown error'));
      }
    }
  };

  const getItemName = (itemId: string) => {
    return items.find(i => i.id === itemId)?.name || 'N/A';
  };

  type SortField = 'date' | 'code' | 'reason' | 'status';
  type SortOrder = 'asc' | 'desc';

  const [sortField, setSortField] = useState<SortField>('date');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder(field === 'date' ? 'desc' : 'asc');
    }
  };

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) {
      return <ArrowUpDown className="w-3.5 h-3.5 text-gray-300 group-hover:text-gray-500 transition-colors" />;
    }
    return sortOrder === 'asc' ? (
      <ArrowUp className="w-3.5 h-3.5 text-red-600 font-bold" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-red-600 font-bold" />
    );
  };

  const isSlipLocked = (slipDate: string) => {
    const date = new Date(slipDate);
    const now = new Date();
    
    // Get start of current week (Monday)
    const currentDay = now.getDay();
    const diffToMonday = currentDay === 0 ? -6 : 1 - currentDay;
    const startOfCurrentWeek = new Date(now);
    startOfCurrentWeek.setDate(now.getDate() + diffToMonday);
    startOfCurrentWeek.setHours(0, 0, 0, 0);
  
    return date < startOfCurrentWeek;
  };

  const getSlipDisplayStatus = (slip: InventorySlip) => {
    if (slip.status === 'Đã hoàn thành') return slip.status;
    if (isSlipLocked(slip.date)) return 'Đã khóa';
    return slip.status || 'Đang mở';
  };

  const filteredSlips = React.useMemo(() => {
    const search = searchTerm.trim().toLowerCase();
    const result = slips.filter(slip =>
      slip.code.toLowerCase().includes(search) ||
      (slip.reason && slip.reason.toLowerCase().includes(search))
    );

    result.sort((a, b) => {
      let comparison = 0;
      if (sortField === 'date') {
        const timeA = new Date(a.date).getTime() || 0;
        const timeB = new Date(b.date).getTime() || 0;
        comparison = timeA - timeB;
      } else if (sortField === 'code') {
        comparison = (a.code || '').localeCompare(b.code || '', 'vi', { numeric: true, sensitivity: 'base' });
      } else if (sortField === 'reason') {
        comparison = (a.reason || '').localeCompare(b.reason || '', 'vi');
      } else if (sortField === 'status') {
        const statA = getSlipDisplayStatus(a);
        const statB = getSlipDisplayStatus(b);
        comparison = statA.localeCompare(statB, 'vi');
      }
      return sortOrder === 'asc' ? comparison : -comparison;
    });

    return result;
  }, [slips, searchTerm, sortField, sortOrder]);

  const handleExportExcel = () => {
    const dataToExport = filteredSlips.map(slip => ({
      'Mã phiếu': slip.code,
      'Ngày xuất': new Date(slip.date).toLocaleDateString('vi-VN'),
      'Lý do xuất': slip.reason || '',
      'Người yêu cầu': slip.requester || '',
      'Trạng thái': getSlipDisplayStatus(slip),
      'Số lượng vật tư': slip.items?.length || 0
    }));

    const ws = XLSX.utils.json_to_sheet(dataToExport);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Danh_sach_phieu_xuat");
    XLSX.writeFile(wb, "Danh_sach_phieu_xuat.xlsx");
  };

  if (!can('inventory_issues', 'view')) {
    return <AccessDenied title="Phiếu Xuất Kho" />;
  }

  return (
    <div className="space-y-6 p-6">
      {/* Header */}
        <div className="flex justify-between items-start md:items-center gap-3 mb-4 flex-wrap">
          <h1 className="text-2xl md:text-3xl font-bold text-gray-800 whitespace-nowrap">Phiếu Xuất Kho</h1>
          <div className="flex flex-wrap gap-2">
            {can('inventory_issues', 'edit') && (
              <button
                onClick={() => setIsGlobalCompleteModalOpen(true)}
                className="flex items-center justify-center gap-1.5 px-2 py-2 text-sm font-medium bg-teal-600 text-white rounded-lg hover:bg-teal-700 shadow-sm"
              >
                <CheckCircle size={18} /> Hoàn Thành
              </button>
            )}
            {can('inventory_issues', 'create') && (
              <button
                onClick={() => { setEditingSlip(null); setIsModalOpen(true); }}
                className="flex items-center justify-center gap-1.5 px-2 py-2 text-sm font-medium bg-red-600 text-white rounded-lg hover:bg-red-700 shadow-sm"
              >
                <Plus size={18} /> Thêm Phiếu
              </button>
            )}
            {can('inventory_issues', 'export') && (
              <button
                onClick={handleExportExcel}
                className="hidden md:flex items-center gap-1.5 px-3 py-2 text-sm font-medium bg-green-600 text-white rounded-lg hover:bg-green-700 shadow-sm"
              >
                <Download size={18} /> Xuất Excel
              </button>
            )}
          </div>
        </div>

        {/* Search & Sort Bar */}
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
            <input
              type="text"
              placeholder="Tìm kiếm theo mã phiếu hoặc lý do xuất..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-red-500 outline-none text-sm"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div className="relative min-w-[210px] w-full sm:w-auto">
              <ArrowUpDown className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4 pointer-events-none" />
              <select
                value={`${sortField}_${sortOrder}`}
                onChange={(e) => {
                  const [field, order] = e.target.value.split('_');
                  setSortField(field as any);
                  setSortOrder(order as any);
                }}
                className="w-full pl-9 pr-8 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-red-500 outline-none appearance-none font-medium text-gray-700 shadow-xs cursor-pointer"
              >
                <option value="date_desc">Ngày: Mới nhất trước</option>
                <option value="date_asc">Ngày: Cũ nhất trước</option>
                <option value="code_asc">Mã phiếu: A → Z</option>
                <option value="code_desc">Mã phiếu: Z → A</option>
                <option value="reason_asc">Lý do: A → Z</option>
                <option value="reason_desc">Lý do: Z → A</option>
                <option value="status_asc">Trạng thái: A → Z</option>
                <option value="status_desc">Trạng thái: Z → A</option>
              </select>
            </div>
          </div>
        </div>

      {/* Loading */}
      {loading && <div className="text-center py-4 text-gray-600">Đang tải dữ liệu...</div>}

      {/* Table & Mobile View */}
      {!loading && (
        <>
        <div className="hidden md:block bg-white rounded-lg shadow overflow-x-auto overflow-y-auto max-h-[calc(100vh-240px)]">
          <table className="w-full relative">
            <thead className="bg-gray-100 border-b sticky top-0 z-10 shadow-sm">
              <tr>
                <th 
                  onClick={() => handleSort('code')}
                  className="px-6 py-3 text-left text-sm font-semibold cursor-pointer select-none hover:bg-gray-200/80 transition-colors group"
                >
                  <div className="flex items-center gap-1.5">
                    <span>Mã Phiếu</span>
                    {renderSortIcon('code')}
                  </div>
                </th>
                <th 
                  onClick={() => handleSort('date')}
                  className="px-6 py-3 text-left text-sm font-semibold cursor-pointer select-none hover:bg-gray-200/80 transition-colors group"
                >
                  <div className="flex items-center gap-1.5">
                    <span>Ngày</span>
                    {renderSortIcon('date')}
                  </div>
                </th>
                <th 
                  onClick={() => handleSort('reason')}
                  className="px-6 py-3 text-left text-sm font-semibold cursor-pointer select-none hover:bg-gray-200/80 transition-colors group"
                >
                  <div className="flex items-center gap-1.5">
                    <span>Lý Do</span>
                    {renderSortIcon('reason')}
                  </div>
                </th>
                <th className="px-6 py-3 text-center text-sm font-semibold">Tiến Độ HT</th>
                <th 
                  onClick={() => handleSort('status')}
                  className="px-6 py-3 text-center text-sm font-semibold cursor-pointer select-none hover:bg-gray-200/80 transition-colors group"
                >
                  <div className="flex items-center justify-center gap-1.5">
                    <span>Trạng Thái</span>
                    {renderSortIcon('status')}
                  </div>
                </th>
                <th className="px-6 py-3 text-center text-sm font-semibold">Thao Tác</th>
              </tr>
            </thead>
            <tbody>
              {filteredSlips.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-8 text-center text-gray-500">
                    Không có phiếu xuất nào
                  </td>
                </tr>
              ) : (
                filteredSlips.map((slip) => (
                  <tr key={slip.id} className="border-b hover:bg-gray-50">
                    <td className="px-6 py-4 text-sm font-medium text-gray-900">{slip.code}</td>
                    <td className="px-6 py-4 text-sm text-gray-600">
                      {new Date(slip.date).toLocaleDateString('vi-VN')}
                    </td>
                    <td className="px-6 py-4 text-sm text-gray-600">{slip.reason || '-'}</td>
                    <td className="px-6 py-4 text-sm text-center font-semibold">
                      {(() => {
                        const items = slip.items as any[] || [];
                        const total = items.length;
                        const completed = items.filter(i => (i.completedQuantity || 0) >= (i.quantity || 1)).length;
                        return (
                          <span className={completed >= total && total > 0 ? 'text-green-600' : 'text-orange-600'}>
                            {completed} / {total}
                          </span>
                        );
                      })()}
                    </td>
                    <td className="px-6 py-4 text-sm text-center">
                      <span
                        className={`px-3 py-1 rounded-full text-xs font-semibold ${
                          getSlipDisplayStatus(slip) === 'Đã đóng'
                            ? 'bg-green-100 text-green-800'
                            : getSlipDisplayStatus(slip) === 'Đã hoàn thành'
                              ? 'bg-blue-100 text-blue-800'
                              : getSlipDisplayStatus(slip) === 'Đã khóa'
                                ? 'bg-gray-200 text-gray-800'
                                : 'bg-yellow-100 text-yellow-800'
                        }`}
                      >
                        {getSlipDisplayStatus(slip)}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-sm text-center">
                      <div className="flex justify-center gap-2">
                        <button
                          onClick={() => {
                            setDetailSlip(slip);
                            setIsDetailModalOpen(true);
                          }}
                          className="p-2 text-blue-600 hover:bg-blue-50 rounded"
                          title="Xem chi tiết"
                        >
                          <FileText size={18} />
                        </button>
                        <button
                          onClick={() => {
                            setPrintSlip(slip);
                            setIsPrintModalOpen(true);
                          }}
                          className="p-2 text-green-600 hover:bg-green-50 rounded"
                          title="In phiếu xác nhận"
                        >
                          <Printer size={18} />
                        </button>
                        {((can('inventory_issues', 'edit') && !isSlipLocked(slip.date) && slip.status !== 'Đã hoàn thành' && slip.status !== 'Đã đóng') ||
                          ((isSlipLocked(slip.date) || slip.status === 'Đã hoàn thành' || slip.status === 'Đã đóng') && can('inventory_issues', 'unlock'))) && (
                          <button
                            onClick={() => {
                              setEditingSlip(slip);
                              setIsModalOpen(true);
                            }}
                            className={`p-2 rounded ${
                              isSlipLocked(slip.date) || slip.status === 'Đã hoàn thành' || slip.status === 'Đã đóng'
                                ? 'text-amber-600 hover:bg-amber-50'
                                : 'text-indigo-600 hover:bg-indigo-50'
                            }`}
                            title={
                              isSlipLocked(slip.date) || slip.status === 'Đã hoàn thành' || slip.status === 'Đã đóng'
                                ? 'Sửa phiếu đã khóa / hoàn thành (Quyền mở khóa)'
                                : 'Sửa'
                            }
                          >
                            <Edit size={18} />
                          </button>
                        )}
                        {can('inventory_issues', 'delete') && (
                          <button
                            onClick={() => handleDelete(slip.id)}
                            className="p-2 text-red-600 hover:bg-red-50 rounded"
                            title="Xóa"
                          >
                            <Trash2 size={18} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile View */}
        <div className="md:hidden grid grid-cols-1 gap-4 pb-24">
          {filteredSlips.length === 0 ? (
            <div className="text-center py-8 text-gray-500 bg-white rounded-lg shadow">Không có phiếu xuất nào</div>
          ) : (
            filteredSlips.map((slip) => (
              <div key={slip.id} className="bg-white p-4 rounded-lg shadow border border-gray-200">
                <div className="flex justify-between items-start mb-3">
                  <div>
                    <h3 className="font-semibold text-lg text-gray-900">{slip.code}</h3>
                    <p className="text-sm text-gray-500">{new Date(slip.date).toLocaleDateString('vi-VN')}</p>
                  </div>
                  <span className={`px-2 py-1 rounded-full text-xs font-semibold ${
                    getSlipDisplayStatus(slip) === 'Đã đóng'
                      ? 'bg-green-100 text-green-800'
                      : getSlipDisplayStatus(slip) === 'Đã hoàn thành'
                        ? 'bg-blue-100 text-blue-800'
                        : getSlipDisplayStatus(slip) === 'Đã khóa'
                          ? 'bg-gray-200 text-gray-800'
                          : 'bg-yellow-100 text-yellow-800'
                  }`}>
                    {getSlipDisplayStatus(slip)}
                  </span>
                </div>
                <div className="text-sm text-gray-600 mb-4 flex justify-between">
                  <div>
                    <span className="block text-xs text-gray-400">Lý do</span>
                    <span className="font-medium text-gray-800">{slip.reason || '-'}</span>
                  </div>
                  <div className="text-right">
                    <span className="block text-xs text-gray-400">Tiến Độ HT</span>
                    {(() => {
                      const items = slip.items as any[] || [];
                      const total = items.length;
                      const completed = items.filter(i => (i.completedQuantity || 0) >= (i.quantity || 1)).length;
                      return (
                        <span className={`font-semibold ${completed >= total && total > 0 ? 'text-green-600' : 'text-orange-600'}`}>
                          {completed} / {total}
                        </span>
                      );
                    })()}
                  </div>
                </div>
                <div className="flex justify-end gap-2 border-t pt-3">
                  <button
                    onClick={() => {
                      setDetailSlip(slip);
                      setIsDetailModalOpen(true);
                    }}
                    className="p-2 text-blue-600 bg-blue-50 hover:bg-blue-100 rounded-md"
                    title="Xem chi tiết"
                  >
                    <FileText size={18} />
                  </button>
                  <button
                    onClick={() => {
                      setPrintSlip(slip);
                      setIsPrintModalOpen(true);
                    }}
                    className="p-2 text-green-600 bg-green-50 hover:bg-green-100 rounded-md"
                    title="In phiếu xác nhận"
                  >
                    <Printer size={18} />
                  </button>
                  {((can('inventory_issues', 'edit') && !isSlipLocked(slip.date) && slip.status !== 'Đã hoàn thành' && slip.status !== 'Đã đóng') ||
                    ((isSlipLocked(slip.date) || slip.status === 'Đã hoàn thành' || slip.status === 'Đã đóng') && can('inventory_issues', 'unlock'))) && (
                    <button
                      onClick={() => {
                        setEditingSlip(slip);
                        setIsModalOpen(true);
                      }}
                      className={`p-2 rounded-md ${
                        isSlipLocked(slip.date) || slip.status === 'Đã hoàn thành' || slip.status === 'Đã đóng'
                          ? 'text-amber-600 bg-amber-50 hover:bg-amber-100'
                          : 'text-indigo-600 bg-indigo-50 hover:bg-indigo-100'
                      }`}
                      title={
                        isSlipLocked(slip.date) || slip.status === 'Đã hoàn thành' || slip.status === 'Đã đóng'
                          ? 'Sửa phiếu đã khóa / hoàn thành (Quyền mở khóa)'
                          : 'Sửa'
                      }
                    >
                      <Edit size={18} />
                    </button>
                  )}
                  {can('inventory_issues', 'delete') && (
                    <button
                      onClick={() => handleDelete(slip.id)}
                      className="p-2 text-red-600 bg-red-50 hover:bg-red-100 rounded-md"
                      title="Xóa"
                    >
                      <Trash2 size={18} />
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
        </>
      )}

      {/* Modals */}
      <SlipModal
        isOpen={isModalOpen}
        slip={editingSlip}
        type={SlipType.Issue}
        onClose={() => {
          setIsModalOpen(false);
          setEditingSlip(null);
        }}
      />

      <DetailSlipModal
        isOpen={isDetailModalOpen}
        slip={detailSlip}
        onClose={() => {
          setIsDetailModalOpen(false);
          setDetailSlip(null);
        }}
      />

      <PrintCompletionReportModal
        isOpen={isPrintModalOpen}
        slip={printSlip}
        items={items}
        globalPrintItems={globalPrintItems}
        globalSourceSlipCodes={globalSourceSlipCodes}
        onClose={() => {
          setIsPrintModalOpen(false);
          setPrintSlip(null);
          setGlobalPrintItems([]);
          setGlobalSourceSlipCodes([]);
        }}
      />

      <GlobalCompletionModal
        isOpen={isGlobalCompleteModalOpen}
        onClose={() => setIsGlobalCompleteModalOpen(false)}
        onPrintReport={(itemsToPrint, sourceSlips) => {
          setGlobalPrintItems(itemsToPrint);
          setGlobalSourceSlipCodes(sourceSlips);
          setIsPrintModalOpen(true);
        }}
      />
    </div>
  );
};
