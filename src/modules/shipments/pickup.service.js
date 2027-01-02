import {
  SHIPMENT_STATUS,
  SHIPMENT_DIRECTION,
  RMA_STATUS,
  RMA_RESOLUTION,
} from "../../common/constants/status.constants.js";
import { createPickupRequest, getRmasAwaitingPickup, syncPickupRequestStatus } from "./pickup.repository.js";
import {
  createShipmentForPickup,
  createReplacementShipment,
  getInboundShipmentByRmaId,
  getShipmentById,
  getShipmentByAwb,
  setShipmentCourierStatus,
} from "./shipment.repository.js";
import { getRmaByIdOrNumber, lockRmasForUpdate, setRmaResolutionType } from "../rmas/rma.repository.js";
import { bookOutbound } from "./shipment.service.js";
import {
  normalizeReplacementSerial,
  checkReplacementUnit,
  registerReplacementUnit,
  replacementConflict,
} from "./replacement.helper.js";
import { getDealerById } from "../dealers/dealer.repository.js";
import {
  resolvePickupAddress,
  resolveShiprocketPickupLocation,
  assertShippableAddress,
} from "./shipment-address.helper.js";
import { getWarehouseAddress } from "./warehouse-address.helper.js";
import { resolveParcel } from "./parcel.helper.js";
import {
  cancelOrder as cancelShiprocketOrder,
  describeShiprocketError,
} from "../../common/services/shiprocket.service.js";
import {
  applyShipmentUpdate,
  isBehind,
  recordOutForPickup,
  CANCELLABLE_STATUSES,
  OUT_FOR_PICKUP,
} from "./shipment-status.js";
import { bookCourier } from "./courier-booking.helper.js";
import logger from "../../config/logger.js";
import pool from "../../config/db.js";

// A0) getPickupQueueByDealer()
// → approved RMAs with no active pickup, grouped one entry per dealer, so the
//   admin can select several RMAs of the same dealer and request one pickup.
export const getPickupQueueByDealer = async () => {
  const groups = new Map();
  for (const row of await getRmasAwaitingPickup()) {
    if (!groups.has(row.dealer_id)) {
      groups.set(row.dealer_id, {
        dealer: {
          id: row.dealer_id,
          name: row.full_name,
          business_name: row.business_name,
          mobile: row.mobile,
          address_line1: row.dealer_address_line1,
          city: row.dealer_city,
          pincode: row.dealer_pincode,
        },
        rmas: [],
      });
    }
    groups.get(row.dealer_id).rmas.push({
      id: row.id,
      rma_number: row.rma_number,
      product: row.product_name,
      serial_number: row.product_serial,
      // REPLACEMENT: its replacement was already sent (the first pickup was cancelled) —
      // the queue then offers a plain pickup only
      resolution_type: row.resolution_type,
      pickup_same_as_profile: row.pickup_same_as_profile,
      pickup_address: row.pickup_same_as_profile
        ? null
        : [row.pickup_address_line1, row.pickup_city, row.pickup_pincode].filter(Boolean).join(", "),
      created_at: row.created_at,
    });
  }
  return [...groups.values()];
};

const httpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

