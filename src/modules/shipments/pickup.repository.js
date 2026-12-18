import pool from "../../config/db.js";

export const createPickupRequest = async (dealer_id, client = pool) => {
  const result = await client.query(
    `INSERT INTO pickup_requests (dealer_id) VALUES ($1) RETURNING *`,
    [dealer_id],
  );

  return result.rows[0];
};

// Approved RMAs that still need a courier pickup — no active (non-cancelled)
// inbound shipment — with the owning dealer's details, ordered so rows of the
// same dealer sit together. Feeds the admin "Awaiting Pickup" queue.
export const getRmasAwaitingPickup = async () => {
  const result = await pool.query(
    `SELECT r.id, r.rma_number, r.product_name, r.product_serial, r.created_at,
            r.pickup_same_as_profile, r.pickup_address_line1, r.pickup_city, r.pickup_pincode, r.resolution_type,
            d.id AS dealer_id, d.full_name, d.business_name, d.mobile,
            d.address_line1 AS dealer_address_line1, d.city AS dealer_city, d.pincode AS dealer_pincode
       FROM rmas r
       JOIN dealers d ON d.id = r.dealer_id
      WHERE r.status = 'APPROVED'
        AND NOT EXISTS (
              SELECT 1 FROM rma_shipments s
               WHERE s.rma_id = r.id
                 AND s.direction = 'INBOUND'
                 AND s.status <> 'CANCELLED')
      ORDER BY COALESCE(d.business_name, d.full_name), d.id, r.created_at`,
  );
  return result.rows;
};

// Recomputes a pickup request's status from its shipments, so the batch record
// reflects what actually happened to the parcels in it:
//   every shipment cancelled          → CANCELLED
//   every live shipment delivered     → COMPLETED
//   every live shipment booked or later → SCHEDULED (first booking token kept)
//   otherwise                         → REQUESTED
export const syncPickupRequestStatus = async (id) => {
  await pool.query(
    `
    WITH s AS (
      SELECT COUNT(*) FILTER (WHERE status <> 'CANCELLED')                              AS live,
             COUNT(*) FILTER (WHERE status = 'DELIVERED')                               AS delivered,
             COUNT(*) FILTER (WHERE status NOT IN ('CANCELLED', 'NOT_SHIPPED'))         AS booked,
             MIN(pickup_token) FILTER (WHERE status <> 'CANCELLED')                     AS token
        FROM rma_shipments WHERE pickup_request_id = $1
    )
    UPDATE pickup_requests pr
       SET status = CASE
                      WHEN s.live = 0 THEN 'CANCELLED'
                      WHEN s.delivered = s.live THEN 'COMPLETED'
                      WHEN s.booked = s.live THEN 'SCHEDULED'
                      ELSE 'REQUESTED'
                    END,
           scheduled_at = CASE WHEN s.live > 0 AND s.booked = s.live
                               THEN COALESCE(pr.scheduled_at, NOW()) ELSE pr.scheduled_at END,
           shiprocket_pickup_id = COALESCE(pr.shiprocket_pickup_id, s.token)
      FROM s
     WHERE pr.id = $1
    `,
    [id],
  );
};
