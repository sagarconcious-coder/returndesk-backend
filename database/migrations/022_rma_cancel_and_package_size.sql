-- 1) Dealers can cancel their own RMA (while pending, or approved but not yet booked
--    for pickup). CANCELLED is a final state, like REJECTED.
ALTER TABLE rmas DROP CONSTRAINT IF EXISTS rmas_status_check;
ALTER TABLE rmas
    ADD CONSTRAINT rmas_status_check
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'));

ALTER TABLE rmas
    ADD COLUMN IF NOT EXISTS cancelled_at        TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;

-- 2) Real parcel size/weight per product, sent to Shiprocket when booking a courier.
--    Optional: when empty, the SHIPMENT_DEFAULT_* values from the environment are used.
ALTER TABLE products
    ADD COLUMN IF NOT EXISTS weight_kg  NUMERIC(6, 2),
    ADD COLUMN IF NOT EXISTS length_cm  NUMERIC(6, 1),
    ADD COLUMN IF NOT EXISTS breadth_cm NUMERIC(6, 1),
    ADD COLUMN IF NOT EXISTS height_cm  NUMERIC(6, 1);

ALTER TABLE products
    ADD CONSTRAINT chk_products_package_positive CHECK (
        (weight_kg  IS NULL OR weight_kg  > 0) AND
        (length_cm  IS NULL OR length_cm  > 0) AND
        (breadth_cm IS NULL OR breadth_cm > 0) AND
        (height_cm  IS NULL OR height_cm  > 0)
    );
