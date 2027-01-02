import { pagingSql } from "../../common/utils/paging.util.js";
import pool from "../../config/db.js";

///////////////////////////////////////////// 0) Create INBOUND Shipment for Pickup

// item_serial: the charger in the parcel — the RMA's own (faulty) unit
export const createShipmentForPickup = async (
  rma_id,
  pickup_request_id,
  item_serial,
  client = pool,
) => {
  const result = await client.query(
    `
      INSERT INTO rma_shipments (rma_id,direction,pickup_request_id,item_serial)
      VALUES ($1,'INBOUND',$2,$3) RETURNING *
    `,
    [rma_id, pickup_request_id, item_serial],
  );
  return result.rows[0];
};

///////////////////////////////////////////// 0a) Create OUTBOUND Shipment for a replacement unit
// Sent at the same time as the faulty unit's pickup, to the same address it's picked up
// from. Not linked to the pickup request — that groups what the courier collects.
export const createReplacementShipment = async (rma_id, item_serial, client = pool) => {
  const result = await client.query(
    `
      INSERT INTO rma_shipments (rma_id,direction,item_serial)
      VALUES ($1,'OUTBOUND',$2) RETURNING *
    `,
    [rma_id, item_serial],
  );
  return result.rows[0];
};

///////////////////////////////////////////// 0a-2) Record a replacement handed over / dispatched outside the system
// An OUTBOUND shipment with no Shiprocket booking: either already DELIVERED (handed over),
// or IN_TRANSIT with an outside courier, moved to DELIVERED later from the Shipments page.
// Everything that follows replacements (replacement_serial, Replaced by / Replacement for,
// status labels, the guard on deleting a sent unit) reads it like any other replacement shipment.
export const createManualReplacementShipment = async (
  rma_id,
  item_serial,
  { carrier = "Manual", tracking_number = null, delivered = true } = {},
  client = pool,
) => {
  const result = await client.query(
    `
      INSERT INTO rma_shipments (rma_id, direction, carrier, tracking_number, status, item_serial, shipped_at, delivered_at)
      VALUES ($1, 'OUTBOUND', $2, $3, $4, $5, NOW(), CASE WHEN $6::boolean THEN NOW() END) RETURNING *
    `,
    [rma_id, carrier, tracking_number, delivered ? "DELIVERED" : "IN_TRANSIT", item_serial, delivered],
  );
  return result.rows[0];
};

///////////////////////////////////////////// 0b) Get existing active (non-cancelled) shipment for an RMA+direction, if any
// Mirrors the rma_shipments_one_active_inbound_per_rma / _outbound_per_rma
// partial unique indexes — a CANCELLED shipment doesn't count as "already requested".

export const getActiveShipmentByRmaId = async (rma_id, direction, client = pool) => {
  const result = await client.query(
    `SELECT * FROM rma_shipments WHERE rma_id = $1 AND direction = $2 AND status != 'CANCELLED'`,
    [rma_id, direction],
  );
  return result.rows[0];
};

// Kept as a thin wrapper — pickup.service.js already imports this name.
export const getInboundShipmentByRmaId = async (rma_id, client = pool) =>
  getActiveShipmentByRmaId(rma_id, "INBOUND", client);

///////////////////////////////////////////// 1) Function to create shipment
// returnAddress is only meaningful for OUTBOUND shipments — see
// shipment-address.helper.js's resolveReturnAddress for how it's used.
// item_serial: the charger in the parcel — the RMA's own unit, or a replacement
export const createShipment = async (rma_id, direction, returnAddress = {}, item_serial = null, client = pool) => {
  const {
    return_address_same_as_pickup = true,
    return_address_line1 = null,
    return_address_city = null,
    return_address_state = null,
    return_address_pincode = null,
  } = returnAddress;

  const result = await client.query(
    `
      INSERT INTO rma_shipments
        (rma_id, direction, return_address_same_as_pickup, return_address_line1,
         return_address_city, return_address_state, return_address_pincode, item_serial)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *
    `,
    [
      rma_id,
      direction,
      return_address_same_as_pickup,
      return_address_line1,
      return_address_city,
      return_address_state,
      return_address_pincode,
      item_serial,
    ],
  );

  return result.rows[0];
};

//////////////////////////////////////// 1b) GET ALL SHIPMENTS (admin list), optionally filtered by status/direction
export const getAllShipments = async (status = null, direction = null, paging) => {
  const params = [];
  const conditions = [];
  if (status) {
    params.push(status);
    conditions.push(`rma_shipments.status = $${params.length}`);
  }
  if (direction) {
    params.push(direction);
    conditions.push(`rma_shipments.direction = $${params.length}`);
  }
  let query = `
    SELECT rma_shipments.*, rmas.rma_number, dealers.business_name
    FROM rma_shipments
    JOIN rmas ON rmas.id = rma_shipments.rma_id
    JOIN dealers ON dealers.id = rmas.dealer_id
  `;
  if (conditions.length) {
    query += ` WHERE ${conditions.join(" AND ")}`;
  }
  query += ` ORDER BY rma_shipments.created_at DESC`;
  query += pagingSql(params, paging);
  const result = await pool.query(query, params);
  return result.rows;
};

