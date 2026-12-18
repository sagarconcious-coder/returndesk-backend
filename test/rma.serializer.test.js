import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveStatusLabel, isFaultyPickupCancelled } from "../src/modules/rmas/rma.serializer.js";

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
