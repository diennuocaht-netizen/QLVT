import React, { useState, useEffect, useRef } from 'react';
import { X, Plus, Trash2, Edit2, QrCode } from 'lucide-react';
import Select from 'react-select';
import { Requisition, RequisitionType, RequisitionStatus, RequisitionItem, RequisitionItemStatus, Item } from '../../types/inventory';
import { supabase } from '../../supabase-client';
import { useAuth } from '../../contexts/AuthContext';
import { usePermission } from '../../hooks/usePermission';
import { fetchAllItems } from '../../utils/fetchHelpers';
import { filterSelectOption } from '../../utils/searchUtils';
import { requisitionToDatabase } from '../../utils/dataTransform';
import { QRScannerModal } from './QRScannerModal';
import { findBestCostCode, DEFAULT_PURPOSE, DEFAULT_METHOD, normalizeCostCodePurpose } from '../../utils/costCodeMatcher';
import { syncRequisitionWithReceiptSlips } from '../../utils/requisitionSync';

interface RequisitionModalProps {
  isOpen: boolean;
  onClose: () => void;
  requisition?: Requisition | null;
}

export const RequisitionModal: React.FC<RequisitionModalProps> = ({ isOpen, onClose, requisition }) => {
  const { profile } = useAuth();
  const { can, isOwner: isCurrentOwner } = usePermission();

  const isRequisitionLocked = (() => {
    if (!requisition) return false;
    const lockedStatuses: string[] = [
      RequisitionStatus.Approved,
      RequisitionStatus.Fulfilled,
      RequisitionStatus.Closed,
      RequisitionStatus.Rejected,
    ];
    if (lockedStatuses.includes(requisition.status)) return true;
    const total = requisition.items?.length || 0;
    const completed = (requisition.items || []).filter(i => (i.receivedQuantity || 0) >= i.requestedQuantity).length;
    return total > 0 && completed === total;
  })();

  const isFormDisabled = (() => {
    if (!requisition) return !can('inventory_requisitions', 'create');
    if (isRequisitionLocked) return !(isCurrentOwner || can('inventory_requisitions', 'unlock'));
    return !can('inventory_requisitions', 'edit');
  })();
  const [items, setItems] = useState<Item[]>([]);
  const [subsystems, setSubsystems] = useState<{id: string, name: string}[]>([]);
  const [reqTypes, setReqTypes] = useState<{id: string, name: string}[]>([]);
  const [costCodes, setCostCodes] = useState<{id: string, code: string, name: string, classification: string, subsystem: string, purpose: string, method: string}[]>([]);
  const [users, setUsers] = useState<{id: string, name: string}[]>([]);
  const [formData, setFormData] = useState<Partial<Requisition>>({
    code: '',
    date: new Date().toISOString().split('T')[0],
    purpose: '',
    status: RequisitionStatus.New,
    type: '',
    notes: '',
    items: [],
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showCostCodeDetails, setShowCostCodeDetails] = useState(false);
  const [isQRScannerOpen, setIsQRScannerOpen] = useState(false);
  const initialLoadRef = useRef(false);

  // Generate next requisition code
  const generateNextCode = async (): Promise<string> => {
    try {
      const { data } = await supabase
        .from('inventory_requisitions')
        .select('code')
        .order('code', { ascending: false })
        .limit(1);

      if (data && data.length > 0) {
        const lastCode = data[0].code;
        const match = lastCode.match(/^TT-(\d+)$/);
        if (match) {
          const nextNum = parseInt(match[1]) + 1;
          return `TT-${nextNum.toString().padStart(3, '0')}`;
        }
      }
      return 'TT-001';
    } catch (error) {
      console.error('Error generating code:', error);
      return `TT-${Date.now()}`;
    }
  };

  useEffect(() => {
    // Fetch all required data for the form
    const loadData = async () => {
      try {
        // Fetch items
        const { data: itemsData } = await fetchAllItems(supabase);
        if (itemsData) setItems(itemsData as Item[]);

        // Fetch subsystems
        const { data: subsystemsData } = await supabase
          .from('inventory_subsystems')
          .select('*');
        if (subsystemsData) setSubsystems(subsystemsData);

        // Fetch requisition types
        const { data: typesData } = await supabase
          .from('inventory_requisition_types')
          .select('*');
        if (typesData) setReqTypes(typesData);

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
      } catch (error) {
        console.error('Error loading form data:', error);
      }
    };

    loadData();

    // Subscribe to real-time changes for inventory items
    const itemsChannel = supabase
      .channel(`inventory_items_changes_${Math.random()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_items' }, (payload) => {
        if (payload.eventType === 'INSERT') {
          setItems(prev => [...prev, payload.new as Item]);
        } else if (payload.eventType === 'UPDATE') {
          setItems(prev => prev.map(item => item.id === payload.new.id ? (payload.new as Item) : item));
        } else if (payload.eventType === 'DELETE') {
          setItems(prev => prev.filter(item => item.id !== payload.old.id));
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(itemsChannel);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      initialLoadRef.current = false;
      return;
    }

    if (!initialLoadRef.current) {
      initialLoadRef.current = true;
      const initForm = async () => {
        if (requisition) {
          // When editing, ensure all items have required fields and keep original IDs & snapshot metadata
          const normalizedRequisition = {
            ...requisition,
            items: (requisition.items || []).map((item: any, idx: number) => ({
              id: item.id || `${Date.now()}-${idx}`,
              itemId: item.itemId || '',
              requestedQuantity: item.requestedQuantity || 0,
              receivedQuantity: item.receivedQuantity || 0,
              itemStatus: item.itemStatus || RequisitionItemStatus.Pending,
              subsystem: item.subsystem || '',
              method: item.method || '',
              purpose: normalizeCostCodePurpose(item.purpose),
              costCode: item.costCode || '',
              notes: item.notes || '',
              itemCode: item.itemCode || '',
              itemName: item.itemName || '',
              unit: item.unit || '',
              unitPrice: item.unitPrice,
            }))
          };
          setFormData(normalizedRequisition);
        } else {
          // Auto-generate code for new requisition
          const nextCode = await generateNextCode();
          setFormData({
            code: nextCode,
            date: new Date().toISOString().split('T')[0],
            purpose: '',
            status: RequisitionStatus.New,
            type: '',
            notes: '',
            items: [],
            createdBy: '', // Empty - user MUST select from dropdown
          });
        }
      };

      initForm();
    }
  }, [isOpen, requisition?.id]);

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
    setFormData(prev => ({
      ...prev,
      items: [...(prev.items || []), { 
        id: Date.now().toString(), 
        itemId: initialItemId, 
        requestedQuantity: 1, 
        receivedQuantity: 0, 
        itemStatus: RequisitionItemStatus.Pending,
        subsystem: '',
        method: DEFAULT_METHOD,
        purpose: DEFAULT_PURPOSE,
        costCode: '',
        notes: ''
      }]
    }));
  };

  const handleRemoveItem = (index: number) => {
    setFormData(prev => ({
      ...prev,
      items: prev.items?.filter((_, i) => i !== index)
    }));
  };

  const handleItemChange = (index: number, field: keyof RequisitionItem, value: any) => {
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
      
      // Auto-match cost code
      const currentItem = newItems[index];
      if (['itemId', 'subsystem', 'purpose', 'method'].includes(field)) {
        if (currentItem.subsystem) {
          const selectedInventoryItem = currentItem.itemId ? items.find(i => i.id === currentItem.itemId) : undefined;
          const matchedCode = findBestCostCode(
            currentItem.subsystem,
            currentItem.purpose || DEFAULT_PURPOSE,
            currentItem.method || DEFAULT_METHOD,
            selectedInventoryItem?.category || selectedInventoryItem?.classification,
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

  const calculateTotalValue = () => {
    if (!formData.items || formData.items.length === 0) return 0;
    return formData.items.reduce((total, item) => {
      const inventoryItem = items.find(i => i.id === item.itemId);
      const price = inventoryItem?.unitPrice || 0;
      return total + (item.requestedQuantity * price);
    }, 0);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (isFormDisabled) {
      alert('Tờ trình đã duyệt / đóng. Chỉ Chủ sở hữu (Owner) hoặc tài khoản được Owner cấp quyền Mở khóa mới được chỉnh sửa.');
      return;
    }
    
    // Validation
    if (!formData.type || formData.type.trim() === '') {
      alert('Vui lòng chọn loại tờ trình');
      return;
    }

    if (!formData.items || formData.items.length === 0) {
      alert('Vui lòng thêm ít nhất một vật tư.');
      return;
    }

    const itemErrors = formData.items.map((i, idx) => {
      const errors = [];
      if (!i.itemId) errors.push(`Item ${idx + 1}: Không chọn vật tư`);
      if (i.requestedQuantity <= 0) errors.push(`Item ${idx + 1}: Số lượng phải > 0`);
      return errors;
    }).flat();

    if (itemErrors.length > 0) {
      alert('Lỗi dữ liệu item:\n' + itemErrors.join('\n'));
      console.error('Item validation errors:', itemErrors, 'Data:', formData.items);
      return;
    }

    if (!formData.code?.trim()) {
      alert('Mã tờ trình không được để trống');
      return;
    }

    if (!formData.date) {
      alert('Ngày lập không được để trống');
      return;
    }

    if (!formData.purpose?.trim()) {
      alert('Mục đích không được để trống');
      return;
    }

    setIsSubmitting(true);

    try {
      // Determine createdBy value - prefer explicitly selected, fallback to current user
      let createdByValue = formData.createdBy?.trim();
      
      // If not explicitly selected, try current user's display name
      if (!createdByValue && profile?.displayName) {
        createdByValue = profile.displayName;
        console.log('⚠️ Using current user displayName as createdBy:', createdByValue);
      }
      
      // If still no value, try to find matching user in the dropdown list
      if (!createdByValue && profile?.email && users.length > 0) {
        const matchingUser = users.find(u => 
          u.name === profile.displayName || 
          u.name === profile.email ||
          u.name.includes(profile.displayName || '')
        );
        if (matchingUser) {
          createdByValue = matchingUser.name;
          console.log('✅ Found matching user in dropdown:', createdByValue);
        }
      }
      
      if (!createdByValue) {
        throw new Error(
          'Không xác định được người tạo (createdBy).\n' +
          'Vui lòng:\n' +
          '1. Chọn người lập từ dropdown "Người lập"\n' +
          'HOẶC\n' +
          '2. Đăng xuất và đăng nhập lại để cập nhật thông tin'
        );
      }

      const itemsWithSnapshot = (formData.items || []).map((reqItem, idx) => {
        const invItem = items.find(i => i.id === reqItem.itemId);
        return {
          ...reqItem,
          id: reqItem.id || `${Date.now()}-${idx}`,
          purpose: normalizeCostCodePurpose(reqItem.purpose),
          itemCode: reqItem.itemCode || invItem?.code || '',
          itemName: reqItem.itemName || invItem?.name || '',
          unit: reqItem.unit || invItem?.unit || '',
          unitPrice: reqItem.unitPrice !== undefined ? reqItem.unitPrice : (invItem?.unitPrice ?? 0),
        };
      });

      let finalItems = itemsWithSnapshot;
      let finalStatus = formData.status;

      // Khi cập nhật tờ trình đã tồn tại: bảo toàn liên kết của mọi phiếu nhập theo tờ trình
      // và tính lại chính xác số lượng đã nhận + trạng thái tờ trình để không làm mất liên kết
      if (requisition?.id) {
        try {
          const synced = await syncRequisitionWithReceiptSlips(supabase, requisition.id, {
            overrideItems: itemsWithSnapshot,
            overrideStatus: formData.status as RequisitionStatus,
          });
          if (synced) {
            finalItems = synced.items;
            finalStatus = synced.status;
          }
        } catch (syncErr) {
          console.warn('⚠️ Could not reconcile receipt slips on requisition update:', syncErr);
        }
      }

      const reqData = {
        ...formData,
        status: finalStatus,
        items: finalItems,
        createdBy: createdByValue,
      };

      // Convert camelCase to snake_case for database
      const dbData = requisitionToDatabase(reqData);

      console.log('📝 Form data (camelCase):', reqData);
      console.log('📝 Database data (snake_case):', dbData);
      console.log('📝 Data to insert:', JSON.stringify(dbData, null, 2));

      if (requisition?.id) {
        console.log('🔄 Updating requisition:', requisition.id);
        const { error } = await supabase
          .from('inventory_requisitions')
          .update(dbData)
          .eq('id', requisition.id);
        if (error) throw error;
      } else {
        console.log('➕ Creating new requisition');
        const { error, data } = await supabase
          .from('inventory_requisitions')
          .insert([dbData])
          .select();
        
        console.log('📊 Insert response:', { error, data });
        if (error) throw error;
      }
      // Send In-App Notification
      try {
        const { sendNotification } = await import('../../utils/notificationService');
        sendNotification({
          targetRole: 'manager',
          title: 'Tờ trình mua sắm mới',
          message: `Tờ trình ${reqData.code || ''} đã được gửi bởi ${profile?.displayName || 'Người dùng'}.`,
          type: 'info',
          link: '/inventory/requisitions'
        });
      } catch (err) {
        // Non-blocking
      }

      onClose();
      alert(`Lưu tờ trình thành công!`);
    } catch (error) {
      console.error('❌ Save requisition error:', error);
      
      let errorMessage = 'Unknown error';
      let errorDetails = '';
      
      if (error instanceof Error) {
        errorMessage = error.message;
        errorDetails = error.stack || '';
      } else if (typeof error === 'object' && error !== null) {
        errorMessage = JSON.stringify(error, null, 2);
        errorDetails = JSON.stringify(error);
      }
      
      // Extract Supabase-specific error details
      if (typeof error === 'object' && error !== null && 'details' in error) {
        errorMessage += `\n\nDetails: ${(error as any).details}`;
      }
      if (typeof error === 'object' && error !== null && 'hint' in error) {
        errorMessage += `\n\nHint: ${(error as any).hint}`;
      }
      if (typeof error === 'object' && error !== null && 'code' in error) {
        errorMessage += `\n\nCode: ${(error as any).code}`;
      }
      
      console.error('📋 Full error details:', errorDetails);
      alert(`❌ Có lỗi xảy ra khi lưu tờ trình:\n\n${errorMessage}`);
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

  const formatItemOptionLabel = (option: any) => {
    const it = items.find(i => i.id === option.value);
    if (!it) return option.label;
    return (
      <div className="py-0.5 text-left" title={`${it.code} - ${it.name} (${it.unit})`}>
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="font-semibold text-xs text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-100">
            {it.code}
          </span>
          <span className="text-xs text-gray-500 font-medium">({it.unit})</span>
        </div>
        <div className="text-sm font-medium text-gray-900 mt-1 whitespace-normal break-words leading-snug">
          {it.name}
        </div>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-[96vw] md:max-w-[90vw] max-h-[92vh] flex flex-col">
        <div className="flex justify-between items-center p-4 sm:p-6 border-b border-gray-100 flex-shrink-0">
          <h2 className="text-lg sm:text-xl font-bold text-gray-900">
            {requisition ? 'Cập nhật Tờ Trình' : 'Tạo Tờ Trình mới'}
          </h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 transition-colors">
            <X size={24} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {isFormDisabled && (
            <div className="mb-4 p-4 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
              <p className="font-medium">
                Tờ trình đang ở trạng thái đã duyệt / đã đóng. Chỉ Chủ sở hữu (Owner) hoặc tài khoản được Owner cấp quyền Mở khóa mới được phép chỉnh sửa.
              </p>
            </div>
          )}
          {!isFormDisabled && isRequisitionLocked && (
            <div className="mb-4 p-3.5 bg-indigo-50 border border-indigo-200 rounded-lg text-xs sm:text-sm text-indigo-800">
              <span className="font-semibold">🔓 Chế độ chỉnh sửa tờ trình đã duyệt / đã đóng:</span> Liên kết của các phiếu nhập liên quan sẽ được tự động bảo toàn khi lưu.
            </div>
          )}
          <form id="req-form" onSubmit={handleSubmit} className="space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Mã Tờ Trình</label>
                <input
                  type="text"
                  name="code"
                  required
                  value={formData.code}
                  onChange={handleChange}
                  readOnly={!!requisition}
                  className={`w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all ${requisition ? 'bg-gray-100 cursor-not-allowed' : ''}`}
                  placeholder="VD: TT-001"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Ngày lập</label>
                <input
                  type="date"
                  name="date"
                  required
                  value={formData.date}
                  onChange={handleChange}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Loại Tờ Trình</label>
                <select
                  name="type"
                  value={formData.type || ''}
                  onChange={handleChange}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                >
                  <option value="">-- Chọn loại tờ trình --</option>
                  {reqTypes && reqTypes.length > 0 ? (
                    reqTypes.map(rt => (
                      <option key={rt.id} value={rt.name}>{rt.name}</option>
                    ))
                  ) : (
                    <>
                      <option value="Thường">Thường</option>
                      <option value="Khẩn cấp">Khẩn cấp</option>
                      <option value="Dự án">Dự án</option>
                    </>
                  )}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Trạng thái</label>
                <select
                  name="status"
                  value={formData.status}
                  onChange={handleChange}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                >
                  <option value={RequisitionStatus.New}>Mới</option>
                  <option value={RequisitionStatus.Approved}>Đã duyệt</option>
                  <option value={RequisitionStatus.Rejected}>Từ chối</option>
                  <option value={RequisitionStatus.PartiallyFulfilled}>Đã nhập 1 phần</option>
                  <option value={RequisitionStatus.Fulfilled}>Đã nhập đủ</option>
                  <option value={RequisitionStatus.Closed}>Đã đóng</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Người lập</label>
                <select
                  name="createdBy"
                  value={formData.createdBy}
                  onChange={handleChange}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                >
                  <option value="">-- Chọn người lập --</option>
                  {users.map(u => (
                    <option key={u.id} value={u.name}>{u.name}</option>
                  ))}
                </select>
              </div>
              <div className="col-span-1 sm:col-span-2">
                <label className="block text-sm font-medium text-gray-700 mb-2">Mục đích</label>
                <input
                  type="text"
                  name="purpose"
                  required
                  value={formData.purpose}
                  onChange={handleChange}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                  placeholder="Nhập mục đích..."
                />
              </div>
              <div className="col-span-1 sm:col-span-2">
                <label className="block text-sm font-medium text-gray-700 mb-2">Ghi chú chung</label>
                <textarea
                  name="notes"
                  value={formData.notes}
                  onChange={handleChange}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                  placeholder="Ghi chú..."
                  rows={2}
                />
              </div>
            </div>

            <div className="mt-8">
              <div className="flex justify-between items-center mb-4">
                <h3 className="text-lg font-medium text-gray-900">Danh sách vật tư</h3>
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
                    className="flex items-center gap-2 px-3 py-1.5 text-sm bg-indigo-50 text-indigo-600 rounded-lg hover:bg-indigo-100 transition-colors"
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
                      <th className="p-3 text-sm font-medium text-gray-600 min-w-[380px] sm:min-w-[420px]">Vật tư</th>
                      <th className="p-3 text-sm font-medium text-gray-600 w-24">SL Yêu cầu</th>
                      <th className="p-3 text-sm font-medium text-gray-600 w-32">Đơn giá</th>
                      <th className="p-3 text-sm font-medium text-gray-600 w-32">Thành tiền</th>
                      <th className="p-3 text-sm font-medium text-gray-600 min-w-[150px]">Hệ thống</th>
                      {showCostCodeDetails && (
                        <>
                          <th className="p-3 text-sm font-medium text-gray-600 min-w-[150px]">Mục đích</th>
                          <th className="p-3 text-sm font-medium text-gray-600 min-w-[150px]">Phương thức</th>
                        </>
                      )}
                      <th className="p-3 text-sm font-medium text-gray-600 min-w-[170px]">Mã chi phí</th>
                      <th className="p-3 text-sm font-medium text-gray-600 min-w-[150px]">Ghi chú</th>
                      <th className="p-3 text-sm font-medium text-gray-600 w-16 text-center">Xóa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {formData.items?.map((item, index) => {
                      const inventoryItem = items.find(i => i.id === item.itemId);
                      const unitPrice = inventoryItem?.unitPrice || 0;
                      const totalPrice = item.requestedQuantity * unitPrice;

                      return (
                      <tr key={item.id || index}>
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
                        </td>
                        <td className="p-3">
                          <input
                            type="number"
                            min="1"
                            value={item.requestedQuantity}
                            onChange={(e) => handleItemChange(index, 'requestedQuantity', Number(e.target.value))}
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
                        <td className="p-3 text-center">
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(index)}
                            className="p-1.5 text-gray-400 hover:text-red-600 transition-colors rounded-md hover:bg-red-50"
                          >
                            <Trash2 size={18} />
                          </button>
                        </td>
                      </tr>
                      );
                    })}
                    {(!formData.items || formData.items.length === 0) && (
                      <tr>
                        <td colSpan={10} className="p-6 text-center text-gray-500">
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
                    const totalPrice = item.requestedQuantity * unitPrice;

                    return (
                      <div key={item.id || index} className="p-3.5 border border-gray-200 rounded-xl bg-white shadow-xs space-y-3">
                        <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                          <span className="text-xs font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">
                            Vật tư #{index + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(index)}
                            className="p-1.5 text-red-500 hover:bg-red-50 rounded-md"
                            title="Xóa dòng"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>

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
                            isClearable
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-medium text-gray-600 mb-1">SL Yêu cầu</label>
                            <input
                              type="number"
                              min="1"
                              value={item.requestedQuantity}
                              onChange={(e) => handleItemChange(index, 'requestedQuantity', Number(e.target.value))}
                              className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-600 mb-1">Thành tiền</label>
                            <div className="px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-md text-sm font-semibold text-indigo-600">
                              {totalPrice.toLocaleString('vi-VN')} ₫
                            </div>
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-gray-600 mb-1">Hệ thống</label>
                          <select
                            value={item.subsystem || ''}
                            onChange={(e) => handleItemChange(index, 'subsystem', e.target.value)}
                            className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none text-sm"
                          >
                            <option value="">-- Chọn phân hệ --</option>
                            {combinedSubsystems.map(sub => (
                              <option key={sub} value={sub}>{sub}</option>
                            ))}
                          </select>
                        </div>

                        {showCostCodeDetails && (
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block text-xs font-medium text-gray-600 mb-1">Mục đích</label>
                              <select
                                value={item.purpose || DEFAULT_PURPOSE}
                                onChange={(e) => handleItemChange(index, 'purpose', e.target.value)}
                                className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none text-xs"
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
                                className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none text-xs"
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
                            className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none text-sm font-medium text-gray-800"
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
                            className="w-full px-3 py-1.5 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none text-sm"
                            placeholder="Ghi chú..."
                          />
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              
              <div className="mt-4 flex justify-end">
                <div className="bg-indigo-50 px-6 py-3 rounded-lg border border-indigo-100 flex items-center gap-4">
                  <span className="text-indigo-900 font-medium">Tổng giá trị tờ trình:</span>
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
            form="req-form"
            className="px-6 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={isSubmitting || isFormDisabled}
          >
            {isSubmitting ? 'Đang lưu...' : (requisition ? 'Cập nhật' : 'Tạo Tờ Trình')}
          </button>
        </div>
      </div>
      
      <QRScannerModal
        isOpen={isQRScannerOpen}
        onClose={() => setIsQRScannerOpen(false)}
        onScanSuccess={handleQRScanSuccess}
      />
    </div>
  );
};
