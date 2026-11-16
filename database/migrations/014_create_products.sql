-- Product/warranty registry — source of truth for warranty verification.
-- Admins register a serial with its purchase date and warranty period when a unit
-- ships; warranty_expiry is derived (purchase_date + warranty_months) rather than
-- stored, so it can never drift from the inputs that produced it.
CREATE TABLE IF NOT EXISTS products (
    id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
    serial          VARCHAR(100)  NOT NULL UNIQUE,
    product_name    VARCHAR(255)  NOT NULL,
    purchase_date   DATE          NOT NULL,
    warranty_months INTEGER       NOT NULL DEFAULT 24,
    created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_serial ON products (serial);
