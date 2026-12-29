import {
  SHIPMENT_STATUS,
  SHIPMENT_DIRECTION,
  REPAIR_STATUS,
  RMA_RESOLUTION,
  RMA_STATUS,
} from "../../common/constants/status.constants.js";
import * as shipmentRepo from "./shipment.repository.js";
import { getRmaByIdOrNumber, lockRmasForUpdate, setRmaResolutionType } from "../rmas/rma.repository.js";
import { resolveReturnAddress, assertShippableAddress } from "./shipment-address.helper.js";
import { resolveWarehousePickupLocation } from "./warehouse-address.helper.js";
import { getRepairByRmaId } from "../repairs/repair.repository.js";
import { getDealerById } from "../dealers/dealer.repository.js";
import { serializeShipment } from "../rmas/rma.serializer.js";
import logger from "../../config/logger.js";
import { assertValidAddress } from "../../common/utils/address.util.js";
import { applyShipmentUpdate } from "./shipment-status.js";
import { bookCourier } from "./courier-booking.helper.js";
import { resolveParcel } from "./parcel.helper.js";
import {
  normalizeReplacementSerial,
  checkReplacementUnit,
  registerReplacementUnit,
  replacementConflict,
} from "./replacement.helper.js";
import pool from "../../config/db.js";
import { optionalText } from "../../common/utils/validation.util.js";
import { notifyShipmentUpdated } from "../notifications/notification.service.js";

// A) getAllShipments(status, direction) — admin list view
export const getAllShipments = async (status, direction, paging) => {
  const shipments = await shipmentRepo.getAllShipments(status, direction, paging);
  return shipments.map((s) => ({
    ...serializeShipment(s, s.rma_number),
    dealer: s.business_name,
  }));
};

// B) createShipment(rma_id, direction, returnAddress)
// → admin creates the OUTBOUND (return-to-dealer) shipment for an RMA. Inbound
//   shipments are only created through the pickup request flow (pickup.service.js),
//   which checks the RMA is approved and books the courier.
// → an OUTBOUND shipment (item going back to the dealer) requires the repair
//   to be finished first — either COMPLETED (fixed) or UNREPAIRABLE (still
//   goes back to the dealer, just unfixed)
// → returnAddress (OUTBOUND only): { return_address_same_as_pickup, return_address_line1/city/state/pincode }
//   — admin's choice of where to ship the repaired item back to; defaults to the original pickup address
// → replacement RMAs (resolution_type REPLACEMENT): the replacement normally ships with the
//   pickup request; this sends another one after that shipment was cancelled (lost,
//   returned to sender, wrong unit). No repair needed. replacement_serial is required —
//   a new serial (registered with the faulty unit's warranty), or a unit from one of this
//   RMA's cancelled replacement shipments being sent again.
export const createShipment = async (
  rma_id,
  direction = SHIPMENT_DIRECTION.OUTBOUND,
  returnAddress = {},
  { replacement_serial } = {},
) => {
  if (direction !== SHIPMENT_DIRECTION.OUTBOUND) {
    const error = new Error(
      direction === SHIPMENT_DIRECTION.INBOUND
        ? "Inbound shipments are created by requesting a pickup"
        : "direction must be OUTBOUND",
    );
    error.statusCode = 400;
    throw error;
  }

  const rma = await getRmaByIdOrNumber(rma_id);
  if (!rma) {
    const error = new Error("RMA not found");
    error.statusCode = 404;
    throw error;
  }

  const isReplacement = rma.resolution_type === RMA_RESOLUTION.REPLACEMENT;
  if (direction === SHIPMENT_DIRECTION.OUTBOUND && !isReplacement) {
    const repair = await getRepairByRmaId(rma.id);
    const finished =
      repair?.status === REPAIR_STATUS.COMPLETED ||
      repair?.status === REPAIR_STATUS.UNREPAIRABLE;
    if (!finished) {
      const error = new Error(
        "Cannot create outbound shipment — repair is not completed",
      );
      error.statusCode = 403;
      throw error;
    }
  }

  let replacementSerial = null;
  let faulty = null; // set when the replacement still has to be registered as a product
  if (isReplacement) {
    replacementSerial = normalizeReplacementSerial(replacement_serial);
    if (!replacementSerial) {
      const error = new Error("replacement_serial is required — this RMA is resolved by sending a replacement");
      error.statusCode = 400;
      throw error;
    }
    const previousSerials = (await shipmentRepo.getShipmentsByRmaId(rma.id))
      .filter((s) => s.direction === SHIPMENT_DIRECTION.OUTBOUND && s.status === SHIPMENT_STATUS.CANCELLED)
      .map((s) => s.item_serial);
    ({ faulty } = await checkReplacementUnit(rma, replacementSerial, { previousSerials }));
  }

  // A manually entered return address must be shippable before we create anything
  if (direction === SHIPMENT_DIRECTION.OUTBOUND && returnAddress.return_address_same_as_pickup === false) {
    assertValidAddress(
      {
        address_line1: returnAddress.return_address_line1,
        city: returnAddress.return_address_city,
        state: returnAddress.return_address_state,
        pincode: returnAddress.return_address_pincode,
      },
      { fields: ["address_line1", "city", "state", "pincode"], label: "return" },
    );
  }

  const existingShipment = await shipmentRepo.getActiveShipmentByRmaId(
    rma.id,
    direction,
  );
  if (existingShipment) {
    const error = new Error(
      `RMA already has an active ${direction.toLowerCase()} shipment`,
    );
    error.statusCode = 409;
    throw error;
  }

  let shipment;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (faulty) await registerReplacementUnit(faulty, replacementSerial, client);
    shipment = await shipmentRepo.createShipment(
      rma.id,
      direction,
      returnAddress,
      replacementSerial ?? rma.product_serial,
      client,
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    const replacementError = replacementConflict(error);
    if (replacementError) throw replacementError;
    if (error.code === "23505") {
      const conflict = new Error(
        `RMA already has an active ${direction.toLowerCase()} shipment`,
      );
      conflict.statusCode = 409;
      throw conflict;
    }
    throw error;
  } finally {
    client.release();
  }

  // Awaited (unlike the inbound batch path) — Ship Back is a single admin
  // action, so the admin should see the real courier outcome (scheduled, or a
  // pickup_error to retry) in the response. The shipment row itself is never
  // rolled back on failure — only the courier booking can fail/retry.
  try {
    return await bookOutbound(rma, shipment);
  } catch (error) {
    logger.error(`Outbound courier booking failed for shipment ${shipment.id}: ${error.message}`);
    return shipmentRepo.getShipmentById(shipment.id);
  }
};

