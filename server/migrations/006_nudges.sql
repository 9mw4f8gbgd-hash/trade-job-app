ALTER TABLE quotes ADD COLUMN IF NOT EXISTS last_nudged_at timestamptz;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS last_nudged_at timestamptz;
