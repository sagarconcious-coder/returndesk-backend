import { getProductBySerial, createProduct } from "../products/product.repository.js";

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

// Checks a replacement unit for an RMA before anything is written.
// previousSerials: units already sent on this RMA's cancelled replacement shipments —
//   one of those (e.g. returned to sender) may be sent again; it is registered already.
// Returns { faulty }: the faulty unit's products row to copy the warranty from, or
//   null when the replacement is one of previousSerials and needs no registering.
export const checkReplacementUnit = async (rma, serial, { previousSerials = [] } = {}) => {
  if (serial === rma.product_serial) {
    throw httpError(`RMA ${rma.rma_number}: the replacement serial is the same as the faulty unit's`, 400);
  }
  if (await getProductBySerial(serial)) {
    if (previousSerials.includes(serial)) return { faulty: null };
    throw httpError(`Replacement serial ${serial} is already registered`, 409);
  }
  const faulty = await getProductBySerial(rma.product_serial);
  if (!faulty) {
    throw httpError(
      `RMA ${rma.rma_number}: faulty unit ${rma.product_serial} isn't registered, so its warranty can't be copied to a replacement`,
      400,
    );
  }
  return { faulty };
};

// Registers the replacement as a product with the faulty unit's warranty: same model,
// same end date (warranty = grn_date + warranty_months). Invoice/dispatch details
// describe the original sale, so they aren't copied.
export const registerReplacementUnit = (faulty, serial, client) =>
  createProduct(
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
