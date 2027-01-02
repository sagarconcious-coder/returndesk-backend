import {
  RMA_STATUS,
  RMA_RESOLUTION,
  REPAIR_STATUS,
  SHIPMENT_DIRECTION,
  SHIPMENT_STATUS,
} from "../../common/constants/status.constants.js";

// The newest non-cancelled shipment in one direction. A cancelled pickup is history,
// not the current state — an RMA whose only pickup was cancelled is back to "Approved".
const activeShipment = (shipments, direction) =>
  shipments.find((s) => s.direction === direction && s.status !== SHIPMENT_STATUS.CANCELLED);

const isReplacement = (rma) => rma.resolution_type === RMA_RESOLUTION.REPLACEMENT;

// Replacement RMA whose faulty-unit pickup was cancelled and not requested again. Only
// flagged (the replacement shipment is left alone) — an admin decides what to do.
export const isFaultyPickupCancelled = (rma, shipments) =>
  isReplacement(rma) &&
  !activeShipment(shipments, SHIPMENT_DIRECTION.INBOUND) &&
  shipments.some((s) => s.direction === SHIPMENT_DIRECTION.INBOUND && s.status === SHIPMENT_STATUS.CANCELLED);

// Replacement RMAs: the faulty unit (inbound) and the replacement (outbound) travel at
// the same time, in either order, so the label follows both. A repair logged on the
// faulty unit after it arrives is internal and doesn't change the label.
const replacementStatusLabel = (shipments) => {
  const inbound = activeShipment(shipments, SHIPMENT_DIRECTION.INBOUND);
  const outbound = activeShipment(shipments, SHIPMENT_DIRECTION.OUTBOUND);
  const faultyReceived = inbound?.status === SHIPMENT_STATUS.DELIVERED;
  const replacementDelivered = outbound?.status === SHIPMENT_STATUS.DELIVERED;

  if (faultyReceived && replacementDelivered) return "Completed";
  if (outbound?.status === SHIPMENT_STATUS.FAILED_DELIVERY) return "Replacement Failed Delivery";
  if (!outbound) return "Replacement Not Sent"; // its shipment was cancelled
  if (replacementDelivered) return "Replacement Delivered – Awaiting Faulty Unit";
  // the replacement's courier booking hasn't gone through yet (retry from Shipments) —
  // nothing is on its way to the dealer, whether or not the faulty unit has arrived
  if (outbound.status === SHIPMENT_STATUS.NOT_SHIPPED) return "Replacement Pending";
  if (faultyReceived) return "Faulty Unit Received – Replacement In Transit";
  return "Replacement Dispatched";
};

// Which part of the journey a status-history entry belongs to: everything up to and
// including the repair at Aeidth (RMA steps, faulty-unit pickup, repair) is TO_SERVICE_CENTER;
// the repaired unit / replacement travelling back is TO_DEALER. Dealers receive these values,
// so they don't name Aeidth.
export const HISTORY_LEG = { TO_SERVICE_CENTER: "TO_SERVICE_CENTER", TO_DEALER: "TO_DEALER" };

