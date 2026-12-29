import { SHIPMENT_STATUS, SHIPMENT_DIRECTION } from "../../common/constants/status.constants.js";
import * as shipmentRepo from "./shipment.repository.js";
import { getRmaById } from "../rmas/rma.repository.js";
import { getRepairByRmaId, createRepair } from "../repairs/repair.repository.js";
import { notifyShipmentUpdated, notifyAdminShipmentProblem } from "../notifications/notification.service.js";
import pool from "../../config/db.js";

const S = SHIPMENT_STATUS;

// Position of each status on the normal journey. Couriers don't report every
// step (a webhook can be missed or arrive late), so any move *forward* is
// accepted — e.g. SCHEDULED → IN_TRANSIT, or IN_TRANSIT → DELIVERED.
const RANK = {
  [S.NOT_SHIPPED]: 0,
  [S.SCHEDULED]: 1,
  [S.PICKED_UP]: 2,
  [S.IN_TRANSIT]: 3,
  [S.OUT_FOR_DELIVERY]: 4,
  [S.DELIVERED]: 5,
};

// Statuses from which a shipment can still be called off: before the courier
// has the parcel, or after delivery failed / the parcel was returned to sender.
export const CANCELLABLE_STATUSES = [S.NOT_SHIPPED, S.SCHEDULED, S.FAILED_DELIVERY];

// canTransition(from, to) → whether a shipment may move from one status to another.
// DELIVERED and CANCELLED are final. FAILED_DELIVERY can be re-attempted
// (back in transit / out for delivery), completed (DELIVERED) or cancelled.
export const canTransition = (from, to) => {
  if (from === to) return true;
  if (from === S.DELIVERED || from === S.CANCELLED) return false;
  if (to === S.CANCELLED) return CANCELLABLE_STATUSES.includes(from);
  if (to === S.FAILED_DELIVERY) return RANK[from] >= RANK[S.PICKED_UP];
  if (from === S.FAILED_DELIVERY) return RANK[to] >= RANK[S.IN_TRANSIT];
  if (RANK[from] === undefined || RANK[to] === undefined) return false;
  return RANK[to] > RANK[from];
};

// isBehind(current, to) → the update is for an earlier step of the journey (a late webhook)
export const isBehind = (current, to) => RANK[to] < RANK[current];

// recordOutForPickup(id) → adds "Out for Pickup" to the history while the pickup is pending.
// Locks the row so two copies of the same webhook can't both add it.
export const OUT_FOR_PICKUP = "OUT FOR PICKUP";
export const recordOutForPickup = async (id) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const shipment = await shipmentRepo.lockShipmentById(id, client);
    if (shipment?.status === S.SCHEDULED) {
      await shipmentRepo.insertCourierEvent(id, shipment.status, OUT_FOR_PICKUP, client);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

// applyShipmentUpdate(id, fields, { clearPickupError })
// → the single place a shipment's status changes (admin edits, webhooks, pickup
//   booking, cancellation). Locks the row, checks the transition against the
//   *current* status, writes the update + history row (+ the repair record when
//   an inbound parcel is delivered) in one transaction, then notifies the dealer.
//   fields: { status?, carrier?, tracking_number? }
export const applyShipmentUpdate = async (id, fields, { clearPickupError = false } = {}) => {
  const client = await pool.connect();
  let shipment;
  let existing;
  try {
    await client.query("BEGIN");

    existing = await shipmentRepo.lockShipmentById(id, client);
    if (!existing) {
      const error = new Error("Shipment not found");
      error.statusCode = 404;
      throw error;
    }

    const statusChanging = !!fields.status && fields.status !== existing.status;
    if (statusChanging && !canTransition(existing.status, fields.status)) {
      const error = new Error(`Cannot change shipment status from ${existing.status} to ${fields.status}`);
      error.statusCode = 409;
      throw error;
    }

    const patch = { ...fields };
    if (!statusChanging) delete patch.status;
    const reached = (status) => RANK[fields.status] >= RANK[status];
    if (statusChanging && reached(S.PICKED_UP) && !existing.shipped_at) patch.shipped_at = new Date();
    if (fields.status === S.DELIVERED && !existing.delivered_at) patch.delivered_at = new Date();

    shipment = await shipmentRepo.updateShipment(id, patch, client);
    if (statusChanging) {
      await shipmentRepo.insertShipmentStatusHistory(id, fields.status, client);
    }
    if (clearPickupError && shipment.pickup_error) {
      shipment = await shipmentRepo.setShipmentPickupError(id, null, client);
    }

    // Item has physically arrived at aeidth from the dealer — kick off the
    // repair record (PENDING) so it shows up for an admin to pick up and start.
    if (
      statusChanging &&
      existing.direction === SHIPMENT_DIRECTION.INBOUND &&
      fields.status === S.DELIVERED
    ) {
      const repair = await getRepairByRmaId(shipment.rma_id, client);
      if (!repair) await createRepair(shipment.rma_id, client);
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  // Only tell the dealer when something they can see actually changed
  // (a duplicate webhook for the same status is a silent no-op).
  const changed =
    shipment.status !== existing.status ||
    (fields.tracking_number && fields.tracking_number !== existing.tracking_number) ||
    (fields.carrier && fields.carrier !== existing.carrier);
  if (changed) {
    const rma = await getRmaById(shipment.rma_id);
    await notifyShipmentUpdated(rma, shipment);
    if (shipment.status === S.FAILED_DELIVERY && existing.status !== S.FAILED_DELIVERY) {
      await notifyAdminShipmentProblem(rma, shipment);
    }
  }
  return shipment;
};
