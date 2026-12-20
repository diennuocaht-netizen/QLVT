import React, { useState, useEffect, useMemo } from 'react';
import { supabase, subscribeToTable } from '../supabase-client';
import { handleFirestoreError, OperationType } from '../utils/firestoreErrorHandler';
import { fetchAllItems, fetchAllRows } from '../utils/fetchHelpers';
import {
  itemFromDatabase,
  slipFromDatabase,
  requisitionFromDatabase,
} from '../utils/dataTransform';
import {
  computeInventoryAnalytics,
  countPendingRequisitions,
} from '../utils/inventoryAnalytics';
import { Item, InventorySlip, SlipType, Requisition } from '../types/inventory';
import { generateRestockSuggestion } from '../services/geminiService';
import {
  Box,
  FileText,
  AlertTriangle,
  TrendingUp,
  TrendingDown,
  Clock,
  Zap,
  BarChart2,
  PieChart as PieChartIcon,
  Activity,
  ShoppingCart,
  Star,
  SlidersHorizontal,
  Search,
} from 'lucide-react';
import {
  PieChart,
  Pie,
  Cell,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  Legend,
} from 'recharts';
import { MonitoredItemsModal } from '../components/inventory/MonitoredItemsModal';
import { toast } from 'sonner';

type TabType = 'overview' | 'analytics';
type ChartMetric = 'value' | 'quantity';
export type WarningScope = 'frequently_used' | 'custom_selected' | 'all';

