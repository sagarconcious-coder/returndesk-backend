-- Products: rename serial -> serial_number and add invoice / GRN / dispatch details.
-- New columns are nullable so existing rows stay valid.
ALTER TABLE products RENAME COLUMN serial TO serial_number;

-- UNIQUE on serial_number already creates an index, so this one is a duplicate
DROP INDEX IF EXISTS idx_products_serial;

ALTER TABLE products
    ADD COLUMN IF NOT EXISTS invoice_number   VARCHAR(100),
    ADD COLUMN IF NOT EXISTS invoice_date     DATE,
    ADD COLUMN IF NOT EXISTS invoice_location VARCHAR(255),
    ADD COLUMN IF NOT EXISTS grn_date         DATE,
    ADD COLUMN IF NOT EXISTS grn_location     VARCHAR(255),
    ADD COLUMN IF NOT EXISTS dispatch_mode    VARCHAR(50),
    ADD COLUMN IF NOT EXISTS courier_name     VARCHAR(100),
    ADD COLUMN IF NOT EXISTS tracking_number  VARCHAR(100);

-- goods can't be received before they were invoiced
ALTER TABLE products
    ADD CONSTRAINT chk_products_grn_after_invoice
    CHECK (grn_date IS NULL OR invoice_date IS NULL OR grn_date >= invoice_date);

-- one invoice usually covers many serials
CREATE INDEX IF NOT EXISTS idx_products_invoice_number ON products (invoice_number);
