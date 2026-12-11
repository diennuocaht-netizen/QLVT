import React, { useState, useEffect, useMemo } from 'react';
import Select from 'react-select';
import CreatableSelect from 'react-select/creatable';
import {
  X,
  Plus,
  Trash2,
  UserPlus,
  Layers,
  PackagePlus,
  PenLine,
  ExternalLink,
  AlertCircle,
  LockOpen,
} from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { supabase } from '../../supabase-client';
import { useAuth } from '../../contexts/AuthContext';
import { usePermission } from '../../hooks/usePermission';
import {
  Item,
  DisposalSlip,
  DisposalSlipItem,
  DisposalPerson,
  DisposalStatus,
} from '../../types/inventory';
import { fetchAllItems } from '../../utils/fetchHelpers';
import {
  itemFromDatabase,
  disposalSlipToDatabase,
  disposalSlipFromDatabase,
} from '../../utils/dataTransform';
import {
  DEFAULT_DISPOSAL_GROUPS,
  DEFAULT_HANDOVER_DEPARTMENT,
  DEFAULT_DISPOSAL_RECEIVER,
  DEFAULT_DISPOSAL_REASON,
  DEFAULT_DISPOSAL_CONDITION,
  generateDisposalCode,
  inferDisposalGroupFromCategory,
  isValidHttpUrl,
} from '../../utils/disposalHelpers';
import { logActivity } from '../../utils/activityLogger';

interface DisposalSlipModalProps {
  isOpen: boolean;
  onClose: () => void;
  slip?: DisposalSlip | null;
  existingReceivers?: DisposalPerson[];
  existingGroups?: string[];
  onSuccess?: (savedSlip: DisposalSlip) => void;
}

interface PersonOption {
  value: string;
  label: string;
  department?: string;
}

