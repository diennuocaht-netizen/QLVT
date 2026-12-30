import React, { useEffect, useState, useMemo } from 'react';
import {
  X,
  FileText,
  TrendingUp,
  TrendingDown,
  Package,
  MapPin,
  Tag,
  Layers,
  History,
  Search,
  User,
  Clock,
  RefreshCw,
} from 'lucide-react';
import { Item, InventorySlip, Requisition } from '../../types/inventory';
import { supabase } from '../../supabase-client';
import { slipFromDatabase, requisitionFromDatabase } from '../../utils/dataTransform';
import { fetchAllRows, fetchAllWithQuery } from '../../utils/fetchHelpers';
import {
  buildItemTraceability,
  filterAndFormatItemActivityLogs,
  type ItemActivityLogEntry,
} from '../../utils/itemTraceability';

interface ItemTraceabilityModalProps {
  isOpen: boolean;
  onClose: () => void;
  item: Item | null;
}

type TraceTab = 'all' | 'receipts' | 'issues' | 'requisitions' | 'logs';
type LogCategoryFilter = 'all' | 'item' | 'slip' | 'sync';

export const ItemTraceabilityModal: React.FC<ItemTraceabilityModalProps> = ({
  isOpen,
  onClose,
  item,
}) => {
  const [slips, setSlips] = useState<InventorySlip[]>([]);
  const [requisitions, setRequisitions] = useState<Requisition[]>([]);
  const [rawLogs, setRawLogs] = useState<any[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [activeTab, setActiveTab] = useState<TraceTab>('all');
  const [logSearch, setLogSearch] = useState('');
  const [logCategory, setLogCategory] = useState<LogCategoryFilter>('all');
  const [locations, setLocations] = useState<{ id: string; code: string; name: string }[]>([]);

  const loadAllData = async () => {
    setLoadingLogs(true);
    try {
      const [slipsRes, reqsRes, locRes, logsRes] = await Promise.all([
        fetchAllRows('inventory_slips', supabase),
        fetchAllRows('inventory_requisitions', supabase),
        supabase.from('inventory_locations').select('*'),
        fetchAllWithQuery('activity_logs', {
          client: supabase,
          orderBy: 'created_at',
          ascending: false,
          maxRows: 5000,
        }),
      ]);

      if (slipsRes.data) {
        setSlips(slipsRes.data.map((slip: any) => slipFromDatabase(slip)) as InventorySlip[]);
      }
      if (reqsRes.data) {
        setRequisitions(reqsRes.data.map((r: any) => requisitionFromDatabase(r)) as Requisition[]);
      }
      if (locRes.data) {
        setLocations(locRes.data);
      }
      if (!logsRes.error && logsRes.data) {
        setRawLogs(logsRes.data);
      }
    } catch (err) {
      console.error('Error loading traceability data:', err);
    } finally {
      setLoadingLogs(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab('all');
    setLogSearch('');
    setLogCategory('all');
    loadAllData();

    const slipsChannel = supabase
      .channel(`trace_slips_${Math.random()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_slips' }, () => {
        fetchAllRows('inventory_slips', supabase).then(({ data }) => {
          if (data) setSlips(data.map((slip: any) => slipFromDatabase(slip)) as InventorySlip[]);
        });
      })
      .subscribe();

    const reqsChannel = supabase
      .channel(`trace_reqs_${Math.random()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'inventory_requisitions' },
        () => {
          fetchAllRows('inventory_requisitions', supabase).then(({ data }) => {
            if (data) setRequisitions(data.map((r: any) => requisitionFromDatabase(r)) as Requisition[]);
          });
        }
      )
      .subscribe();

    const logsChannel = supabase
      .channel(`trace_logs_${Math.random()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'activity_logs' }, () => {
        fetchAllWithQuery('activity_logs', {
          client: supabase,
          orderBy: 'created_at',
          ascending: false,
          maxRows: 5000,
        }).then(({ data }) => {
          if (data) setRawLogs(data);
        });
      })
      .subscribe();

    return () => {
      supabase.removeChannel(slipsChannel);
      supabase.removeChannel(reqsChannel);
      supabase.removeChannel(logsChannel);
    };
  }, [isOpen, item?.id]);

  const traceability = useMemo(() => {
    if (!item) return null;
    return buildItemTraceability(item, slips, requisitions);
  }, [item, slips, requisitions]);

  const activityLogs: ItemActivityLogEntry[] = useMemo(() => {
    if (!item || !traceability) return [];
    return filterAndFormatItemActivityLogs(
      rawLogs,
      item,
      traceability.relatedSlipIds,
      traceability.relatedReqIds,
      locations
    );
  }, [rawLogs, item, traceability, locations]);

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return activityLogs.filter((entry) => {
      if (logCategory !== 'all' && entry.category !== logCategory) return false;
      if (!q) return true;
      return (
        entry.userName.toLowerCase().includes(q) ||
        entry.actionLabel.toLowerCase().includes(q) ||
        entry.summary.toLowerCase().includes(q) ||
        entry.changes.some((c) => c.toLowerCase().includes(q))
      );
    });
  }, [activityLogs, logSearch, logCategory]);

  if (!isOpen || !item || !traceability) return null;

  const {
    records,
    initialStock,
    totalReceived,
    pendingReceiptQty,
    totalIssued,
    totalRequisitioned,
    currentStock,
  } = traceability;

  const receipts = records.filter((r) => r.type === 'receipt');
  const issues = records.filter((r) => r.type === 'issue');
  const reqs = records.filter((r) => r.type === 'requisition');

  const displayRecords =
    activeTab === 'all'
      ? records
      : activeTab === 'receipts'
      ? receipts
      : activeTab === 'issues'
      ? issues
      : reqs;

  const locationCode = locations.find((l) => l.id === item.locationId)?.code || '-';

  const formatLogTime = (iso: string) => {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  const getLogBadgeClass = (category: ItemActivityLogEntry['category']) => {
    if (category === 'item') return 'bg-indigo-100 text-indigo-800';
    if (category === 'slip') return 'bg-amber-100 text-amber-800';
    if (category === 'sync') return 'bg-purple-100 text-purple-800';
    return 'bg-gray-100 text-gray-800';
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex justify-between items-center px-4 sm:px-6 py-4 border-b border-gray-100 flex-shrink-0 gap-3">
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-bold text-gray-900">Truy xuất vật tư</h2>
            <p className="text-xs sm:text-sm text-gray-600 mt-0.5 truncate">
              <span className="font-semibold text-indigo-700">{item.code}</span> - {item.name}
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={loadAllData}
              className="p-2 text-gray-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
              title="Làm mới dữ liệu"
            >
              <RefreshCw size={18} className={loadingLogs ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
            >
              <X size={22} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {/* Item Master Details */}
          <div className="p-4 sm:p-6 bg-white border-b border-gray-100">
            <h3 className="text-base sm:text-lg font-semibold text-gray-800 mb-3 flex items-center gap-2">
              <Package size={18} className="text-indigo-600" />
              Thông tin chi tiết
            </h3>
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="bg-gray-50 p-3.5 rounded-lg border border-gray-200">
                <div className="flex items-center gap-1.5 mb-1">
                  <Tag size={14} className="text-gray-500" />
                  <span className="text-[11px] text-gray-500 uppercase font-semibold">Danh mục</span>
                </div>
                <p className="font-medium text-sm text-gray-900 truncate">{item.category || '-'}</p>
              </div>
              <div className="bg-gray-50 p-3.5 rounded-lg border border-gray-200">
                <div className="flex items-center gap-1.5 mb-1">
                  <Layers size={14} className="text-gray-500" />
                  <span className="text-[11px] text-gray-500 uppercase font-semibold">Đơn vị tính</span>
                </div>
                <p className="font-medium text-sm text-gray-900">{item.unit || '-'}</p>
              </div>
              <div className="bg-gray-50 p-3.5 rounded-lg border border-gray-200">
                <div className="flex items-center gap-1.5 mb-1">
                  <MapPin size={14} className="text-gray-500" />
                  <span className="text-[11px] text-gray-500 uppercase font-semibold">Vị trí kệ</span>
                </div>
                <p className="font-medium text-sm text-gray-900">{locationCode}</p>
              </div>
              <div className="bg-gray-50 p-3.5 rounded-lg border border-gray-200">
                <div className="flex items-center gap-1.5 mb-1">
                  <Package size={14} className="text-gray-500" />
                  <span className="text-[11px] text-gray-500 uppercase font-semibold">Tồn đầu kỳ</span>
                </div>
                <p className="text-lg font-bold text-gray-800">{initialStock}</p>
              </div>
              <div
                className={`p-3.5 rounded-lg border col-span-2 lg:col-span-1 ${
                  currentStock <= 0
                    ? 'bg-red-50 border-red-200'
                    : 'bg-green-50 border-green-200'
                }`}
              >
                <div className="flex items-center gap-1.5 mb-1">
                  <Package
                    size={14}
                    className={currentStock <= 0 ? 'text-red-500' : 'text-green-500'}
                  />
                  <span
                    className={`text-[11px] uppercase font-semibold ${
                      currentStock <= 0 ? 'text-red-600' : 'text-green-600'
                    }`}
                  >
                    Tồn kho hiện tại
                  </span>
                </div>
                <p
                  className={`text-xl font-bold ${
                    currentStock <= 0 ? 'text-red-700' : 'text-green-700'
                  }`}
                >
                  {currentStock}
                </p>
                <p className="text-[10px] text-gray-500 mt-0.5">
                  {initialStock} + {totalReceived} - {totalIssued}
                </p>
              </div>
            </div>
          </div>

          {/* Summary Cards */}
          <div className="p-4 sm:p-6 bg-gray-50 border-b border-gray-100 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="bg-white rounded-lg p-3.5 border border-gray-200">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs sm:text-sm text-gray-600">Tổng dòng giao dịch</p>
                  <p className="text-xl sm:text-2xl font-bold text-gray-900">{records.length}</p>
                </div>
                <FileText className="text-gray-400" size={22} />
              </div>
            </div>

            <div className="bg-white rounded-lg p-3.5 border border-green-200">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs sm:text-sm text-green-600">Tổng nhập (đã đóng)</p>
                  <p className="text-xl sm:text-2xl font-bold text-green-700">{totalReceived}</p>
                  {pendingReceiptQty > 0 && (
                    <p className="text-[11px] text-amber-600 mt-0.5">
                      Chờ đóng: +{pendingReceiptQty}
                    </p>
                  )}
                </div>
                <TrendingUp className="text-green-400" size={22} />
              </div>
            </div>

            <div className="bg-white rounded-lg p-3.5 border border-red-200">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs sm:text-sm text-red-600">Tổng xuất</p>
                  <p className="text-xl sm:text-2xl font-bold text-red-700">{totalIssued}</p>
                </div>
                <TrendingDown className="text-red-400" size={22} />
              </div>
            </div>

            <div className="bg-white rounded-lg p-3.5 border border-blue-200">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs sm:text-sm text-blue-600">Tờ trình (SL yêu cầu)</p>
                  <p className="text-xl sm:text-2xl font-bold text-blue-700">{totalRequisitioned}</p>
                </div>
                <FileText className="text-blue-400" size={22} />
              </div>
            </div>
          </div>

          {/* Tabs */}
          <div className="p-4 sm:p-6">
            <div className="flex gap-1 sm:gap-2 mb-5 border-b border-gray-200 overflow-x-auto">
              <button
                type="button"
                onClick={() => setActiveTab('all')}
                className={`px-3.5 py-2 font-medium text-sm whitespace-nowrap transition-colors ${
                  activeTab === 'all'
                    ? 'text-indigo-600 border-b-2 border-indigo-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                Tất cả ({records.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('receipts')}
                className={`px-3.5 py-2 font-medium text-sm whitespace-nowrap transition-colors ${
                  activeTab === 'receipts'
                    ? 'text-green-600 border-b-2 border-green-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                Phiếu nhập ({receipts.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('issues')}
                className={`px-3.5 py-2 font-medium text-sm whitespace-nowrap transition-colors ${
                  activeTab === 'issues'
                    ? 'text-red-600 border-b-2 border-red-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                Phiếu xuất ({issues.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('requisitions')}
                className={`px-3.5 py-2 font-medium text-sm whitespace-nowrap transition-colors ${
                  activeTab === 'requisitions'
                    ? 'text-blue-600 border-b-2 border-blue-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                Tờ trình ({reqs.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('logs')}
                className={`px-3.5 py-2 font-medium text-sm whitespace-nowrap transition-colors inline-flex items-center gap-1.5 ${
                  activeTab === 'logs'
                    ? 'text-purple-600 border-b-2 border-purple-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <History size={15} />
                Lịch sử chỉnh sửa ({activityLogs.length})
              </button>
            </div>

            {activeTab !== 'logs' ? (
              <>
                {/* Desktop Records Table */}
                <div className="hidden md:block border border-gray-200 rounded-lg overflow-auto max-h-[50vh]">
                  <table className="w-full text-left whitespace-nowrap relative">
                    <thead className="bg-gray-100 sticky top-0 z-10 shadow-sm">
                      <tr className="bg-gray-100 border-b border-gray-200">
                        <th className="px-4 py-3 text-sm font-medium text-gray-600">Mã Phiếu</th>
                        <th className="px-4 py-3 text-sm font-medium text-gray-600">Ngày</th>
                        <th className="px-4 py-3 text-sm font-medium text-gray-600 text-right">
                          Số lượng
                        </th>
                        <th className="px-4 py-3 text-sm font-medium text-gray-600">Loại</th>
                        <th className="px-4 py-3 text-sm font-medium text-gray-600">Trạng thái</th>
                        <th className="px-4 py-3 text-sm font-medium text-gray-600">Chi tiết</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {displayRecords.length > 0 ? (
                        displayRecords.map((record) => (
                          <tr key={record.id} className="hover:bg-gray-50">
                            <td className="px-4 py-3 text-sm font-medium text-indigo-600">
                              {record.code}
                            </td>
                            <td className="px-4 py-3 text-sm text-gray-600">{record.date}</td>
                            <td className="px-4 py-3 text-sm font-semibold text-right">
                              <span
                                className={
                                  record.type === 'receipt'
                                    ? record.countsInStock
                                      ? 'text-green-700'
                                      : 'text-amber-600'
                                    : record.type === 'issue'
                                    ? 'text-red-700'
                                    : 'text-blue-700'
                                }
                              >
                                {record.type === 'receipt'
                                  ? '+'
                                  : record.type === 'issue'
                                  ? '-'
                                  : '→'}
                                {record.quantity}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-sm">
                              <span
                                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                                  record.type === 'receipt'
                                    ? 'bg-green-100 text-green-800'
                                    : record.type === 'issue'
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-blue-100 text-blue-800'
                                }`}
                              >
                                {record.type === 'receipt'
                                  ? 'Nhập'
                                  : record.type === 'issue'
                                  ? 'Xuất'
                                  : 'Tờ trình'}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-sm">
                              <span
                                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                                  record.status === 'Đã đóng' || record.status === 'Đã hoàn thành'
                                    ? 'bg-gray-100 text-gray-800'
                                    : record.status === 'Đã duyệt' || record.status === 'Đã nhập đủ'
                                    ? 'bg-blue-100 text-blue-800'
                                    : record.status === 'Từ chối'
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-yellow-100 text-yellow-800'
                                }`}
                              >
                                {record.status}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-sm text-gray-600">{record.details}</td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-gray-500">
                            Không có dữ liệu cho tab này
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Records Cards */}
                <div className="md:hidden space-y-2.5">
                  {displayRecords.length > 0 ? (
                    displayRecords.map((record) => (
                      <div
                        key={record.id}
                        className="p-3.5 rounded-lg border border-gray-200 bg-white space-y-1.5 text-sm"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-indigo-700">{record.code}</span>
                          <span
                            className={`font-bold ${
                              record.type === 'receipt'
                                ? record.countsInStock
                                  ? 'text-green-700'
                                  : 'text-amber-600'
                                : record.type === 'issue'
                                ? 'text-red-700'
                                : 'text-blue-700'
                            }`}
                          >
                            {record.type === 'receipt'
                              ? '+'
                              : record.type === 'issue'
                              ? '-'
                              : '→'}
                            {record.quantity} {item.unit}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="text-gray-500">{record.date}</span>
                          <span>•</span>
                          <span className="px-2 py-0.5 rounded-full bg-gray-100 text-gray-700 font-medium">
                            {record.type === 'receipt'
                              ? 'Nhập'
                              : record.type === 'issue'
                              ? 'Xuất'
                              : 'Tờ trình'}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-yellow-100 text-yellow-800 font-medium">
                            {record.status}
                          </span>
                        </div>
                        <p className="text-xs text-gray-600">{record.details}</p>
                      </div>
                    ))
                  ) : (
                    <div className="p-8 text-center text-gray-500 text-sm border border-gray-200 rounded-lg">
                      Không có dữ liệu cho tab này
                    </div>
                  )}
                </div>
              </>
            ) : (
              /* Activity Logs Tab */
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-md">
                    <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={logSearch}
                      onChange={(e) => setLogSearch(e.target.value)}
                      placeholder="Tìm theo người sửa, thao tác, mã phiếu, nội dung..."
                      className="w-full pl-9 pr-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 outline-none"
                    />
                  </div>
                  <div className="inline-flex bg-gray-100 p-1 rounded-lg text-xs font-medium self-start sm:self-auto">
                    {(
                      [
                        { key: 'all', label: 'Tất cả' },
                        { key: 'item', label: 'Sửa vật tư' },
                        { key: 'slip', label: 'Phiếu nhập/xuất' },
                        { key: 'sync', label: 'Đồng bộ' },
                      ] as const
                    ).map((btn) => (
                      <button
                        key={btn.key}
                        type="button"
                        onClick={() => setLogCategory(btn.key)}
                        className={`px-2.5 py-1 rounded-md transition-colors ${
                          logCategory === btn.key
                            ? 'bg-white text-purple-700 shadow-2xs font-semibold'
                            : 'text-gray-600 hover:text-gray-900'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Desktop Logs Table */}
                <div className="hidden md:block border border-gray-200 rounded-lg overflow-auto max-h-[48vh]">
                  <table className="w-full text-left relative text-sm">
                    <thead className="bg-gray-100 sticky top-0 z-10 shadow-sm">
                      <tr className="bg-gray-100 border-b border-gray-200 text-gray-600">
                        <th className="px-4 py-3 font-medium whitespace-nowrap w-44">Thời gian</th>
                        <th className="px-4 py-3 font-medium whitespace-nowrap w-44">Người thực hiện</th>
                        <th className="px-4 py-3 font-medium whitespace-nowrap w-44">Thao tác</th>
                        <th className="px-4 py-3 font-medium">Chi tiết thay đổi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {loadingLogs ? (
                        <tr>
                          <td colSpan={4} className="px-4 py-8 text-center text-gray-500">
                            Đang tải lịch sử chỉnh sửa...
                          </td>
                        </tr>
                      ) : filteredLogs.length > 0 ? (
                        filteredLogs.map((log) => (
                          <tr key={log.id} className="hover:bg-gray-50 align-top">
                            <td className="px-4 py-3 text-xs text-gray-600 whitespace-nowrap font-mono">
                              {formatLogTime(log.createdAt)}
                            </td>
                            <td className="px-4 py-3 text-sm font-medium text-gray-800 whitespace-nowrap">
                              {log.userName}
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getLogBadgeClass(
                                  log.category
                                )}`}
                              >
                                {log.actionLabel}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-sm text-gray-700">
                              <div className="font-medium text-gray-900">{log.summary}</div>
                              {log.changes.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 mt-1.5">
                                  {log.changes.map((chg, idx) => (
                                    <span
                                      key={idx}
                                      className="inline-block px-2 py-0.5 rounded bg-gray-100 border border-gray-200 text-xs text-gray-700"
                                    >
                                      {chg}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={4} className="px-4 py-8 text-center text-gray-500">
                            Chưa có logfile chỉnh sửa nào liên quan đến vật tư này.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Logs Cards */}
                <div className="md:hidden space-y-2.5">
                  {loadingLogs ? (
                    <div className="p-6 text-center text-gray-500 text-sm">
                      Đang tải lịch sử chỉnh sửa...
                    </div>
                  ) : filteredLogs.length > 0 ? (
                    filteredLogs.map((log) => (
                      <div
                        key={log.id}
                        className="p-3.5 rounded-lg border border-gray-200 bg-white space-y-1.5 text-sm"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${getLogBadgeClass(
                              log.category
                            )}`}
                          >
                            {log.actionLabel}
                          </span>
                          <span className="text-[11px] text-gray-500 flex items-center gap-1">
                            <Clock size={11} />
                            {formatLogTime(log.createdAt)}
                          </span>
                        </div>
                        <div className="text-xs text-gray-600 flex items-center gap-1">
                          <User size={12} className="text-gray-400" />
                          <strong>{log.userName}</strong>
                        </div>
                        <div className="text-xs font-medium text-gray-900">{log.summary}</div>
                        {log.changes.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {log.changes.map((chg, idx) => (
                              <span
                                key={idx}
                                className="inline-block px-2 py-0.5 rounded bg-gray-100 border border-gray-200 text-[11px] text-gray-700"
                              >
                                {chg}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  ) : (
                    <div className="p-8 text-center text-gray-500 text-sm border border-gray-200 rounded-lg">
                      Chưa có logfile chỉnh sửa nào liên quan đến vật tư này.
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="border-t border-gray-100 px-4 sm:px-6 py-4 flex justify-end gap-3 flex-shrink-0 bg-gray-50">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-100 transition-colors font-medium text-sm"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
};
