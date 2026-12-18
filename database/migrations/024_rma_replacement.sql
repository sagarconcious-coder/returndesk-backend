-- Advance replacement: per RMA, the admin either repairs the dealer's charger (as before)
-- or sends a new charger at the same time as the faulty one is picked up.

-- 1) Per-RMA choice. Existing RMAs are all repairs.
ALTER TABLE rmas
    ADD COLUMN IF NOT EXISTS resolution_type VARCHAR(20) NOT NULL DEFAULT 'REPAIR'
        CHECK (resolution_type IN ('REPAIR', 'REPLACEMENT'));

-- 2) The physical unit in each parcel: inbound = the dealer's faulty charger,
--    outbound = the replacement (or the repaired unit itself). An RMA's inbound +
--    outbound pair is the faulty -> replacement mapping; cancelled rows keep the history.
ALTER TABLE rma_shipments
    ADD COLUMN IF NOT EXISTS item_serial VARCHAR(100);

-- Backfill: every shipment so far carried the RMA's own charger
UPDATE rma_shipments s
   SET item_serial = r.product_serial
  FROM rmas r
 WHERE s.rma_id = r.id
   AND s.item_serial IS NULL;

-- 3) A unit can only be in one live outbound shipment at a time. Cancelled shipments
--    are ignored, so a returned-to-sender replacement can be sent out again; delivered
--    ones too, since the same charger can come back on a later RMA and be shipped again.
CREATE UNIQUE INDEX IF NOT EXISTS rma_shipments_one_active_outbound_item
    ON rma_shipments (item_serial)
    WHERE direction = 'OUTBOUND' AND status NOT IN ('CANCELLED', 'DELIVERED');

-- "Replaced by / Replacement for" lookups by serial
CREATE INDEX IF NOT EXISTS idx_rma_shipments_item_serial
    ON rma_shipments (item_serial);
