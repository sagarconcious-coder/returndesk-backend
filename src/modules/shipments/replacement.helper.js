import { getProductBySerial, createProduct, countRmasForSerial } from "../products/product.repository.js";
import { countShipmentsForItemSerial } from "./shipment.repository.js";
import pool from "../../config/db.js";

// Advance replacement: a new charger sent to the dealer for an RMA, at the same time
// as (or instead of waiting for) the faulty one coming back. Shared by the pickup
// request (replacement sent with the pickup) and Send Replacement (re-sending one
// after the first replacement shipment was cancelled).

const httpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

// Trimmed replacement serial, or null when none was given
export const normalizeReplacementSerial = (value) => {
  const serial = String(value ?? "").trim();
  if (!serial) return null;
  if (serial.length > 100) throw httpError("replacement_serial must be at most 100 characters", 400);
  return serial;
};

// A registered unit can still be used as a replacement while it is unused stock: imported
// into the registry, but never raised in an RMA and never sent in any shipment.
const assertUnusedStock = async (serial, client = pool) => {
  if ((await countRmasForSerial(serial, client)) > 0) {
    throw httpError(`Replacement serial ${serial} already has an RMA — it isn't unused stock`, 409);
  }
  if ((await countShipmentsForItemSerial(serial, client)) > 0) {
    throw httpError(`Replacement serial ${serial} has already been sent in a shipment`, 409);
  }
};

// Checks a replacement unit for an RMA before anything is written.
// previousSerials: units already sent on this RMA's cancelled replacement shipments —
//   one of those (e.g. returned to sender) may be sent again; it is registered already.
// The replacement is either a serial not in the registry yet, or unused stock already in it.
// Returns { faulty }: the faulty unit's products row to copy the warranty from, or
//   null when the replacement is one of previousSerials and needs no registering.
export const checkReplacementUnit = async (rma, serial, { previousSerials = [] } = {}) => {
  if (serial === rma.product_serial) {
    throw httpError(`RMA ${rma.rma_number}: the replacement serial is the same as the faulty unit's`, 400);
  }
  if (previousSerials.includes(serial) && (await getProductBySerial(serial))) return { faulty: null };
  if (await getProductBySerial(serial)) await assertUnusedStock(serial);
  const faulty = await getProductBySerial(rma.product_serial);
  if (!faulty) {
    throw httpError(
      `RMA ${rma.rma_number}: faulty unit ${rma.product_serial} isn't registered, so its warranty can't be copied to a replacement`,
      400,
    );
  }
  return { faulty };
};

// Gives the replacement the faulty unit's warranty: same end date (warranty = grn_date +
// warranty_months). A serial not in the registry yet is registered as that model;
// invoice/dispatch details describe the original sale, so they aren't copied.
// Unused stock already in the registry keeps its own row and only takes over the warranty —
// its row is locked and re-checked first, so two RMAs can't claim the same unit at once.
export const registerReplacementUnit = async (faulty, serial, client) => {
  const { rows } = await client.query(`SELECT id FROM products WHERE serial_number = $1 FOR UPDATE`, [serial]);
  if (rows[0]) {
    await assertUnusedStock(serial, client);
    await client.query(
      `UPDATE products SET grn_date = $1, warranty_months = $2, updated_at = NOW() WHERE id = $3`,
      [faulty.grn_date, faulty.warranty_months, rows[0].id],
    );
    return;
  }
  return createProduct(
    {
      serial_number: serial,
      product_name: faulty.product_name,
      grn_date: faulty.grn_date,
      warranty_months: faulty.warranty_months,
      weight_kg: faulty.weight_kg,
      length_cm: faulty.length_cm,
      breadth_cm: faulty.breadth_cm,
      height_cm: faulty.height_cm,
    },
    client,
  );
};

// Readable error for a unique-constraint race while writing a replacement, or null
// when the error is something else
export const replacementConflict = (error) => {
  if (error.code !== "23505") return null;
  if (error.table === "products") {
    return httpError("A replacement serial was registered by someone else just now — use a different unit", 409);
  }
  if (error.constraint === "rma_shipments_one_active_outbound_item") {
    return httpError("That replacement unit is already in another shipment", 409);
  }
  if (error.constraint === "rma_shipments_one_active_outbound_per_rma") {
    return httpError("This RMA already has a replacement or return shipment on the way", 409);
  }
  return null;
};
