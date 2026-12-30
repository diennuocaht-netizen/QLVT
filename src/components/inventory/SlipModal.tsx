import React, { useState, useEffect, useRef } from 'react';
import { X, Plus, Trash2, ExternalLink, Edit2, QrCode } from 'lucide-react';
import Select from 'react-select';
import { InventorySlip, SlipType, InventorySlipItem, Item, Requisition, RequisitionStatus, RequisitionItemStatus } from '../../types/inventory';
import { supabase } from '../../supabase-client';
import { useAuth } from '../../contexts/AuthContext';
import { usePermission } from '../../hooks/usePermission';
import { fetchAllItems, fetchAllRows } from '../../utils/fetchHelpers';
import { filterSelectOption } from '../../utils/searchUtils';
import { slipToDatabase, requisitionToDatabase, itemFromDatabase, requisitionFromDatabase, slipFromDatabase } from '../../utils/dataTransform';
import { SelectRequisitionItemsModal } from './SelectRequisitionItemsModal';
import { QRScannerModal } from './QRScannerModal';
import { findBestCostCode, DEFAULT_PURPOSE, DEFAULT_METHOD, normalizeCostCodePurpose } from '../../utils/costCodeMatcher';
import { syncRequisitionWithReceiptSlips, matchSlipItemToRequisitionItem } from '../../utils/requisitionSync';
import { computeAffectedItemIds } from '../../utils/itemTraceability';

interface SlipModalProps {
  isOpen: boolean;
  onClose: () => void;
  slip?: InventorySlip | null;
  type: SlipType;
}

