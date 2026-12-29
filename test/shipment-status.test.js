import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { canTransition, isBehind, CANCELLABLE_STATUSES } from "../src/modules/shipments/shipment-status.js";
import { parsePaging } from "../src/common/utils/paging.util.js";
import { normalizeEmail, isValidEmail } from "../src/common/utils/validation.util.js";

test("shipments can skip forward when the courier misses a step", () => {
  assert.equal(canTransition("NOT_SHIPPED", "SCHEDULED"), true);
  assert.equal(canTransition("SCHEDULED", "IN_TRANSIT"), true);
  assert.equal(canTransition("IN_TRANSIT", "DELIVERED"), true);
  assert.equal(canTransition("NOT_SHIPPED", "DELIVERED"), true);
});

test("shipments never move backwards or out of a final state", () => {
  assert.equal(canTransition("IN_TRANSIT", "PICKED_UP"), false);
  assert.equal(canTransition("DELIVERED", "IN_TRANSIT"), false);
  assert.equal(canTransition("CANCELLED", "SCHEDULED"), false);
  assert.equal(canTransition("DELIVERED", "CANCELLED"), false);
});

test("isBehind: only a late update for an earlier step", () => {
  assert.equal(isBehind("IN_TRANSIT", "SCHEDULED"), true);
  assert.equal(isBehind("SCHEDULED", "SCHEDULED"), false);
  assert.equal(isBehind("SCHEDULED", "PICKED_UP"), false);
  assert.equal(isBehind("SCHEDULED", undefined), false); // unmapped, e.g. "PICKUP EXCEPTION"
  assert.equal(isBehind("DELIVERED", "FAILED_DELIVERY"), false);
});

test("same status is a no-op, not an error (duplicate webhooks)", () => {
  assert.equal(canTransition("IN_TRANSIT", "IN_TRANSIT"), true);
});

test("failed delivery: only after pickup, and can be re-attempted, delivered or cancelled", () => {
  assert.equal(canTransition("SCHEDULED", "FAILED_DELIVERY"), false);
  assert.equal(canTransition("IN_TRANSIT", "FAILED_DELIVERY"), true);
  assert.equal(canTransition("FAILED_DELIVERY", "OUT_FOR_DELIVERY"), true);
  assert.equal(canTransition("FAILED_DELIVERY", "DELIVERED"), true);
  assert.equal(canTransition("FAILED_DELIVERY", "CANCELLED"), true);
  assert.equal(canTransition("FAILED_DELIVERY", "SCHEDULED"), false);
});

test("cancelling is only possible before pickup or after a failed delivery", () => {
  assert.deepEqual(CANCELLABLE_STATUSES, ["NOT_SHIPPED", "SCHEDULED", "FAILED_DELIVERY"]);
  assert.equal(canTransition("PICKED_UP", "CANCELLED"), false);
  assert.equal(canTransition("SCHEDULED", "CANCELLED"), true);
});

test("parsePaging applies a default limit, a cap, and page → offset", () => {
  assert.deepEqual(parsePaging({}), { limit: 200, offset: 0 });
  assert.deepEqual(parsePaging({ limit: "99999" }), { limit: 500, offset: 0 });
  assert.deepEqual(parsePaging({ limit: "10", page: "3" }), { limit: 10, offset: 20 });
  assert.deepEqual(parsePaging({ limit: "abc", offset: "-5" }), { limit: 200, offset: 0 });
});

test("emails are normalised to lower case and validated", () => {
  assert.equal(normalizeEmail("  Dealer@Example.COM "), "dealer@example.com");
  assert.equal(isValidEmail("dealer@example.com"), true);
  assert.equal(isValidEmail("not-an-email"), false);
});
