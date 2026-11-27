import { getProductBySerial } from "../products/product.repository.js";
import { env } from "../../config/env.js";

// resolveParcel(rma) → { weight_kg, length_cm, breadth_cm, height_cm } for the courier order.
// Uses the size registered on the RMA's product (Admin → Products); any value not set
// there falls back to the SHIPMENT_DEFAULT_* environment settings.
// Couriers bill on the larger of actual and volumetric weight, so these should be the
// *packed* box, not the bare charger.
export const resolveParcel = async (rma) => {
  const product = rma?.product_serial ? await getProductBySerial(rma.product_serial) : null;
  const pick = (value, fallback) => {
    const n = Number(value);
    return value !== null && value !== undefined && Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    weight_kg: pick(product?.weight_kg, env.SHIPMENT_DEFAULT_WEIGHT_KG),
    length_cm: pick(product?.length_cm, env.SHIPMENT_DEFAULT_LENGTH_CM),
    breadth_cm: pick(product?.breadth_cm, env.SHIPMENT_DEFAULT_BREADTH_CM),
    height_cm: pick(product?.height_cm, env.SHIPMENT_DEFAULT_HEIGHT_CM),
  };
};
