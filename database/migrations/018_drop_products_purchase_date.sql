-- Warranty now starts from GRN date; purchase_date is no longer used.
ALTER TABLE products DROP COLUMN IF EXISTS purchase_date;

-- align with the app default (was 24 in 014)
ALTER TABLE products ALTER COLUMN warranty_months SET DEFAULT 36;
