import { pagingSql } from "../../common/utils/paging.util.js";
import pool from "../../config/db.js";

export const createRma = async (data, client = pool) => {
  const {
    dealer_id,
    product_serial,
    product_name,
    issue_type,
    issue_description,
    warranty_status,
    warranty_expiry,
    pickup_same_as_profile,
    pickup_address_line1,
    pickup_city,
    pickup_state,
    pickup_pincode,
    pickup_phone,
    created_by_admin_id,
  } = data;
  const result = await client.query(
    `INSERT INTO rmas (
       dealer_id, product_serial, product_name, issue_type,
       issue_description, warranty_status, warranty_expiry,
       pickup_same_as_profile, pickup_address_line1, pickup_city, pickup_state, pickup_pincode,
       pickup_phone, created_by_admin_id
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
    [
      dealer_id,
      product_serial,
      product_name,
      issue_type,
      issue_description,
      warranty_status,
      warranty_expiry,
      pickup_same_as_profile ?? true,
      pickup_address_line1 ?? null,
      pickup_city ?? null,
      pickup_state ?? null,
      pickup_pincode ?? null,
      pickup_phone ?? null,
      created_by_admin_id ?? null,
    ],
  );
  return result.rows[0];
};

export const createRmaAttachments = async (rma_id, attachments, client = pool) => {
  const result = await client.query(
    `INSERT INTO rma_attachments (rma_id, file_name, file_url, kind)
     SELECT $1, a.file_name, a.file_url, a.kind
     FROM UNNEST($2::text[], $3::text[], $4::text[]) AS a(file_name, file_url, kind)
     RETURNING *`,
    [
      rma_id,
      attachments.map((a) => a.file_name),
      attachments.map((a) => a.file_url ?? null),
      attachments.map((a) => a.kind ?? "file"),
    ],
  );
  return result.rows;
};

export const getRmaById = async (id) => {
  const result = await pool.query(`SELECT * FROM rmas WHERE id = $1`, [id]);
  return result.rows[0];
};

export const getRmaAttachments = async (rma_id) => {
  const result = await pool.query(`SELECT * FROM rma_attachments WHERE rma_id = $1 ORDER BY created_at ASC`, [rma_id]);
  return result.rows;
};

export const getRmaByNumber = async (rma_number) => {
  const result = await pool.query(`SELECT * FROM rmas WHERE rma_number = $1`, [rma_number]);
  return result.rows[0];
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Accepts either the UUID id or the human-readable rma_number (e.g. "RMA-2026-000123")
export const getRmaByIdOrNumber = async (identifier) => {
  return UUID_RE.test(identifier) ? getRmaById(identifier) : getRmaByNumber(identifier);
};

// List search: part of a charger serial, RMA number, tracking number or replacement serial,
// any case. withDealer (admin list, needs dealers joined as d) adds the dealer's name and
// mobile and the pickup contact. % _ \ in the text are matched literally.
const searchSql = (params, search, { withDealer = false } = {}) => {
  params.push(`%${search.replace(/[\\%_]/g, "\\$&")}%`);
  const p = `$${params.length}`;
  const dealerSql = withDealer
    ? `OR d.business_name ILIKE ${p} OR d.full_name ILIKE ${p} OR d.mobile ILIKE ${p} OR r.pickup_phone ILIKE ${p}`
    : "";
  return `(r.product_serial ILIKE ${p} OR r.rma_number ILIKE ${p} ${dealerSql}
    OR EXISTS (
      SELECT 1 FROM rma_shipments s
       WHERE s.rma_id = r.id
         AND (s.tracking_number ILIKE ${p}
              OR (s.direction = 'OUTBOUND' AND s.status <> 'CANCELLED' AND s.item_serial ILIKE ${p}))))`;
};

export const getRmasByDealerId = async (dealer_id, status = null, paging, search = null) => {
  let query = `SELECT r.* FROM rmas r WHERE r.dealer_id = $1`;
  const params = [dealer_id];
  if (status) {
    query += ` AND r.status = $2`;
    params.push(status);
  }
  if (search) query += ` AND ${searchSql(params, search)}`;
  query += ` ORDER BY r.created_at DESC`;
  query += pagingSql(params, paging);
  const result = await pool.query(query, params);
  return result.rows;
};

export const getRecentRmasByDealerId = async (dealer_id, limit) => {
  const result = await pool.query(`SELECT * FROM rmas WHERE dealer_id = $1 ORDER BY created_at DESC LIMIT $2`, [
    dealer_id,
    limit,
  ]);
  return result.rows;
};

export const getAllRmas = async (status = null, dealer_id = null, paging, search = null) => {
  const params = [];
  const conditions = [];

  if (status) {
    params.push(status);
    conditions.push(`r.status = $${params.length}`);
  }
  if (dealer_id) {
    params.push(dealer_id);
    conditions.push(`r.dealer_id = $${params.length}`);
  }
  if (search) conditions.push(searchSql(params, search, { withDealer: true }));
  // dealer_mobile: the courier's contact when the RMA has no pickup_phone of its own
  let query = `SELECT r.*, d.mobile AS dealer_mobile, d.business_name AS dealer_name FROM rmas r JOIN dealers d ON d.id = r.dealer_id`;
  if (conditions.length) {
    query += ` WHERE ${conditions.join(" AND ")}`;
  }
  query += ` ORDER BY r.created_at DESC`;
  query += pagingSql(params, paging);
  const result = await pool.query(query, params);
  return result.rows;
};

export const updateRmaStatus = async (id, status, rejection_reason = null) => {
  const result = await pool.query(
    `UPDATE rmas
     SET status = $1::varchar, rejection_reason = $2, updated_at = NOW(),
         approved_at = CASE WHEN $1::varchar = 'APPROVED' THEN NOW() ELSE approved_at END
     WHERE id = $3 AND status = 'PENDING' RETURNING *`,
    [status, rejection_reason, id],
  );
  return result.rows[0];
};

// Dealer withdraws their own RMA. Allowed while PENDING, or APPROVED as long as no
// (non-cancelled) shipment exists yet — once a courier is involved, an admin has to
// handle it. One atomic UPDATE, so it can't race an approval or a pickup request
// (requestPickupForRmas re-checks the status under a row lock).
// Returns undefined if the RMA isn't this dealer's or is no longer cancellable.
export const cancelRmaByDealer = async (id, dealer_id, reason = null) => {
  const result = await pool.query(
    `UPDATE rmas
        SET status = 'CANCELLED', cancelled_at = NOW(), cancellation_reason = $3, updated_at = NOW()
      WHERE id = $1 AND dealer_id = $2
        AND (
          status = 'PENDING'
          OR (status = 'APPROVED' AND NOT EXISTS (
                SELECT 1 FROM rma_shipments s WHERE s.rma_id = rmas.id AND s.status <> 'CANCELLED'))
        )
      RETURNING *`,
    [id, dealer_id, reason],
  );
  return result.rows[0];
};

// resolution_type: RMA_RESOLUTION.REPAIR | RMA_RESOLUTION.REPLACEMENT
export const setRmaResolutionType = async (id, resolution_type, client = pool) => {
  await client.query(`UPDATE rmas SET resolution_type = $1, updated_at = NOW() WHERE id = $2`, [
    resolution_type,
    id,
  ]);
};

// Locks the given RMAs for the rest of the transaction and returns their current status
export const lockRmasForUpdate = async (ids, client) => {
  const result = await client.query(`SELECT id, rma_number, status FROM rmas WHERE id = ANY($1::uuid[]) FOR UPDATE`, [
    ids,
  ]);
  return result.rows;
};

// An RMA is "open" until it is REJECTED / CANCELLED or its unit has been delivered back to the dealer
// (outbound shipment DELIVERED — covers both repaired and unrepairable units).
// Returns the oldest open RMA for this serial (any dealer), or undefined.
export const findOpenRmaBySerial = async (product_serial, client = pool) => {
  const result = await client.query(
    `SELECT r.id, r.rma_number, r.dealer_id, r.status
       FROM rmas r
      WHERE r.product_serial = $1
        AND r.status NOT IN ('REJECTED', 'CANCELLED')
        AND NOT EXISTS (
              SELECT 1 FROM rma_shipments s
               WHERE s.rma_id = r.id
                 AND s.direction = 'OUTBOUND'
                 AND s.status = 'DELIVERED')
      ORDER BY r.created_at
      LIMIT 1`,
    [product_serial],
  );
  return result.rows[0];
};

// Serialises RMA creation per serial for the rest of the transaction, so two
// simultaneous submissions can't both pass the "no open RMA" check.
export const lockSerialForRmaCreation = async (product_serial, client) => {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('rma-serial:' || $1))`, [product_serial]);
};