// Frontend-facing status labels, derived from RMA + repair + shipment state
// (the frontend was built against a richer status vocabulary than the raw RMA_STATUS enum)
export const deriveStatusLabel = (rma, repair, shipments) => {
  if (rma.status === RMA_STATUS.PENDING) return "Pending Approval";
  if (rma.status === RMA_STATUS.REJECTED) return "Rejected";
  if (rma.status === RMA_STATUS.CANCELLED) return "Cancelled";
  if (isReplacement(rma)) return replacementStatusLabel(shipments);

  const outbound = activeShipment(shipments, SHIPMENT_DIRECTION.OUTBOUND);
  if (outbound?.status === SHIPMENT_STATUS.DELIVERED) return "Completed";

  if (repair?.status === REPAIR_STATUS.PENDING)
    return "In Aeidth, Repair Pending";
  if (repair?.status === REPAIR_STATUS.IN_PROGRESS) return "Under Repair";
  if (
    repair?.status === REPAIR_STATUS.COMPLETED ||
    repair?.status === REPAIR_STATUS.UNREPAIRABLE
  ) {
    return "In Progress"; // repaired, awaiting/undergoing return shipment
  }

  const inbound = activeShipment(shipments, SHIPMENT_DIRECTION.INBOUND);
  if (inbound?.status === SHIPMENT_STATUS.DELIVERED) return "In Aeidth";
  if (inbound?.status === SHIPMENT_STATUS.OUT_FOR_DELIVERY)
    return "Out for Delivery";
  if (inbound?.status === SHIPMENT_STATUS.IN_TRANSIT) return "In Transit";
  if (inbound?.status === SHIPMENT_STATUS.PICKED_UP) return "Picked Up";
  if (inbound?.status === SHIPMENT_STATUS.FAILED_DELIVERY)
    return "Failed Delivery";
  if (inbound?.status === SHIPMENT_STATUS.SCHEDULED) return "Pickup Scheduled";
  if (inbound) return "Pending Pickup";

  return "Approved";
};

