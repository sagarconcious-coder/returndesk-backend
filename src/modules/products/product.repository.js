import pool from "../../config/db.js";

// Columns an admin can set; order matters for the INSERT/UPDATE placeholders below.
const EDITABLE_COLUMNS = [
  "serial_number",
  "product_name",
  "warranty_months",
  "invoice_number",
  "invoice_date",
  "invoice_location",
  "grn_date",
  "grn_location",
  "dispatch_mode",
  "courier_name",
  "tracking_number",
  "weight_kg",
  "length_cm",
  "breadth_cm",
  "height_cm",
];

const valuesOf = (data) => EDITABLE_COLUMNS.map((c) => data[c] ?? null);

export const getProductBySerial = async (serial_number, client = pool) => {
  const result = await client.query(`SELECT * FROM products WHERE serial_number = $1`, [serial_number]);
  return result.rows[0];
};

export const getProductById = async (id, client = pool) => {
  const result = await client.query(`SELECT * FROM products WHERE id = $1`, [id]);
  return result.rows[0];
};

export const createProduct = async (data, client = pool) => {
  const placeholders = EDITABLE_COLUMNS.map((_, i) => `$${i + 1}`).join(", ");
  const result = await client.query(
    `INSERT INTO products (${EDITABLE_COLUMNS.join(", ")})
     VALUES (${placeholders})
     RETURNING *`,
    valuesOf(data),
  );
  return result.rows[0];
};

export const updateProduct = async (id, data, client = pool) => {
  const sets = EDITABLE_COLUMNS.map((c, i) => `${c} = $${i + 1}`).join(", ");
  const result = await client.query(
    `UPDATE products SET ${sets}, updated_at = NOW()
     WHERE id = $${EDITABLE_COLUMNS.length + 1}
     RETURNING *`,
    [...valuesOf(data), id],
  );
  return result.rows[0];
};

export const deleteProduct = async (id, client = pool) => {
  const result = await client.query(`DELETE FROM products WHERE id = $1 RETURNING id, serial_number`, [id]);
  return result.rows[0];
};

// Which of these serials are already registered (for bulk-import error reporting)
export const getExistingSerials = async (serials, client = pool) => {
  if (!serials.length) return [];
  const result = await client.query(`SELECT serial_number FROM products WHERE serial_number = ANY($1::text[])`, [
    serials,
  ]);
  return result.rows.map((r) => r.serial_number);
};

// RMAs reference products by serial (no FK), so check before deleting / renaming a serial
export const countRmasForSerial = async (serial_number, client = pool) => {
  const result = await client.query(`SELECT COUNT(*)::int AS count FROM rmas WHERE product_serial = $1`, [
    serial_number,
  ]);
  return result.rows[0].count;
};

// Admin list — optional case-insensitive search on serial / product name / invoice number, newest first.
export const listProducts = async ({ search = null, limit = 50, offset = 0 } = {}, client = pool) => {
  const params = [];
  let where = "";
  if (search) {
    params.push(`%${search}%`);
    where = `WHERE serial_number ILIKE $1 OR product_name ILIKE $1 OR invoice_number ILIKE $1`;
  }

  const countResult = await client.query(`SELECT COUNT(*)::int AS total FROM products ${where}`, params);

  params.push(limit, offset);
  const result = await client.query(
    `SELECT * FROM products ${where}
     ORDER BY created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return { products: result.rows, total: countResult.rows[0].total };
};
