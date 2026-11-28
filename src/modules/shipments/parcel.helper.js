import { getProductBySerial } from "../products/product.repository.js";
import { env } from "../../config/env.js";

// The variant profile whose serial prefix matches (longest prefix first — env sorts them)
export const parcelProfileForSerial = (serial) => {
  const s = String(serial || "").toUpperCase();
  return env.PARCEL_PROFILES.find((p) => s.startsWith(p.prefix)) || null;
};

// resolveParcel(rma) → { weight_kg, length_cm, breadth_cm, height_cm } for the courier order.
// Each value is taken from, in order:
//   1. the RMA's own product row (Admin → Products) — an optional per-serial override;
//   2. the variant profile matching the serial prefix (PARCEL_PROFILES);
//   3. the SHIPMENT_DEFAULT_* environment settings.
// Couriers bill on the larger of actual and volumetric weight, so these should be the
// *packed* box, not the bare charger.
export const resolveParcel = async (rma) => {
  const product = rma?.product_serial ? await getProductBySerial(rma.product_serial) : null;
  const profile = parcelProfileForSerial(rma?.product_serial);
  const valid = (value) => {
    const n = Number(value);
    return value !== null && value !== undefined && Number.isFinite(n) && n > 0 ? n : null;
  };
  const pick = (field, fallback) => valid(product?.[field]) ?? valid(profile?.[field]) ?? fallback;
  return {
    weight_kg: pick("weight_kg", env.SHIPMENT_DEFAULT_WEIGHT_KG),
    length_cm: pick("length_cm", env.SHIPMENT_DEFAULT_LENGTH_CM),
    breadth_cm: pick("breadth_cm", env.SHIPMENT_DEFAULT_BREADTH_CM),
    height_cm: pick("height_cm", env.SHIPMENT_DEFAULT_HEIGHT_CM),
  };
};
