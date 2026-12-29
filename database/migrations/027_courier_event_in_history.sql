-- Courier updates that don't change our own status but are worth showing in the RMA's
-- Status History, e.g. "OUT FOR PICKUP" (our status stays SCHEDULED).
-- NULL = an ordinary status transition.
ALTER TABLE shipment_status_history
    ADD COLUMN IF NOT EXISTS courier_status VARCHAR(100);

-- Parcels out for pickup right now: updated_at is when the courier's update arrived
INSERT INTO shipment_status_history (shipment_id, status, courier_status, created_at)
SELECT s.id, s.status, 'OUT FOR PICKUP', s.updated_at
  FROM rma_shipments s
 WHERE s.status = 'SCHEDULED'
   AND UPPER(s.courier_status) = 'OUT FOR PICKUP'
   AND NOT EXISTS (
         SELECT 1 FROM shipment_status_history h
          WHERE h.shipment_id = s.id AND h.courier_status = 'OUT FOR PICKUP');
