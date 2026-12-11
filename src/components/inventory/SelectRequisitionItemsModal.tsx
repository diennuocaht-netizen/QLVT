import React, { useState } from 'react';
import { X, Check } from 'lucide-react';
import { Requisition, RequisitionItem } from '../../types/inventory';
import { Item } from '../../types/inventory';

interface SelectRequisitionItemsModalProps {
  isOpen: boolean;
  onClose: () => void;
  requisition: Requisition | null;
  items: Item[];
  onConfirm: (selectedItems: { itemId: string; requisitionItemId: string; quantity: number; notes?: string }[]) => void;
}

export const SelectRequisitionItemsModal: React.FC<SelectRequisitionItemsModalProps> = ({
  isOpen,
  onClose,
  requisition,
  items,
  onConfirm
}) => {
  const [selectedItems, setSelectedItems] = useState<{
    [key: string]: {
      originalId: string; // original requisition item id if present
      itemId: string;
      isSelected: boolean;
      quantity: number;
      maxQuantity: number;
      notes: string;
    }
  }>({});

  // Initialize selected items when modal opens
  React.useEffect(() => {
    if (isOpen && requisition) {
      const initial: {
        [key: string]: {
          originalId: string;
          itemId: string;
          isSelected: boolean;
          quantity: number;
          maxQuantity: number;
          notes: string;
        };
      } = {};
      requisition.items.forEach((reqItem, idx) => {
        const remainingQuantity = reqItem.requestedQuantity - (reqItem.receivedQuantity || 0);
        // Only include items that actually have remaining quantity to receive
        if (remainingQuantity > 0) {
          const key = `${requisition.id}-item-${idx}`;
          initial[key] = {
            originalId: reqItem.id || `${idx}`,
            itemId: reqItem.itemId,
            isSelected: false,
            quantity: remainingQuantity,
            maxQuantity: remainingQuantity,
            notes: '',
          };
        }
      });
      setSelectedItems(initial);
    }
  }, [isOpen, requisition]);

  const handleToggleItem = (reqItemId: string) => {
    setSelectedItems(prev => {
      const existing = prev[reqItemId] || { originalId: '', itemId: '', isSelected: false, quantity: 0, maxQuantity: 0, notes: '' };
      return {
        ...prev,
        [reqItemId]: {
          ...existing,
          isSelected: !existing.isSelected
        }
      };
    });
  };

  const handleToggleAll = (checked: boolean) => {
    setSelectedItems(prev => {
      const next = { ...prev };
      Object.keys(next).forEach(k => {
        next[k] = { ...next[k], isSelected: checked };
      });
      return next;
    });
  };

  const handleQuantityChange = (reqItemId: string, quantity: number) => {
    setSelectedItems(prev => {
      const existing = prev[reqItemId] || { originalId: '', itemId: '', isSelected: false, quantity: 0, maxQuantity: quantity, notes: '' };
      const maxQ = existing.maxQuantity || quantity;
      return {
        ...prev,
        [reqItemId]: {
          ...existing,
          quantity: Math.min(Math.max(0, quantity), maxQ)
        }
      };
    });
  };

  const handleNotesChange = (reqItemId: string, notes: string) => {
    setSelectedItems(prev => {
      const existing = prev[reqItemId];
      if (!existing) return prev;
      return {
        ...prev,
        [reqItemId]: {
          ...existing,
          notes,
        }
      };
    });
  };

  const handleConfirm = () => {
    if (!requisition) return;

    const itemsToAdd = Object.entries(selectedItems)
      .filter(([_, data]) => data.isSelected && data.quantity > 0)
      .map(([_, data]) => ({
        itemId: data.itemId,
        requisitionItemId: data.originalId,
        quantity: data.quantity,
        notes: data.notes?.trim() || '',
      }))
      .filter(item => item.itemId);

    if (itemsToAdd.length === 0) {
      alert('Vui lòng chọn ít nhất một vật tư.');
      return;
    }

    onConfirm(itemsToAdd);
    onClose();
  };

  if (!isOpen || !requisition) return null;

  const itemsToDisplay = requisition.items
    .map((reqItem, originalIndex) => ({ reqItem, originalIndex }))
    .filter(({ reqItem }) => {
      const remainingQuantity = reqItem.requestedQuantity - (reqItem.receivedQuantity || 0);
      return remainingQuantity > 0;
    });

  const allSelected =
    itemsToDisplay.length > 0 &&
    itemsToDisplay.every(({ originalIndex }) => selectedItems[`${requisition.id}-item-${originalIndex}`]?.isSelected);

  const getItemName = (itemId: string, reqItem?: RequisitionItem) => {
    const item = items.find(i => i.id === itemId) || (reqItem?.itemCode ? items.find(i => i.code === reqItem.itemCode) : undefined);
    if (item) return `${item.code} - ${item.name}`;
    if (reqItem?.itemName) return `${reqItem.itemCode || ''} - ${reqItem.itemName}`;
    return itemId;
  };

  const getItemUnit = (itemId: string, reqItem?: RequisitionItem) => {
    const item = items.find(i => i.id === itemId) || (reqItem?.itemCode ? items.find(i => i.code === reqItem.itemCode) : undefined);
    return item?.unit || reqItem?.unit || '-';
  };

  const getItemPrice = (itemId: string, reqItem?: RequisitionItem) => {
    const item = items.find(i => i.id === itemId) || (reqItem?.itemCode ? items.find(i => i.code === reqItem.itemCode) : undefined);
    return item?.unitPrice || reqItem?.unitPrice || 0;
  };

  const totalValue = itemsToDisplay.reduce((sum, { reqItem, originalIndex }) => {
    const key = `${requisition.id}-item-${originalIndex}`;
    const entry = selectedItems[key];
    if (entry?.isSelected) {
      return sum + (entry.quantity * getItemPrice(reqItem.itemId, reqItem));
    }
    return sum;
  }, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-[96vw] sm:max-w-[90vw] max-h-[90vh] flex flex-col">
        <div className="flex justify-between items-center p-4 sm:p-6 border-b border-gray-100 flex-shrink-0">
          <div className="min-w-0 pr-2">
            <h2 className="text-lg sm:text-xl font-bold text-gray-900">Chọn Vật tư Nhận</h2>
            <p className="text-xs sm:text-sm text-gray-600 mt-1 truncate">Tờ trình: {requisition.code} - {requisition.purpose}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 transition-colors flex-shrink-0">
            <X size={24} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {itemsToDisplay.length === 0 ? (
            <div className="text-center py-12 text-gray-500">
              <p>Tờ trình này không còn vật tư nào cần nhập.</p>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden md:block border border-gray-200 rounded-lg overflow-auto max-h-[55vh]">
                <table className="w-full text-left whitespace-nowrap relative">
                  <thead className="bg-gray-100 sticky top-0 z-10 shadow-sm">
                    <tr className="bg-gray-100 border-b border-gray-200">
                      <th className="px-4 py-3 text-sm font-medium text-gray-600 w-12 text-center">
                        <input
                          type="checkbox"
                          checked={allSelected}
                          onChange={(e) => handleToggleAll(e.target.checked)}
                          className="w-4 h-4 cursor-pointer accent-indigo-600 rounded"
                          title="Chọn tất cả"
                        />
                      </th>
                      <th className="px-4 py-3 text-sm font-medium text-gray-600">Mã/Tên Vật tư</th>
                      <th className="px-4 py-3 text-sm font-medium text-gray-600 w-20">Đơn vị</th>
                      <th className="px-4 py-3 text-sm font-medium text-gray-600 text-right w-24">Yêu cầu</th>
                      <th className="px-4 py-3 text-sm font-medium text-gray-600 text-right w-24">Đã nhập</th>
                      <th className="px-4 py-3 text-sm font-medium text-gray-600 text-right w-24">Còn lại</th>
                      <th className="px-4 py-3 text-sm font-medium text-gray-600 text-right w-32">Nhập lần này</th>
                      <th className="px-4 py-3 text-sm font-medium text-gray-600 min-w-[180px]">Ghi chú</th>
                      <th className="px-4 py-3 text-sm font-medium text-gray-600 text-right w-24">Đơn giá</th>
                      <th className="px-4 py-3 text-sm font-medium text-gray-600 text-right w-28">Thành tiền</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {itemsToDisplay.map(({ reqItem, originalIndex }) => {
                      const remainingQuantity = reqItem.requestedQuantity - (reqItem.receivedQuantity || 0);
                      const key = `${requisition.id}-item-${originalIndex}`;
                      const currentQuantity = selectedItems[key]?.quantity || 0;
                      const currentNotes = selectedItems[key]?.notes || '';
                      const isSelected = selectedItems[key]?.isSelected || false;
                      const unitPrice = getItemPrice(reqItem.itemId, reqItem);
                      const totalPrice = isSelected ? currentQuantity * unitPrice : 0;

                      return (
                        <tr key={key} className={`hover:bg-gray-50 transition-colors ${isSelected ? 'bg-indigo-50' : ''}`}>
                          <td className="px-4 py-3 text-center">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => handleToggleItem(key)}
                              className="w-4 h-4 cursor-pointer accent-indigo-600 rounded"
                            />
                          </td>
                          <td className="px-4 py-3 text-sm text-gray-900 font-medium">
                            {getItemName(reqItem.itemId, reqItem)}
                          </td>
                          <td className="px-4 py-3 text-sm text-gray-600">
                            {getItemUnit(reqItem.itemId, reqItem)}
                          </td>
                          <td className="px-4 py-3 text-sm text-right text-gray-900 font-medium">
                            {reqItem.requestedQuantity}
                          </td>
                          <td className="px-4 py-3 text-sm text-right text-gray-600">
                            {reqItem.receivedQuantity || 0}
                          </td>
                          <td className="px-4 py-3 text-sm text-right font-medium text-orange-600">
                            {remainingQuantity}
                          </td>
                          <td className="px-4 py-3 text-sm text-right">
                            <input
                              type="number"
                              min="0"
                              max={remainingQuantity}
                              value={currentQuantity}
                              onChange={(e) => handleQuantityChange(key, Number(e.target.value))}
                              disabled={!isSelected}
                              className={`w-full px-3 py-1.5 border rounded-md text-right font-medium ${
                                isSelected
                                  ? 'border-indigo-300 bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none'
                                  : 'border-gray-300 bg-gray-50 text-gray-500 cursor-not-allowed'
                              }`}
                            />
                          </td>
                          <td className="px-4 py-3 text-sm">
                            <input
                              type="text"
                              value={currentNotes}
                              onChange={(e) => handleNotesChange(key, e.target.value)}
                              disabled={!isSelected}
                              placeholder="Ghi chú nhận..."
                              className={`w-full px-3 py-1.5 border rounded-md text-sm ${
                                isSelected
                                  ? 'border-indigo-300 bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none'
                                  : 'border-gray-300 bg-gray-50 text-gray-400 cursor-not-allowed'
                              }`}
                            />
                          </td>
                          <td className="px-4 py-3 text-sm text-right text-gray-600">
                            {unitPrice.toLocaleString('vi-VN')} ₫
                          </td>
                          <td className="px-4 py-3 text-sm text-right font-medium text-indigo-600">
                            {totalPrice.toLocaleString('vi-VN')} ₫
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Card View */}
              <div className="md:hidden space-y-3">
                <div className="flex items-center justify-between px-3 py-2 bg-gray-50 rounded-lg border border-gray-200">
                  <label className="flex items-center gap-2 text-sm font-medium text-gray-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={(e) => handleToggleAll(e.target.checked)}
                      className="w-4 h-4 accent-indigo-600 rounded"
                    />
                    <span>Chọn tất cả ({itemsToDisplay.length})</span>
                  </label>
                </div>

                {itemsToDisplay.map(({ reqItem, originalIndex }) => {
                  const remainingQuantity = reqItem.requestedQuantity - (reqItem.receivedQuantity || 0);
                  const key = `${requisition.id}-item-${originalIndex}`;
                  const currentQuantity = selectedItems[key]?.quantity || 0;
                  const currentNotes = selectedItems[key]?.notes || '';
                  const isSelected = selectedItems[key]?.isSelected || false;
                  const unitPrice = getItemPrice(reqItem.itemId, reqItem);
                  const totalPrice = isSelected ? currentQuantity * unitPrice : 0;

                  return (
                    <div
                      key={key}
                      className={`p-3.5 rounded-xl border transition-colors ${
                        isSelected ? 'border-indigo-400 bg-indigo-50/50' : 'border-gray-200 bg-white'
                      }`}
                    >
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleItem(key)}
                          className="w-4 h-4 mt-1 accent-indigo-600 rounded shrink-0"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-semibold text-gray-900 break-words">
                            {getItemName(reqItem.itemId, reqItem)}
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-600 mt-1">
                            <span>ĐVT: <strong>{getItemUnit(reqItem.itemId, reqItem)}</strong></span>
                            <span>YC: <strong>{reqItem.requestedQuantity}</strong></span>
                            <span>Đã nhập: <strong>{reqItem.receivedQuantity || 0}</strong></span>
                            <span className="text-orange-600">Còn lại: <strong>{remainingQuantity}</strong></span>
                          </div>
                        </div>
                      </label>

                      {isSelected && (
                        <div className="mt-3 pt-3 border-t border-indigo-200/70 space-y-2.5">
                          <div className="grid grid-cols-2 gap-2.5">
                            <div>
                              <label className="block text-xs font-medium text-gray-600 mb-1">SL nhập lần này</label>
                              <input
                                type="number"
                                min="0"
                                max={remainingQuantity}
                                value={currentQuantity}
                                onChange={(e) => handleQuantityChange(key, Number(e.target.value))}
                                className="w-full px-3 py-1.5 border border-indigo-300 bg-white rounded-md text-sm font-medium focus:ring-2 focus:ring-indigo-500 outline-none"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-medium text-gray-600 mb-1">Thành tiền</label>
                              <div className="px-3 py-1.5 bg-white/80 border border-gray-200 rounded-md text-sm font-semibold text-indigo-600">
                                {totalPrice.toLocaleString('vi-VN')} ₫
                              </div>
                            </div>
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-600 mb-1">Ghi chú nhận hàng</label>
                            <input
                              type="text"
                              value={currentNotes}
                              onChange={(e) => handleNotesChange(key, e.target.value)}
                              placeholder="Nhập ghi chú..."
                              className="w-full px-3 py-1.5 border border-indigo-300 bg-white rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {itemsToDisplay.length > 0 && (
            <div className="mt-6 flex justify-end">
              <div className="bg-indigo-50 px-4 sm:px-6 py-3 rounded-lg border border-indigo-100 w-full sm:w-auto">
                <div className="flex items-center justify-between sm:justify-end gap-4">
                  <span className="text-indigo-900 font-medium text-sm sm:text-base">Tổng giá trị nhập:</span>
                  <span className="text-lg sm:text-2xl font-bold text-indigo-700">
                    {totalValue.toLocaleString('vi-VN')} ₫
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-3 p-4 sm:p-6 border-t border-gray-100 flex-shrink-0 bg-gray-50 rounded-b-xl">
          <button
            type="button"
            onClick={onClose}
            className="px-4 sm:px-6 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors bg-white text-sm"
          >
            Hủy
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className="flex items-center gap-2 px-4 sm:px-6 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors disabled:opacity-50 text-sm"
            disabled={!Object.values(selectedItems).some(s => s.isSelected && s.quantity > 0)}
          >
            <Check size={18} />
            <span>Thêm vật tư</span>
          </button>
        </div>
      </div>
    </div>
  );
};