export const InventoryDashboard: React.FC = () => {
  const [items, setItems] = useState<Item[]>([]);
  const [slips, setSlips] = useState<InventorySlip[]>([]);
  const [requisitions, setRequisitions] = useState<Requisition[]>([]);
  const [suggestion, setSuggestion] = useState<string>('');
  const [loadingSuggestion, setLoadingSuggestion] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<TabType>('overview');
  const [chartMetric, setChartMetric] = useState<ChartMetric>('value');
  const [deadStockSearch, setDeadStockSearch] = useState('');
  const [movementSearch, setMovementSearch] = useState('');

  const [warningScope, setWarningScope] = useState<WarningScope>(() => {
    const saved = localStorage.getItem('inventory_warning_scope');
    return (saved as WarningScope) || 'frequently_used';
  });

  const [monitoredItemIds, setMonitoredItemIds] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem('inventory_monitored_items');
      return saved ? new Set(JSON.parse(saved)) : new Set();
    } catch {
      return new Set();
    }
  });

  const [isMonitoredModalOpen, setIsMonitoredModalOpen] = useState(false);

  useEffect(() => {
    let isMounted = true;

    const fetchData = async () => {
      try {
        const [itemsData, slipsData, requisitionsData] = await Promise.all([
          fetchAllItems(supabase),
          fetchAllRows('inventory_slips', supabase),
          fetchAllRows('inventory_requisitions', supabase),
        ]);

        if (!isMounted) return;

        if (itemsData.data) {
          setItems(itemsData.data.map((row: any) => itemFromDatabase(row)) as Item[]);
        }
        if (slipsData.data) {
          setSlips(slipsData.data.map((row: any) => slipFromDatabase(row)) as InventorySlip[]);
        }
        if (requisitionsData.data) {
          setRequisitions(
            requisitionsData.data.map((row: any) => requisitionFromDatabase(row)) as Requisition[]
          );
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, 'inventory_items');
      }
    };

    fetchData();

    const unsubItems = subscribeToTable('inventory_items', fetchData);
    const unsubSlips = subscribeToTable('inventory_slips', fetchData);
    const unsubReqs = subscribeToTable('inventory_requisitions', fetchData);
    window.addEventListener('inventory:refresh', fetchData);

    return () => {
      isMounted = false;
      unsubItems();
      unsubSlips();
      unsubReqs();
      window.removeEventListener('inventory:refresh', fetchData);
    };
  }, []);

  // Compute inventory state using exact same stock rules as InventoryItems.tsx
  const inventoryState = useMemo(
    () => computeInventoryAnalytics(items, slips),
    [items, slips]
  );

  const isItemInScope = React.useCallback(
    (inv: (typeof inventoryState)[0]) => {
      if (warningScope === 'all') return true;
      if (warningScope === 'custom_selected') {
        return (
          monitoredItemIds.has(inv.item.id) ||
          (Boolean(inv.item.code) && monitoredItemIds.has(inv.item.code))
        );
      }
      if (warningScope === 'frequently_used') {
        return inv.issues30d > 0 || inv.totalIssues > 0;
      }
      return true;
    },
    [warningScope, monitoredItemIds]
  );

  const allLowStockItems = useMemo(() => {
    return inventoryState.filter(
      (i) => i.stock <= Number(i.item.warningThresholdLower || 0)
    );
  }, [inventoryState]);

  const frequentlyUsedLowStockCount = useMemo(() => {
    return allLowStockItems.filter((i) => i.issues30d > 0 || i.totalIssues > 0).length;
  }, [allLowStockItems]);

  const monitoredLowStockCount = useMemo(() => {
    return allLowStockItems.filter(
      (i) =>
        monitoredItemIds.has(i.item.id) ||
        (Boolean(i.item.code) && monitoredItemIds.has(i.item.code))
    ).length;
  }, [allLowStockItems, monitoredItemIds]);

  const lowStockItems = useMemo(() => {
    return allLowStockItems
      .filter(isItemInScope)
      .sort((a, b) => a.stock - b.stock || b.issues30d - a.issues30d);
  }, [allLowStockItems, isItemInScope]);

  const overStockItems = useMemo(() => {
    return inventoryState.filter((i) => {
      const upper = Number(i.item.warningThresholdUpper || 0);
      return upper > 0 && i.stock >= upper;
    });
  }, [inventoryState]);

  const depletionWarningItems = useMemo(() => {
    return inventoryState
      .filter((i) => i.stock > 0 && i.daysToDeplete <= 7 && isItemInScope(i))
      .sort((a, b) => a.daysToDeplete - b.daysToDeplete);
  }, [inventoryState, isItemInScope]);

  const deadStockItems = useMemo(() => {
    return inventoryState
      .filter((i) => i.isDeadStock)
      .sort((a, b) => b.totalValue - a.totalValue || b.stock - a.stock);
  }, [inventoryState]);

  const filteredDeadStockItems = useMemo(() => {
    const q = deadStockSearch.trim().toLowerCase();
    if (!q) return deadStockItems;
    return deadStockItems.filter(
      (inv) =>
        (inv.item.code || '').toLowerCase().includes(q) ||
        (inv.item.name || '').toLowerCase().includes(q) ||
        (inv.item.category || '').toLowerCase().includes(q)
    );
  }, [deadStockItems, deadStockSearch]);

  const activeItems = useMemo(() => {
    return inventoryState
      .filter((i) => i.issues30d > 0 || i.receipts30d > 0)
      .sort((a, b) => b.issues30d + b.receipts30d - (a.issues30d + a.receipts30d));
  }, [inventoryState]);

  const filteredActiveItems = useMemo(() => {
    const q = movementSearch.trim().toLowerCase();
    if (!q) return activeItems;
    return activeItems.filter(
      (inv) =>
        (inv.item.code || '').toLowerCase().includes(q) ||
        (inv.item.name || '').toLowerCase().includes(q)
    );
  }, [activeItems, movementSearch]);

  const handleToggleMonitor = (itemId: string, itemCode?: string) => {
    setMonitoredItemIds((prev) => {
      const next = new Set(prev);
      const isAlready = next.has(itemId) || (Boolean(itemCode) && next.has(itemCode!));
      if (isAlready) {
        next.delete(itemId);
        if (itemCode) next.delete(itemCode);
        toast.info(`Đã bỏ theo dõi cảnh báo cho vật tư ${itemCode || ''}`);
      } else {
        next.add(itemId);
        toast.success(`Đã thêm vật tư ${itemCode || ''} vào danh sách theo dõi`);
      }
      localStorage.setItem('inventory_monitored_items', JSON.stringify(Array.from(next)));
      return next;
    });
  };

  const handleSaveMonitoredIds = (newIds: Set<string>) => {
    setMonitoredItemIds(newIds);
    localStorage.setItem('inventory_monitored_items', JSON.stringify(Array.from(newIds)));
    toast.success(`Đã lưu ${newIds.size} vật tư vào danh sách theo dõi cảnh báo`);
  };

  const handleScopeChange = (newScope: WarningScope) => {
    setWarningScope(newScope);
    localStorage.setItem('inventory_warning_scope', newScope);
  };

  const pendingRequisitions = useMemo(
    () => countPendingRequisitions(requisitions),
    [requisitions]
  );

  const recentSlips = useMemo(
    () =>
      [...slips]
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
        .slice(0, 5),
    [slips]
  );

  // Analytics Data Preparations
  const totalInventoryValue = useMemo(
    () => inventoryState.reduce((sum, inv) => sum + inv.totalValue, 0),
    [inventoryState]
  );

  const totalStockUnits = useMemo(
    () => inventoryState.reduce((sum, inv) => sum + Math.max(0, inv.stock), 0),
    [inventoryState]
  );

  const inStockItemCount = useMemo(
    () => inventoryState.filter((inv) => inv.stock > 0).length,
    [inventoryState]
  );

  const unpricedInStockCount = useMemo(
    () =>
      inventoryState.filter((inv) => inv.stock > 0 && Number(inv.item.unitPrice || 0) <= 0)
        .length,
    [inventoryState]
  );

  // Effective chart metric: if user is on 'value' but no items have prices yet, offer quantity seamlessly
  const effectiveChartMetric: ChartMetric =
    chartMetric === 'value' && totalInventoryValue === 0 && totalStockUnits > 0
      ? 'quantity'
      : chartMetric;

  const categoryData = useMemo(() => {
    const map = new Map<string, number>();
    inventoryState.forEach((inv) => {
      const cat = inv.item.category || 'Khác';
      const metricVal =
        effectiveChartMetric === 'value' ? inv.totalValue : Math.max(0, inv.stock);
      if (metricVal > 0) {
        map.set(cat, (map.get(cat) || 0) + metricVal);
      }
    });
    return Array.from(map.entries())
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value);
  }, [inventoryState, effectiveChartMetric]);

  const COLORS = ['#0088FE', '#00C49F', '#FFBB28', '#FF8042', '#8884d8', '#82ca9d', '#ffc658'];

  useEffect(() => {
    const fetchSuggestion = async () => {
      if (lowStockItems.length > 0) {
        setLoadingSuggestion(true);
        const lowItems = lowStockItems.map((i) => ({ ...i.item, initialStock: i.stock }));
        const text = await generateRestockSuggestion(lowItems);
        setSuggestion(text);
        setLoadingSuggestion(false);
      }
    };
    fetchSuggestion();
  }, [lowStockItems]);

  return (
    <div className="p-4 sm:p-6">
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-end gap-3 mb-6">
        <h1 className="text-2xl font-bold text-gray-800">Tổng quan Vật tư</h1>
        <div className="flex bg-gray-100 p-1 rounded-lg self-start sm:self-auto">
          <button
            onClick={() => setActiveTab('overview')}
            className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${
              activeTab === 'overview'
                ? 'bg-white text-blue-600 shadow-sm'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            Tổng quan
          </button>
          <button
            onClick={() => setActiveTab('analytics')}
            className={`px-4 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${
              activeTab === 'analytics'
                ? 'bg-white text-blue-600 shadow-sm'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <BarChart2 size={16} /> Báo cáo nâng cao
          </button>
        </div>
      </div>

      {activeTab === 'overview' ? (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
            <div className="bg-white rounded-xl shadow-sm p-6 border border-gray-100">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-gray-500 font-medium">Tổng số loại vật tư</h3>
                <div className="p-2 bg-blue-50 text-blue-600 rounded-lg">
                  <Box size={24} />
                </div>
              </div>
              <p className="text-3xl font-bold text-gray-900">{items.length}</p>
              <p className="text-xs text-gray-400 mt-2">
                {inStockItemCount} mã đang có tồn kho
              </p>
            </div>

            <div className="bg-white rounded-xl shadow-sm p-6 border border-gray-100 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-gray-500 font-medium">Sắp hết hàng</h3>
                  <div className="p-2 bg-red-50 text-red-600 rounded-lg">
                    <AlertTriangle size={24} />
                  </div>
                </div>
                <div className="flex items-baseline gap-2">
                  <p className="text-3xl font-bold text-gray-900">{lowStockItems.length}</p>
                  {warningScope !== 'all' && (
                    <span className="text-xs text-gray-400 font-normal">
                      / {allLowStockItems.length} mã toàn kho
                    </span>
                  )}
                </div>
              </div>
              <div className="mt-3 pt-2 border-t border-gray-50 flex items-center justify-between text-xs">
                <span className="text-gray-500 truncate mr-2">
                  {warningScope === 'frequently_used' && '⚡ Vật tư hay sử dụng'}
                  {warningScope === 'custom_selected' && `⭐ Đang theo dõi (${monitoredItemIds.size})`}
                  {warningScope === 'all' && '📦 Toàn bộ kho'}
                </span>
                <button
                  type="button"
                  onClick={() => setIsMonitoredModalOpen(true)}
                  className="text-indigo-600 hover:text-indigo-800 font-semibold shrink-0 cursor-pointer"
                >
                  Tùy chọn
                </button>
              </div>
            </div>

            <div className="bg-white rounded-xl shadow-sm p-6 border border-gray-100">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-gray-500 font-medium">Vượt định mức</h3>
                <div className="p-2 bg-orange-50 text-orange-600 rounded-lg">
                  <TrendingUp size={24} />
                </div>
              </div>
              <p className="text-3xl font-bold text-gray-900">{overStockItems.length}</p>
            </div>

            <div className="bg-white rounded-xl shadow-sm p-6 border border-gray-100">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-gray-500 font-medium">Tờ trình chưa hoàn thành</h3>
                <div className="p-2 bg-yellow-50 text-yellow-600 rounded-lg">
                  <FileText size={24} />
                </div>
              </div>
              <p className="text-3xl font-bold text-gray-900">{pendingRequisitions}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            <div className="lg:col-span-2 space-y-8">
              {depletionWarningItems.length > 0 && (
                <div className="bg-red-50 rounded-xl shadow-sm border border-red-100 overflow-hidden">
                  <div className="p-4 border-b border-red-100 bg-red-100/50 flex items-center gap-2 text-red-800">
                    <Zap size={20} className="text-red-600" />
                    <h2 className="text-lg font-bold">
                      Cảnh báo: Sắp cạn kho (dưới 7 ngày) ({depletionWarningItems.length})
                    </h2>
                  </div>
                  <div className="p-4">
                    <p className="text-sm text-red-700 mb-4">
                      Dựa trên tốc độ tiêu thụ 30 ngày qua, các vật tư này sẽ cạn kiệt trong vòng chưa tới 7 ngày. Hãy lên Tờ trình mua sắm ngay.
                    </p>
                    <div className="overflow-auto max-h-[45vh] rounded-lg border border-red-100 bg-white">
                      <table className="w-full text-left border-collapse relative">
                        <thead className="sticky top-0 z-10 bg-red-50 shadow-2xs">
                          <tr className="text-red-800 text-sm border-b border-red-200">
                            <th className="p-2.5 font-medium">Mã</th>
                            <th className="p-2.5 font-medium">Tên vật tư</th>
                            <th className="p-2.5 font-medium">Tồn hiện tại</th>
                            <th className="p-2.5 font-medium">Tốc độ tiêu thụ</th>
                            <th className="p-2.5 font-medium">Dự kiến hết sau</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-red-100">
                          {depletionWarningItems.map((inv) => (
                            <tr key={inv.item.id} className="hover:bg-red-50/70">
                              <td className="p-2.5 text-sm font-medium text-gray-900">{inv.item.code}</td>
                              <td className="p-2.5 text-sm text-gray-800">{inv.item.name}</td>
                              <td className="p-2.5 text-sm font-bold text-red-700">
                                {inv.stock} {inv.item.unit}
                              </td>
                              <td className="p-2.5 text-sm text-gray-700">
                                {inv.velocityPerDay.toFixed(1)} / ngày
                              </td>
                              <td className="p-2.5 text-sm font-bold text-red-600">
                                {Math.ceil(inv.daysToDeplete)} ngày
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
                <div className="p-6 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                      Vật tư dưới định mức an toàn
                      <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-100">
                        {lowStockItems.length}
                      </span>
                    </h2>
                    <p className="text-xs text-gray-500 mt-1">
                      {warningScope === 'frequently_used' &&
                        'Đang hiển thị các vật tư có phát sinh xuất kho trong vận hành'}
                      {warningScope === 'custom_selected' &&
                        `Đang lọc theo ${monitoredItemIds.size} vật tư do bạn chọn theo dõi`}
                      {warningScope === 'all' &&
                        'Đang hiển thị toàn bộ vật tư trong kho dưới định mức'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    {/* Scope Selector Pills */}
                    <div className="inline-flex bg-gray-100 p-1 rounded-lg text-xs font-medium">
                      <button
                        type="button"
                        onClick={() => handleScopeChange('frequently_used')}
                        className={`px-2.5 py-1.5 rounded-md transition-all flex items-center gap-1 cursor-pointer ${
                          warningScope === 'frequently_used'
                            ? 'bg-white text-emerald-700 shadow-xs font-semibold'
                            : 'text-gray-600 hover:text-gray-900'
                        }`}
                        title="Chỉ hiển thị các vật tư có phát sinh xuất kho sử dụng"
                      >
                        <Zap
                          size={13}
                          className={
                            warningScope === 'frequently_used'
                              ? 'fill-emerald-600 text-emerald-600'
                              : ''
                          }
                        />
                        Hay dùng ({frequentlyUsedLowStockCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => handleScopeChange('custom_selected')}
                        className={`px-2.5 py-1.5 rounded-md transition-all flex items-center gap-1 cursor-pointer ${
                          warningScope === 'custom_selected'
                            ? 'bg-white text-amber-700 shadow-xs font-semibold'
                            : 'text-gray-600 hover:text-gray-900'
                        }`}
                        title="Chỉ hiển thị các vật tư bạn đã chọn vào danh sách theo dõi"
                      >
                        <Star
                          size={13}
                          className={
                            warningScope === 'custom_selected'
                              ? 'fill-amber-500 text-amber-500'
                              : ''
                          }
                        />
                        Tôi chọn ({monitoredLowStockCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => handleScopeChange('all')}
                        className={`px-2.5 py-1.5 rounded-md transition-all flex items-center gap-1 cursor-pointer ${
                          warningScope === 'all'
                            ? 'bg-white text-blue-700 shadow-xs font-semibold'
                            : 'text-gray-600 hover:text-gray-900'
                        }`}
                        title="Hiển thị toàn bộ vật tư trong kho"
                      >
                        Toàn bộ ({allLowStockItems.length})
                      </button>
                    </div>

                    {/* Settings Button */}
                    <button
                      type="button"
                      onClick={() => setIsMonitoredModalOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-colors cursor-pointer"
                      title="Cài đặt danh sách vật tư theo dõi"
                    >
                      <SlidersHorizontal size={14} />
                      <span className="hidden sm:inline">Cài đặt theo dõi</span>
                    </button>
                  </div>
                </div>

                <div className="overflow-auto max-h-[55vh]">
                  <table className="w-full text-left border-collapse relative">
                    <thead className="sticky top-0 z-10 bg-gray-50 shadow-2xs">
                      <tr className="bg-gray-50 text-gray-500 text-sm border-b border-gray-200">
                        <th className="p-3 font-medium w-12 text-center" title="Theo dõi trọng điểm">
                          ⭐
                        </th>
                        <th className="p-4 font-medium">Mã</th>
                        <th className="p-4 font-medium">Tên vật tư</th>
                        <th className="p-4 font-medium">Tồn kho</th>
                        <th className="p-4 font-medium">Ngưỡng dưới</th>
                        <th className="p-4 font-medium">Mức độ dùng</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {lowStockItems.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="p-8 text-center text-gray-500">
                            {warningScope === 'custom_selected' && monitoredItemIds.size === 0 ? (
                              <div className="space-y-2">
                                <p className="font-medium text-gray-700">
                                  Bạn chưa chọn vật tư nào vào danh sách theo dõi.
                                </p>
                                <p className="text-xs text-gray-400">
                                  Hãy bấm &quot;Cài đặt theo dõi&quot; để tích chọn các vật tư bạn hay sử dụng.
                                </p>
                                <button
                                  type="button"
                                  onClick={() => setIsMonitoredModalOpen(true)}
                                  className="mt-2 inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold shadow-xs cursor-pointer"
                                >
                                  <SlidersHorizontal size={13} />
                                  Chọn vật tư theo dõi ngay
                                </button>
                              </div>
                            ) : (
                              <span>
                                Không có vật tư nào dưới định mức an toàn trong phạm vi đã chọn.
                              </span>
                            )}
                          </td>
                        </tr>
                      ) : (
                        lowStockItems.map((inv) => {
                          const isMonitored =
                            monitoredItemIds.has(inv.item.id) ||
                            (Boolean(inv.item.code) && monitoredItemIds.has(inv.item.code));
                          return (
                            <tr key={inv.item.id} className="hover:bg-gray-50 transition-colors">
                              <td className="p-3 text-center">
                                <button
                                  type="button"
                                  onClick={() => handleToggleMonitor(inv.item.id, inv.item.code)}
                                  className="p-1 rounded-md hover:bg-amber-50 text-gray-300 hover:text-amber-500 transition-colors cursor-pointer"
                                  title={
                                    isMonitored
                                      ? 'Đang theo dõi - Bấm để bỏ theo dõi'
                                      : 'Bấm để thêm vào danh sách theo dõi'
                                  }
                                >
                                  <Star
                                    size={16}
                                    className={isMonitored ? 'text-amber-500 fill-amber-500' : ''}
                                  />
                                </button>
                              </td>
                              <td className="p-4 text-sm font-semibold text-gray-900 whitespace-nowrap">
                                <span className="bg-gray-100 text-gray-800 px-2 py-0.5 rounded border border-gray-200">
                                  {inv.item.code}
                                </span>
                              </td>
                              <td className="p-4 text-sm text-gray-700 font-medium">
                                <div>{inv.item.name}</div>
                                {inv.item.category && (
                                  <span className="text-[10px] text-gray-400">
                                    {inv.item.category}
                                  </span>
                                )}
                              </td>
                              <td className="p-4 text-sm font-bold text-red-600 whitespace-nowrap">
                                {inv.stock} {inv.item.unit}
                              </td>
                              <td className="p-4 text-sm text-gray-500 whitespace-nowrap">
                                {Number(inv.item.warningThresholdLower || 0)}
                              </td>
                              <td className="p-4 text-xs whitespace-nowrap">
                                {inv.issues30d > 0 ? (
                                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-100">
                                    <Zap size={11} className="fill-emerald-600 text-emerald-600" />
                                    Xuất {inv.issues30d} (30 ngày)
                                  </span>
                                ) : inv.totalIssues > 0 ? (
                                  <span className="font-medium text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-100">
                                    Đã xuất {inv.totalIssues}
                                  </span>
                                ) : (
                                  <span className="text-gray-400">Chưa xuất</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {lowStockItems.length > 0 && (
                <div className="bg-gradient-to-br from-indigo-50 to-blue-50 rounded-xl shadow-sm border border-indigo-100 p-6">
                  <div className="flex items-center gap-3 mb-4">
                    <div className="p-2 bg-indigo-100 text-indigo-600 rounded-lg">
                      <Zap size={20} />
                    </div>
                    <h2 className="text-lg font-bold text-indigo-900">AI Gợi ý Nhập hàng</h2>
                  </div>
                  {loadingSuggestion ? (
                    <div className="flex items-center gap-2 text-indigo-600">
                      <div className="animate-spin rounded-full h-4 w-4 border-2 border-indigo-600 border-t-transparent"></div>
                      <span>Đang phân tích dữ liệu tồn kho...</span>
                    </div>
                  ) : (
                    <div className="text-indigo-800 whitespace-pre-wrap text-sm leading-relaxed">
                      {suggestion}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-8">
              <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
                <h2 className="text-lg font-bold text-gray-900 mb-4">Hoạt động gần đây</h2>
                <div className="space-y-4">
                  {recentSlips.map((slip) => (
                    <div key={slip.id} className="flex items-start gap-4">
                      <div
                        className={`p-2 rounded-full mt-1 ${
                          slip.type === SlipType.Receipt
                            ? 'bg-green-100 text-green-600'
                            : 'bg-blue-100 text-blue-600'
                        }`}
                      >
                        {slip.type === SlipType.Receipt ? (
                          <TrendingDown size={16} />
                        ) : (
                          <TrendingUp size={16} />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900">
                          {slip.type === SlipType.Receipt ? 'Nhập kho' : 'Xuất kho'}{' '}
                          <span className="text-gray-500 font-normal">({slip.code})</span>
                        </p>
                        <p className="text-xs text-gray-500 mt-1">{slip.reason}</p>
                        <div className="flex items-center gap-2 mt-2 text-xs text-gray-400">
                          <Clock size={12} />
                          <span>{new Date(slip.date).toLocaleDateString('vi-VN')}</span>
                          {slip.createdBy && (
                            <>
                              <span>•</span>
                              <span>{slip.createdBy}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                  {recentSlips.length === 0 && (
                    <p className="text-sm text-gray-500 text-center py-4">Chưa có hoạt động nào.</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        </>
      ) : (
        /* Analytics Tab */
        <div className="space-y-8 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="bg-gradient-to-br from-blue-600 to-indigo-700 rounded-xl shadow-sm p-6 text-white col-span-1 flex flex-col justify-between">
              <div>
                <h3 className="text-blue-100 font-medium mb-2">Tổng giá trị tồn kho hiện tại</h3>
                <p className="text-3xl sm:text-4xl font-bold break-words">
                  {totalInventoryValue.toLocaleString('vi-VN')} đ
                </p>
                <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                  <div className="bg-white/10 rounded-lg p-2.5">
                    <div className="text-blue-100">Mã có tồn kho</div>
                    <div className="text-lg font-bold mt-0.5">
                      {inStockItemCount}{' '}
                      <span className="text-xs font-normal text-blue-200">/ {items.length}</span>
                    </div>
                  </div>
                  <div className="bg-white/10 rounded-lg p-2.5">
                    <div className="text-blue-100">Tổng SL tồn</div>
                    <div className="text-lg font-bold mt-0.5">
                      {totalStockUnits.toLocaleString('vi-VN')}
                    </div>
                  </div>
                </div>
              </div>
              <div className="mt-4 flex items-start gap-2 text-xs text-blue-100 bg-white/10 p-3 rounded-lg">
                <PieChartIcon size={16} className="shrink-0 mt-0.5" />
                <span>
                  Giá trị tính theo đơn giá × tồn kho thực tế.
                  {unpricedInStockCount > 0 &&
                    ` (${unpricedInStockCount} mã còn tồn chưa có đơn giá.)`}
                </span>
              </div>
            </div>

            <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6 col-span-1 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <div>
                  <h3 className="text-lg font-bold text-gray-900">
                    {effectiveChartMetric === 'value'
                      ? 'Cơ cấu giá trị kho theo danh mục'
                      : 'Cơ cấu số lượng tồn kho theo danh mục'}
                  </h3>
                  {chartMetric === 'value' &&
                    totalInventoryValue === 0 &&
                    totalStockUnits > 0 && (
                      <p className="text-xs text-amber-600 mt-0.5">
                        Các vật tư tồn kho hiện chưa có đơn giá — đang tự động hiển thị theo số lượng tồn.
                      </p>
                    )}
                </div>
                <div className="inline-flex bg-gray-100 p-1 rounded-lg text-xs font-medium">
                  <button
                    type="button"
                    onClick={() => setChartMetric('value')}
                    className={`px-2.5 py-1 rounded-md transition-colors ${
                      effectiveChartMetric === 'value'
                        ? 'bg-white text-indigo-700 shadow-2xs font-semibold'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    Theo giá trị (VNĐ)
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartMetric('quantity')}
                    className={`px-2.5 py-1 rounded-md transition-colors ${
                      effectiveChartMetric === 'quantity'
                        ? 'bg-white text-indigo-700 shadow-2xs font-semibold'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    Theo số lượng tồn
                  </button>
                </div>
              </div>
              <div className="h-[260px] w-full flex items-center justify-center">
                {categoryData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={categoryData}
                        cx="50%"
                        cy="50%"
                        innerRadius={58}
                        outerRadius={90}
                        paddingAngle={3}
                        dataKey="value"
                      >
                        {categoryData.map((entry, index) => (
                          <Cell
                            key={`cell-${entry.name}-${index}`}
                            fill={COLORS[index % COLORS.length]}
                          />
                        ))}
                      </Pie>
                      <RechartsTooltip
                        formatter={(value: number) =>
                          effectiveChartMetric === 'value'
                            ? `${Number(value).toLocaleString('vi-VN')} đ`
                            : `${Number(value).toLocaleString('vi-VN')} đơn vị`
                        }
                      />
                      <Legend />
                    </PieChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="text-gray-500 text-sm">Chưa có dữ liệu tồn kho</p>
                )}
              </div>
            </div>
          </div>

          {/* Dead Stock Report */}
          <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-gray-100 bg-gray-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="text-orange-500 shrink-0" size={20} />
                <div>
                  <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                    Báo cáo Vật tư đọng vốn (Dead Stock)
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-orange-100 text-orange-800">
                      {deadStockItems.length}
                    </span>
                  </h2>
                  <p className="text-xs sm:text-sm text-gray-500">
                    Vật tư có số lượng tồn nhưng KHÔNG có phát sinh xuất kho trong 90 ngày qua.
                  </p>
                </div>
              </div>
              {deadStockItems.length > 0 && (
                <div className="relative w-full sm:w-64">
                  <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={deadStockSearch}
                    onChange={(e) => setDeadStockSearch(e.target.value)}
                    placeholder="Lọc mã / tên vật tư..."
                    className="w-full pl-9 pr-3 py-1.5 text-sm bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>
              )}
            </div>
            <div className="overflow-auto max-h-[55vh]">
              <table className="w-full text-left border-collapse relative">
                <thead className="sticky top-0 z-10 bg-gray-100 shadow-2xs">
                  <tr className="bg-gray-100 text-gray-600 text-sm border-b border-gray-200">
                    <th className="p-4 font-medium">Mã</th>
                    <th className="p-4 font-medium">Tên vật tư</th>
                    <th className="p-4 font-medium text-right">Tồn kho</th>
                    <th className="p-4 font-medium text-right">Giá trị đọng (VND)</th>
                    <th className="p-4 font-medium text-right">Ngày xuất cuối</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredDeadStockItems.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-8 text-center text-gray-500">
                        {deadStockItems.length === 0
                          ? 'Tuyệt vời! Không có vật tư nào đọng vốn quá 90 ngày.'
                          : 'Không tìm thấy vật tư phù hợp với từ khóa lọc.'}
                      </td>
                    </tr>
                  ) : (
                    filteredDeadStockItems.map((inv) => (
                      <tr key={inv.item.id} className="hover:bg-orange-50/50 transition-colors">
                        <td className="p-4 text-sm font-medium text-gray-900 whitespace-nowrap">
                          {inv.item.code}
                        </td>
                        <td className="p-4 text-sm text-gray-600">{inv.item.name}</td>
                        <td className="p-4 text-sm font-bold text-gray-700 text-right whitespace-nowrap">
                          {inv.stock} {inv.item.unit}
                        </td>
                        <td className="p-4 text-sm font-bold text-orange-600 text-right whitespace-nowrap">
                          {inv.totalValue.toLocaleString('vi-VN')}
                        </td>
                        <td className="p-4 text-sm text-gray-500 text-right whitespace-nowrap">
                          {inv.lastIssueDate
                            ? inv.lastIssueDate.toLocaleDateString('vi-VN')
                            : 'Chưa từng xuất'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 30-day Inventory Movement Report */}
          <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-gray-100 bg-gray-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Activity className="text-blue-500 shrink-0" size={20} />
                <div>
                  <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                    Báo cáo tình hình biến động kho (30 ngày qua)
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-blue-800">
                      {activeItems.length}
                    </span>
                  </h2>
                  <p className="text-xs sm:text-sm text-gray-500">
                    Thống kê lượng xuất nhập của các vật tư có phát sinh giao dịch trong 30 ngày gần nhất.
                  </p>
                </div>
              </div>
              {activeItems.length > 0 && (
                <div className="relative w-full sm:w-64">
                  <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={movementSearch}
                    onChange={(e) => setMovementSearch(e.target.value)}
                    placeholder="Lọc mã / tên vật tư..."
                    className="w-full pl-9 pr-3 py-1.5 text-sm bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>
              )}
            </div>
            <div className="overflow-auto max-h-[55vh]">
              <table className="w-full text-left border-collapse relative">
                <thead className="sticky top-0 z-10 bg-gray-100 shadow-2xs">
                  <tr className="bg-gray-100 text-gray-600 text-sm border-b border-gray-200">
                    <th className="p-4 font-medium">Mã</th>
                    <th className="p-4 font-medium">Tên vật tư</th>
                    <th className="p-4 font-medium text-right">Tồn đầu kỳ</th>
                    <th className="p-4 font-medium text-right text-green-700">Nhập trong kỳ</th>
                    <th className="p-4 font-medium text-right text-blue-700">Xuất trong kỳ</th>
                    <th className="p-4 font-medium text-right">Tồn hiện tại</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredActiveItems.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-8 text-center text-gray-500">
                        {activeItems.length === 0
                          ? 'Chưa có giao dịch xuất/nhập nào trong 30 ngày qua.'
                          : 'Không tìm thấy vật tư phù hợp với từ khóa lọc.'}
                      </td>
                    </tr>
                  ) : (
                    filteredActiveItems.map((inv) => {
                      const periodInitialStock = inv.stock - inv.receipts30d + inv.issues30d;
                      return (
                        <tr key={inv.item.id} className="hover:bg-blue-50/50 transition-colors">
                          <td className="p-4 text-sm font-medium text-gray-900 whitespace-nowrap">
                            {inv.item.code}
                          </td>
                          <td className="p-4 text-sm text-gray-600">{inv.item.name}</td>
                          <td className="p-4 text-sm text-gray-500 text-right whitespace-nowrap">
                            {periodInitialStock} {inv.item.unit}
                          </td>
                          <td className="p-4 text-sm font-medium text-green-600 text-right whitespace-nowrap">
                            +{inv.receipts30d}
                          </td>
                          <td className="p-4 text-sm font-medium text-blue-600 text-right whitespace-nowrap">
                            -{inv.issues30d}
                          </td>
                          <td className="p-4 text-sm font-bold text-gray-700 text-right whitespace-nowrap">
                            {inv.stock} {inv.item.unit}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Procurement Forecast */}
          <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-gray-100 bg-gray-50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <ShoppingCart className="text-purple-500 shrink-0" size={20} />
                <div>
                  <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                    Đề xuất mua sắm (Dự trù vật tư)
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-purple-100 text-purple-800">
                      {lowStockItems.length}
                    </span>
                  </h2>
                  <p className="text-xs sm:text-sm text-gray-500">
                    Danh sách các vật tư dưới mức tồn kho tối thiểu và số lượng cần mua thêm
                    <span className="font-medium text-purple-700 ml-1">
                      (
                      {warningScope === 'frequently_used'
                        ? 'Theo vật tư hay sử dụng'
                        : warningScope === 'custom_selected'
                        ? `Theo ${monitoredItemIds.size} vật tư tôi chọn`
                        : 'Toàn bộ kho'}
                      )
                    </span>
                    .
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsMonitoredModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200 rounded-lg transition-colors shrink-0 cursor-pointer"
              >
                <SlidersHorizontal size={14} />
                Cài đặt vật tư theo dõi
              </button>
            </div>
            <div className="overflow-auto max-h-[55vh]">
              <table className="w-full text-left border-collapse relative">
                <thead className="sticky top-0 z-10 bg-gray-100 shadow-2xs">
                  <tr className="bg-gray-100 text-gray-600 text-sm border-b border-gray-200">
                    <th className="p-4 font-medium">Mã</th>
                    <th className="p-4 font-medium">Tên vật tư</th>
                    <th className="p-4 font-medium text-right text-red-600">Tồn kho hiện tại</th>
                    <th className="p-4 font-medium text-right">Mức tối thiểu</th>
                    <th className="p-4 font-medium text-right">Mức tối đa</th>
                    <th className="p-4 font-medium text-right text-purple-700">Đề xuất mua</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {lowStockItems.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-8 text-center text-gray-500">
                        Kho đang ở trạng thái an toàn, không có vật tư nào cần mua sắm thêm.
                      </td>
                    </tr>
                  ) : (
                    lowStockItems.map((inv) => {
                      const targetMax =
                        Number(inv.item.warningThresholdUpper || 0) ||
                        Number(inv.item.warningThresholdLower || 0);
                      const suggestBuy = Math.max(0, targetMax - inv.stock);
                      return (
                        <tr key={inv.item.id} className="hover:bg-purple-50/50 transition-colors">
                          <td className="p-4 text-sm font-medium text-gray-900 whitespace-nowrap">
                            {inv.item.code}
                          </td>
                          <td className="p-4 text-sm text-gray-600">{inv.item.name}</td>
                          <td className="p-4 text-sm font-bold text-red-500 text-right whitespace-nowrap">
                            {inv.stock} {inv.item.unit}
                          </td>
                          <td className="p-4 text-sm text-gray-500 text-right whitespace-nowrap">
                            {Number(inv.item.warningThresholdLower || 0)}
                          </td>
                          <td className="p-4 text-sm text-gray-500 text-right whitespace-nowrap">
                            {Number(inv.item.warningThresholdUpper || 0) || '-'}
                          </td>
                          <td className="p-4 text-sm font-bold text-purple-600 text-right whitespace-nowrap">
                            +{suggestBuy} {inv.item.unit}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Modal Cài đặt vật tư theo dõi cảnh báo */}
      <MonitoredItemsModal
        isOpen={isMonitoredModalOpen}
        onClose={() => setIsMonitoredModalOpen(false)}
        items={items}
        inventoryState={inventoryState}
        monitoredIds={monitoredItemIds}
        onSave={handleSaveMonitoredIds}
      />
    </div>
  );
};