// B-2) recordManualReplacement(rma_id, { replacement_serial, courier_name, tracking_number, already_delivered }) — admin
// A replacement charger sent outside the system. Registers it with the faulty unit's warranty,
// marks the RMA as resolved by replacement and records the outbound shipment — the same trail
// a replacement sent through the system leaves, so lists, products and labels pick it up.
//   already_delivered → handed over: recorded as DELIVERED now (carrier "Manual" unless named)
//   otherwise         → sent with an outside courier (courier_name required, tracking optional):
//                       recorded as IN_TRANSIT; marked DELIVERED later from the Shipments page
export const recordManualReplacement = async (
  rma_id,
  { replacement_serial, courier_name, tracking_number, already_delivered = false } = {},
) => {
  const rma = await getRmaByIdOrNumber(rma_id);
  if (!rma) {
    const error = new Error("RMA not found");
    error.statusCode = 404;
    throw error;
  }
  if (rma.status !== RMA_STATUS.APPROVED) {
    const error = new Error(`RMA ${rma.rma_number} is not approved (status: ${rma.status})`);
    error.statusCode = 400;
    throw error;
  }

  const serial = normalizeReplacementSerial(replacement_serial);
  if (!serial) {
    const error = new Error("replacement_serial is required");
    error.statusCode = 400;
    throw error;
  }

  const delivered = already_delivered === true || already_delivered === "true";
  const carrier = optionalText(courier_name, "courier_name", 100);
  const tracking = optionalText(tracking_number, "tracking_number", 100);
  if (!delivered && !carrier) {
    const error = new Error("courier_name is required unless the replacement was already delivered");
    error.statusCode = 400;
    throw error;
  }

  // A replacement on its way / delivered, or the repaired unit shipped back, already settles the RMA
  const outbound = await shipmentRepo.getActiveShipmentByRmaId(rma.id, SHIPMENT_DIRECTION.OUTBOUND);
  if (outbound) {
    const error = new Error(
      outbound.item_serial && outbound.item_serial !== rma.product_serial
        ? `RMA ${rma.rma_number} already has a replacement (${outbound.item_serial})`
        : `RMA ${rma.rma_number} already has a return shipment for the dealer's unit`,
    );
    error.statusCode = 409;
    throw error;
  }

  // A unit sent on one of this RMA's cancelled replacement shipments is registered already
  const previousSerials = (await shipmentRepo.getShipmentsByRmaId(rma.id))
    .filter((s) => s.direction === SHIPMENT_DIRECTION.OUTBOUND && s.status === SHIPMENT_STATUS.CANCELLED)
    .map((s) => s.item_serial);
  const { faulty } = await checkReplacementUnit(rma, serial, { previousSerials });

  const client = await pool.connect();
  let shipment;
  try {
    await client.query("BEGIN");
    // re-check under the lock: a pickup approval/cancel or another admin may have just acted
    const [locked] = await lockRmasForUpdate([rma.id], client);
    if (locked?.status !== RMA_STATUS.APPROVED) {
      const error = new Error(`RMA ${rma.rma_number} is no longer approved`);
      error.statusCode = 409;
      throw error;
    }
    if (faulty) await registerReplacementUnit(faulty, serial, client);
    await setRmaResolutionType(rma.id, RMA_RESOLUTION.REPLACEMENT, client);
    shipment = await shipmentRepo.createManualReplacementShipment(
      rma.id,
      serial,
      { carrier: carrier || "Manual", tracking_number: tracking || null, delivered },
      client,
    );
    await shipmentRepo.insertShipmentStatusHistory(shipment.id, shipment.status, client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    const replacementError = replacementConflict(error);
    if (replacementError) throw replacementError;
    throw error;
  } finally {
    client.release();
  }

  logger.info(
    `Manual replacement recorded for ${rma.rma_number}: ${rma.product_serial} → ${serial} (${shipment.status}, ${shipment.carrier})`,
  );
  // tell the dealer it's on its way (or delivered) — best-effort, the record is already saved
  await Promise.resolve()
    // rma was read before it was switched to REPLACEMENT — the notice must say "replacement (serial)"
    .then(() => notifyShipmentUpdated({ ...rma, resolution_type: RMA_RESOLUTION.REPLACEMENT }, shipment))
    .catch((error) => logger.error(`Replacement notification failed for ${rma.rma_number}: ${error.message}`));
  return serializeShipment(shipment, rma.rma_number);
};

// Helper: books the outbound courier — picks up from our fixed warehouse
// location and delivers to the shipment's chosen return address (same as
// pickup, or the admin-entered override — see resolveReturnAddress).
// See bookCourier for the order → AWB → pickup steps and how failures are stored.
export const bookOutbound = (rma, shipment) =>
  bookCourier(shipment, async ({ refreshPickupLocation } = {}) => {
    const dealer = await getDealerById(rma.dealer_id);
    const customer = assertShippableAddress(resolveReturnAddress(dealer, rma, shipment), { source: "return" });
    const pickup_location = await resolveWarehousePickupLocation({ refresh: refreshPickupLocation });
    return { pickup_location, customer, parcel: await resolveParcel(rma) };
  });

// H) retryOutboundShipment(shipment_id)
// → admin retries Shiprocket registration for an outbound shipment that
//   never got scheduled (no order, no AWB, or the pickup wasn't booked). Mirrors
//   pickup.service.js's retryPickupForShipment for the inbound leg. Throws on an
//   unexpected failure (unlike the best-effort creation path) so the admin sees why.
export const retryOutboundShipment = async (shipment_id) => {
  const shipment = await shipmentRepo.getShipmentById(shipment_id);
  if (!shipment) {
    const error = new Error("Shipment not found");
    error.statusCode = 404;
    throw error;
  }
  if (shipment.direction !== SHIPMENT_DIRECTION.OUTBOUND) {
    const error = new Error("Only outbound (return) shipments can be retried");
    error.statusCode = 400;
    throw error;
  }
  if (shipment.status !== SHIPMENT_STATUS.NOT_SHIPPED) {
    const error = new Error(`This shipment is already ${shipment.status.toLowerCase().replace(/_/g, " ")}`);
    error.statusCode = 409;
    throw error;
  }

  const rma = await getRmaByIdOrNumber(shipment.rma_id);
  if (!rma) {
    const error = new Error("RMA not found");
    error.statusCode = 404;
    throw error;
  }

  return bookOutbound(rma, shipment);
};

// C) getShipmentsByRmaId(rma_id)
// → returns all shipments (inbound + outbound) tracked for an RMA
export const getShipmentsByRmaId = async (rma_id) => {
  return shipmentRepo.getShipmentsByRmaId(rma_id);
};

// C2) getShipmentsByRmaIdWithHistory(rma_id)
// → same as above, but each shipment also carries its full status_history
//   timeline (for the RMA detail page's Status History tab)
export const getShipmentsByRmaIdWithHistory = async (rma_id) => {
  const shipments = await shipmentRepo.getShipmentsByRmaId(rma_id);
  return Promise.all(
    shipments.map(async (shipment) => ({
      ...shipment,
      status_history: await shipmentRepo.getShipmentStatusHistory(shipment.id),
    })),
  );
};

// D) updateShipmentStatus(id, fields)
// → admin edits carrier/tracking/status by hand (e.g. a courier booked outside
//   Shiprocket, or a missed webhook). Goes through applyShipmentUpdate, so the
//   same transition rules, history, repair auto-creation and dealer notification
//   apply as for webhook updates. Cancelling has its own endpoint, because it
//   must also cancel the courier order.
export const updateShipmentStatus = async (id, { carrier, tracking_number, status } = {}) => {
  if (status !== undefined && status !== null && status !== "") {
    if (!Object.values(SHIPMENT_STATUS).includes(status)) {
      const error = new Error(`Invalid shipment status: ${status}`);
      error.statusCode = 400;
      throw error;
    }
    if (status === SHIPMENT_STATUS.CANCELLED) {
      const error = new Error("Use Cancel on the shipment to cancel it");
      error.statusCode = 400;
      throw error;
    }
  }
  const clean = (v, max) => {
    if (v === undefined || v === null) return undefined;
    const t = String(v).trim();
    if (t.length > max) {
      const error = new Error(`Value is too long (max ${max} characters)`);
      error.statusCode = 400;
      throw error;
    }
    return t || undefined;
  };
  return applyShipmentUpdate(id, {
    carrier: clean(carrier, 100),
    tracking_number: clean(tracking_number, 100),
    status: status || undefined,
  });
};

const MILESTONE_ORDER = [
  { status: SHIPMENT_STATUS.PICKED_UP, label: "Picked Up" },
  { status: SHIPMENT_STATUS.IN_TRANSIT, label: "In Transit" },
  { status: SHIPMENT_STATUS.OUT_FOR_DELIVERY, label: "Out for Delivery" },
  { status: SHIPMENT_STATUS.DELIVERED, label: "Delivered" },
];

const buildMilestones = (shipment) => {
  const reachedIndex = MILESTONE_ORDER.findIndex(
    (m) => m.status === shipment.status,
  );
  return [
    { label: "Pickup Scheduled", date: null, done: true },
    ...MILESTONE_ORDER.map((m, i) => ({
      label: m.label,
      date:
        m.status === SHIPMENT_STATUS.DELIVERED
          ? shipment.delivered_at
          : shipment.shipped_at,
      done: reachedIndex >= 0 && i <= reachedIndex,
    })),
  ];
};

// E) getMyShipments(dealer_id)
// → all shipments across every RMA belonging to the dealer, for the shipments list page
export const getMyShipments = async (dealer_id, paging) => {
  const shipments = await shipmentRepo.getShipmentsByDealerId(dealer_id, paging);
  return shipments.map((s) => serializeShipment(s, s.rma_number));
};

// F) trackShipmentByNumber(dealer_id, tracking_number)
// → dealer looks up one of their own shipments by tracking number, with a milestone timeline
export const trackShipmentByNumber = async (dealer_id, tracking_number) => {
  const shipment = await shipmentRepo.getShipmentByTrackingNumber(
    dealer_id,
    tracking_number,
  );
  if (!shipment) {
    const error = new Error("Shipment not found");
    error.statusCode = 404;
    throw error;
  }
  const inbound = shipment.direction === SHIPMENT_DIRECTION.INBOUND;
  return {
    ...serializeShipment(shipment, shipment.rma_number),
    from: inbound ? "Your pickup address" : "AEIDTH service centre",
    to: inbound ? "AEIDTH service centre" : "Your return address",
    milestones: buildMilestones(shipment),
  };
};