// A) requestPickupForRmas(rma_ids)
// → admin selects one or more APPROVED RMAs (same dealer) and requests a
//   courier pickup for all of them at once
// → each entry is an RMA id/number (repair), or { rma_id, replacement_serial } to send
//   a new charger at the same time: the replacement is registered as a product with the
//   faulty unit's warranty (same grn_date + warranty_months) and gets its own OUTBOUND
//   shipment, booked alongside the pickup
export const requestPickupForRmas = async (rma_ids) => {
  if (!Array.isArray(rma_ids) || rma_ids.length === 0) {
    const error = new Error("rma_ids must be non empty array");
    error.statusCode = 400;
    throw error;
  }

  const items = rma_ids.map((entry) =>
    entry && typeof entry === "object"
      ? { rma_id: entry.rma_id, replacement_serial: normalizeReplacementSerial(entry.replacement_serial) }
      : { rma_id: entry, replacement_serial: null },
  );

  const replacementSerials = items.map((i) => i.replacement_serial).filter(Boolean);
  const duplicateSerial = replacementSerials.find((s, i) => replacementSerials.indexOf(s) !== i);
  if (duplicateSerial) throw httpError(`Replacement serial ${duplicateSerial} is used for more than one RMA`, 400);

  const rmas = await Promise.all(items.map((i) => getRmaByIdOrNumber(i.rma_id)));

  const missingIndex = rmas.findIndex((rma) => !rma);
  if (missingIndex !== -1) {
    const error = new Error(`RMA not found: ${items[missingIndex].rma_id}`);
    error.statusCode = 404;
    throw error;
  }

  // rma.id → replacement serial, for the RMAs getting a replacement
  const replacementOf = new Map(
    rmas.map((rma, i) => [rma.id, items[i].replacement_serial]).filter(([, serial]) => serial),
  );
  if (new Set(rmas.map((r) => r.id)).size !== rmas.length) {
    throw httpError("The same RMA is selected more than once", 400);
  }

  const dealerIds = new Set(rmas.map((rma) => rma.dealer_id));
  if (dealerIds.size > 1) {
    const error = new Error("All selected RMAs must belong to the same dealer");
    error.statusCode = 400;
    throw error;
  }

  const notApproved = rmas.find((rma) => rma.status !== RMA_STATUS.APPROVED);
  if (notApproved) {
    const error = new Error(
      `RMA ${notApproved.rma_number} is not approved (status: ${notApproved.status})`,
    );
    error.statusCode = 400;
    throw error;
  }

  const existingShipments = await Promise.all(
    rmas.map((rma) => getInboundShipmentByRmaId(rma.id)),
  );
  const alreadyRequestedIndex = existingShipments.findIndex(Boolean);
  if (alreadyRequestedIndex !== -1) {
    const error = new Error(
      `RMA ${rmas[alreadyRequestedIndex].rma_number} already has a pickup requested`,
    );
    error.statusCode = 409;
    throw error;
  }

  // Replacements: the faulty unit must be registered (its warranty is copied) and the
  // replacement must be a fresh serial, registered here.
  // rma.id → the faulty unit's products row
  const faultyProducts = new Map();
  for (const rma of rmas) {
    const replacementSerial = replacementOf.get(rma.id);
    if (!replacementSerial) continue;

    // A re-requested pickup (after the first was cancelled) on a replacement RMA: its
    // replacement was already sent — a new one is sent from the RMA page instead
    if (rma.resolution_type === RMA_RESOLUTION.REPLACEMENT) {
      throw httpError(
        `RMA ${rma.rma_number} already has a replacement — request the pickup without one, or use Send Replacement on the RMA`,
        409,
      );
    }
    const { faulty } = await checkReplacementUnit(rma, replacementSerial);
    faultyProducts.set(rma.id, faulty);
  }

  const dealer_id = rmas[0].dealer_id;
  const client = await pool.connect();
  let pickupRequest;
  let shipments;
  let replacementShipments;
  try {
    await client.query("BEGIN");
    // Re-check under a row lock: the dealer may have cancelled since the check above
    const locked = await lockRmasForUpdate(rmas.map((r) => r.id), client);
    const noLongerApproved = locked.find((r) => r.status !== RMA_STATUS.APPROVED);
    if (noLongerApproved) {
      const error = new Error(`RMA ${noLongerApproved.rma_number} is no longer approved (status: ${noLongerApproved.status})`);
      error.statusCode = 409;
      throw error;
    }
    pickupRequest = await createPickupRequest(dealer_id, client);

    // shipments, paired with the RMA each one belongs to (each RMA may have its own pickup address)
    shipments = [];
    replacementShipments = [];
    for (const rma of rmas) {
      const shipment = await createShipmentForPickup(rma.id, pickupRequest.id, rma.product_serial, client);
      shipments.push({ shipment, rma });

      const replacementSerial = replacementOf.get(rma.id);
      if (!replacementSerial) continue;

      await registerReplacementUnit(faultyProducts.get(rma.id), replacementSerial, client);
      await setRmaResolutionType(rma.id, RMA_RESOLUTION.REPLACEMENT, client);
      const replacement = await createReplacementShipment(rma.id, replacementSerial, client);
      replacementShipments.push({ shipment: replacement, rma });
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    const replacementError = replacementConflict(error);
    if (replacementError) throw replacementError;
    if (error.code === "23505") {
      const conflict = new Error(
        "One or more selected RMAs already have a pickup requested",
      );
      conflict.statusCode = 409;
      throw conflict;
    }
    throw error;
  } finally {
    client.release();
  }

  // Shiprocket registration/order-creation happens after commit — it's an
  // external network call and best-effort: the pickup request and shipment
  // rows are already durably created, so a Shiprocket failure here must not
  // roll back or fail the admin's pickup request.
  await createInboundOrdersForBatch(pickupRequest, shipments);
  await syncPickupRequestStatus(pickupRequest.id).catch(() => {});
  await createReplacementOrdersForBatch(replacementShipments);

  // Re-fetch — the batch helpers update awb_code/pickup_error in the DB via
  // shipment.id, not on these in-memory objects, so the admin's
  // response needs a fresh read to reflect whether Shiprocket actually
  // succeeded (used by the frontend to show a real success/failure message).
  const finalShipments = await Promise.all(
    shipments.map((s) => getShipmentById(s.shipment.id)),
  );
  const finalReplacementShipments = await Promise.all(
    replacementShipments.map((s) => getShipmentById(s.shipment.id)),
  );

  return { pickupRequest, shipments: finalShipments, replacementShipments: finalReplacementShipments };
};

// B) retryPickupForShipment(shipment_id)
// → admin retries courier booking for an inbound shipment that was created
//   (via requestPickupForRmas) but never got scheduled — e.g. Shiprocket was down,
//   credentials were wrong, the pincode was invalid, or no courier was available.
//   Resumes from the step that failed (order → AWB → pickup); creates no new rows.
//   Throws on an unexpected failure so the admin sees the real reason.
export const retryPickupForShipment = async (shipment_id) => {
  const shipment = await getShipmentById(shipment_id);
  if (!shipment) {
    const error = new Error("Shipment not found");
    error.statusCode = 404;
    throw error;
  }
  if (shipment.direction !== SHIPMENT_DIRECTION.INBOUND) {
    const error = new Error("Only inbound (pickup) shipments can be retried");
    error.statusCode = 400;
    throw error;
  }
  if (shipment.status !== SHIPMENT_STATUS.NOT_SHIPPED) {
    const error = new Error(`This pickup is already ${shipment.status.toLowerCase().replace(/_/g, " ")}`);
    error.statusCode = 409;
    throw error;
  }

  const rma = await getRmaByIdOrNumber(shipment.rma_id);
  if (!rma) {
    const error = new Error("RMA not found");
    error.statusCode = 404;
    throw error;
  }

  const result = await bookInbound(rma, shipment);
  if (shipment.pickup_request_id) await syncPickupRequestStatus(shipment.pickup_request_id).catch(() => {});
  return result;
};

// C) cancelPickupForShipment(shipment_id)  (route: POST /:id/cancel-pickup)
// → admin calls off a shipment in either direction that was created by mistake,
//   is no longer needed, or failed delivery / came back to sender. Cancels the
//   Shiprocket order (if one exists and the parcel isn't already with the courier)
//   and marks the shipment CANCELLED. The RMA itself is untouched, and a cancelled
//   shipment no longer blocks creating a fresh one for the same RMA
//   (see the partial unique indexes on rma_shipments).
export const cancelPickupForShipment = async (shipment_id) => {
  const shipment = await getShipmentById(shipment_id);
  if (!shipment) {
    const error = new Error("Shipment not found");
    error.statusCode = 404;
    throw error;
  }
  if (!CANCELLABLE_STATUSES.includes(shipment.status)) {
    const error = new Error(`Cannot cancel — shipment status is already ${shipment.status}`);
    error.statusCode = 409;
    throw error;
  }

  // After a failed delivery the courier order is already closed / returning — nothing to cancel there
  if (shipment.shiprocket_order_id && shipment.status !== SHIPMENT_STATUS.FAILED_DELIVERY) {
    try {
      await cancelShiprocketOrder(shipment.shiprocket_order_id);
    } catch (error) {
      const message = describeShiprocketError(error, "Shiprocket cancel request failed");
      const wrapped = new Error(`Failed to cancel Shiprocket order: ${message}`);
      wrapped.statusCode = 502;
      throw wrapped;
    }
  }

  // Locked + transition-checked: if the courier picked it up a moment ago, this is a 409
  const cancelled = await applyShipmentUpdate(
    shipment_id,
    { status: SHIPMENT_STATUS.CANCELLED },
    { clearPickupError: true },
  );
  if (shipment.pickup_request_id) await syncPickupRequestStatus(shipment.pickup_request_id).catch(() => {});
  return cancelled;
};

// Helper: books the inbound courier — picks up from this RMA's pickup address
// (dealer's profile, or the RMA's own address) and delivers to the Aeidth warehouse.
// See bookCourier for the order → AWB → pickup steps and how failures are stored.
const bookInbound = (rma, shipment) =>
  bookCourier(shipment, async ({ refreshPickupLocation } = {}) => {
    const dealer = await getDealerById(rma.dealer_id);
    const address = assertShippableAddress(resolvePickupAddress(dealer, rma), {
      source: rma.pickup_same_as_profile ? "profile" : "rma",
    });
    const pickup_location = await resolveShiprocketPickupLocation(dealer, rma, address, { refresh: refreshPickupLocation });
    return { pickup_location, customer: getWarehouseAddress(), parcel: await resolveParcel(rma) };
  });

// For each { shipment, rma } pair — independently. Each RMA's outcome is
// independent: one succeeding or failing has no effect on the others.
// Best-effort — logs and swallows errors per-shipment so one Shiprocket
// failure doesn't block the rest of the batch or the admin's pickup request
// (bookCourier has already stored the reason as pickup_error).
const createInboundOrdersForBatch = async (pickupRequest, shipments) => {
  for (const { shipment, rma } of shipments) {
    try {
      await bookInbound(rma, shipment);
    } catch (error) {
      logger.error(
        `Courier booking failed for RMA ${rma.rma_number} (pickup request ${pickupRequest.id}): ${error.message}`,
      );
    }
  }
};

// Same as above for replacement units (warehouse → dealer), booked through the normal
// ship-back path. Best-effort: a failure is stored as pickup_error and retried from
// the Shipments tab.
const createReplacementOrdersForBatch = async (shipments) => {
  for (const { shipment, rma } of shipments) {
    try {
      await bookOutbound(rma, shipment);
    } catch (error) {
      logger.error(`Replacement courier booking failed for RMA ${rma.rma_number}: ${error.message}`);
    }
  }
};

// Maps Shiprocket's "current_status" webhook text to our SHIPMENT_STATUS.
// Return-to-origin, lost and damaged parcels all become FAILED_DELIVERY so the
// admin sees them and can cancel + re-request; the courier's exact wording is kept
// in courier_status. Statuses not listed (e.g. "PICKUP EXCEPTION") only update
// courier_status and leave our status alone.
const SHIPROCKET_STATUS_MAP = {
  "PICKUP SCHEDULED": SHIPMENT_STATUS.SCHEDULED,
  "PICKUP GENERATED": SHIPMENT_STATUS.SCHEDULED,
  "PICKUP QUEUED": SHIPMENT_STATUS.SCHEDULED,
  "OUT FOR PICKUP": SHIPMENT_STATUS.SCHEDULED,
  "PICKED UP": SHIPMENT_STATUS.PICKED_UP,
  SHIPPED: SHIPMENT_STATUS.IN_TRANSIT,
  "IN TRANSIT": SHIPMENT_STATUS.IN_TRANSIT,
  "REACHED AT DESTINATION HUB": SHIPMENT_STATUS.IN_TRANSIT,
  MISROUTED: SHIPMENT_STATUS.IN_TRANSIT,
  "OUT FOR DELIVERY": SHIPMENT_STATUS.OUT_FOR_DELIVERY,
  DELIVERED: SHIPMENT_STATUS.DELIVERED,
  UNDELIVERED: SHIPMENT_STATUS.FAILED_DELIVERY,
  "DELIVERY FAILED": SHIPMENT_STATUS.FAILED_DELIVERY,
  "RTO INITIATED": SHIPMENT_STATUS.FAILED_DELIVERY,
  "RTO IN TRANSIT": SHIPMENT_STATUS.FAILED_DELIVERY,
  "RTO DELIVERED": SHIPMENT_STATUS.FAILED_DELIVERY,
  LOST: SHIPMENT_STATUS.FAILED_DELIVERY,
  DAMAGED: SHIPMENT_STATUS.FAILED_DELIVERY,
  DESTROYED: SHIPMENT_STATUS.FAILED_DELIVERY,
  CANCELED: SHIPMENT_STATUS.CANCELLED,
  CANCELLED: SHIPMENT_STATUS.CANCELLED,
};

// The courier's reason for its latest update, from the newest scan's activity text —
// e.g. { activity: "Pickup Exception - Incomplete Address/vendor Shifted" } →
// "Incomplete Address/vendor Shifted". The status words themselves are dropped, and a
// scan that only repeats the status gives null.
export const courierRemarkFromPayload = (payload, rawStatus) => {
  const scans = Array.isArray(payload?.scans) ? payload.scans.filter((s) => s && typeof s === "object") : [];
  const time = (s) => {
    const t = Date.parse(String(s.date || s.updated_time || "").replace(" ", "T"));
    return Number.isNaN(t) ? null : t;
  };
  // newest by date; scans without a usable date fall back to their order (last = newest)
  const newest = scans.reduce(
    (best, s, i) => {
      const t = time(s);
      return best === null || (t ?? -Infinity) > (best.t ?? -Infinity) || (t === null && best.t === null && i > best.i)
        ? { s, t, i }
        : best;
    },
    null,
  )?.s;
  let text = String(newest?.activity || payload?.remark || payload?.remarks || "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const norm = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const status = norm(rawStatus);
  // "Pickup Exception - reason" / "PICKUP EXCEPTION: reason" → "reason"
  if (status && norm(text).startsWith(status)) {
    const rest = text.replace(/^[^-:–]*?[-:–]\s*/, "");
    text = rest !== text && norm(rest) ? rest.trim() : "";
  }
  if (!text || norm(text) === status) return null;
  return text.slice(0, 255);
};

// D) handleShiprocketTrackingWebhook(payload)
// → called by the webhook route whenever Shiprocket pushes a courier status
//   update. Looks the shipment up by AWB (Shiprocket doesn't know our
//   internal shipment id), records the courier's raw status text, and if it
//   maps to one of ours applies it through applyShipmentUpdate — the same
//   locked, transition-checked path admin edits use.
export const handleShiprocketTrackingWebhook = async (payload) => {
  const awb_code = payload?.awb || payload?.awb_code;
  const rawStatus = String(payload?.current_status || payload?.shipment_status || "").trim();
  const shiprocketStatus = rawStatus.toUpperCase().replace(/\s+/g, " ");

  if (!awb_code) {
    logger.warn(`Shiprocket webhook received with no AWB: ${JSON.stringify(payload)}`);
    return { handled: false, reason: "missing_awb" };
  }

  const shipment = await getShipmentByAwb(String(awb_code));
  if (!shipment) {
    logger.warn(`Shiprocket webhook for unknown AWB ${awb_code} — no matching shipment`);
    return { handled: false, reason: "shipment_not_found" };
  }

  const mappedStatus = SHIPROCKET_STATUS_MAP[shiprocketStatus];
  // The wording is shown to admins and dealers, so a late update for an earlier step
  // must not replace the newer one
  const remark = courierRemarkFromPayload(payload, rawStatus);
  if (rawStatus && !isBehind(shipment.status, mappedStatus)) {
    await setShipmentCourierStatus(shipment.id, rawStatus, remark);
  }

  if (!mappedStatus) {
    logger.info(
      `Shiprocket webhook for AWB ${awb_code}: unmapped status "${rawStatus}"${remark ? ` (${remark})` : ""} — recorded only`,
    );
    return { handled: false, reason: "unmapped_status" };
  }

  try {
    await applyShipmentUpdate(shipment.id, { status: mappedStatus });
    if (shiprocketStatus === OUT_FOR_PICKUP) await recordOutForPickup(shipment.id);
  } catch (error) {
    if (error.statusCode === 409) {
      // Out-of-order or stale courier update (e.g. "IN TRANSIT" arriving after
      // "DELIVERED") — not an error on Shiprocket's end, just ignore it.
      logger.info(`Shiprocket webhook for shipment ${shipment.id}: ignored invalid transition to ${mappedStatus}`);
      return { handled: false, reason: "invalid_transition" };
    }
    throw error;
  }
  if (shipment.pickup_request_id) await syncPickupRequestStatus(shipment.pickup_request_id).catch(() => {});
  return { handled: true, shipment_id: shipment.id, status: mappedStatus };
};
