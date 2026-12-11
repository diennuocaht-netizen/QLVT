-- Migration 36: Create inventory_disposal_slips table for damaged/disposal material handover
-- Completely isolated from inventory_slips / inventory_items stock calculations and Bravo reconciliation.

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

CREATE INDEX IF NOT EXISTS idx_inventory_disposal_slips_date
  ON public.inventory_disposal_slips (date DESC);

CREATE INDEX IF NOT EXISTS idx_inventory_disposal_slips_status
  ON public.inventory_disposal_slips (status);

-- Trigger to auto-update updated_at
CREATE OR REPLACE FUNCTION public.set_inventory_disposal_slips_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_inventory_disposal_slips_updated_at ON public.inventory_disposal_slips;
CREATE TRIGGER trg_inventory_disposal_slips_updated_at
  BEFORE UPDATE ON public.inventory_disposal_slips
  FOR EACH ROW
  EXECUTE FUNCTION public.set_inventory_disposal_slips_updated_at();

-- Enable RLS
ALTER TABLE public.inventory_disposal_slips ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow authenticated read inventory_disposal_slips" ON public.inventory_disposal_slips;
CREATE POLICY "Allow authenticated read inventory_disposal_slips"
  ON public.inventory_disposal_slips
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Allow authenticated insert inventory_disposal_slips" ON public.inventory_disposal_slips;
CREATE POLICY "Allow authenticated insert inventory_disposal_slips"
  ON public.inventory_disposal_slips
  FOR INSERT
  TO authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow authenticated update inventory_disposal_slips" ON public.inventory_disposal_slips;
CREATE POLICY "Allow authenticated update inventory_disposal_slips"
  ON public.inventory_disposal_slips
  FOR UPDATE
  TO authenticated
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow authenticated delete inventory_disposal_slips" ON public.inventory_disposal_slips;
CREATE POLICY "Allow authenticated delete inventory_disposal_slips"
  ON public.inventory_disposal_slips
  FOR DELETE
  TO authenticated
  USING (true);

-- Enable Realtime (safe if already added)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'inventory_disposal_slips'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.inventory_disposal_slips;
  END IF;
END $$;