// For DATE columns ("YYYY-MM-DD") — no time part, no timezone shift
const formatDateOnly = (date) => {
  if (!date) return null;
  return new Date(`${String(date).slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
};

// Always shown in Indian time — the server itself usually runs in UTC
export const formatDate = (date) => {
  if (!date) return null;
  return new Date(date).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });
};

const shipmentStatusLabel = (status) => {
  const map = {
    NOT_SHIPPED: "Pending",
    SCHEDULED: "Pickup Scheduled",
    PICKED_UP: "Picked Up",
    IN_TRANSIT: "In Transit",
    OUT_FOR_DELIVERY: "Out for Delivery",
    DELIVERED: "Delivered",
    FAILED_DELIVERY: "Failed Delivery",
    CANCELLED: "Cancelled",
  };
  return map[status] || status;
};

// Courier wording for display: "OUT FOR PICKUP" → "Out for Pickup"
const courierLabel = (text) =>
  text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\b(?!for\b|at\b)[a-z]/g, (c) => c.toUpperCase())
    .replace(/\bRto\b/, "RTO");

// The courier's latest wording, only when it says more than our own status does
// (null once delivered / cancelled, or when both read the same)
const courierUpdate = (shipment) => {
  if (!shipment.courier_status) return null;
  if ([SHIPMENT_STATUS.DELIVERED, SHIPMENT_STATUS.CANCELLED].includes(shipment.status)) return null;
  const label = courierLabel(shipment.courier_status);
  return label.toLowerCase() === shipmentStatusLabel(shipment.status).toLowerCase() ? null : label;
};

// A shipment the admin should look at: delivery failed / returning, or the courier reports
// an exception, undelivered, RTO, lost or damaged parcel (until it's delivered or cancelled)
const COURIER_PROBLEM = /EXCEPTION|UNDELIVERED|\bRTO\b|LOST|DAMAGED|DESTROYED|FAILED/i;
const isShipmentProblem = (shipment) =>
  shipment.status === SHIPMENT_STATUS.FAILED_DELIVERY ||
  (![SHIPMENT_STATUS.DELIVERED, SHIPMENT_STATUS.CANCELLED].includes(shipment.status) &&
    COURIER_PROBLEM.test(shipment.courier_status || ""));

// One line per live shipment for the RMA lists: { leg, text, reason, problem } — e.g.
// { leg: "Pickup", text: "Pickup Exception", reason: "Incomplete Address/vendor Shifted", problem: true }.
// Nothing once a shipment is delivered or cancelled.
const courierLines = (rma, shipments) =>
  [
    [activeShipment(shipments, SHIPMENT_DIRECTION.INBOUND), "Pickup"],
    [activeShipment(shipments, SHIPMENT_DIRECTION.OUTBOUND), isReplacement(rma) ? "Replacement" : "Return"],
  ]
    .filter(([s]) => s && s.status !== SHIPMENT_STATUS.DELIVERED)
    .map(([s, leg]) => ({
      leg,
      text: courierUpdate(s) || shipmentStatusLabel(s.status),
      reason: s.courier_remark || null,
      courier: s.carrier || null,
      problem: isShipmentProblem(s),
    }));

// Serializes a shipment row into the shape the frontend's shipments/tracking UI expects
export const serializeShipment = (shipment, rma_number) => ({
  id: shipment.id,
  shipment_number: `SHP-${shipment.id.slice(0, 8).toUpperCase()}`,
  rma_number,
  courier: shipment.carrier,
  tracking: shipment.tracking_number,
  status: shipmentStatusLabel(shipment.status),
  raw_status: shipment.status, // enum value, for admin edit forms
  shipped_on: formatDate(shipment.shipped_at),
  eta: formatDate(shipment.delivered_at),
  direction: shipment.direction,
  item_serial: shipment.item_serial || null, // the charger in this parcel
  // raw fields for admin UI logic (e.g. deciding whether to show "Retry Pickup"/"Retry Shipment")
  awb_code: shipment.awb_code,
  pickup_error: shipment.pickup_error,
  courier_status: shipment.courier_status || null, // raw courier wording, e.g. "RTO INITIATED"
  courier_update: courierUpdate(shipment), // the same, worded for display, or null
  courier_remark: shipment.courier_remark || null, // the courier's reason, e.g. for a pickup exception
  pickup_scheduled_for: shipment.pickup_scheduled_for || null,
  // NOT_SHIPPED = the courier booking (order → AWB → pickup) hasn't completed yet
  needs_pickup_retry: shipment.status === SHIPMENT_STATUS.NOT_SHIPPED,
  // mirrors CANCELLABLE_STATUSES in shipment-status.js (either direction)
  can_cancel_pickup: [
    SHIPMENT_STATUS.NOT_SHIPPED,
    SHIPMENT_STATUS.SCHEDULED,
    SHIPMENT_STATUS.FAILED_DELIVERY,
  ].includes(shipment.status),
  return_address_same_as_pickup: shipment.return_address_same_as_pickup,
  return_address_line1: shipment.return_address_line1,
  return_address_city: shipment.return_address_city,
  return_address_state: shipment.return_address_state,
  return_address_pincode: shipment.return_address_pincode,
});

const attachmentType = (fileName, kind) => {
  if (kind === "audio") return "audio";
  const ext = (fileName.split(".").pop() || "").toLowerCase();
  if (["jpg", "jpeg", "png", "gif", "webp"].includes(ext)) return "image";
  if (["mp4", "mov", "avi", "webm"].includes(ext)) return "video";
  return "pdf";
};

const serializeAttachment = (attachment) => ({
  name: attachment.file_name,
  url: attachment.file_url,
  type: attachmentType(attachment.file_name, attachment.kind),
});

// Builds a synthetic status_history timeline from RMA/repair/shipment timestamps —
// there's no dedicated audit-log table, so this is derived from the state that exists
const buildStatusHistory = (rma, repair, shipments, created_by_admin = null) => {
  const history = [
    {
      at: rma.created_at,
      status: "Submitted",
      description: created_by_admin
        ? `RMA raised by ${created_by_admin.name} (admin) on the dealer's behalf`
        : "RMA submitted by dealer",
      by: created_by_admin ? "Admin" : "Dealer",
      leg: HISTORY_LEG.TO_SERVICE_CENTER,
    },
  ];

  if (
    rma.status === RMA_STATUS.APPROVED ||
    rma.status === RMA_STATUS.REJECTED
  ) {
    history.push({
      // approved_at is NULL only for old RMAs whose approval date couldn't be recovered
      at: rma.status === RMA_STATUS.APPROVED ? rma.approved_at || rma.updated_at : rma.updated_at,
      status: rma.status === RMA_STATUS.APPROVED ? "Approved" : "Rejected",
      description:
        rma.status === RMA_STATUS.APPROVED
          ? "RMA approved"
          : `RMA rejected${rma.rejection_reason ? `: ${rma.rejection_reason}` : ""}`,
      by: "Admin",
      leg: HISTORY_LEG.TO_SERVICE_CENTER,
    });
  }

  if (rma.status === RMA_STATUS.CANCELLED) {
    history.push({
      at: rma.cancelled_at || rma.updated_at,
      status: "Cancelled",
      description: `RMA cancelled by dealer${rma.cancellation_reason ? `: ${rma.cancellation_reason}` : ""}`,
      by: "Dealer",
      leg: HISTORY_LEG.TO_SERVICE_CENTER,
    });
  }

  for (const shipment of shipments) {
    const leg =
      shipment.direction === SHIPMENT_DIRECTION.INBOUND
        ? isReplacement(rma) ? "Faulty unit" : "Inbound"
        : isReplacement(rma) ? `Replacement (${shipment.item_serial})` : "Outbound";
    const shipmentLeg = shipment.direction === SHIPMENT_DIRECTION.INBOUND ? HISTORY_LEG.TO_SERVICE_CENTER : HISTORY_LEG.TO_DEALER;
    if (shipment.status_history?.length) {
      for (const entry of shipment.status_history) {
        // courier_status: a courier update that left our status unchanged, e.g. "OUT FOR PICKUP"
        const label = entry.courier_status ? courierLabel(entry.courier_status) : shipmentStatusLabel(entry.status);
        history.push({
          at: entry.created_at,
          status: label,
          description: `${leg} shipment: ${label}`,
          by: "System",
          leg: shipmentLeg,
        });
      }
    } else {
      // Fallback for shipments recorded before shipment_status_history existed
      if (shipment.shipped_at) {
        history.push({
          at: shipment.shipped_at,
          status: "Shipped",
          description: `${leg} shipment picked up`,
          by: "System",
          leg: shipmentLeg,
        });
      }
      if (shipment.delivered_at) {
        history.push({
          at: shipment.delivered_at,
          status: "Delivered",
          description: `${leg} shipment delivered`,
          by: "System",
          leg: shipmentLeg,
        });
      }
    }
  }

  if (repair?.started_at) {
    history.push({
      at: repair.started_at,
      status: "Under Repair",
      description: `Repair started${repair.technician_name ? ` by ${repair.technician_name}` : ""}`,
      by: "Admin",
      leg: HISTORY_LEG.TO_SERVICE_CENTER,
    });
  }
  if (repair?.completed_at) {
    history.push({
      at: repair.completed_at,
      status:
        repair.status === REPAIR_STATUS.UNREPAIRABLE
          ? "Unrepairable"
          : "Repair Completed",
      description: repair.repair_notes || "",
      by: "Admin",
      leg: HISTORY_LEG.TO_SERVICE_CENTER,
    });
  }

  // Sort on the real timestamps, then format — formatted strings like
  // "20 Nov 2026, 03:45 pm" don't parse back into dates reliably.
  return history
    .sort((a, b) => new Date(a.at) - new Date(b.at))
    .map(({ at, ...entry }) => ({ date: formatDate(at), ...entry }));
};