export const DisposalSlipModal: React.FC<DisposalSlipModalProps> = ({
  isOpen,
  onClose,
  slip,
  existingReceivers = [],
  existingGroups = [],
  onSuccess,
}) => {
  const { profile } = useAuth();
  const { can, isOwner: isCurrentOwner } = usePermission();

  const [inventoryItems, setInventoryItems] = useState<Item[]>([]);
  const [appUsers, setAppUsers] = useState<{ display_name: string; email: string; job_title?: string }[]>([]);
  const [dbSubsystems, setDbSubsystems] = useState<string[]>([]);
  const [customGroups, setCustomGroups] = useState<string[]>([]);
  const [newGroupInput, setNewGroupInput] = useState('');
  const [activeGroupForAdd, setActiveGroupForAdd] = useState<string>(DEFAULT_DISPOSAL_GROUPS[0]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [code, setCode] = useState('');
  const [date, setDate] = useState('');
  const [status, setStatus] = useState<DisposalStatus>('Đang mở');
  const [handoverPeople, setHandoverPeople] = useState<DisposalPerson[]>([]);
  const [receiverName, setReceiverName] = useState(DEFAULT_DISPOSAL_RECEIVER.name);
  const [receiverDepartment, setReceiverDepartment] = useState(DEFAULT_DISPOSAL_RECEIVER.department);
  const [reason, setReason] = useState(DEFAULT_DISPOSAL_REASON);
  const [signedDocumentUrl, setSignedDocumentUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<DisposalSlipItem[]>([]);

  const isCompletedSlip = slip?.status === 'Đã bàn giao';
  const canUnlockCompleted = isCurrentOwner || can('inventory_disposals', 'unlock');
  const isFormDisabled = Boolean(
    slip
      ? isCompletedSlip
        ? !canUnlockCompleted
        : !can('inventory_disposals', 'edit')
      : !can('inventory_disposals', 'create')
  );

  // Load inventory items, users, and subsystems
  useEffect(() => {
    if (!isOpen) return;
    const loadRefData = async () => {
      try {
        const [itemsRes, usersRes, subRes] = await Promise.all([
          fetchAllItems(supabase),
          supabase.from('users').select('display_name, email, job_title').order('display_name'),
          supabase.from('inventory_subsystems').select('name').order('name'),
        ]);
        if (itemsRes.data) {
          setInventoryItems(itemsRes.data.map((it: any) => itemFromDatabase(it)) as Item[]);
        }
        if (usersRes.data) {
          setAppUsers(usersRes.data as any[]);
        }
        if (subRes.data) {
          setDbSubsystems((subRes.data as any[]).map((s) => s.name).filter(Boolean));
        }
      } catch (err) {
        console.error('Error loading reference data for DisposalSlipModal:', err);
      }
    };
    loadRefData();
  }, [isOpen]);

  // Initialize form state
  useEffect(() => {
    if (!isOpen) return;
    if (slip) {
      setCode(slip.code || '');
      setDate(slip.date || new Date().toISOString().split('T')[0]);
      setStatus(slip.status || 'Đang mở');
      setHandoverPeople(
        slip.handoverPeople && slip.handoverPeople.length > 0
          ? slip.handoverPeople.map((p) => ({ ...p }))
          : [{ name: profile?.display_name || '', department: DEFAULT_HANDOVER_DEPARTMENT }]
      );
      setReceiverName(slip.receiverName || DEFAULT_DISPOSAL_RECEIVER.name);
      setReceiverDepartment(slip.receiverDepartment || DEFAULT_DISPOSAL_RECEIVER.department);
      setReason(slip.reason || DEFAULT_DISPOSAL_REASON);
      setSignedDocumentUrl(slip.signedDocumentUrl || '');
      setNotes(slip.notes || '');
      setItems((slip.items || []).map((it) => ({ ...it, id: it.id || uuidv4() })));
      const slipGroups = Array.from(
        new Set((slip.items || []).map((it) => it.groupName).filter(Boolean))
      );
      setCustomGroups(slipGroups.filter((g) => !DEFAULT_DISPOSAL_GROUPS.includes(g)));
    } else {
      const today = new Date().toISOString().split('T')[0];
      setCode(generateDisposalCode(today));
      setDate(today);
      setStatus('Đang mở');
      setHandoverPeople([
        { name: profile?.display_name || '', department: DEFAULT_HANDOVER_DEPARTMENT },
      ]);
      setReceiverName(DEFAULT_DISPOSAL_RECEIVER.name);
      setReceiverDepartment(DEFAULT_DISPOSAL_RECEIVER.department);
      setReason(DEFAULT_DISPOSAL_REASON);
      setSignedDocumentUrl('');
      setNotes('');
      setItems([]);
      setCustomGroups([]);
    }
    setNewGroupInput('');
    setActiveGroupForAdd(DEFAULT_DISPOSAL_GROUPS[0]);
  }, [isOpen, slip?.id]);

  // All available disposal groups (Default + Custom + Existing across slips + Settings subsystems)
  const availableGroups = useMemo(() => {
    const set = new Set<string>(DEFAULT_DISPOSAL_GROUPS);
    customGroups.forEach((g) => g.trim() && set.add(g.trim()));
    existingGroups.forEach((g) => g.trim() && set.add(g.trim()));
    items.forEach((it) => it.groupName?.trim() && set.add(it.groupName.trim()));
    dbSubsystems.forEach((s) => s.trim() && set.add(s.trim()));
    return Array.from(set);
  }, [customGroups, existingGroups, items, dbSubsystems]);

  // Options for Handover People (app users + current typed names)
  const handoverPersonOptions: PersonOption[] = useMemo(() => {
    const map = new Map<string, PersonOption>();
    appUsers.forEach((u) => {
      const name = (u.display_name || u.email || '').trim();
      if (!name) return;
      map.set(name.toLowerCase(), {
        value: name,
        label: u.job_title ? `${name} (${u.job_title})` : name,
        department: DEFAULT_HANDOVER_DEPARTMENT,
      });
    });
    handoverPeople.forEach((p) => {
      const name = p.name.trim();
      if (name && !map.has(name.toLowerCase())) {
        map.set(name.toLowerCase(), {
          value: name,
          label: name,
          department: p.department || DEFAULT_HANDOVER_DEPARTMENT,
        });
      }
    });
    return Array.from(map.values());
  }, [appUsers, handoverPeople]);

  // Options for Receiver (Default accounting person + historical receivers + app users)
  const receiverOptions: PersonOption[] = useMemo(() => {
    const map = new Map<string, PersonOption>();
    map.set(DEFAULT_DISPOSAL_RECEIVER.name.toLowerCase(), {
      value: DEFAULT_DISPOSAL_RECEIVER.name,
      label: `${DEFAULT_DISPOSAL_RECEIVER.name} (${DEFAULT_DISPOSAL_RECEIVER.department})`,
      department: DEFAULT_DISPOSAL_RECEIVER.department,
    });
    existingReceivers.forEach((r) => {
      const name = (r.name || '').trim();
      if (name && !map.has(name.toLowerCase())) {
        map.set(name.toLowerCase(), {
          value: name,
          label: r.department ? `${name} (${r.department})` : name,
          department: r.department || DEFAULT_DISPOSAL_RECEIVER.department,
        });
      }
    });
    appUsers.forEach((u) => {
      const name = (u.display_name || u.email || '').trim();
      if (name && !map.has(name.toLowerCase())) {
        map.set(name.toLowerCase(), {
          value: name,
          label: u.job_title ? `${name} (${u.job_title})` : name,
          department: u.job_title || DEFAULT_DISPOSAL_RECEIVER.department,
        });
      }
    });
    if (receiverName.trim() && !map.has(receiverName.trim().toLowerCase())) {
      map.set(receiverName.trim().toLowerCase(), {
        value: receiverName.trim(),
        label: receiverName.trim(),
        department: receiverDepartment,
      });
    }
    return Array.from(map.values());
  }, [appUsers, existingReceivers, receiverName, receiverDepartment]);

  // Inventory catalog select options
  const catalogOptions = useMemo(
    () =>
      inventoryItems.map((it) => ({
        value: it.id,
        label: `${it.code} - ${it.name} (${it.unit})`,
        item: it,
      })),
    [inventoryItems]
  );

  if (!isOpen) return null;

  const handleDateChange = (newDate: string) => {
    setDate(newDate);
    // Auto-update code month prefix only when creating a new slip with standard auto-code
    if (!slip && /^M\d+\/BB-AHT\/PKT$/i.test(code.trim())) {
      setCode(generateDisposalCode(newDate));
    }
  };

  const handleAddCustomGroup = () => {
    const trimmed = newGroupInput.trim();
    if (!trimmed) return;
    if (!availableGroups.some((g) => g.toLowerCase() === trimmed.toLowerCase())) {
      setCustomGroups((prev) => [...prev, trimmed]);
    }
    setActiveGroupForAdd(trimmed);
    setNewGroupInput('');
  };

  const handleAddHandoverPerson = () => {
    setHandoverPeople((prev) => [...prev, { name: '', department: DEFAULT_HANDOVER_DEPARTMENT }]);
  };

  const handleUpdateHandoverPerson = (index: number, field: keyof DisposalPerson, value: string) => {
    setHandoverPeople((prev) =>
      prev.map((p, i) => (i === index ? { ...p, [field]: value } : p))
    );
  };

  const handleRemoveHandoverPerson = (index: number) => {
    setHandoverPeople((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  };

  const handleAddFromCatalog = (selected: { value: string; item: Item } | null) => {
    if (!selected?.item) return;
    const cat = selected.item;
    const inferredGroup = inferDisposalGroupFromCategory(cat.category, activeGroupForAdd);

    setItems((prev) => [
      ...prev,
      {
        id: uuidv4(),
        groupName: inferredGroup,
        itemId: cat.id,
        itemCode: cat.code,
        itemName: cat.name,
        unit: cat.unit || '',
        quantity: 1,
        condition: DEFAULT_DISPOSAL_CONDITION,
        notes: '',
        isExternal: false,
      },
    ]);
  };

  const handleAddExternalItem = () => {
    setItems((prev) => [
      ...prev,
      {
        id: uuidv4(),
        groupName: activeGroupForAdd || DEFAULT_DISPOSAL_GROUPS[0],
        itemId: undefined,
        itemCode: '',
        itemName: '',
        unit: 'cái',
        quantity: 1,
        condition: DEFAULT_DISPOSAL_CONDITION,
        notes: '',
        isExternal: true,
      },
    ]);
  };

  const handleUpdateItem = (index: number, field: keyof DisposalSlipItem, value: any) => {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, [field]: value } : it)));
  };

  const handleRemoveItem = (index: number) => {
    setItems((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isFormDisabled) {
      alert('Bạn không có quyền chỉnh sửa phiếu này!');
      return;
    }

    if (!code.trim()) {
      alert('❌ Vui lòng nhập số biên bản (VD: M12/BB-AHT/PKT).');
      return;
    }
    if (!date) {
      alert('❌ Vui lòng chọn ngày lập biên bản.');
      return;
    }

    const validPeople = handoverPeople
      .map((p) => ({ name: p.name.trim(), department: p.department.trim() || DEFAULT_HANDOVER_DEPARTMENT }))
      .filter((p) => p.name.length > 0);
    if (validPeople.length === 0) {
      alert('❌ Vui lòng chọn hoặc nhập ít nhất 1 người thuộc Bên bàn giao.');
      return;
    }

    if (!receiverName.trim()) {
      alert('❌ Vui lòng chọn hoặc nhập tên Bên nhận bàn giao.');
      return;
    }

    if (items.length === 0) {
      alert('❌ Vui lòng thêm ít nhất 1 vật tư hỏng/hủy vào phiếu.');
      return;
    }

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it.itemName?.trim()) {
        alert(`❌ Dòng số ${i + 1} chưa nhập Tên vật tư.`);
        return;
      }
      if (!it.quantity || Number(it.quantity) <= 0) {
        alert(`❌ Dòng "${it.itemName}" phải có số lượng lớn hơn 0.`);
        return;
      }
    }

    const trimmedUrl = signedDocumentUrl.trim();
    if (trimmedUrl && !isValidHttpUrl(trimmedUrl)) {
      alert('❌ Link biên bản bàn giao phải bắt đầu bằng http:// hoặc https://');
      return;
    }

    if (status === 'Đã bàn giao' && !trimmedUrl && slip?.status !== 'Đã bàn giao') {
      alert('❌ Vui lòng nhập link biên bản đã ký để xác nhận hoàn thành bàn giao.');
      return;
    }

    setIsSubmitting(true);
    try {
      const nowIso = new Date().toISOString();
      const payload: Partial<DisposalSlip> = {
        code: code.trim(),
        date,
        createdBy: slip?.createdBy || profile?.display_name || profile?.email || 'Unknown',
        handoverPeople: validPeople,
        receiverName: receiverName.trim(),
        receiverDepartment: receiverDepartment.trim() || DEFAULT_DISPOSAL_RECEIVER.department,
        reason: reason.trim() || DEFAULT_DISPOSAL_REASON,
        status,
        items: items.map((it) => ({
          ...it,
          id: it.id || uuidv4(),
          groupName: it.groupName?.trim() || DEFAULT_DISPOSAL_GROUPS[0],
          itemCode: it.itemCode?.trim() || '',
          itemName: it.itemName.trim(),
          unit: it.unit?.trim() || '',
          quantity: Number(it.quantity),
          condition: it.condition?.trim() || DEFAULT_DISPOSAL_CONDITION,
          notes: it.notes?.trim() || '',
        })),
        signedDocumentUrl: trimmedUrl || undefined,
        completedAt:
          status === 'Đã bàn giao' ? slip?.completedAt || nowIso : undefined,
        completedBy:
          status === 'Đã bàn giao'
            ? slip?.completedBy || profile?.display_name || profile?.email || ''
            : undefined,
        notes: notes.trim() || '',
      };

      const dbPayload = disposalSlipToDatabase(payload);

      if (slip?.id) {
        const { data, error } = await supabase
          .from('inventory_disposal_slips')
          .update(dbPayload)
          .eq('id', slip.id)
          .select()
          .single();
        if (error) throw error;

        const saved = disposalSlipFromDatabase(data) as DisposalSlip;
        logActivity({
          action: 'update_disposal_slip',
          entityType: 'inventory_disposal_slip',
          entityId: saved.id,
          details: { code: saved.code, status: saved.status, itemCount: saved.items.length },
        });
        onSuccess?.(saved);
      } else {
        const { data, error } = await supabase
          .from('inventory_disposal_slips')
          .insert([dbPayload])
          .select()
          .single();
        if (error) throw error;

        const saved = disposalSlipFromDatabase(data) as DisposalSlip;
        logActivity({
          action: 'create_disposal_slip',
          entityType: 'inventory_disposal_slip',
          entityId: saved.id,
          details: { code: saved.code, status: saved.status, itemCount: saved.items.length },
        });
        onSuccess?.(saved);
      }

      alert('✅ Lưu phiếu bàn giao vật tư hỏng/hủy thành công!');
      onClose();
    } catch (err: any) {
      console.error('Error saving disposal slip:', err);
      alert(`❌ Lỗi lưu phiếu: ${err?.message || 'Không thể lưu phiếu'}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const selectStyles = {
    control: (base: any) => ({
      ...base,
      minHeight: '38px',
      borderColor: '#d1d5db',
      borderRadius: '0.5rem',
      fontSize: '0.875rem',
    }),
    menuPortal: (base: any) => ({ ...base, zIndex: 9999 }),
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-0 md:p-4">
      <div className="bg-white w-full h-full md:h-auto md:rounded-xl shadow-2xl md:max-w-5xl md:max-h-[94vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-gray-200 bg-gray-50 shrink-0">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-gray-900">
              {slip ? `Chỉnh sửa Phiếu Vật tư Hỏng/Hủy: ${slip.code}` : 'Tạo Phiếu Vật tư Hỏng / Hủy'}
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Phiếu này độc lập, không ảnh hưởng tới tồn kho hiện tại và đối soát Bravo.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-200/70 rounded-lg transition-colors"
          >
            <X size={22} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
          {/* Lock / Unlock status banner */}
          {slip && isCompletedSlip && (
            <div
              className={`p-3.5 rounded-xl border text-xs sm:text-sm flex items-start gap-2.5 ${
                canUnlockCompleted
                  ? 'bg-amber-50 border-amber-200 text-amber-800'
                  : 'bg-gray-50 border-gray-200 text-gray-600'
              }`}
            >
              {canUnlockCompleted ? (
                <LockOpen className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-gray-500" />
              )}
              <span>
                {canUnlockCompleted
                  ? 'Phiếu này đã xác nhận bàn giao. Bạn đang chỉnh sửa với quyền mở khóa (Owner / quyền Mở khóa).'
                  : 'Phiếu này đã bàn giao và bị khóa chỉnh sửa.'}
              </span>
            </div>
          )}

          {/* Section 1: Document header metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Số biên bản <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                required
                disabled={isFormDisabled}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="VD: M8/BB-AHT/PKT"
                className="w-full px-3.5 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-sm disabled:bg-gray-100"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Ngày lập <span className="text-red-500">*</span>
              </label>
              <input
                type="date"
                required
                disabled={isFormDisabled}
                value={date}
                onChange={(e) => handleDateChange(e.target.value)}
                className="w-full px-3.5 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-sm disabled:bg-gray-100"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Trạng thái</label>
              <select
                value={status}
                disabled={isFormDisabled}
                onChange={(e) => setStatus(e.target.value as DisposalStatus)}
                className="w-full px-3.5 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-sm bg-white disabled:bg-gray-100"
              >
                <option value="Đang mở">Đang mở (Chờ ký / Chờ link)</option>
                <option value="Đã bàn giao">Đã bàn giao (Hoàn thành)</option>
              </select>
            </div>
          </div>

          {/* Section 2: Handover & Receiver Parties */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Bên bàn giao */}
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-gray-900">1. Bên bàn giao</h3>
                {!isFormDisabled && (
                  <button
                    type="button"
                    onClick={handleAddHandoverPerson}
                    className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800 px-2 py-1 rounded hover:bg-indigo-50"
                  >
                    <UserPlus size={14} /> Thêm người
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                {handoverPeople.map((person, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-white p-2.5 rounded-lg border border-gray-200"
                  >
                    <div className="sm:col-span-6">
                      <label className="block text-[11px] text-gray-500 mb-1">
                        Tên người bàn giao {handoverPeople.length > 1 ? `#${idx + 1}` : ''}
                      </label>
                      <CreatableSelect
                        isClearable
                        isDisabled={isFormDisabled}
                        options={handoverPersonOptions}
                        value={
                          person.name
                            ? { value: person.name, label: person.name }
                            : null
                        }
                        onChange={(opt: any) =>
                          handleUpdateHandoverPerson(idx, 'name', opt?.value || '')
                        }
                        formatCreateLabel={(inputVal) => `Nhập tên: "${inputVal}"`}
                        placeholder="Chọn hoặc gõ tên..."
                        styles={selectStyles}
                        menuPortalTarget={document.body}
                      />
                    </div>
                    <div className={handoverPeople.length > 1 ? 'sm:col-span-5' : 'sm:col-span-6'}>
                      <label className="block text-[11px] text-gray-500 mb-1">Bộ phận</label>
                      <input
                        type="text"
                        disabled={isFormDisabled}
                        value={person.department}
                        onChange={(e) =>
                          handleUpdateHandoverPerson(idx, 'department', e.target.value)
                        }
                        placeholder="Đội Điện Nước"
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none disabled:bg-gray-100"
                      />
                    </div>
                    {handoverPeople.length > 1 && !isFormDisabled && (
                      <div className="sm:col-span-1 flex justify-end sm:pt-4">
                        <button
                          type="button"
                          onClick={() => handleRemoveHandoverPerson(idx)}
                          className="p-1.5 text-gray-400 hover:text-red-600 rounded hover:bg-red-50"
                          title="Xóa dòng người bàn giao"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Bên nhận bàn giao */}
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
              <h3 className="text-sm font-semibold text-gray-900">2. Bên nhận bàn giao</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-white p-2.5 rounded-lg border border-gray-200">
                <div>
                  <label className="block text-[11px] text-gray-500 mb-1">Tên người nhận</label>
                  <CreatableSelect
                    isClearable
                    isDisabled={isFormDisabled}
                    options={receiverOptions}
                    value={
                      receiverName ? { value: receiverName, label: receiverName } : null
                    }
                    onChange={(opt: any) => {
                      setReceiverName(opt?.value || '');
                      if (opt?.department) {
                        setReceiverDepartment(opt.department);
                      }
                    }}
                    formatCreateLabel={(inputVal) => `Nhập tên: "${inputVal}"`}
                    placeholder="Chọn hoặc gõ tên..."
                    styles={selectStyles}
                    menuPortalTarget={document.body}
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-gray-500 mb-1">Bộ phận</label>
                  <input
                    type="text"
                    disabled={isFormDisabled}
                    value={receiverDepartment}
                    onChange={(e) => setReceiverDepartment(e.target.value)}
                    placeholder="Tài Chính Kế Toán"
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none disabled:bg-gray-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Lý do bàn giao</label>
                <input
                  type="text"
                  disabled={isFormDisabled}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-indigo-500 outline-none disabled:bg-gray-100"
                />
              </div>
            </div>
          </div>

          {/* Section 3: Custom Group Manager + Add Item Toolbar */}
          {!isFormDisabled && (
            <div className="bg-indigo-50/60 border border-indigo-200 rounded-xl p-4 space-y-3">
              {/* Group selector & custom group creator */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 pb-3 border-b border-indigo-200/70">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-indigo-900 flex items-center gap-1 mr-1">
                    <Layers size={14} /> Hệ mặc định khi thêm:
                  </span>
                  {availableGroups.map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setActiveGroupForAdd(g)}
                      className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors border ${
                        activeGroupForAdd === g
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                          : 'bg-white text-gray-700 border-gray-200 hover:border-indigo-300'
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newGroupInput}
                    onChange={(e) => setNewGroupInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomGroup();
                      }
                    }}
                    placeholder="Thêm hệ khác (VD: Hệ PCCC)..."
                    className="px-2.5 py-1.5 text-xs border border-indigo-200 rounded-lg bg-white focus:ring-2 focus:ring-indigo-500 outline-none w-48"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomGroup}
                    className="px-2.5 py-1.5 text-xs font-medium bg-white border border-indigo-300 text-indigo-700 rounded-lg hover:bg-indigo-100 transition-colors whitespace-nowrap"
                  >
                    + Thêm hệ
                  </button>
                </div>
              </div>

              {/* Add item controls: From Catalog OR Manual External */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-8">
                  <label className="block text-xs font-semibold text-indigo-900 mb-1 flex items-center gap-1">
                    <PackagePlus size={14} /> Chọn vật tư từ Danh mục kho (tự điền Mã, Tên, ĐVT)
                  </label>
                  <Select
                    options={catalogOptions}
                    value={null}
                    onChange={(opt: any) => handleAddFromCatalog(opt)}
                    placeholder="-- Tìm theo mã hoặc tên vật tư trong kho... --"
                    isSearchable
                    noOptionsMessage={() => 'Không tìm thấy vật tư trong danh mục'}
                    styles={selectStyles}
                    menuPortalTarget={document.body}
                  />
                </div>
                <div className="md:col-span-4">
                  <button
                    type="button"
                    onClick={handleAddExternalItem}
                    className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-white border border-dashed border-indigo-400 text-indigo-700 rounded-lg hover:bg-indigo-100/70 transition-colors text-sm font-medium"
                  >
                    <PenLine size={16} />
                    <span>+ Vật tư ngoài danh mục</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Section 4: Items List (Desktop Table + Mobile Cards) */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold text-gray-900">
                Danh sách vật tư hỏng/hủy ({items.length} dòng)
              </h3>
            </div>

            {items.length === 0 ? (
              <div className="border-2 border-dashed border-gray-200 rounded-xl p-8 text-center text-gray-500 text-sm">
                Chưa có vật tư nào. Hãy chọn vật tư từ danh mục kho ở trên hoặc bấm{' '}
                <strong>&quot;+ Vật tư ngoài danh mục&quot;</strong> để nhập tay.
              </div>
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden md:block border border-gray-200 rounded-xl overflow-auto max-h-[50vh]">
                  <table className="w-full text-sm text-left relative">
                    <thead className="bg-gray-100 border-b border-gray-200 text-xs uppercase text-gray-600 sticky top-0 z-10 shadow-sm">
                      <tr>
                        <th className="p-2.5 w-32">Hệ / Nhóm</th>
                        <th className="p-2.5 min-w-[200px]">Tên vật tư</th>
                        <th className="p-2.5 w-36">Mã VT (nếu có)</th>
                        <th className="p-2.5 w-20">ĐVT</th>
                        <th className="p-2.5 w-20">SL</th>
                        <th className="p-2.5 w-28">Tình trạng</th>
                        <th className="p-2.5 w-36">Ghi chú</th>
                        {!isFormDisabled && <th className="p-2.5 w-10 text-center"></th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {items.map((row, idx) => (
                        <tr key={row.id} className="hover:bg-gray-50/70">
                          <td className="p-2">
                            <select
                              disabled={isFormDisabled}
                              value={row.groupName}
                              onChange={(e) => handleUpdateItem(idx, 'groupName', e.target.value)}
                              className="w-full px-2 py-1.5 border border-gray-300 rounded-md text-xs bg-white disabled:bg-gray-100"
                            >
                              {availableGroups.map((g) => (
                                <option key={g} value={g}>
                                  {g}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="p-2">
                            <input
                              type="text"
                              disabled={isFormDisabled}
                              value={row.itemName}
                              onChange={(e) => handleUpdateItem(idx, 'itemName', e.target.value)}
                              placeholder="Nhập tên vật tư..."
                              className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md text-sm disabled:bg-gray-100"
                            />
                          </td>
                          <td className="p-2">
                            <input
                              type="text"
                              disabled={isFormDisabled}
                              value={row.itemCode || ''}
                              onChange={(e) => handleUpdateItem(idx, 'itemCode', e.target.value)}
                              placeholder="(Trống)"
                              className="w-full px-2 py-1.5 border border-gray-300 rounded-md text-xs font-mono disabled:bg-gray-100"
                            />
                          </td>
                          <td className="p-2">
                            <input
                              type="text"
                              disabled={isFormDisabled}
                              value={row.unit}
                              onChange={(e) => handleUpdateItem(idx, 'unit', e.target.value)}
                              placeholder="cái"
                              className="w-full px-2 py-1.5 border border-gray-300 rounded-md text-xs text-center disabled:bg-gray-100"
                            />
                          </td>
                          <td className="p-2">
                            <input
                              type="number"
                              min="1"
                              step="any"
                              disabled={isFormDisabled}
                              value={row.quantity}
                              onChange={(e) =>
                                handleUpdateItem(idx, 'quantity', Number(e.target.value))
                              }
                              className="w-full px-2 py-1.5 border border-gray-300 rounded-md text-sm text-center font-semibold disabled:bg-gray-100"
                            />
                          </td>
                          <td className="p-2">
                            <input
                              type="text"
                              disabled={isFormDisabled}
                              value={row.condition}
                              onChange={(e) => handleUpdateItem(idx, 'condition', e.target.value)}
                              className="w-full px-2 py-1.5 border border-gray-300 rounded-md text-xs disabled:bg-gray-100"
                            />
                          </td>
                          <td className="p-2">
                            <input
                              type="text"
                              disabled={isFormDisabled}
                              value={row.notes || ''}
                              onChange={(e) => handleUpdateItem(idx, 'notes', e.target.value)}
                              placeholder="Ghi chú..."
                              className="w-full px-2 py-1.5 border border-gray-300 rounded-md text-xs disabled:bg-gray-100"
                            />
                          </td>
                          {!isFormDisabled && (
                            <td className="p-2 text-center">
                              <button
                                type="button"
                                onClick={() => handleRemoveItem(idx)}
                                className="p-1.5 text-gray-400 hover:text-red-600 rounded hover:bg-red-50"
                                title="Xóa dòng"
                              >
                                <Trash2 size={15} />
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards */}
                <div className="md:hidden space-y-3">
                  {items.map((row, idx) => (
                    <div
                      key={row.id}
                      className="p-3.5 rounded-xl border border-gray-200 bg-white space-y-2.5 shadow-2xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-indigo-700">#{idx + 1}</span>
                        <select
                          disabled={isFormDisabled}
                          value={row.groupName}
                          onChange={(e) => handleUpdateItem(idx, 'groupName', e.target.value)}
                          className="flex-1 px-2.5 py-1 border border-gray-300 rounded-md text-xs bg-white disabled:bg-gray-100"
                        >
                          {availableGroups.map((g) => (
                            <option key={g} value={g}>
                              {g}
                            </option>
                          ))}
                        </select>
                        {!isFormDisabled && (
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(idx)}
                            className="p-1.5 text-red-500 hover:bg-red-50 rounded"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>

                      <div>
                        <label className="block text-[11px] text-gray-500 mb-1">Tên vật tư *</label>
                        <input
                          type="text"
                          disabled={isFormDisabled}
                          value={row.itemName}
                          onChange={(e) => handleUpdateItem(idx, 'itemName', e.target.value)}
                          placeholder="Nhập tên vật tư..."
                          className="w-full px-3 py-1.5 border border-gray-300 rounded-lg text-sm disabled:bg-gray-100"
                        />
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="block text-[11px] text-gray-500 mb-1">Mã VT</label>
                          <input
                            type="text"
                            disabled={isFormDisabled}
                            value={row.itemCode || ''}
                            onChange={(e) => handleUpdateItem(idx, 'itemCode', e.target.value)}
                            placeholder="(Trống)"
                            className="w-full px-2 py-1.5 border border-gray-300 rounded-lg text-xs font-mono disabled:bg-gray-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-gray-500 mb-1">ĐVT</label>
                          <input
                            type="text"
                            disabled={isFormDisabled}
                            value={row.unit}
                            onChange={(e) => handleUpdateItem(idx, 'unit', e.target.value)}
                            className="w-full px-2 py-1.5 border border-gray-300 rounded-lg text-xs text-center disabled:bg-gray-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-gray-500 mb-1">Số lượng *</label>
                          <input
                            type="number"
                            min="1"
                            step="any"
                            disabled={isFormDisabled}
                            value={row.quantity}
                            onChange={(e) =>
                              handleUpdateItem(idx, 'quantity', Number(e.target.value))
                            }
                            className="w-full px-2 py-1.5 border border-gray-300 rounded-lg text-sm text-center font-semibold disabled:bg-gray-100"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[11px] text-gray-500 mb-1">Tình trạng</label>
                          <input
                            type="text"
                            disabled={isFormDisabled}
                            value={row.condition}
                            onChange={(e) => handleUpdateItem(idx, 'condition', e.target.value)}
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-xs disabled:bg-gray-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-gray-500 mb-1">Ghi chú</label>
                          <input
                            type="text"
                            disabled={isFormDisabled}
                            value={row.notes || ''}
                            onChange={(e) => handleUpdateItem(idx, 'notes', e.target.value)}
                            placeholder="Ghi chú..."
                            className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg text-xs disabled:bg-gray-100"
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* Section 5: Signed Document Link & Slip Notes */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-gray-100">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-sm font-medium text-gray-700">
                  Link biên bản đã ký {status === 'Đã bàn giao' && <span className="text-red-500">*</span>}
                </label>
                {signedDocumentUrl.trim() && isValidHttpUrl(signedDocumentUrl) && (
                  <a
                    href={signedDocumentUrl.trim()}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline"
                  >
                    Mở link <ExternalLink size={12} />
                  </a>
                )}
              </div>
              <input
                type="url"
                disabled={isFormDisabled}
                value={signedDocumentUrl}
                onChange={(e) => setSignedDocumentUrl(e.target.value)}
                placeholder="https://drive.google.com/file/d/..."
                className="w-full px-3.5 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none disabled:bg-gray-100"
              />
              <p className="text-[11px] text-gray-500 mt-1">
                Có thể bỏ trống khi mới lập phiếu; dán link biên bản đã ký để xác nhận hoàn thành bàn giao.
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Ghi chú chung của phiếu</label>
              <input
                type="text"
                disabled={isFormDisabled}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="VD: Đợt bàn giao cuối tháng..."
                className="w-full px-3.5 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none disabled:bg-gray-100"
              />
            </div>
          </div>

          {/* Footer */}
          <div className="flex flex-wrap justify-end gap-3 pt-4 border-t border-gray-200 sticky bottom-0 bg-white">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-5 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 text-sm font-medium"
            >
              Đóng
            </button>
            {!isFormDisabled && (
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-5 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 text-sm font-medium disabled:opacity-50 inline-flex items-center gap-2"
              >
                <Plus size={16} className={slip ? 'hidden' : ''} />
                {isSubmitting ? 'Đang lưu...' : slip ? 'Lưu thay đổi' : 'Tạo phiếu hỏng/hủy'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