//////////////////////////////////////// 2) GET ALL SHIPMENTS FOR AN RMA
export const getShipmentsByRmaId = async (rma_id) => {
  const result = await pool.query(
    `SELECT * FROM rma_shipments WHERE rma_id = $1 ORDER BY created_at DESC`,
    [rma_id],
  );
  return result.rows;
};

//////////////////////////////////////// 2a) GET SHIPMENTS FOR MANY RMAs in one query (list views)
export const getShipmentsByRmaIds = async (rma_ids) => {
  if (!rma_ids.length) return [];
  const result = await pool.query(
    `SELECT * FROM rma_shipments WHERE rma_id = ANY($1::uuid[]) ORDER BY created_at DESC`,
    [rma_ids],
  );
  return result.rows;
};

//////////////////////////////////////// 2b) GET ALL SHIPMENTS FOR A DEALER (joined via rmas)
export const getShipmentsByDealerId = async (dealer_id, paging) => {
  const params = [dealer_id];
  const result = await pool.query(
    `SELECT rma_shipments.*, rmas.rma_number
     FROM rma_shipments
     JOIN rmas ON rmas.id = rma_shipments.rma_id
     WHERE rmas.dealer_id = $1
     ORDER BY rma_shipments.created_at DESC` + pagingSql(params, paging),
    params,
  );
  return result.rows;
};

//////////////////////////////////////// 2c) GET SHIPMENT BY TRACKING NUMBER, SCOPED TO A DEALER
export const getShipmentByTrackingNumber = async (
  dealer_id,
  tracking_number,
) => {
  const result = await pool.query(
    `SELECT rma_shipments.*, rmas.rma_number
     FROM rma_shipments
     JOIN rmas ON rmas.id = rma_shipments.rma_id
     WHERE rmas.dealer_id = $1 AND rma_shipments.tracking_number = $2`,
    [dealer_id, tracking_number],
  );
  return result.rows[0];
};

//////////////////////////////////////// 3) GET SINGLE SHIPMENT BY ID
export const getShipmentById = async (id) => {
  const result = await pool.query(`SELECT * FROM rma_shipments WHERE id = $1`, [
    id,
  ]);
  return result.rows[0];
};

//////////////////////////////////////// 3a) LOCK A SHIPMENT ROW for the rest of the transaction
// Serialises concurrent status changes (duplicate webhooks, admin + webhook at once)
// so the transition check and the write see the same current status.
export const lockShipmentById = async (id, client) => {
  const result = await client.query(`SELECT * FROM rma_shipments WHERE id = $1 FOR UPDATE`, [id]);
  return result.rows[0];
};

//////////////////////////////////////// 3b) GET SINGLE SHIPMENT BY ITS SHIPROCKET AWB CODE
export const getShipmentByAwb = async (awb_code) => {
  const result = await pool.query(
    `SELECT * FROM rma_shipments WHERE awb_code = $1`,
    [awb_code],
  );
  return result.rows[0];
};

//////////////////////////////////////// 4) UPDATE SHIPMENT (carrier, tracking, status)
export const updateShipment = async (id, fields, client = pool) => {
  const { carrier, tracking_number, status, shipped_at, delivered_at } = fields;
  const result = await client.query(
    `
    UPDATE rma_shipments
    SET carrier = COALESCE($1, carrier),
        tracking_number = COALESCE($2, tracking_number),
        status = COALESCE($3, status),
        shipped_at = COALESCE($4, shipped_at),
        delivered_at = COALESCE($5, delivered_at),
        updated_at = NOW()
    WHERE id = $6
    RETURNING *
    `,
    [
      carrier ?? null,
      tracking_number ?? null,
      status ?? null,
      shipped_at ?? null,
      delivered_at ?? null,
      id,
    ],
  );
  return result.rows[0];
};

//////////////////////////////////////// 4b) STORE SHIPROCKET ORDER RESULT on a shipment
// The AWB doubles as the tracking number dealers search by, and the assigned courier
// as the carrier — filled in only if an admin hasn't already typed their own.
export const setShipmentShiprocketInfo = async (
  id,
  { shiprocket_shipment_id, shiprocket_order_id, awb_code, courier_name },
  client = pool,
) => {
  const result = await client.query(
    `
    UPDATE rma_shipments
    SET shiprocket_shipment_id = COALESCE($1, shiprocket_shipment_id),
        shiprocket_order_id = COALESCE($2, shiprocket_order_id),
        awb_code = COALESCE($3, awb_code),
        tracking_number = COALESCE(tracking_number, $3),
        carrier = COALESCE(carrier, $4),
        updated_at = NOW()
    WHERE id = $5
    RETURNING *
    `,
    [shiprocket_shipment_id ?? null, shiprocket_order_id ?? null, awb_code ?? null, courier_name ?? null, id],
  );
  return result.rows[0];
};