// The replacement unit sent for a replacement RMA (live shipment, else the latest one)
const replacementSerial = (rma, shipments) => {
  if (!isReplacement(rma)) return null;
  const outbound = shipments.filter((s) => s.direction === SHIPMENT_DIRECTION.OUTBOUND); // newest first
  return (activeShipment(outbound, SHIPMENT_DIRECTION.OUTBOUND) || outbound[0])?.item_serial || null;
};

// Serializes a bare RMA row for list views (my-rmas, admin list) — no sub-resources
export const serializeRmaSummary = (rma, repair, shipments) => {
  const inbound = activeShipment(shipments, SHIPMENT_DIRECTION.INBOUND);
  const needsPickupRetry = inbound && inbound.status === SHIPMENT_STATUS.NOT_SHIPPED;

  return {
    id: rma.id,
    rma_number: rma.rma_number,
    product: rma.product_name,
    serial_number: rma.product_serial,
    status: deriveStatusLabel(rma, repair, shipments),
    resolution_type: rma.resolution_type,
    replacement_serial: replacementSerial(rma, shipments),
    faulty_pickup_cancelled: isFaultyPickupCancelled(rma, shipments),
    // Number the courier calls for the pickup: the contact entered with a different pickup
    // address, else the dealer's mobile (dealer_mobile is only joined in by the admin list)
    contact_mobile: rma.pickup_phone || rma.dealer_mobile || null,
    dealer_name: rma.dealer_name || null, // admin list only, like dealer_mobile
    created_at: formatDate(rma.created_at),
    needs_pickup_retry: !!needsPickupRetry,
    inbound_shipment_id: needsPickupRetry ? inbound.id : null,
    pickup_error: needsPickupRetry ? inbound.pickup_error : null,
    courier_updates: courierLines(rma, shipments),
  };
};

