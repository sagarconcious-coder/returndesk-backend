import pool from "../../config/db.js";
import {
  getProductBySerial,
  getProductById,
  createProduct,
  updateProduct as updateProductInRepo,
  deleteProduct as deleteProductInRepo,
  getExistingSerials,
  countRmasForSerial,
  listProducts,
} from "./product.repository.js";
import { findOpenRmaBySerial } from "../rmas/rma.repository.js";
import { getReplacementLinksForSerials, countShipmentsForItemSerial } from "../shipments/shipment.repository.js";
import { DISPATCH_MODE, DEFAULT_WARRANTY_MONTHS } from "./product.schema.js";
import { WARRANTY_STATUS } from "../rmas/rma.schema.js";

export const MAX_BULK_PRODUCTS = 500;

const httpError = (message, statusCode) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};
const badRequest = (message) => httpError(message, 400);

const optionalString = (value) => {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value.trim() ? value.trim() : null;
};

// Accepts "YYYY-MM-DD" only; rejects impossible dates like 2026-02-31 and future dates.
const parseDateField = (value, field) => {
  const str = optionalString(value);
  if (!str) return null;
  const parsed = new Date(`${str}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== str) {
    throw badRequest(`${field} must be a valid date (YYYY-MM-DD)`);
  }
  if (parsed.getTime() > Date.now()) throw badRequest(`${field} cannot be in the future`);
  return str;
};

// Optional positive number with an upper bound (parcel weight / dimensions); "" → null
const parsePackageField = (value, field, max) => {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > max) throw badRequest(`${field} must be a number between 0 and ${max}`);
  return Math.round(n * 100) / 100;
};

// Validates + normalises admin input for create / update / bulk rows. Throws a 400 on the first problem.
export const normalizeProductInput = (data = {}) => {
  const serial_number = optionalString(data.serial_number);
  const product_name = optionalString(data.product_name);
  const invoice_number = optionalString(data.invoice_number);
  if (!serial_number) throw badRequest("serial_number is required");
  if (serial_number.length > 100) throw badRequest("serial_number must be at most 100 characters");
  if (!product_name) throw badRequest("product_name is required");
  if (!invoice_number) throw badRequest("invoice_number is required");

  const invoice_date = parseDateField(data.invoice_date, "invoice_date");
  if (!invoice_date) throw badRequest("invoice_date is required");
  const grn_date = parseDateField(data.grn_date, "grn_date");
  // goods can't be received before they were invoiced (also enforced by chk_products_grn_after_invoice)
  if (grn_date && grn_date < invoice_date) throw badRequest("GRN date cannot be before invoice date");

  let warranty_months = DEFAULT_WARRANTY_MONTHS;
  if (data.warranty_months !== undefined && data.warranty_months !== null && data.warranty_months !== "") {
    warranty_months = Number(data.warranty_months);
    if (!Number.isInteger(warranty_months) || warranty_months < 1 || warranty_months > 120) {
      throw badRequest("warranty_months must be a whole number between 1 and 120");
    }
  }

  const dispatch_mode = optionalString(data.dispatch_mode)?.toUpperCase() ?? null;
  if (dispatch_mode && !Object.values(DISPATCH_MODE).includes(dispatch_mode)) {
    throw badRequest(`dispatch_mode must be one of: ${Object.values(DISPATCH_MODE).join(", ")}`);
  }

  return {
    serial_number,
    product_name,
    warranty_months,
    invoice_number,
    invoice_date,
    invoice_location: optionalString(data.invoice_location),
    grn_date,
    grn_location: optionalString(data.grn_location),
    dispatch_mode,
    courier_name: optionalString(data.courier_name),
    tracking_number: optionalString(data.tracking_number),
    // Packed parcel size, sent to the courier (empty → SHIPMENT_DEFAULT_* from the environment)
    weight_kg: parsePackageField(data.weight_kg, "weight_kg", 100),
    length_cm: parsePackageField(data.length_cm, "length_cm", 300),
    breadth_cm: parsePackageField(data.breadth_cm, "breadth_cm", 300),
    height_cm: parsePackageField(data.height_cm, "height_cm", 300),
  };
};

// Maps Postgres constraint errors to user-facing 4xx errors
const mapDbError = (err) => {
  if (err.code === "23505") return httpError("A product with this serial number is already registered", 409);
  if (err.code === "23514") return badRequest("GRN date cannot be before invoice date");
  return err;
};

const withWarranty = (p) => ({
  ...p,
  ...(p.grn_date ? computeWarranty(p.grn_date, p.warranty_months) : { warranty_expiry: null, warranty_status: null }),
});

///////////////////////////////////////////////////////////////////////////// Derive warranty_expiry/warranty_status
// Server-computed, never trusts client-supplied dates.
export const computeWarranty = (grn_date, warranty_months) => {
  // grn_date is "YYYY-MM-DD"; do the month math in UTC so the server's timezone can't shift the day.
  // Clamp to the last day of the target month (Jan 31 + 1 month → Feb 28, not Mar 3).
  const start = new Date(`${String(grn_date).slice(0, 10)}T00:00:00Z`);
  const target = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + warranty_months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const expiry = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(start.getUTCDate(), lastDay)),
  );
  const warranty_expiry = expiry.toISOString().split("T")[0];
  const warranty_status =
    expiry.getTime() > Date.now() ? WARRANTY_STATUS.UNDER_WARRANTY : WARRANTY_STATUS.OUT_OF_WARRANTY;
  return { warranty_expiry, warranty_status };
};

///////////////////////////////////////////////////////////////////////////// A) verifyProductBySerial(serial)
// → looks up the registered product and returns server-computed warranty info.
// Throws 404 if the serial isn't registered — an unregistered serial can't be
// verified, so callers should not be able to raise an RMA against it either.
export const verifyProductBySerial = async (serial, requesting_dealer_id = null) => {
  const trimmed = optionalString(serial);
  if (!trimmed) throw badRequest("Serial number is required");

  const product = await getProductBySerial(trimmed);
  if (!product) throw httpError("No registered product found for this serial number", 404);

  // Warranty starts at goods receipt — no GRN means the unit hasn't been received yet
  if (!product.grn_date) {
    throw badRequest("Product has not been received yet (no GRN date) — warranty has not started");
  }
  // A unit that was swapped for a replacement is no longer with the dealer — any new
  // issue is raised against the replacement they now have
  const replacedBy = (await getReplacementLinksForSerials([product.serial_number])).find(
    (link) => link.faulty_serial === product.serial_number,
  );
  if (replacedBy) {
    throw httpError(
      `This unit was replaced by ${replacedBy.replacement_serial} (${replacedBy.rma_number}) — raise the RMA against ${replacedBy.replacement_serial}`,
      409,
    );
  }

  const { warranty_expiry, warranty_status } = computeWarranty(product.grn_date, product.warranty_months);
  const openRma = await findOpenRmaBySerial(product.serial_number);
  return {
    product_name: product.product_name,
    product_serial: product.serial_number,
    grn_date: product.grn_date,
    warranty_status,
    warranty_expiry,
    // lets the RMA form stop the dealer before they fill everything in (createRma enforces it anyway)
    has_open_rma: !!openRma,
    open_rma_number: openRma && openRma.dealer_id === requesting_dealer_id ? openRma.rma_number : null,
  };
};

///////////////////////////////////////////////////////////////////////////// B) registerProduct(data)
// → admin-only: validates input and registers a new serial. Rejects duplicates.
export const registerProduct = async (data) => {
  const input = normalizeProductInput(data);
  try {
    return await createProduct(input);
  } catch (err) {
    throw mapDbError(err);
  }
};

///////////////////////////////////////////////////////////////////////////// C) registerProductsBulk(rows)
// → admin-only: registers many serials at once (e.g. every charger on one invoice).
// All-or-nothing: every row is validated first and nothing is inserted if any row is bad,
// so a half-imported invoice never needs cleaning up. Errors are reported per row (1-based).
export const registerProductsBulk = async (rows) => {
  if (!Array.isArray(rows) || rows.length === 0) throw badRequest("products must be a non-empty array");
  if (rows.length > MAX_BULK_PRODUCTS) {
    throw badRequest(`At most ${MAX_BULK_PRODUCTS} products can be imported at once (got ${rows.length})`);
  }

  const errors = [];
  const normalized = [];
  const seen = new Map(); // serial → first row number
  rows.forEach((row, i) => {
    const rowNumber = i + 1;
    try {
      const input = normalizeProductInput(row);
      if (seen.has(input.serial_number)) {
        errors.push({ row: rowNumber, serial_number: input.serial_number, message: `Duplicate of row ${seen.get(input.serial_number)}` });
        return;
      }
      seen.set(input.serial_number, rowNumber);
      normalized.push({ rowNumber, input });
    } catch (err) {
      errors.push({ row: rowNumber, serial_number: optionalString(row?.serial_number), message: err.message });
    }
  });

  const existing = new Set(await getExistingSerials(normalized.map((n) => n.input.serial_number)));
  for (const { rowNumber, input } of normalized) {
    if (existing.has(input.serial_number)) {
      errors.push({ row: rowNumber, serial_number: input.serial_number, message: "Already registered" });
    }
  }

  if (errors.length) {
    errors.sort((a, b) => a.row - b.row);
    const err = badRequest(`${errors.length} of ${rows.length} rows have problems — nothing was imported`);
    err.details = errors;
    throw err;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const created = [];
    for (const { input } of normalized) created.push(await createProduct(input, client));
    await client.query("COMMIT");
    return { created: created.length, products: created.map(withWarranty) };
  } catch (err) {
    await client.query("ROLLBACK");
    throw mapDbError(err); // e.g. a concurrent insert of the same serial
  } finally {
    client.release();
  }
};

// A replacement unit is linked to its RMA by serial through the shipment that carried it
const assertNotShipped = async (serial_number, action) => {
  if ((await countShipmentsForItemSerial(serial_number)) > 0) {
    throw httpError(`${action} — ${serial_number} has been sent in an RMA shipment (e.g. as a replacement)`, 409);
  }
};

///////////////////////////////////////////////////////////////////////////// D) updateProduct(id, data)
// → admin-only: full update of a product's details (same rules as registering).
// The serial can't be changed once an RMA references it — RMAs link to products by serial.
export const updateProduct = async (id, data) => {
  const existing = await getProductById(id);
  if (!existing) throw httpError("Product not found", 404);

  const input = normalizeProductInput(data);
  if (input.serial_number !== existing.serial_number) {
    const rmaCount = await countRmasForSerial(existing.serial_number);
    if (rmaCount > 0) {
      throw httpError(
        `Serial number can't be changed — ${rmaCount} RMA${rmaCount > 1 ? "s" : ""} already reference ${existing.serial_number}`,
        409,
      );
    }
    await assertNotShipped(existing.serial_number, "Serial number can't be changed");
  }

  try {
    return withWarranty(await updateProductInRepo(id, input));
  } catch (err) {
    throw mapDbError(err);
  }
};