export const SlipModal: React.FC<SlipModalProps> = ({ isOpen, onClose, slip, type }) => {
  const { profile } = useAuth();
  const { can, isOwner: isCurrentOwner } = usePermission();
  const moduleKey = type === SlipType.Receipt ? 'inventory_receipts' : 'inventory_issues';
  const [items, setItems] = useState<Item[]>([]);
  const [subsystems, setSubsystems] = useState<{id: string, name: string}[]>([]);
  const [costCodes, setCostCodes] = useState<{id: string, code: string, name: string, classification: string, subsystem: string, purpose: string, method: string}[]>([]);
  const [users, setUsers] = useState<{id: string, name: string}[]>([]);
  const [requisitions, setRequisitions] = useState<Requisition[]>([]);
  const [slips, setSlips] = useState<InventorySlip[]>([]);
  const [selectedRequisitionId, setSelectedRequisitionId] = useState<string>('');
  const [isSelectItemsModalOpen, setIsSelectItemsModalOpen] = useState(false);
  const [isQRScannerOpen, setIsQRScannerOpen] = useState(false);
  
  const [formData, setFormData] = useState<Partial<InventorySlip>>({
    code: '',
    date: new Date().toISOString().split('T')[0],
    reason: '',
    status: 'Đang mở',
    items: [],
    handoverRecordUrl: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showCostCodeDetails, setShowCostCodeDetails] = useState(false);
  const initialLoadRef = useRef(false);
  const lastGeneratedDateRef = useRef('');

  useEffect(() => {
    // Fetch all required data for the form
    const loadData = async () => {
      try {
        // Fetch items
        const { data: itemsData } = await fetchAllItems(supabase);
        if (itemsData) setItems(itemsData.map(item => itemFromDatabase(item)) as Item[]);

        // Fetch subsystems
        const { data: subsystemsData } = await supabase
          .from('inventory_subsystems')
          .select('*');
        if (subsystemsData) setSubsystems(subsystemsData);

        // Fetch cost codes
        const { data: costCodesData } = await supabase
          .from('inventory_cost_codes')
          .select('*');
        if (costCodesData) {
          setCostCodes(costCodesData.map(doc => {
            const normalizedPurpose = normalizeCostCodePurpose(doc.purpose);
            return {
              id: doc.id,
              code: doc.code,
              name: `${doc.code} - ${normalizedPurpose}`,
              classification: doc.classification,
              subsystem: doc.subsystem,
              purpose: normalizedPurpose,
              method: doc.method
            };
          }));
        }

        // Fetch users
        const { data: usersData } = await supabase
          .from('users')
          .select('*');
        if (usersData) {
          setUsers(usersData.map(doc => ({
            id: doc.id,
            name: doc.display_name || doc.email || 'Unknown'
          })));
        }

        // Fetch requisitions (paginated)
        const { data: reqData } = await fetchAllRows('inventory_requisitions', supabase);
        if (reqData) setRequisitions(reqData.map(req => requisitionFromDatabase(req)) as Requisition[]);

        // Fetch slips (paginated)
        const { data: slipsData } = await fetchAllRows('inventory_slips', supabase);
        if (slipsData) setSlips(slipsData.map(slip => slipFromDatabase(slip)) as InventorySlip[]);
      } catch (error) {
        console.error('Error loading form data:', error);
      }
    };

    loadData();

    // Subscribe to real-time changes
    const itemsChannel = supabase
      .channel(`inventory_items_changes_${Math.random()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_items' }, (payload) => {
        if (payload.eventType === 'INSERT') {
          setItems(prev => [...prev, itemFromDatabase(payload.new) as Item]);
        } else if (payload.eventType === 'UPDATE') {
          setItems(prev => prev.map(item => item.id === payload.new.id ? (itemFromDatabase(payload.new) as Item) : item));
        } else if (payload.eventType === 'DELETE') {
          setItems(prev => prev.filter(item => item.id !== payload.old.id));
        }
      })
      .subscribe();

    // Subscribe to requisitions changes
    const reqChannel = supabase
      .channel(`inventory_requisitions_changes_${Math.random()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_requisitions' }, (payload) => {
        if (payload.eventType === 'INSERT') {
          setRequisitions(prev => [...prev, requisitionFromDatabase(payload.new) as Requisition]);
        } else if (payload.eventType === 'UPDATE') {
          setRequisitions(prev => prev.map(req => req.id === payload.new.id ? (requisitionFromDatabase(payload.new) as Requisition) : req));
        } else if (payload.eventType === 'DELETE') {
          setRequisitions(prev => prev.filter(req => req.id !== payload.old.id));
        }
      })
      .subscribe();

    // Subscribe to slips changes
    const slipsChannel = supabase
      .channel(`inventory_slips_changes_${Math.random()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_slips' }, (payload) => {
        if (payload.eventType === 'INSERT') {
          setSlips(prev => [...prev, slipFromDatabase(payload.new) as InventorySlip]);
        } else if (payload.eventType === 'UPDATE') {
          setSlips(prev => prev.map(slip => slip.id === payload.new.id ? (slipFromDatabase(payload.new) as InventorySlip) : slip));
        } else if (payload.eventType === 'DELETE') {
          setSlips(prev => prev.filter(slip => slip.id !== payload.old.id));
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(itemsChannel);
      supabase.removeChannel(reqChannel);
      supabase.removeChannel(slipsChannel);
    };
  }, []);

  // Compute available stock for an item based on initialStock + closed receipts - all issues
  const getAvailableQty = (itemId?: string) => {
    if (!itemId) return 0;
    const dbItem = items.find(i => i.id === itemId);
    const initial = dbItem?.initialStock || 0;

    let totalReceipts = 0;
    let totalIssues = 0;

    slips.forEach(s => {
      // Khi đang sửa phiếu xuất hiện tại, bỏ qua số lượng cũ của chính phiếu này để không trừ trùng
      if (type === SlipType.Issue && slip?.id && s.id === slip.id) return;

      const items_array = Array.isArray(s.items) ? s.items : [];
      const matching = items_array.filter((it: any) => {
        const idKey = it.itemId ?? it.item_id ?? it.itemId;
        return idKey === itemId;
      });
      if (matching.length === 0) return;
      const sumQty = matching.reduce((sumi: number, it: any) => sumi + Number(it.quantity || 0), 0);

      if (s.type === SlipType.Receipt) {
        if (s.status === 'Đã đóng' || s.status === 'Đã hoàn thành') totalReceipts += sumQty;
      } else if (s.type === SlipType.Issue) {
        totalIssues += sumQty;
      }
    });

    return initial + totalReceipts - totalIssues;
  };

  useEffect(() => {
    if (!isOpen) {
      initialLoadRef.current = false;
      return;
    }

    if (!initialLoadRef.current) {
      initialLoadRef.current = true;
      if (slip) {
        const inferredReqIds = Array.from(
          new Set([
            ...(slip.requisitionIds || []),
            ...(slip.items || []).map(i => i.requisitionId).filter(Boolean),
          ] as string[])
        );
        const resolvedReceiptType =
          type === SlipType.Receipt
            ? (slip.receiptType || (inferredReqIds.length > 0 ? 'Theo tờ trình' : 'Nhận ngoài'))
            : slip.receiptType;

        setFormData({
          ...slip,
          receiptType: resolvedReceiptType,
          requisitionIds: type === SlipType.Receipt ? inferredReqIds : slip.requisitionIds,
          handoverRecordUrl: slip.handoverRecordUrl || '',
        });
        setSelectedRequisitionId(inferredReqIds[0] || '');
      } else {
        const today = new Date().toISOString().split('T')[0];
        setFormData({
          code: '',
          date: today,
          reason: '',
          status: 'Đang mở',
          items: [],
          type: type,
          createdBy: profile?.display_name || '',
          receiptType: type === SlipType.Receipt ? 'Theo tờ trình' : undefined,
          requisitionIds: [],
          handoverRecordUrl: '',
        });
        setSelectedRequisitionId('');
      }
    }
  }, [slip?.id, isOpen]);

  const getWeekNumber = (dateStr: string) => {
    const d = new Date(dateStr);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + 4 - (d.getDay() || 7));
    const yearStart = new Date(d.getFullYear(), 0, 1);
    const weekNo = Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
    return { week: weekNo, year: d.getFullYear() };
  };

  const generateIssueCode = async (dateStr: string): Promise<string> => {
    const { week, year } = getWeekNumber(dateStr);
    const baseCode = `Tuần ${week.toString().padStart(2, '0')}-${year}`;
    
    // Always use the existing one if it exists (merge logic)
    const { data: matchingSlips } = await supabase
      .from('inventory_slips')
      .select('*')
      .eq('type', SlipType.Issue)
      .like('code', `${baseCode}%`);
    
    if (matchingSlips && matchingSlips.length > 0) {
      return matchingSlips[0].code;
    }
    
    return `${baseCode}-01`;
  };

  const generateReceiptCode = async (dateStr: string): Promise<string> => {
    const date = new Date(dateStr);
    const dateStr2 = date.toISOString().split('T')[0].replace(/-/g, '');
    const baseCode = `PN_${dateStr2}`;
    
    // Get all receipts with this date to find the sequence number
    const { data: matchingSlips } = await supabase
      .from('inventory_slips')
      .select('*')
      .eq('type', SlipType.Receipt)
      .eq('date', dateStr);
    
    const sequenceNum = (matchingSlips?.length || 0) + 1;
    return `${baseCode}_${sequenceNum.toString().padStart(3, '0')}`;
  };

  const isIssueDateLocked = (slipDate?: string): boolean => {
    if (!slipDate) return false;
    const date = new Date(slipDate);
    const now = new Date();
    const currentDay = now.getDay();
    const diffToMonday = currentDay === 0 ? -6 : 1 - currentDay;
    const startOfCurrentWeek = new Date(now);
    startOfCurrentWeek.setDate(now.getDate() + diffToMonday);
    startOfCurrentWeek.setHours(0, 0, 0, 0);
    return date < startOfCurrentWeek;
  };

  const isSlipClosedOrLocked = (): boolean => {
    if (!slip) return false;
    if (type === SlipType.Receipt) {
      return slip.status !== 'Đang mở';
    }
    return slip.status === 'Đã hoàn thành' || slip.status === 'Đã đóng' || isIssueDateLocked(slip.date);
  };

  const isFormDisabled = (): boolean => {
    if (!slip) {
      return !can(moduleKey, 'create');
    }
    if (isSlipClosedOrLocked()) {
      return !(isCurrentOwner || can(moduleKey, 'unlock'));
    }
    return !can(moduleKey, 'edit');
  };

  useEffect(() => {
    if (!isOpen) {
      lastGeneratedDateRef.current = '';
      return;
    }
    if (!slip && formData.date && isOpen) {
      const cacheKey = `${formData.date}_${type}`;
      if (lastGeneratedDateRef.current === cacheKey && formData.code) {
        return;
      }
      lastGeneratedDateRef.current = cacheKey;
      if (type === SlipType.Receipt) {
        // Auto-generate Receipt code: PN_YYYYMMDD_###
        const dateStr = formData.date.replace(/-/g, '');
        const baseCode = `PN_${dateStr}`;
        
        const existingSlips = slips.filter(s => s.type === SlipType.Receipt && s.code.startsWith(baseCode));
        if (existingSlips.length > 0) {
          let maxSuffix = 0;
          existingSlips.forEach(s => {
            const match = s.code.match(/_(\d+)$/);
            if (match) {
              const num = parseInt(match[1], 10);
              if (num > maxSuffix) maxSuffix = num;
            } else if (s.code === baseCode) {
              if (maxSuffix === 0) maxSuffix = 1;
            }
          });
          
          if (maxSuffix > 0) {
            setFormData(prev => ({ ...prev, code: `${baseCode}_${(maxSuffix + 1).toString().padStart(3, '0')}` }));
          } else {
            setFormData(prev => ({ ...prev, code: `${baseCode}_001` }));
          }
        } else {
          setFormData(prev => ({ ...prev, code: `${baseCode}_001` }));
        }
      } else if (type === SlipType.Issue) {
        // Auto-generate Issue code: Tuần ##-YYYY-##
        const { week, year } = getWeekNumber(formData.date);
        const baseCode = `Tuần ${week.toString().padStart(2, '0')}-${year}`;
        
        const existingSlips = slips.filter(s => s.type === SlipType.Issue && s.code.startsWith(baseCode));
        if (existingSlips.length > 0) {
          // Logic gom phiếu mới: ta luôn dùng mã phiếu hiện tại để hiển thị tạm thời
          setFormData(prev => ({ ...prev, code: existingSlips[0].code }));
        } else {
          setFormData(prev => ({ ...prev, code: `${baseCode}-01` }));
        }
      }
    }
  }, [formData.date, type, slip, slips, isOpen]);

  const handleQRScanSuccess = (decodedText: string) => {
    // Attempt to find item by code
    const foundItem = items.find(i => i.code.toLowerCase() === decodedText.toLowerCase());
    if (foundItem) {
      // Check if item already exists in the list
      const exists = formData.items?.find(i => i.itemId === foundItem.id);
      if (!exists) {
        handleAddItem(foundItem.id);
      } else {
        alert('Vật tư này đã có trong danh sách!');
      }
    } else {
      alert(`Không tìm thấy vật tư với mã: ${decodedText}`);
    }
  };

  if (!isOpen) return null;

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const handleAddItem = (initialItemId: string = '') => {
    const safeItemId = typeof initialItemId === 'string' ? initialItemId : '';
    const invItem = safeItemId ? items.find(i => i.id === safeItemId) : undefined;
    const activeReqId =
      type === SlipType.Receipt && (formData.receiptType || 'Theo tờ trình') === 'Theo tờ trình'
        ? selectedRequisitionId || formData.requisitionIds?.[0] || ''
        : '';
    const activeReq = activeReqId ? requisitions.find(r => r.id === activeReqId) : undefined;
    const matchedReqItem =
      activeReq && safeItemId
        ? matchSlipItemToRequisitionItem({ itemId: safeItemId, itemCode: invItem?.code }, activeReq.items || [])
        : undefined;

    setFormData(prev => ({
      ...prev,
      items: [
        ...(prev.items || []),
        {
          itemId: safeItemId,
          ...(invItem
            ? {
                itemCode: invItem.code,
                itemName: invItem.name,
                unit: invItem.unit,
                unitPrice: invItem.unitPrice,
              }
            : {}),
          quantity: 1,
          notes: '',
          ...(type === SlipType.Receipt && activeReqId
            ? {
                requisitionId: activeReqId,
                ...(matchedReqItem?.id ? { requisitionItemId: matchedReqItem.id } : {}),
              }
            : {}),
          ...(type === SlipType.Issue
            ? {
                issueDate: prev.date || new Date().toISOString().split('T')[0],
                purpose: DEFAULT_PURPOSE,
                method: DEFAULT_METHOD,
              }
            : {}),
        },
      ],
      ...(type === SlipType.Receipt && activeReqId
        ? { requisitionIds: Array.from(new Set([...(prev.requisitionIds || []), activeReqId])) }
        : {}),
    }));
  };

  const handleRemoveItem = (index: number) => {
    setFormData(prev => ({
      ...prev,
      items: prev.items?.filter((_, i) => i !== index)
    }));
  };

  const handleItemChange = (index: number, field: keyof InventorySlipItem, value: any) => {
    setFormData(prev => {
      const newItems = [...(prev.items || [])];
      newItems[index] = { ...newItems[index], [field]: value };

      if (field === 'itemId' && value) {
        const selectedInventoryItem = items.find(i => i.id === value);
        if (selectedInventoryItem) {
          newItems[index].itemCode = selectedInventoryItem.code;
          newItems[index].itemName = selectedInventoryItem.name;
          newItems[index].unit = selectedInventoryItem.unit;
          newItems[index].unitPrice = selectedInventoryItem.unitPrice;
        }

        // For Receipt slips theo tờ trình: auto-link requisitionId & requisitionItemId
        if (type === SlipType.Receipt && (prev.receiptType || 'Theo tờ trình') === 'Theo tờ trình') {
          const targetReqId = newItems[index].requisitionId || selectedRequisitionId || prev.requisitionIds?.[0] || '';
          if (targetReqId) {
            const targetReq = requisitions.find(r => r.id === targetReqId);
            if (targetReq) {
              const matchedReqItem = matchSlipItemToRequisitionItem(
                { itemId: value, itemCode: selectedInventoryItem?.code },
                targetReq.items || []
              );
              newItems[index].requisitionId = targetReqId;
              newItems[index].requisitionItemId = matchedReqItem?.id;
            }
          }
        }
      }

      if (type === SlipType.Receipt && field === 'requisitionId') {
        if (value) {
          const targetReq = requisitions.find(r => r.id === value);
          const matchedReqItem = targetReq
            ? matchSlipItemToRequisitionItem(
                { itemId: newItems[index].itemId, itemCode: newItems[index].itemCode },
                targetReq.items || []
              )
            : undefined;
          newItems[index].requisitionItemId = matchedReqItem?.id;
        } else {
          newItems[index].requisitionId = undefined;
          newItems[index].requisitionItemId = undefined;
        }
      }

      // Validate inventory for Issue slips when itemId is selected
      if (type === SlipType.Issue && field === 'itemId' && value) {
        const available = getAvailableQty(value);
        const selectedInventoryItem = items.find(i => i.id === value);
        if (selectedInventoryItem && (available <= 0)) {
          alert(`❌ Không thể thêm "${selectedInventoryItem.name}"\nTồn kho: ${available}\n\nVui lòng chọn vật tư khác hoặc cập nhật tồn kho.`);
          // Remove the item since it has no inventory
          newItems[index] = { ...newItems[index], itemId: '' };
          return { ...prev, items: newItems };
        }
      }

      // Validate quantity does not exceed available inventory
      if (type === SlipType.Issue && field === 'quantity' && value > 0) {
        const currentItem = newItems[index];
        if (currentItem.itemId) {
          const available = getAvailableQty(currentItem.itemId);
          const selectedInventoryItem = items.find(i => i.id === currentItem.itemId);
          if (selectedInventoryItem && value > available) {
            alert(`❌ Số lượng không được vượt quá tồn kho\n\n"${selectedInventoryItem.name}"\nYêu cầu: ${value}\nTồn kho: ${available}`);
            // Reset quantity to max available
            newItems[index] = { ...newItems[index], quantity: available || 1 };
            return { ...prev, items: newItems };
          }
        }
      }

      // If subsystem changed, ensure default purpose and method
      if (field === 'subsystem' && value) {
        if (!newItems[index].purpose) {
          newItems[index].purpose = DEFAULT_PURPOSE;
        }
        if (!newItems[index].method) {
          newItems[index].method = DEFAULT_METHOD;
        }
      }

      // If costCode changed directly, sync subsystem, purpose, method
      if (field === 'costCode' && value) {
        const selectedCc = costCodes.find(cc => cc.code === value);
        if (selectedCc) {
          if (selectedCc.subsystem) newItems[index].subsystem = selectedCc.subsystem;
          if (selectedCc.purpose) newItems[index].purpose = selectedCc.purpose;
          if (selectedCc.method) newItems[index].method = selectedCc.method;
        }
      }

      // Auto-match cost code for Issue slips
      if (type === SlipType.Issue && ['itemId', 'subsystem', 'purpose', 'method'].includes(field)) {
        const currentItem = newItems[index];
        if (currentItem.subsystem) {
          const selectedInventoryItem = currentItem.itemId ? items.find(i => i.id === currentItem.itemId) : undefined;
          const matchedCode = findBestCostCode(
            currentItem.subsystem,
            currentItem.purpose || DEFAULT_PURPOSE,
            currentItem.method || DEFAULT_METHOD,
            selectedInventoryItem?.classification || selectedInventoryItem?.category,
            costCodes
          );
          if (matchedCode) {
            currentItem.costCode = matchedCode;
          }
        }
      }

      return { ...prev, items: newItems };
    });
  };

  const handleAddFromRequisition = () => {
    if (!selectedRequisitionId) return;
    // Open modal to let user select items
    setIsSelectItemsModalOpen(true);
  };

  const handleConfirmRequisitionItems = (selectedItems: { itemId: string; requisitionItemId: string; quantity: number; notes?: string }[]) => {
    const req = requisitions.find(r => r.id === selectedRequisitionId);
    if (!req) return;

    console.log(`📋 [Requisition Items] Selected ${selectedItems.length} items from ${req.code}:`, selectedItems);

    const newItems: InventorySlipItem[] = selectedItems.map(item => {
      const invItem = items.find(i => i.id === item.itemId);
      const reqItem = req.items?.find(i => i.id === item.requisitionItemId || i.itemId === item.itemId);
      return {
        itemId: item.itemId,
        itemCode: invItem?.code || reqItem?.itemCode || '',
        itemName: invItem?.name || reqItem?.itemName || '',
        unit: invItem?.unit || reqItem?.unit || '',
        unitPrice: invItem?.unitPrice ?? reqItem?.unitPrice ?? 0,
        quantity: item.quantity,
        notes: item.notes || '',
        requisitionItemId: item.requisitionItemId,
        requisitionId: req.id
      };
    });

    console.log(`📝 [Receipt] Created ${newItems.length} slip items:`, newItems);

    setFormData(prev => ({
      ...prev,
      receiptType: 'Theo tờ trình',
      items: [...(prev.items || []), ...newItems],
      requisitionIds: [...new Set([...(prev.requisitionIds || []), req.id])]
    }));

    setIsSelectItemsModalOpen(false);
  };

  const calculateTotalValue = () => {
    if (!formData.items || formData.items.length === 0) return 0;
    return formData.items.reduce((total, item) => {
      const inventoryItem = items.find(i => i.id === item.itemId);
      const price = inventoryItem?.unitPrice || 0;
      return total + (item.quantity * price);
    }, 0);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!formData.items || formData.items.length === 0) {
      alert('Vui lòng thêm ít nhất một vật tư.');
      return;
    }

    if (formData.items.some(i => !i.itemId || i.quantity <= 0)) {
      alert('Vui lòng chọn vật tư và nhập số lượng hợp lệ.');
      return;
    }

    if (type === SlipType.Issue && formData.items.some(i => !i.issueDate || !i.handler)) {
      alert('Vui lòng chọn đầy đủ Ngày xuất và Người xuất cho tất cả các dòng vật tư.');
      return;
    }

    setIsSubmitting(true);

    try {
      // Validate inventory quantities for Issue slips (export)
      if (type === SlipType.Issue) {
        const invalidItems: string[] = [];
        for (const slipItem of formData.items || []) {
          const inventoryItem = items.find(i => i.id === slipItem.itemId);
          if (!inventoryItem) continue;

          const availableQty = getAvailableQty(inventoryItem.id);
          if (availableQty <= 0) {
            invalidItems.push(`${inventoryItem.name} (tồn kho: ${availableQty})`);
          } else if (slipItem.quantity > availableQty) {
            invalidItems.push(`${inventoryItem.name} (yêu cầu: ${slipItem.quantity}, tồn kho: ${availableQty})`);
          }
        }

        if (invalidItems.length > 0) {
          const message = `Không thể xuất các vật tư sau (chưa cập nhật tồn kho hoặc số lượng không đủ):\n${invalidItems.map(item => `- ${item}`).join('\n')}`;
          alert(message);
          setIsSubmitting(false);
          return;
        }
      }

      // Validate document link for Receipt slips when closing
      if (type === SlipType.Receipt && formData.status === 'Đã đóng') {
        const link = formData.handoverRecordUrl?.trim();
        const isNewlyClosing = slip?.status !== 'Đã đóng';
        if (isNewlyClosing && !link) {
          alert('Vui lòng nhập đường dẫn Biên bản nhận vật tư / Tài liệu trước khi đóng phiếu nhập.');
          setIsSubmitting(false);
          return;
        }
        if (link) {
          try {
            const parsed = new URL(link);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
              throw new Error();
            }
          } catch (_) {
            alert('Đường dẫn Biên bản nhận vật tư / Tài liệu không hợp lệ. Vui lòng nhập URL bắt đầu bằng http:// hoặc https://');
            setIsSubmitting(false);
            return;
          }
        }
      }

      // Ensure all items have snapshot fields populated from inventory items
      const effectiveReceiptType = type === SlipType.Receipt ? (formData.receiptType || 'Theo tờ trình') : undefined;
      const fallbackReqId =
        type === SlipType.Receipt && effectiveReceiptType === 'Theo tờ trình'
          ? selectedRequisitionId || (formData.requisitionIds?.length === 1 ? formData.requisitionIds[0] : '')
          : '';

      const itemsWithSnapshot = (formData.items || []).map(slipItem => {
        const invItem = items.find(i => i.id === slipItem.itemId);
        let itemReqId = slipItem.requisitionId;
        let itemReqItemId = slipItem.requisitionItemId;

        if (type === SlipType.Receipt) {
          if (effectiveReceiptType === 'Nhận ngoài') {
            itemReqId = undefined;
            itemReqItemId = undefined;
          } else if (effectiveReceiptType === 'Theo tờ trình') {
            if (!itemReqId && fallbackReqId) {
              const fbReq = requisitions.find(r => r.id === fallbackReqId);
              const matched = fbReq
                ? matchSlipItemToRequisitionItem(
                    { itemId: slipItem.itemId, itemCode: slipItem.itemCode || invItem?.code },
                    fbReq.items || []
                  )
                : undefined;
              if (matched) {
                itemReqId = fallbackReqId;
                itemReqItemId = matched.id;
              }
            } else if (itemReqId && !itemReqItemId) {
              const linkedReq = requisitions.find(r => r.id === itemReqId);
              const matched = linkedReq
                ? matchSlipItemToRequisitionItem(
                    { itemId: slipItem.itemId, itemCode: slipItem.itemCode || invItem?.code },
                    linkedReq.items || []
                  )
                : undefined;
              if (matched) itemReqItemId = matched.id;
            }
          }
        }

        return {
          ...slipItem,
          itemCode: slipItem.itemCode || invItem?.code || '',
          itemName: slipItem.itemName || invItem?.name || '',
          unit: slipItem.unit || invItem?.unit || '',
          unitPrice: slipItem.unitPrice !== undefined ? slipItem.unitPrice : (invItem?.unitPrice ?? 0),
          notes: slipItem.notes ?? '',
          ...(type === SlipType.Receipt
            ? {
                requisitionId: itemReqId,
                requisitionItemId: itemReqItemId,
              }
            : {
                purpose: normalizeCostCodePurpose(slipItem.purpose),
              }),
        };
      });

      // Build clean slipData object - only include defined fields
      const slipData: Partial<InventorySlip> = {
        code: formData.code,
        date: formData.date,
        reason: formData.reason,
        status: formData.status,
        items: itemsWithSnapshot,
        type,
        createdBy: formData.createdBy || profile?.display_name || 'Unknown',
      };

      // Only add receiptType for Receipt slips
      if (type === SlipType.Receipt) {
        const derivedReqIds =
          effectiveReceiptType === 'Theo tờ trình'
            ? Array.from(new Set(itemsWithSnapshot.map(i => i.requisitionId).filter(Boolean) as string[]))
            : [];
        slipData.receiptType = effectiveReceiptType;
        slipData.requisitionIds = derivedReqIds;
        slipData.handoverRecordUrl = formData.handoverRecordUrl?.trim() || null;
      }

      // Auto-generate code if empty
      if (!slipData.code?.trim()) {
        if (type === SlipType.Issue) {
          slipData.code = await generateIssueCode(formData.date || new Date().toISOString().split('T')[0]);
        } else {
          slipData.code = await generateReceiptCode(formData.date || new Date().toISOString().split('T')[0]);
        }
      }

      if (type === SlipType.Issue && formData.date) {
        const { week, year } = getWeekNumber(formData.date);
        slipData.weekOfYear = `Tuần ${week.toString().padStart(2, '0')}-${year}`;
      }

      // Save or update slip
      let createdSlipId: string | undefined = undefined;
      if (slip?.id) {
        const dbData = slipToDatabase(slipData);
        const { error } = await supabase
          .from('inventory_slips')
          .update(dbData)
          .eq('id', slip.id);
        if (error) throw error;
        createdSlipId = slip.id;
      } else {
        // Try to find an existing slip for the week to merge into
        let existingSlip: InventorySlip | undefined;
        
        if (type === SlipType.Issue && formData.date) {
          const { week, year } = getWeekNumber(formData.date);
          const weekCode = `Tuần ${week.toString().padStart(2, '0')}-${year}`;
          existingSlip = slips.find(s => s.type === SlipType.Issue && s.code.startsWith(weekCode));
        }

        if (existingSlip) {
          // Merge items
          const mergedItems = [...existingSlip.items, ...(slipData.items || [])];
          const updateData = { 
            items: mergedItems,
            status: 'Đang mở' // Always reopen if appending new items
          };
          const dbData = slipToDatabase(updateData);
          const { error } = await supabase.from('inventory_slips').update(dbData).eq('id', existingSlip.id);
          if (error) throw error;
          
          createdSlipId = existingSlip.id;
          slipData.id = createdSlipId;
          slipData.code = existingSlip.code; 
          // Do not mutate slipData.items so that delta calculation correctly only subtracts new items
        } else {
          const dbData = slipToDatabase(slipData);
          const { data: inserted, error } = await supabase
            .from('inventory_slips')
            .insert([dbData])
            .select('*')
            .single();
          if (error) throw error;
          createdSlipId = inserted?.id;
          if (createdSlipId) slipData.id = createdSlipId;
        }
      }

      // *** Calculate Deltas for Synchronization ***
      const oldSlip = slip;
      const oldItems = oldSlip?.items || [];
      const newItems = slipData.items || [];

      // *** Update Requisitions if Receipt ***
      if (type === SlipType.Receipt) {
        console.log(`✅ [Receipt] Reconciling affected requisitions from database`);
        const affectedReqIds = Array.from(
          new Set([
            ...(oldSlip?.requisitionIds || []),
            ...oldItems.map(i => i.requisitionId).filter(Boolean),
            ...(slipData.requisitionIds || []),
            ...newItems.map(i => i.requisitionId).filter(Boolean),
          ] as string[])
        );

        for (const reqId of affectedReqIds) {
          await syncRequisitionWithReceiptSlips(supabase, reqId);
        }
      }

      // *** Update Inventory Quantities ***
      if (type === SlipType.Issue) {
        console.log(`📦 [Inventory] Updating item quantities for Issue slip (create or edit)`);
        
        const inventoryDeltas: Record<string, number> = {};
        
        // New items subtract from inventory (Issue)
        newItems.forEach(item => {
          if (item.itemId) {
            inventoryDeltas[item.itemId] = (inventoryDeltas[item.itemId] || 0) - item.quantity;
          }
        });
        
        // Old items add back to inventory if editing
        if (slip?.id) {
          oldItems.forEach(item => {
            if (item.itemId) {
              inventoryDeltas[item.itemId] = (inventoryDeltas[item.itemId] || 0) + item.quantity;
            }
          });
        }
        
        for (const itemId of Object.keys(inventoryDeltas)) {
          const delta = inventoryDeltas[itemId];
          if (delta === 0) continue;
          
          try {
            const { data: itemData, error: fetchError } = await supabase
              .from('inventory_items')
              .select('quantity')
              .eq('id', itemId)
              .single();
              
            if (fetchError) throw fetchError;
            
            const currentQuantity = itemData?.quantity || 0;
            const newQuantity = Math.max(0, currentQuantity + delta);
            
            const { error: updateError } = await supabase
              .from('inventory_items')
              .update({ quantity: newQuantity })
              .eq('id', itemId);
              
            if (updateError) throw updateError;
            console.log(`✅ [Inventory] Item ${itemId} quantity updated: ${currentQuantity} -> ${newQuantity} (delta: ${delta})`);
            const invItem = items.find(i => i.id === itemId);
            if (invItem && invItem.warningThresholdLower !== undefined && invItem.warningThresholdLower !== null && newQuantity <= invItem.warningThresholdLower) {
              import('../../utils/notificationService').then(m => m.sendNotification({
                targetRole: 'manager',
                title: 'Cảnh báo tồn kho tối thiểu',
                message: `Vật tư "${invItem.name}" (${invItem.code}) chỉ còn ${newQuantity} ${invItem.unit}, chạm hoặc dưới ngưỡng cảnh báo (${invItem.warningThresholdLower})!`,
                type: 'warning',
                link: '/inventory/items'
              })).catch(() => {});
            }
          } catch (err) {
            console.error(`❌ [Inventory] Error processing item ${itemId}:`, err);
            throw err;
          }
        }
      } else if (type === SlipType.Receipt) {
        // For Receipt slips, inventory is updated when status is 'Đã đóng'
        // We use delta to handle status changes or edits to closed slips
        if (slipData.status === 'Đã đóng' || slip?.status === 'Đã đóng') {
           console.log(`📦 [Inventory] Updating item quantities for Closed Receipt slip (edit or status change)`);
           const inventoryDeltas: Record<string, number> = {};
           
           // If slip is currently closed, new items ADD to inventory
           if (slipData.status === 'Đã đóng') {
             newItems.forEach(item => {
               if (item.itemId) {
                 inventoryDeltas[item.itemId] = (inventoryDeltas[item.itemId] || 0) + item.quantity;
               }
             });
           }
           
           // If it was already closed before, old items SUBTRACT from inventory
           if (slip?.status === 'Đã đóng') {
             oldItems.forEach(item => {
               if (item.itemId) {
                 inventoryDeltas[item.itemId] = (inventoryDeltas[item.itemId] || 0) - item.quantity;
               }
             });
           }
           
           for (const itemId of Object.keys(inventoryDeltas)) {
             const delta = inventoryDeltas[itemId];
             if (delta === 0) continue;
             
             try {
               const { data: itemData, error: fetchError } = await supabase
                 .from('inventory_items')
                 .select('quantity')
                 .eq('id', itemId)
                 .single();
                 
               if (fetchError) throw fetchError;
               
               const currentQuantity = itemData?.quantity || 0;
               const newQuantity = Math.max(0, currentQuantity + delta);
               
               const { error: updateError } = await supabase
                 .from('inventory_items')
                 .update({ quantity: newQuantity })
                 .eq('id', itemId);
                 
               if (updateError) throw updateError;
               console.log(`✅ [Inventory] Receipt Item ${itemId} quantity updated: ${currentQuantity} -> ${newQuantity} (delta: ${delta})`);
             } catch (err) {
               console.error(`❌ [Inventory] Error processing item ${itemId}:`, err);
               throw err;
             }
           }
        } else {
          console.log(`⏭️ [Inventory] Not updating inventory - Receipt slip is not closed`);
        }
      }

      // Notify other components to refresh inventory display
      try {
        window.dispatchEvent(new CustomEvent('inventory:refresh'));
      } catch (e) {
        console.warn('Could not dispatch inventory:refresh event from SlipModal', e);
      }

      // Log activity (async) — record affectedItemIds so unrelated items in weekly slips aren't spammed
      try {
        const isEditing = Boolean(slip?.id);
        const logAction =
          type === SlipType.Issue
            ? isEditing
              ? 'update_issue_slip'
              : 'create_issue_slip'
            : isEditing
            ? 'update_receipt_slip'
            : 'create_receipt_slip';
        const statusChanged = isEditing && slip?.status !== slipData.status;
        const affectedItemIds = isEditing
          ? computeAffectedItemIds(
              slip?.items || [],
              slipData.items || [],
              type === SlipType.Receipt && statusChanged
            )
          : computeAffectedItemIds([], slipData.items || [], false);

        import('../../utils/activityLogger').then(mod => mod.logActivity({
          action: logAction,
          entityType: 'inventory_slip',
          entityId: createdSlipId,
          details: {
            code: slipData.code,
            status: slipData.status,
            previousStatus: slip?.status,
            affectedItemIds,
            items: slipData.items,
            ...(isEditing ? { previousItems: slip?.items || [] } : {}),
          }
        }));
      } catch (e) {
        console.warn('activity log failed (slip):', e);
      }

      // Send In-App Notification
      try {
        const { sendNotification } = await import('../../utils/notificationService');
        if (type === SlipType.Issue) {
          sendNotification({
            targetRole: 'manager',
            title: 'Phiếu xuất kho mới',
            message: `Phiếu xuất ${slipData.code} đã được tạo bởi ${profile?.displayName || 'Người dùng'}.`,
            type: 'info',
            link: '/inventory/issues',
          });
        } else {
          sendNotification({
            targetRole: 'manager',
            title: 'Phiếu nhập kho mới',
            message: `Phiếu nhập ${slipData.code} đã được ghi nhận thành công.`,
            type: 'success',
            link: '/inventory/receipts',
          });
        }
      } catch (err) {
        // Non-blocking
      }

      onClose();
      alert(`Lưu phiếu ${type === SlipType.Issue ? 'xuất' : 'nhập'} thành công! Mã phiếu: ${slipData.code}`);
    } catch (error) {
      console.error('Save slip error:', error);
      alert(`Có lỗi xảy ra khi lưu phiếu: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const combinedSubsystems = Array.from(new Set([
    ...subsystems.map(s => s.name),
    ...costCodes.map(c => c.subsystem)
  ].filter(Boolean)));
  const uniqueMethods = Array.from(new Set([DEFAULT_METHOD, ...costCodes.map(c => c.method).filter(Boolean)]));
  const uniquePurposes = Array.from(new Set([DEFAULT_PURPOSE, ...costCodes.map(c => normalizeCostCodePurpose(c.purpose)).filter(Boolean)]));

  const scrollToSelectedOption = () => {
    const tryScroll = () => {
      const selectedElement = document.querySelector('.react-select__option--is-selected') as HTMLElement | null;
      if (selectedElement) {
        const menuList = (
          selectedElement.closest('.react-select__menu-list') || 
          selectedElement.closest('[class*="-MenuList"]') ||
          selectedElement.parentElement
        ) as HTMLElement | null;

        if (menuList && menuList.scrollHeight > menuList.clientHeight) {
          menuList.scrollTop = Math.max(0, selectedElement.offsetTop - (menuList.clientHeight - selectedElement.clientHeight) / 2);
          return true;
        } else {
          selectedElement.scrollIntoView({ block: 'nearest' });
          return true;
        }
      }
      return false;
    };

    setTimeout(tryScroll, 20);
    setTimeout(tryScroll, 60);
    setTimeout(tryScroll, 120);
  };

  const selectStyles = {
    control: (base: any) => ({
      ...base,
      minHeight: '42px',
      borderRadius: '0.375rem',
      borderColor: '#d1d5db',
      boxShadow: 'none',
      '&:hover': {
        borderColor: '#9ca3af'
      }
    }),
    valueContainer: (base: any) => ({
      ...base,
      padding: '4px 8px',
    }),
    singleValue: (base: any) => ({
      ...base,
      whiteSpace: 'normal',
      wordBreak: 'break-word',
      overflow: 'visible',
      lineHeight: '1.25rem',
    }),
    menuPortal: (base: any) => ({ ...base, zIndex: 9999 }),
    menu: (base: any) => ({
      ...base,
      minWidth: 'min(420px, 90vw)',
      maxWidth: 'min(650px, 95vw)',
      zIndex: 9999,
      boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)',
    }),
    option: (base: any, state: any) => ({
      ...base,
      backgroundColor: state.isSelected ? '#e0e7ff' : state.isFocused ? '#f1f5f9' : 'white',
      color: state.isSelected ? '#3730a3' : '#1f2937',
      borderBottom: '1px solid #f3f4f6',
      cursor: 'pointer',
      padding: '8px 12px',
    })
  };

  const itemOptions = items.map(i => ({ value: i.id, label: `${i.code} - ${i.name} (${i.unit})` }));
  const itemCodeOptions = items.map(i => ({ value: i.id, label: i.code }));
  const itemNameOptions = items.map(i => ({ value: i.id, label: `${i.name} (${i.code})` }));

  const formatItemOptionLabel = (option: any) => {
    const it = items.find(i => i.id === option.value);
    if (!it) return option.label;
    const avail = type === SlipType.Issue ? getAvailableQty(option.value) : null;
    return (
      <div className="py-0.5 text-left" title={`${it.code} - ${it.name} (${it.unit})`}>
        <div className="flex items-center justify-between gap-1.5 flex-wrap">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-xs text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-100">
              {it.code}
            </span>
            <span className="text-xs text-gray-500 font-medium">({it.unit})</span>
          </div>
          {avail !== null && (
            <span className={avail <= 0 ? 'text-xs font-semibold text-red-500' : 'text-xs text-gray-500 font-medium'}>
              {avail <= 0 ? '(Hết tồn kho)' : `Tồn: ${avail}`}
            </span>
          )}
        </div>
        <div className="text-sm font-medium text-gray-900 mt-1 whitespace-normal break-words leading-tight">
          {it.name}
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4">
        <div className="bg-white rounded-xl shadow-xl w-full max-w-[96vw] md:max-w-[90vw] max-h-[92vh] flex flex-col">
        <div className="flex justify-between items-center p-4 sm:p-6 border-b border-gray-100 flex-shrink-0">
          <h2 className="text-lg sm:text-xl font-bold text-gray-900">
            {slip ? (type === SlipType.Receipt ? 'Cập nhật Phiếu Nhập' : 'Cập nhật Phiếu Xuất') : (type === SlipType.Receipt ? 'Tạo Phiếu Nhập mới' : 'Tạo Phiếu Xuất mới')}
          </h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 transition-colors">
            <X size={24} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {isFormDisabled() && (
            <div className="mb-4 p-4 bg-amber-50 border border-amber-200 rounded-lg flex gap-3">
              <div className="flex-shrink-0 pt-0.5">
                <svg className="h-5 w-5 text-amber-400" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                </svg>
              </div>
              <div className="text-sm text-amber-800">
                <p className="font-medium">
                  Phiếu đã ở trạng thái khóa/đóng. Chỉ Chủ sở hữu (Owner) hoặc tài khoản được Owner cấp quyền Mở khóa mới có quyền chỉnh sửa.
                </p>
              </div>
            </div>
          )}
          {!isFormDisabled() && isSlipClosedOrLocked() && (
            <div className="mb-4 p-3.5 bg-indigo-50 border border-indigo-200 rounded-lg text-xs sm:text-sm text-indigo-800">
              <span className="font-semibold">🔓 Chế độ chỉnh sửa phiếu đã đóng / đã khóa:</span> Mọi thay đổi số lượng hoặc trạng thái sẽ tự động đồng bộ lại tồn kho và tiến độ tờ trình liên quan.
            </div>
          )}
          <form id="slip-form" onSubmit={handleSubmit} className="space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Mã Phiếu</label>
                <input
                  type="text"
                  name="code"
                  required
                  value={formData.code}
                  onChange={handleChange}
                  disabled={true}
                  className={`w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all bg-gray-100 cursor-not-allowed text-gray-500`}
                  placeholder={type === SlipType.Receipt ? "VD: PN_20250322_001" : "VD: Tuần 12-2025"}
                />
                <p className="text-xs text-gray-500 mt-1">Mã phiếu sẽ tự động được sinh dựa trên ngày lập</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Ngày lập</label>
                <input
                  type="date"
                  name="date"
                  required
                  value={formData.date}
                  onChange={handleChange}
                  disabled={isFormDisabled()}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all disabled:bg-gray-100 disabled:cursor-not-allowed disabled:text-gray-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Trạng thái</label>
                <select
                  name="status"
                  value={formData.status}
                  onChange={handleChange}
                  disabled={isFormDisabled()}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all disabled:bg-gray-100 disabled:cursor-not-allowed disabled:text-gray-500"
                >
                  <option value="Đang mở">Đang mở</option>
                  {type === SlipType.Issue ? (
                    <option value="Đã hoàn thành">Đã hoàn thành</option>
                  ) : (
                    <option value="Đã đóng">Đã đóng</option>
                  )}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Người lập</label>
                <input
                  type="text"
                  name="createdBy"
                  value={formData.createdBy || ''}
                  disabled={true}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg bg-gray-100 cursor-not-allowed text-gray-500 outline-none transition-all"
                />
              </div>
              <div className="col-span-1 sm:col-span-2">
                <label className="block text-sm font-medium text-gray-700 mb-2">Mục đích</label>
                <input
                  type="text"
                  name="reason"
                  value={formData.reason}
                  onChange={handleChange}
                  disabled={isFormDisabled()}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all disabled:bg-gray-100 disabled:cursor-not-allowed disabled:text-gray-500"
                  placeholder="Nhập mục đích..."
                />
              </div>
              
              {type === SlipType.Receipt && (
                <>
                  <div className="col-span-1 sm:col-span-2">
                    <label className="block text-sm font-medium text-gray-700 mb-2 flex items-center justify-between">
                      <span>
                        Link Biên bản nhận vật tư / Tài liệu (URL)
                        {formData.status === 'Đã đóng' && (
                          <span className="text-red-500 font-bold ml-1">* (Bắt buộc khi đóng phiếu)</span>
                        )}
                      </span>
                      {formData.handoverRecordUrl && (
                        <a
                          href={formData.handoverRecordUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-indigo-600 hover:text-indigo-800 flex items-center gap-1 font-medium"
                        >
                          <ExternalLink size={12} /> Mở link
                        </a>
                      )}
                    </label>
                    <input
                      type="url"
                      name="handoverRecordUrl"
                      value={formData.handoverRecordUrl || ''}
                      onChange={handleChange}
                      disabled={isFormDisabled()}
                      placeholder="https://docs.google.com/... hoặc link Google Drive"
                      className={`w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none transition-all disabled:bg-gray-100 disabled:cursor-not-allowed ${
                        formData.status === 'Đã đóng' && !formData.handoverRecordUrl?.trim()
                          ? 'border-red-400 bg-red-50/40'
                          : 'border-gray-300'
                      }`}
                    />
                    <p className="text-xs text-gray-500 mt-1">
                      {formData.status === 'Đã đóng'
                        ? '⚠️ Phiếu nhập ở trạng thái "Đã đóng" bắt buộc phải đính kèm link Biên bản nhận vật tư.'
                        : 'Dán đường dẫn (link) tới Biên bản nhận vật tư hoặc bổ sung khi bấm Đóng phiếu ngoài danh sách.'}
                    </p>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Loại nhập</label>
                    <select
                      name="receiptType"
                      value={formData.receiptType || 'Theo tờ trình'}
                      onChange={handleChange}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                    >
                      <option value="Theo tờ trình">Theo tờ trình</option>
                      <option value="Nhận ngoài">Nhận ngoài</option>
                    </select>
                  </div>
                  
                  {(formData.receiptType || 'Theo tờ trình') === 'Theo tờ trình' && (
                    <div className="col-span-1 sm:col-span-2 p-4 bg-indigo-50 border border-indigo-100 rounded-lg">
                      <label className="block text-sm font-medium text-indigo-900 mb-2">Chọn tờ trình mua sắm</label>
                      <div className="flex flex-col sm:flex-row gap-2 sm:gap-3">
                        <select
                          value={selectedRequisitionId}
                          onChange={(e) => setSelectedRequisitionId(e.target.value)}
                          disabled={isFormDisabled()}
                          className="flex-1 px-4 py-2 border border-indigo-200 bg-white rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all disabled:bg-gray-100"
                        >
                          <option value="">-- Chọn tờ trình chưa hoàn thành --</option>
                          {requisitions
                            .filter(r => {
                              const alreadyLinked =
                                formData.requisitionIds?.includes(r.id) ||
                                formData.items?.some(i => i.requisitionId === r.id);
                              return (
                                alreadyLinked ||
                                (r.status !== RequisitionStatus.Closed &&
                                  r.status !== RequisitionStatus.Rejected &&
                                  r.status !== RequisitionStatus.Fulfilled)
                              );
                            })
                            .map(req => (
                              <option key={req.id} value={req.id}>{req.code} - {req.purpose}</option>
                            ))}
                        </select>
                        <button
                          type="button"
                          onClick={handleAddFromRequisition}
                          disabled={!selectedRequisitionId || isFormDisabled()}
                          className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                        >
                          Thêm vật tư
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="mt-8">
              <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 mb-4">
                <h3 className="text-lg font-medium text-gray-900">Danh sách Vật tư</h3>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setIsQRScannerOpen(true)}
                    className="flex items-center gap-2 px-3 py-1.5 text-sm bg-indigo-50 text-indigo-700 rounded-lg hover:bg-indigo-100 transition-colors"
                  >
                    <QrCode size={16} />
                    <span>Quét QR</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddItem()}
                    disabled={isFormDisabled()}
                    className="flex items-center gap-2 px-3 py-1.5 text-sm bg-indigo-50 text-indigo-600 rounded-lg hover:bg-indigo-100 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Plus size={16} />
                    <span>Thêm dòng</span>
                  </button>
                </div>
              </div>

              {/* Desktop Table View */}
              <div className="hidden md:block border border-gray-200 rounded-lg overflow-auto max-h-[52vh]">
                <table className="w-full text-left whitespace-nowrap relative">
                  <thead className="bg-gray-100 border-b border-gray-200 sticky top-0 z-10 shadow-sm">
                    <tr>
                      {type === SlipType.Receipt ? (
                        <>
                          <th className="p-3 text-sm font-medium text-gray-600 min-w-[150px]">Mã vật tư</th>
                          <th className="p-3 text-sm font-medium text-gray-600 min-w-[280px]">Tên vật tư</th>
                          <th className="p-3 text-sm font-medium text-gray-600 w-24">Đơn vị</th>
                          <th className="p-3 text-sm font-medium text-gray-600 w-28">Số lượng</th>
                          <th className="p-3 text-sm font-medium text-gray-600 w-28">Đơn giá</th>
                          <th className="p-3 text-sm font-medium text-gray-600 w-32">Thành tiền</th>
                          {(formData.receiptType || 'Theo tờ trình') === 'Theo tờ trình' && (
                            <th className="p-3 text-sm font-medium text-gray-600 min-w-[170px]">Tờ trình</th>
                          )}
                          <th className="p-3 text-sm font-medium text-gray-600 min-w-[180px]">Ghi chú</th>
                        </>
                      ) : (
                        <>
                          <th className="p-3 text-sm font-medium text-gray-600 min-w-[380px] sm:min-w-[420px]">Vật tư</th>
                          <th className="p-3 text-sm font-medium text-gray-600 w-32">Số lượng</th>
                          <th className="p-3 text-sm font-medium text-gray-600 w-32">Đơn giá</th>
                          <th className="p-3 text-sm font-medium text-gray-600 w-32">Thành tiền</th>
                          <th className="p-3 text-sm font-medium text-gray-600 min-w-[150px]">Ngày xuất</th>
                          <th className="p-3 text-sm font-medium text-gray-600 min-w-[150px]">Người xuất</th>
                          <th className="p-3 text-sm font-medium text-gray-600 min-w-[150px]">Hệ thống</th>
                          {showCostCodeDetails && (
                            <>
                              <th className="p-3 text-sm font-medium text-gray-600 min-w-[150px]">Mục đích</th>
                              <th className="p-3 text-sm font-medium text-gray-600 min-w-[150px]">Phương thức</th>
                            </>
                          )}
                          <th className="p-3 text-sm font-medium text-gray-600 min-w-[170px]">Mã chi phí</th>
                          <th className="p-3 text-sm font-medium text-gray-600 min-w-[150px]">Ghi chú</th>
                        </>
                      )}
                      <th className="p-3 text-sm font-medium text-gray-600 w-16 text-center">Xóa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {formData.items?.map((item, index) => {
                      const inventoryItem = items.find(i => i.id === item.itemId);
                      const unitPrice = inventoryItem?.unitPrice || 0;
                      const totalPrice = item.quantity * unitPrice;

                      return (
                      <tr key={index}>
                        {type === SlipType.Receipt ? (
                          <>
                            <td className="p-3">
                              <Select
                                options={itemCodeOptions}
                                value={itemCodeOptions.find(opt => opt.value === item.itemId) || null}
                                onChange={(selected) => handleItemChange(index, 'itemId', selected?.value || '')}
                                placeholder="-- Chọn mã --"
                                styles={selectStyles}
                                filterOption={filterSelectOption}
                                menuPortalTarget={document.body}
                                classNamePrefix="react-select"
                                onMenuOpen={scrollToSelectedOption}
                                isDisabled={isFormDisabled()}
                                isClearable
                              />
                            </td>
                            <td className="p-3">
                              <Select
                                options={itemNameOptions}
                                value={itemNameOptions.find(opt => opt.value === item.itemId) || null}
                                onChange={(selected) => handleItemChange(index, 'itemId', selected?.value || '')}
                                placeholder="-- Chọn tên vật tư --"
                                styles={selectStyles}
                                filterOption={filterSelectOption}
                                menuPortalTarget={document.body}
                                classNamePrefix="react-select"
                                onMenuOpen={scrollToSelectedOption}
                                isDisabled={isFormDisabled()}
                                isClearable
                              />
                            </td>
                            <td className="p-3 text-gray-600">
                              {item.unit || inventoryItem?.unit || '-'}
                            </td>
                            <td className="p-3">
                              <input
                                type="number"
                                min="1"
                                value={item.quantity}
                                onChange={(e) => handleItemChange(index, 'quantity', Number(e.target.value))}
                                disabled={isFormDisabled()}
                                className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none disabled:bg-gray-100"
                              />
                            </td>
                            <td className="p-3 text-gray-600">
                              {unitPrice.toLocaleString('vi-VN')} ₫
                            </td>
                            <td className="p-3 font-medium text-indigo-600">
                              {totalPrice.toLocaleString('vi-VN')} ₫
                            </td>
                            {(formData.receiptType || 'Theo tờ trình') === 'Theo tờ trình' && (
                              <td className="p-3">
                                <select
                                  value={item.requisitionId || ''}
                                  onChange={(e) => handleItemChange(index, 'requisitionId', e.target.value)}
                                  disabled={isFormDisabled()}
                                  className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md text-xs focus:ring-2 focus:ring-indigo-500 outline-none disabled:bg-gray-100"
                                >
                                  <option value="">Nhận ngoài</option>
                                  {requisitions.map(req => (
                                    <option key={req.id} value={req.id}>
                                      {req.code}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            )}
                            <td className="p-3">
                              <input
                                type="text"
                                value={item.notes || ''}
                                onChange={(e) => handleItemChange(index, 'notes', e.target.value)}
                                disabled={isFormDisabled()}
                                className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none disabled:bg-gray-100"
                                placeholder="Ghi chú..."
                              />
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="p-3">
                              <Select
                                options={itemOptions}
                                value={itemOptions.find(opt => opt.value === item.itemId) || null}
                                onChange={(selected) => handleItemChange(index, 'itemId', selected?.value || '')}
                                placeholder="-- Tìm hoặc chọn vật tư --"
                                styles={selectStyles}
                                filterOption={filterSelectOption}
                                menuPortalTarget={document.body}
                                formatOptionLabel={formatItemOptionLabel}
                                classNamePrefix="react-select"
                                onMenuOpen={scrollToSelectedOption}
                                isClearable
                              />
                              {/* Show computed stock beneath select, red if zero */}
                              {item.itemId && (() => {
                                const avail = getAvailableQty(item.itemId);
                                return (
                                  <p className={avail <= 0 ? 'text-sm text-red-600 mt-1' : 'text-sm text-gray-600 mt-1'}>Tồn kho: {avail}</p>
                                );
                              })()}
                            </td>
                            <td className="p-3">
                              <input
                                type="number"
                                min="1"
                                value={item.quantity}
                                onChange={(e) => handleItemChange(index, 'quantity', Number(e.target.value))}
                                className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none"
                              />
                            </td>
                            <td className="p-3 text-gray-600">
                              {unitPrice.toLocaleString('vi-VN')} ₫
                            </td>
                            <td className="p-3 font-medium text-indigo-600">
                              {totalPrice.toLocaleString('vi-VN')} ₫
                            </td>
                            <td className="p-3">
                              <input
                                type="date"
                                value={item.issueDate || ''}
                                onChange={(e) => handleItemChange(index, 'issueDate', e.target.value)}
                                className={`w-full px-3 py-1.5 border rounded-md focus:ring-2 focus:ring-indigo-500 outline-none ${
                                  item.issueDate && formData.date && 
                                  (getWeekNumber(item.issueDate).week !== getWeekNumber(formData.date).week || 
                                   getWeekNumber(item.issueDate).year !== getWeekNumber(formData.date).year)
                                    ? 'border-red-500 text-red-600'
                                    : 'border-gray-300'
                                }`}
                              />
                              {item.issueDate && formData.date && 
                               (getWeekNumber(item.issueDate).week !== getWeekNumber(formData.date).week || 
                                getWeekNumber(item.issueDate).year !== getWeekNumber(formData.date).year) && (
                                <p className="text-xs text-red-500 mt-1">Khác tuần với ngày lập phiếu</p>
                              )}
                            </td>
                            <td className="p-3">
                              <select
                                value={item.handler || ''}
                                onChange={(e) => handleItemChange(index, 'handler', e.target.value)}
                                className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none"
                              >
                                <option value="">-- Chọn người xuất --</option>
                                {users.map(u => (
                                  <option key={u.id} value={u.name}>{u.name}</option>
                                ))}
                              </select>
                            </td>
                            <td className="p-3">
                              <select
                                value={item.subsystem || ''}
                                onChange={(e) => handleItemChange(index, 'subsystem', e.target.value)}
                                className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none"
                              >
                                <option value="">-- Chọn phân hệ --</option>
                                {combinedSubsystems.map(sub => (
                                    <option key={sub} value={sub}>{sub}</option>
                                  ))}
                              </select>
                            </td>
                            {showCostCodeDetails && (
                              <>
                                <td className="p-3">
                                  <select
                                    value={item.purpose || DEFAULT_PURPOSE}
                                    onChange={(e) => handleItemChange(index, 'purpose', e.target.value)}
                                    className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none"
                                  >
                                    <option value="">-- Mục đích --</option>
                                    {uniquePurposes.map(p => (
                                      <option key={p} value={p}>{p}</option>
                                    ))}
                                  </select>
                                </td>
                                <td className="p-3">
                                  <select
                                    value={item.method || DEFAULT_METHOD}
                                    onChange={(e) => handleItemChange(index, 'method', e.target.value)}
                                    className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none"
                                  >
                                    <option value="">-- Phương thức --</option>
                                    {uniqueMethods.map(m => (
                                      <option key={m} value={m}>{m}</option>
                                    ))}
                                  </select>
                                </td>
                              </>
                            )}
                            <td className="p-3">
                              <div className="flex flex-col gap-1">
                                <select
                                  value={item.costCode || ''}
                                  onChange={(e) => handleItemChange(index, 'costCode', e.target.value)}
                                  className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none font-medium text-gray-800"
                                >
                                  <option value="">-- Chọn mã chi phí --</option>
                                  {costCodes.map(cc => (
                                    <option key={cc.id} value={cc.code}>{cc.code} - {cc.classification || cc.purpose}</option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  onClick={() => setShowCostCodeDetails(!showCostCodeDetails)}
                                  className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800 font-medium self-start transition-colors py-0.5"
                                  title="Sửa mục đích và cách thực hiện để chọn mã khác"
                                >
                                  <Edit2 size={12} />
                                  <span>{showCostCodeDetails ? 'Ẩn chi tiết' : 'Sửa mã chi phí'}</span>
                                </button>
                              </div>
                            </td>
                            <td className="p-3">
                              <input
                                type="text"
                                value={item.notes || ''}
                                onChange={(e) => handleItemChange(index, 'notes', e.target.value)}
                                className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none"
                                placeholder="Ghi chú..."
                              />
                            </td>
                          </>
                        )}
                        <td className="p-3 text-center">
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(index)}
                            disabled={isFormDisabled()}
                            className="p-1.5 text-gray-400 hover:text-red-600 transition-colors rounded-md hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <Trash2 size={18} />
                          </button>
                        </td>
                      </tr>
                      );
                    })}
                    {(!formData.items || formData.items.length === 0) && (
                      <tr>
                        <td colSpan={type === SlipType.Receipt ? ((formData.receiptType || 'Theo tờ trình') === 'Theo tờ trình' ? 9 : 8) : 12} className="p-6 text-center text-gray-500">
                          Chưa có vật tư nào. Hãy thêm vật tư.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Mobile Card View */}
              <div className="md:hidden space-y-3">
                {(!formData.items || formData.items.length === 0) ? (
                  <div className="p-6 text-center text-gray-500 border border-gray-200 rounded-lg bg-gray-50">
                    Chưa có vật tư nào. Hãy thêm vật tư.
                  </div>
                ) : (
                  formData.items.map((item, index) => {
                    const inventoryItem = items.find(i => i.id === item.itemId);
                    const unitPrice = inventoryItem?.unitPrice || 0;
                    const totalPrice = item.quantity * unitPrice;

                    return (
                      <div key={index} className="p-3.5 border border-gray-200 rounded-xl bg-white shadow-xs space-y-3">
                        <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                          <span className="text-xs font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">
                            Vật tư #{index + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(index)}
                            disabled={isFormDisabled()}
                            className="p-1.5 text-red-500 hover:bg-red-50 rounded-md disabled:opacity-50"
                            title="Xóa dòng"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>

                        {type === SlipType.Receipt ? (
                          <>
                            <div>
                              <label className="block text-xs font-medium text-gray-600 mb-1">Mã / Tên vật tư</label>
                              <Select
                                options={itemOptions}
                                value={itemOptions.find(opt => opt.value === item.itemId) || null}
                                onChange={(selected) => handleItemChange(index, 'itemId', selected?.value || '')}
                                placeholder="-- Tìm hoặc chọn vật tư --"
                                styles={selectStyles}
                                filterOption={filterSelectOption}
                                menuPortalTarget={document.body}
                                formatOptionLabel={formatItemOptionLabel}
                                classNamePrefix="react-select"
                                onMenuOpen={scrollToSelectedOption}
                                isDisabled={isFormDisabled()}
                                isClearable
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-2.5">
                              <div>
                                <label className="block text-xs font-medium text-gray-600 mb-1">
                                  Số lượng ({item.unit || inventoryItem?.unit || '-'})
                                </label>
                                <input
                                  type="number"
                                  min="1"
                                  value={item.quantity}
                                  onChange={(e) => handleItemChange(index, 'quantity', Number(e.target.value))}
                                  disabled={isFormDisabled()}
                                  className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none text-sm disabled:bg-gray-100"
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-gray-600 mb-1">Thành tiền</label>
                                <div className="px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-md text-sm font-semibold text-indigo-600">
                                  {totalPrice.toLocaleString('vi-VN')} ₫
                                </div>
                              </div>
                            </div>

                            {(formData.receiptType || 'Theo tờ trình') === 'Theo tờ trình' && (
                              <div>
                                <label className="block text-xs font-medium text-gray-600 mb-1">Tờ trình liên kết</label>
                                <select
                                  value={item.requisitionId || ''}
                                  onChange={(e) => handleItemChange(index, 'requisitionId', e.target.value)}
                                  disabled={isFormDisabled()}
                                  className="w-full px-3 py-1.5 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none disabled:bg-gray-100"
                                >
                                  <option value="">Nhận ngoài</option>
                                  {requisitions.map(req => (
                                    <option key={req.id} value={req.id}>
                                      {req.code} - {req.purpose}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}

                            <div>
                              <label className="block text-xs font-medium text-gray-600 mb-1">Ghi chú</label>
                              <input
                                type="text"
                                value={item.notes || ''}
                                onChange={(e) => handleItemChange(index, 'notes', e.target.value)}
                                disabled={isFormDisabled()}
                                className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none text-sm disabled:bg-gray-100"
                                placeholder="Nhập ghi chú nhận vật tư..."
                              />
                            </div>
                          </>
                        ) : (
                          <>
                            <div>
                              <label className="block text-xs font-medium text-gray-600 mb-1">Vật tư</label>
                              <Select
                                options={itemOptions}
                                value={itemOptions.find(opt => opt.value === item.itemId) || null}
                                onChange={(selected) => handleItemChange(index, 'itemId', selected?.value || '')}
                                placeholder="-- Tìm hoặc chọn vật tư --"
                                styles={selectStyles}
                                filterOption={filterSelectOption}
                                menuPortalTarget={document.body}
                                formatOptionLabel={formatItemOptionLabel}
                                classNamePrefix="react-select"
                                onMenuOpen={scrollToSelectedOption}
                                isDisabled={isFormDisabled()}
                                isClearable
                              />
                              {item.itemId && (() => {
                                const avail = getAvailableQty(item.itemId);
                                return (
                                  <p className={avail <= 0 ? 'text-xs text-red-600 mt-1' : 'text-xs text-gray-600 mt-1'}>
                                    Tồn kho: {avail}
                                  </p>
                                );
                              })()}
                            </div>

                            <div className="grid grid-cols-2 gap-2.5">
                              <div>
                                <label className="block text-xs font-medium text-gray-600 mb-1">Số lượng</label>
                                <input
                                  type="number"
                                  min="1"
                                  value={item.quantity}
                                  onChange={(e) => handleItemChange(index, 'quantity', Number(e.target.value))}
                                  disabled={isFormDisabled()}
                                  className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none text-sm"
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-gray-600 mb-1">Ngày xuất</label>
                                <input
                                  type="date"
                                  value={item.issueDate || ''}
                                  onChange={(e) => handleItemChange(index, 'issueDate', e.target.value)}
                                  disabled={isFormDisabled()}
                                  className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none text-sm"
                                />
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2.5">
                              <div>
                                <label className="block text-xs font-medium text-gray-600 mb-1">Người xuất</label>
                                <select
                                  value={item.handler || ''}
                                  onChange={(e) => handleItemChange(index, 'handler', e.target.value)}
                                  disabled={isFormDisabled()}
                                  className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                                >
                                  <option value="">-- Chọn --</option>
                                  {users.map(u => (
                                    <option key={u.id} value={u.name}>{u.name}</option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-gray-600 mb-1">Hệ thống</label>
                                <select
                                  value={item.subsystem || ''}
                                  onChange={(e) => handleItemChange(index, 'subsystem', e.target.value)}
                                  disabled={isFormDisabled()}
                                  className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
                                >
                                  <option value="">-- Phân hệ --</option>
                                  {combinedSubsystems.map(sub => (
                                    <option key={sub} value={sub}>{sub}</option>
                                  ))}
                                </select>
                              </div>
                            </div>

                            {showCostCodeDetails && (
                              <div className="grid grid-cols-2 gap-2.5">
                                <div>
                                  <label className="block text-xs font-medium text-gray-600 mb-1">Mục đích</label>
                                  <select
                                    value={item.purpose || DEFAULT_PURPOSE}
                                    onChange={(e) => handleItemChange(index, 'purpose', e.target.value)}
                                    className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md text-xs"
                                  >
                                    <option value="">-- Mục đích --</option>
                                    {uniquePurposes.map(p => (
                                      <option key={p} value={p}>{p}</option>
                                    ))}
                                  </select>
                                </div>
                                <div>
                                  <label className="block text-xs font-medium text-gray-600 mb-1">Phương thức</label>
                                  <select
                                    value={item.method || DEFAULT_METHOD}
                                    onChange={(e) => handleItemChange(index, 'method', e.target.value)}
                                    className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md text-xs"
                                  >
                                    <option value="">-- Phương thức --</option>
                                    {uniqueMethods.map(m => (
                                      <option key={m} value={m}>{m}</option>
                                    ))}
                                  </select>
                                </div>
                              </div>
                            )}

                            <div>
                              <div className="flex justify-between items-center mb-1">
                                <label className="block text-xs font-medium text-gray-600">Mã chi phí</label>
                                <button
                                  type="button"
                                  onClick={() => setShowCostCodeDetails(!showCostCodeDetails)}
                                  className="inline-flex items-center gap-1 text-xs text-indigo-600 font-medium"
                                >
                                  <Edit2 size={11} />
                                  <span>{showCostCodeDetails ? 'Ẩn chi tiết' : 'Sửa mã chi phí'}</span>
                                </button>
                              </div>
                              <select
                                value={item.costCode || ''}
                                onChange={(e) => handleItemChange(index, 'costCode', e.target.value)}
                                className="w-full px-3 py-1.5 border border-gray-300 rounded-md text-sm font-medium text-gray-800"
                              >
                                <option value="">-- Chọn mã chi phí --</option>
                                {costCodes.map(cc => (
                                  <option key={cc.id} value={cc.code}>{cc.code} - {cc.classification || cc.purpose}</option>
                                ))}
                              </select>
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-gray-600 mb-1">Ghi chú</label>
                              <input
                                type="text"
                                value={item.notes || ''}
                                onChange={(e) => handleItemChange(index, 'notes', e.target.value)}
                                className="w-full px-3 py-1.5 border border-gray-300 rounded-md text-sm"
                                placeholder="Ghi chú..."
                              />
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
              
              <div className="mt-4 flex justify-end">
                <div className="bg-indigo-50 px-6 py-3 rounded-lg border border-indigo-100 flex items-center gap-4">
                  <span className="text-indigo-900 font-medium">
                    {type === SlipType.Receipt ? 'Tổng giá trị phiếu nhập:' : 'Tổng giá trị phiếu xuất:'}
                  </span>
                  <span className="text-xl font-bold text-indigo-700">{calculateTotalValue().toLocaleString('vi-VN')} ₫</span>
                </div>
              </div>
            </div>
          </form>
        </div>

        <div className="flex justify-end gap-3 p-6 border-t border-gray-100 flex-shrink-0 bg-gray-50 rounded-b-xl">
          <button
            type="button"
            onClick={onClose}
            className="px-6 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors bg-white"
            disabled={isSubmitting}
          >
            Hủy
          </button>
          <button
            type="submit"
            form="slip-form"
            className="px-6 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={isSubmitting || isFormDisabled()}
          >
            {isSubmitting ? 'Đang lưu...' : (slip ? 'Cập nhật' : 'Tạo phiếu')}
          </button>
        </div>
      </div>
    </div>

    <SelectRequisitionItemsModal
      isOpen={isSelectItemsModalOpen}
      onClose={() => setIsSelectItemsModalOpen(false)}
      requisition={requisitions.find(r => r.id === selectedRequisitionId) || null}
      items={items}
      onConfirm={handleConfirmRequisitionItems}
    />
    
    <QRScannerModal
      isOpen={isQRScannerOpen}
      onClose={() => setIsQRScannerOpen(false)}
      onScanSuccess={handleQRScanSuccess}
    />
    </>
  );
};
