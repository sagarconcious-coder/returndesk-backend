-- Warranty is verified against the products registry (GRN date + warranty_months);
-- the RMA stores the derived warranty_status / warranty_expiry. purchase_date is no longer used.
ALTER TABLE rmas DROP COLUMN IF EXISTS purchase_date;
