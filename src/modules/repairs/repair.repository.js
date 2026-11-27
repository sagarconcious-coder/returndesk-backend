import { pagingSql } from "../../common/utils/paging.util.js";
import pool from "../../config/db.js";

export const createRepair = async (rma_id, client = pool) => {
  // ON CONFLICT DO NOTHING guards the repairs.rma_id UNIQUE constraint —
  // concurrent callers (e.g. duplicate Shiprocket webhook deliveries) racing
  // to auto-create the repair row for the same RMA no longer throw an
  // unhandled 23505; the loser just gets no row back.
  const result = await client.query(
    `INSERT INTO repairs (rma_id) VALUES ($1) ON CONFLICT (rma_id) DO NOTHING RETURNING *`,
    [rma_id],
  );
  return result.rows[0];
};

/////////////////////// GET REPAIR BY SPECIFIC RMA_ID

export const getRepairByRmaId = async (rma_id, client = pool) => {
  const result = await client.query(`SELECT * FROM repairs WHERE rma_id=$1`, [
    rma_id,
  ]);
  return result.rows[0];
};

/////////////////////// GET REPAIRS FOR MANY RMAs in one query (list views — avoids one query per RMA)
export const getRepairsByRmaIds = async (rma_ids, client = pool) => {
  if (!rma_ids.length) return [];
  const result = await client.query(`SELECT * FROM repairs WHERE rma_id = ANY($1::uuid[])`, [rma_ids]);
  return result.rows;
};

/////////////////////// GET ALL REPAIRS (admin list), optionally filtered by status
export const getAllRepairs = async (status = null, paging) => {
  const params = [];
  let query = `
    SELECT repairs.*, rmas.rma_number, rmas.product_name, rmas.product_serial
    FROM repairs
    JOIN rmas ON rmas.id = repairs.rma_id
  `;
  if (status) {
    params.push(status);
    query += ` WHERE repairs.status = $1`;
  }
  query += ` ORDER BY repairs.created_at DESC`;
  query += pagingSql(params, paging);
  const result = await pool.query(query, params);
  return result.rows;
};

///////////////////////// UPDATE REPAIR INFO
// expectedStatus (optional): when set, the UPDATE only applies if the repair's
// *current* status still matches it — an atomic compare-and-swap guard against
// two concurrent admin actions (or a duplicate webhook-triggered call) racing
// the same status transition, mirroring the pattern already used for
// rmas.status (rma.repository.js updateRmaStatus) and shipment transitions.
// Returns undefined if the row didn't match (either wrong rma_id or stale status).
export const updateRepair = async (rma_id, fields, expectedStatus = null) => {
  const {
    technician_name,
    status,
    diagnosis,
    parts_used,
    repair_notes,
    started_at,
    completed_at,
  } = fields;
  const params = [
    technician_name ?? null,
    status ?? null,
    diagnosis ?? null,
    parts_used ?? null,
    repair_notes ?? null,
    started_at ?? null,
    completed_at ?? null,
    rma_id,
  ];
  let query = `
    UPDATE repairs
    SET technician_name = COALESCE($1,technician_name),
    status = COALESCE($2,status),
    diagnosis = COALESCE($3,diagnosis),
    parts_used = COALESCE($4,parts_used),
    repair_notes = COALESCE($5,repair_notes),
    started_at = COALESCE($6,started_at),
    completed_at = COALESCE($7, completed_at),
    updated_at = NOW()
    WHERE rma_id = $8
  `;
  if (expectedStatus) {
    params.push(expectedStatus);
    query += ` AND status = $${params.length}`;
  }
  query += ` RETURNING *`;
  const result = await pool.query(query, params);
  return result.rows[0];
};

///////////////////////// UPDATE REPAIR DETAILS (diagnosis, parts, notes, technician)
// Unlike updateRepair, a field that is present is written as given — so an admin can
// clear a note by sending "" or null; absent (undefined) fields are left untouched.
// Only applies while the repair is in one of allowedStatuses (finished repairs are frozen).
// Returns undefined if no row matched (unknown RMA, or repair already finished).
export const updateRepairDetails = async (rma_id, fields, allowedStatuses) => {
  const columns = ["technician_name", "diagnosis", "parts_used", "repair_notes"];
  const params = [];
  const sets = [];
  for (const column of columns) {
    if (fields[column] === undefined) continue;
    params.push(fields[column] === "" ? null : fields[column]);
    sets.push(`${column} = $${params.length}`);
  }
  params.push(rma_id);
  const rmaParam = params.length;
  params.push(allowedStatuses);
  const result = await pool.query(
    `UPDATE repairs SET ${[...sets, "updated_at = NOW()"].join(", ")}
      WHERE rma_id = $${rmaParam} AND status = ANY($${params.length}::text[])
      RETURNING *`,
    params,
  );
  return result.rows[0];
};