///////////////////////////////////////////////////////////////////////////// E) deleteProduct(id)
// → admin-only: removes a product registered by mistake. Blocked once any RMA references
// the serial, since that RMA's warranty decision was based on this record.
export const deleteProduct = async (id) => {
  const existing = await getProductById(id);
  if (!existing) throw httpError("Product not found", 404);

  const rmaCount = await countRmasForSerial(existing.serial_number);
  if (rmaCount > 0) {
    throw httpError(
      `Can't delete — ${rmaCount} RMA${rmaCount > 1 ? "s" : ""} already reference ${existing.serial_number}`,
      409,
    );
  }
  await assertNotShipped(existing.serial_number, "Can't delete");
  return deleteProductInRepo(id);
};

///////////////////////////////////////////////////////////////////////////// F) getProducts({ search, page, limit })
// → admin list with server-computed warranty info per product (null until GRN is recorded).
export const getProducts = async ({ search, page = 1, limit = 50 } = {}) => {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  const { products, total } = await listProducts({
    search: optionalString(search),
    limit: safeLimit,
    offset: (safePage - 1) * safeLimit,
  });

  // "Replaced by / Replacement for" — replacement RMAs this page's serials take part in
  const links = await getReplacementLinksForSerials(products.map((p) => p.serial_number));
  const withLinks = (p) => {
    const replacedBy = links.find((l) => l.faulty_serial === p.serial_number);
    const replacementFor = links.find((l) => l.replacement_serial === p.serial_number);
    return {
      ...withWarranty(p),
      replaced_by: replacedBy ? { serial_number: replacedBy.replacement_serial, rma_number: replacedBy.rma_number } : null,
      replacement_for: replacementFor
        ? { serial_number: replacementFor.faulty_serial, rma_number: replacementFor.rma_number }
        : null,
    };
  };

  return { products: products.map(withLinks), total, page: safePage, limit: safeLimit };
};