//////////////////////////////////////// 4b-2) RECORD a shipment status transition for the audit/history timeline
export const insertShipmentStatusHistory = async (shipment_id, status, client = pool) => {
  await client.query(
    `INSERT INTO shipment_status_history (shipment_id, status) VALUES ($1, $2)`,
    [shipment_id, status],
  );
};

//////////////////////////////////////// 4b-2b) RECORD a courier update that leaves our status unchanged (e.g. "OUT FOR PICKUP")
// Skipped if the same update was recorded in the last 6 hours: Shiprocket repeats webhooks,
// but a second pickup attempt the next day is a new entry. Call with the shipment row locked.
export const insertCourierEvent = async (shipment_id, status, courier_status, client = pool) => {
  await client.query(
    `INSERT INTO shipment_status_history (shipment_id, status, courier_status)
     SELECT $1::uuid, $2::varchar, $3::varchar
      WHERE NOT EXISTS (
        SELECT 1 FROM shipment_status_history
         WHERE shipment_id = $1::uuid AND courier_status = $3::varchar
           AND created_at > NOW() - INTERVAL '6 hours')`,
    [shipment_id, status, courier_status],
  );
};

//////////////////////////////////////// 4b-3) GET the full status history timeline for a shipment
export const getShipmentStatusHistory = async (shipment_id) => {
  const result = await pool.query(
    `SELECT status, courier_status, created_at FROM shipment_status_history WHERE shipment_id = $1 ORDER BY created_at ASC`,
    [shipment_id],
  );
  return result.rows;
};

//////////////////////////////////////// 4c) STORE/CLEAR the last pickup failure reason on a shipment
// Pass a message to record a failure, or null/omit to clear it (e.g. once the AWB is finally assigned)
export const setShipmentPickupError = async (id, pickup_error = null, client = pool) => {
  const result = await client.query(
    `UPDATE rma_shipments SET pickup_error = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
    [pickup_error, id],
  );
  return result.rows[0];
};

//////////////////////////////////////// 4d) RECORD that Shiprocket booked the courier pickup
export const setShipmentPickupBooked = async (id, { token, scheduled_for }) => {
  const result = await pool.query(
    `UPDATE rma_shipments
        SET pickup_generated_at = NOW(), pickup_token = $1, pickup_scheduled_for = $2, updated_at = NOW()
      WHERE id = $3 RETURNING *`,
    [token ?? null, scheduled_for ?? null, id],
  );
  return result.rows[0];
};

//////////////////////////////////////// 4e) STORE the latest raw courier status text (from the webhook)
// courier_remark: the reason sent with it (e.g. a pickup exception's), or null — always
// replaced, so an old reason never sticks to a newer status
export const setShipmentCourierStatus = async (id, courier_status, courier_remark = null) => {
  await pool.query(
    `UPDATE rma_shipments SET courier_status = $1, courier_remark = $2, updated_at = NOW() WHERE id = $3`,
    [String(courier_status).slice(0, 100), courier_remark ? String(courier_remark).slice(0, 255) : null, id],
  );
};

//////////////////////////////////////// Replacement links for a serial
// Replacement RMAs where this serial is the faulty unit or the replacement sent for it
// (live replacement shipments only), newest first — for "Replaced by / Replacement for".
export const getReplacementLinksForSerials = async (serials) => {
  if (!serials.length) return [];
  const result = await pool.query(
    `SELECT r.rma_number, r.product_serial AS faulty_serial, s.item_serial AS replacement_serial,
            s.status AS replacement_status, s.created_at
       FROM rmas r
       JOIN rma_shipments s
         ON s.rma_id = r.id AND s.direction = 'OUTBOUND' AND s.status <> 'CANCELLED'
      WHERE r.resolution_type = 'REPLACEMENT'
        AND (r.product_serial = ANY($1::text[]) OR s.item_serial = ANY($1::text[]))
      ORDER BY s.created_at DESC`,
    [serials],
  );
  return result.rows;
};

// How many shipments carry this serial as their item (a registered replacement can't be
// deleted / renamed once it has been sent)
export const countShipmentsForItemSerial = async (serial, client = pool) => {
  const result = await client.query(`SELECT COUNT(*)::int AS count FROM rma_shipments WHERE item_serial = $1`, [
    serial,
  ]);
  return result.rows[0].count;
};
