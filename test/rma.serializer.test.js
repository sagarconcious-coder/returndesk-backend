import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveStatusLabel, isFaultyPickupCancelled, serializeRmaDetail, serializeRmaSummary, serializeShipment } from "../src/modules/rmas/rma.serializer.js";

const approved = (resolution_type = "REPAIR") => ({ status: "APPROVED", resolution_type });
const inbound = (status) => ({ direction: "INBOUND", status });
const outbound = (status) => ({ direction: "OUTBOUND", status });

// ---- replacement RMAs: the faulty unit and the replacement travel at the same time ----

test("replacement: both on the way → Replacement Dispatched", () => {
  assert.equal(deriveStatusLabel(approved("REPLACEMENT"), null, [outbound("IN_TRANSIT"), inbound("SCHEDULED")]), "Replacement Dispatched");
});

test("replacement: courier not booked yet → Replacement Pending", () => {
  assert.equal(deriveStatusLabel(approved("REPLACEMENT"), null, [outbound("NOT_SHIPPED"), inbound("NOT_SHIPPED")]), "Replacement Pending");
  // faulty unit already back, replacement still not booked
  assert.equal(deriveStatusLabel(approved("REPLACEMENT"), null, [outbound("NOT_SHIPPED"), inbound("DELIVERED")]), "Replacement Pending");
});

test("replacement: replacement delivered first → Awaiting Faulty Unit", () => {
  assert.equal(
    deriveStatusLabel(approved("REPLACEMENT"), null, [outbound("DELIVERED"), inbound("IN_TRANSIT")]),
    "Replacement Delivered – Awaiting Faulty Unit",
  );
});

test("replacement: faulty unit received first → Replacement In Transit, even with a repair logged", () => {
  const repair = { status: "IN_PROGRESS" };
  assert.equal(
    deriveStatusLabel(approved("REPLACEMENT"), repair, [outbound("IN_TRANSIT"), inbound("DELIVERED")]),
    "Faulty Unit Received – Replacement In Transit",
  );
});

test("replacement: both delivered → Completed", () => {
  assert.equal(deriveStatusLabel(approved("REPLACEMENT"), null, [outbound("DELIVERED"), inbound("DELIVERED")]), "Completed");
});

test("replacement: failed or cancelled replacement shipment", () => {
  assert.equal(
    deriveStatusLabel(approved("REPLACEMENT"), null, [outbound("FAILED_DELIVERY"), inbound("DELIVERED")]),
    "Replacement Failed Delivery",
  );
  assert.equal(
    deriveStatusLabel(approved("REPLACEMENT"), null, [outbound("CANCELLED"), inbound("DELIVERED")]),
    "Replacement Not Sent",
  );
});

test("replacement: a newer live replacement shipment wins over a cancelled one", () => {
  // shipments arrive newest first
  assert.equal(
    deriveStatusLabel(approved("REPLACEMENT"), null, [outbound("DELIVERED"), outbound("CANCELLED"), inbound("DELIVERED")]),
    "Completed",
  );
});

test("isFaultyPickupCancelled: only when the faulty pickup is cancelled and not re-requested", () => {
  const rma = approved("REPLACEMENT");
  assert.equal(isFaultyPickupCancelled(rma, [outbound("DELIVERED"), inbound("CANCELLED")]), true);
  assert.equal(isFaultyPickupCancelled(rma, [inbound("SCHEDULED"), outbound("DELIVERED"), inbound("CANCELLED")]), false);
  assert.equal(isFaultyPickupCancelled(approved("REPAIR"), [inbound("CANCELLED")]), false);
});

// ---- repair RMAs are unchanged ----

test("repair: labels follow pickup → repair → ship back as before", () => {
  assert.equal(deriveStatusLabel(approved(), null, [inbound("SCHEDULED")]), "Pickup Scheduled");
  assert.equal(deriveStatusLabel(approved(), { status: "IN_PROGRESS" }, [inbound("DELIVERED")]), "Under Repair");
  assert.equal(deriveStatusLabel(approved(), { status: "COMPLETED" }, [outbound("DELIVERED"), inbound("DELIVERED")]), "Completed");
});

// ---- courier updates that don't change our own status ----

const parcel = (status, courier_status, extra = {}) => ({ id: "aaaaaaaa-1", direction: "INBOUND", status, courier_status, ...extra });

test("history shows Out for Pickup as its own step on the way to the service center", () => {
  const rma = { ...approved("REPLACEMENT"), created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z" };
  const status_history = [
    { status: "SCHEDULED", courier_status: null, created_at: "2026-12-28T10:09:30Z" },
    { status: "SCHEDULED", courier_status: "OUT FOR PICKUP", created_at: "2026-12-29T03:00:17Z" },
  ];
  const detail = serializeRmaDetail(rma, {
    repair: null,
    attachments: [],
    shipments: [parcel("SCHEDULED", "OUT FOR PICKUP", { status_history })],
  });
  const last = detail.status_history.at(-1);
  assert.equal(last.status, "Out for Pickup");
  assert.equal(last.description, "Faulty unit shipment: Out for Pickup");
  assert.equal(last.leg, "TO_SERVICE_CENTER");
  assert.equal(detail.status_history.at(-2).status, "Pickup Scheduled");
});

test("courier_update: shown only when it adds something to our status", () => {
  const update = (...args) => serializeShipment(parcel(...args)).courier_update;
  assert.equal(update("SCHEDULED", "OUT FOR PICKUP"), "Out for Pickup");
  assert.equal(update("SCHEDULED", "PICKUP EXCEPTION"), "Pickup Exception");
  assert.equal(update("FAILED_DELIVERY", "RTO INITIATED"), "RTO Initiated");
  assert.equal(update("IN_TRANSIT", "In  Transit"), null);
  assert.equal(update("DELIVERED", "OUT FOR DELIVERY"), null);
  assert.equal(update("SCHEDULED", null), null);
});

test("summary: dealer_name only when the query supplies it (admin list)", () => {
  assert.equal(serializeRmaSummary({ ...approved(), dealer_name: "Sharma Motors" }, null, []).dealer_name, "Sharma Motors");
  assert.equal(serializeRmaSummary(approved(), null, []).dealer_name, null);
});
