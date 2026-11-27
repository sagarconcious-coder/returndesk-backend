import { SHIPMENT_STATUS } from "../../common/constants/status.constants.js";
import {
  createOrder as createShiprocketOrder,
  assignAwb,
  generatePickup,
  describeShiprocketError,
} from "../../common/services/shiprocket.service.js";
import {
  getShipmentById,
  setShipmentShiprocketInfo,
  setShipmentPickupError,
  setShipmentPickupBooked,
} from "./shipment.repository.js";
import { applyShipmentUpdate } from "./shipment-status.js";
import { shippingErrorMessage } from "./shipment-address.helper.js";
import logger from "../../config/logger.js";

// bookCourier(shipment, buildOrder)
// → takes a shipment (either direction) through Shiprocket's three steps:
//     1. create the order       (skipped if shiprocket_shipment_id is already stored)
//     2. assign a courier / AWB (skipped if awb_code is already stored)
//     3. book the pickup        (skipped if pickup_generated_at is already stored)
//   and only then marks it SCHEDULED. Every step is persisted as it succeeds, so a
//   retry resumes where the last attempt stopped instead of creating duplicates.
//
//   buildOrder: async () => ({ pickup_location, customer, parcel }) — only called when the
//   order doesn't exist yet (it may register a Shiprocket pickup location).
//
//   A courier *refusal* (no AWB, pickup not booked) is stored as pickup_error and the
//   shipment stays NOT_SHIPPED for a retry. An unexpected failure (bad address,
//   Shiprocket down) is also stored, then thrown with a statusCode for the caller.
//   Returns the fresh shipment row.
export const bookCourier = async (shipment, buildOrder) => {
  const fail = async (message) => {
    logger.warn(`Courier booking for shipment ${shipment.id} incomplete: ${message}`);
    await setShipmentPickupError(shipment.id, message);
    return getShipmentById(shipment.id);
  };

  try {
    let shiprocketShipmentId = shipment.shiprocket_shipment_id;
    if (!shiprocketShipmentId) {
      const { pickup_location, customer, parcel } = await buildOrder();
      const order = await createShiprocketOrder({ pickup_location, order_id: shipment.id, customer, parcel });
      await setShipmentShiprocketInfo(shipment.id, {
        shiprocket_shipment_id: order.shipment_id,
        shiprocket_order_id: order.order_id,
      });
      shiprocketShipmentId = order.shipment_id;
    }

    if (!shipment.awb_code) {
      const awb = await assignAwb(shiprocketShipmentId);
      if (!awb.awb_code) return fail(awb.error || "Shiprocket did not assign a courier/AWB");
      await setShipmentShiprocketInfo(shipment.id, { awb_code: awb.awb_code, courier_name: awb.courier_name });
    }

    if (!shipment.pickup_generated_at) {
      const pickup = await generatePickup(shiprocketShipmentId);
      if (pickup.error) return fail(`Courier assigned, but the pickup could not be booked: ${pickup.error}`);
      await setShipmentPickupBooked(shipment.id, { token: pickup.token, scheduled_for: pickup.scheduled_for });
    }

    return await applyShipmentUpdate(shipment.id, { status: SHIPMENT_STATUS.SCHEDULED }, { clearPickupError: true });
  } catch (error) {
    // A webhook may have moved the shipment past SCHEDULED in the meantime — that's fine
    if (error.statusCode === 409) return getShipmentById(shipment.id);

    const message = shippingErrorMessage(error, describeShiprocketError);
    logger.error(`Courier booking failed for shipment ${shipment.id}: ${message}`);
    await setShipmentPickupError(shipment.id, message).catch(() => {});
    const surfaced = new Error(message);
    surfaced.statusCode = error.statusCode || 502; // courier-side failure → 502, not a generic 500
    throw surfaced;
  }
};
