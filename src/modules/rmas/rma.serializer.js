import {
  RMA_STATUS,
  REPAIR_STATUS,
  SHIPMENT_DIRECTION,
  SHIPMENT_STATUS,
} from "../../common/constants/status.constants.js";

// The newest non-cancelled shipment in one direction. A cancelled pickup is history,
// not the current state — an RMA whose only pickup was cancelled is back to "Approved".
const activeShipment = (shipments, direction) =>
  shipments.find((s) => s.direction === direction && s.status !== SHIPMENT_STATUS.CANCELLED);

// Frontend-facing status labels, derived from RMA + repair + shipment state
// (the frontend was built against a richer status vocabulary than the raw RMA_STATUS enum)
export const deriveStatusLabel = (rma, repair, shipments) => {
  if (rma.status === RMA_STATUS.PENDING) return "Pending Approval";
  if (rma.status === RMA_STATUS.REJECTED) return "Rejected";
  if (rma.status === RMA_STATUS.CANCELLED) return "Cancelled";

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
  // raw fields for admin UI logic (e.g. deciding whether to show "Retry Pickup"/"Retry Shipment")
  awb_code: shipment.awb_code,
  pickup_error: shipment.pickup_error,
  courier_status: shipment.courier_status || null, // raw courier wording, e.g. "RTO INITIATED"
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
const buildStatusHistory = (rma, repair, shipments) => {
  const history = [
    {
      at: rma.created_at,
      status: "Submitted",
      description: "RMA submitted by dealer",
      by: "Dealer",
    },
  ];

  if (
    rma.status === RMA_STATUS.APPROVED ||
    rma.status === RMA_STATUS.REJECTED
  ) {
    history.push({
      at: rma.updated_at,
      status: rma.status === RMA_STATUS.APPROVED ? "Approved" : "Rejected",
      description:
        rma.status === RMA_STATUS.APPROVED
          ? "RMA approved"
          : `RMA rejected${rma.rejection_reason ? `: ${rma.rejection_reason}` : ""}`,
      by: "Admin",
    });
  }

  if (rma.status === RMA_STATUS.CANCELLED) {
    history.push({
      at: rma.cancelled_at || rma.updated_at,
      status: "Cancelled",
      description: `RMA cancelled by dealer${rma.cancellation_reason ? `: ${rma.cancellation_reason}` : ""}`,
      by: "Dealer",
    });
  }

  for (const shipment of shipments) {
    const leg =
      shipment.direction === SHIPMENT_DIRECTION.INBOUND
        ? "Inbound"
        : "Outbound";
    if (shipment.status_history?.length) {
      for (const entry of shipment.status_history) {
        history.push({
          at: entry.created_at,
          status: shipmentStatusLabel(entry.status),
          description: `${leg} shipment: ${shipmentStatusLabel(entry.status)}`,
          by: "System",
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
        });
      }
      if (shipment.delivered_at) {
        history.push({
          at: shipment.delivered_at,
          status: "Delivered",
          description: `${leg} shipment delivered`,
          by: "System",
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
    });
  }

  // Sort on the real timestamps, then format — formatted strings like
  // "20 Nov 2026, 03:45 pm" don't parse back into dates reliably.
  return history
    .sort((a, b) => new Date(a.at) - new Date(b.at))
    .map(({ at, ...entry }) => ({ date: formatDate(at), ...entry }));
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
    created_at: formatDate(rma.created_at),
    needs_pickup_retry: !!needsPickupRetry,
    inbound_shipment_id: needsPickupRetry ? inbound.id : null,
    pickup_error: needsPickupRetry ? inbound.pickup_error : null,
  };
};

// Most files one RMA can carry (at creation + added later): 5 files + 1 optional audio note
export const MAX_ATTACHMENTS = 6;

// Serializes a full RMA detail response, embedding repair/shipments/attachments
export const serializeRmaDetail = (
  rma,
  { repair, shipments, attachments, pickup_address },
) => ({
  rma_number: rma.rma_number,
  status: deriveStatusLabel(rma, repair, shipments),
  product: rma.product_name,
  serial_number: rma.product_serial,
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
  status_history: buildStatusHistory(rma, repair, shipments),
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