// Most files one RMA can carry (at creation + added later): 4 files + 1 optional audio note
export const MAX_ATTACHMENTS = 5;

// Serializes a full RMA detail response, embedding repair/shipments/attachments
export const serializeRmaDetail = (
  rma,
  { repair, shipments, attachments, pickup_address, created_by_admin = null },
) => ({
  rma_number: rma.rma_number,
  status: deriveStatusLabel(rma, repair, shipments),
  product: rma.product_name,
  serial_number: rma.product_serial,
  // REPAIR: the dealer's unit is repaired and shipped back; REPLACEMENT: a new unit was
  // sent with the pickup (replacement_serial), faulty unit → replacement mapping
  resolution_type: rma.resolution_type,
  replacement_serial: replacementSerial(rma, shipments),
  faulty_pickup_cancelled: isFaultyPickupCancelled(rma, shipments),
  warranty_status: rma.warranty_status,
  warranty_expiry: formatDateOnly(rma.warranty_expiry),
  issue_type: rma.issue_type,
  issue_description: rma.issue_description,
  rejection_reason: rma.status === RMA_STATUS.REJECTED ? rma.rejection_reason : null,
  cancellation_reason: rma.status === RMA_STATUS.CANCELLED ? rma.cancellation_reason : null,
  // mirrors cancelRmaByDealer: pending, or approved with no live shipment yet
  can_cancel:
    rma.status === RMA_STATUS.PENDING ||
    (rma.status === RMA_STATUS.APPROVED && !shipments.some((s) => s.status !== SHIPMENT_STATUS.CANCELLED)),
  // mirrors addRmaAttachments: not rejected/cancelled, repair not finished, under the file cap
  can_add_attachments:
    rma.status !== RMA_STATUS.REJECTED &&
    rma.status !== RMA_STATUS.CANCELLED &&
    repair?.status !== REPAIR_STATUS.COMPLETED &&
    repair?.status !== REPAIR_STATUS.UNREPAIRABLE &&
    attachments.length < MAX_ATTACHMENTS,
  attachments_remaining: Math.max(MAX_ATTACHMENTS - attachments.length, 0),
  created_at: formatDate(rma.created_at),
  updated_at: formatDate(rma.updated_at),
  // { name } of the admin who raised it on the dealer's behalf, or null (raised by the dealer)
  created_by_admin,
  status_history: buildStatusHistory(rma, repair, shipments, created_by_admin),
  shipments: shipments.map((s) => serializeShipment(s, rma.rma_number)),
  attachments: attachments.map(serializeAttachment),
  repair: repair ? serializeRepair(repair) : null,
  pickup_address: pickup_address || null,
});

const serializeRepair = (repair) => ({
  status: repair.status,
  technician_name: repair.technician_name,
  diagnosis: repair.diagnosis,
  parts_used: repair.parts_used,
  repair_notes: repair.repair_notes,
  started_at: formatDate(repair.started_at),
  completed_at: formatDate(repair.completed_at),
});
