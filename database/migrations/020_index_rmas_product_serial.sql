-- RMAs reference products by serial (no FK). Product edit/delete checks
-- "does any RMA use this serial?", and RMA history per unit is a natural lookup.
CREATE INDEX IF NOT EXISTS idx_rmas_product_serial ON rmas (product_serial);
