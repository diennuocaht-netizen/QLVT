import type { DisposalSlipItem } from '../types/inventory';

export const DEFAULT_DISPOSAL_GROUPS = ['Hệ Điện', 'Hệ nước'];

export const DEFAULT_HANDOVER_DEPARTMENT = 'Đội Điện Nước';

export const DEFAULT_DISPOSAL_RECEIVER = {
  name: 'Nguyễn Thị Kim Yến',
  department: 'Tài Chính Kế Toán',
};

export const DEFAULT_DISPOSAL_REASON =
  'Bàn giao các vật tư, thiết bị hư hỏng từ Đội ĐNCT sang kho kế toán.';

export const DEFAULT_DISPOSAL_CONDITION = 'Hỏng, huỷ';

/**
 * Convert positive integer to Roman numeral (1 -> I, 2 -> II, ...)
 */
export function toRoman(num: number): string {
  if (!Number.isFinite(num) || num <= 0) return String(num);
  const table: [number, string][] = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let n = Math.floor(num);
  let out = '';
  for (const [val, sym] of table) {
    while (n >= val) {
      out += sym;
      n -= val;
    }
  }
  return out;
}

/**
 * Generate default monthly disposal document number: M{month}/BB-AHT/PKT
 */
export function generateDisposalCode(dateStr?: string): string {
  const d = dateStr ? new Date(dateStr) : new Date();
  const month = Number.isNaN(d.getTime()) ? new Date().getMonth() + 1 : d.getMonth() + 1;
  return `M${month}/BB-AHT/PKT`;
}

/**
 * Infer default disposal group from master item category/name
 */
export function inferDisposalGroupFromCategory(category?: string, fallback = 'Hệ Điện'): string {
  const c = (category || '').toLowerCase();
  if (c.includes('nước') || c.includes('nuoc') || c.includes('vệ sinh') || c.includes('ống')) {
    return 'Hệ nước';
  }
  if (c.includes('điện') || c.includes('dien') || c.includes('chiếu sáng') || c.includes('đèn')) {
    return 'Hệ Điện';
  }
  return fallback;
}

/**
 * Group disposal items by groupName, keeping standard order (Hệ Điện, Hệ nước) first
 * followed by any custom groups in order of appearance.
 */
export function groupDisposalItems(
  items: DisposalSlipItem[]
): { groupName: string; roman: string; items: DisposalSlipItem[] }[] {
  const map = new Map<string, DisposalSlipItem[]>();

  for (const item of items || []) {
    const key = (item.groupName || '').trim() || 'Hệ khác';
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(item);
  }

  const orderedKeys: string[] = [];
  for (const std of DEFAULT_DISPOSAL_GROUPS) {
    if (map.has(std)) orderedKeys.push(std);
  }
  for (const k of map.keys()) {
    if (!orderedKeys.includes(k)) orderedKeys.push(k);
  }

  return orderedKeys.map((groupName, idx) => ({
    groupName,
    roman: toRoman(idx + 1),
    items: map.get(groupName) || [],
  }));
}

/**
 * Basic validation for signed document URL
 */
export function isValidHttpUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const DISPOSAL_SQL_MIGRATION = `-- Chạy lệnh này trong Supabase SQL Editor (file supabase-migration/36-create-inventory-disposals.sql):
CREATE TABLE IF NOT EXISTS public.inventory_disposal_slips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  date DATE NOT NULL DEFAULT CURRENT_DATE,
  created_by TEXT,
  handover_people JSONB NOT NULL DEFAULT '[]'::jsonb,
  receiver_name TEXT NOT NULL DEFAULT 'Nguyễn Thị Kim Yến',
  receiver_department TEXT NOT NULL DEFAULT 'Tài Chính Kế Toán',
  reason TEXT NOT NULL DEFAULT 'Bàn giao các vật tư, thiết bị hư hỏng từ Đội ĐNCT sang kho kế toán.',
  status TEXT NOT NULL DEFAULT 'Đang mở',
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  signed_document_url TEXT,
  completed_at TIMESTAMPTZ,
  completed_by TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.inventory_disposal_slips ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow authenticated all inventory_disposal_slips" ON public.inventory_disposal_slips FOR ALL TO authenticated USING (true) WITH CHECK (true);`;
