import { test } from "node:test";
import assert from "node:assert/strict";
import { computeWarranty, registerProduct, verifyProductBySerial } from "../src/modules/products/product.service.js";
import { WARRANTY_STATUS } from "../src/modules/rmas/rma.schema.js";

const isoDaysFromNow = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

test("computeWarranty: expiry is GRN date + warranty months", () => {
  const { warranty_expiry } = computeWarranty("2024-01-15", 36);
  assert.equal(warranty_expiry, "2027-01-15");
});

test("computeWarranty: recent GRN is under warranty", () => {
  const { warranty_status } = computeWarranty(isoDaysFromNow(-30), 36);
  assert.equal(warranty_status, WARRANTY_STATUS.UNDER_WARRANTY);
});

test("computeWarranty: old GRN is out of warranty", () => {
  const { warranty_status } = computeWarranty("2015-01-01", 36);
  assert.equal(warranty_status, WARRANTY_STATUS.OUT_OF_WARRANTY);
});

// ---- registerProduct validation (all of these fail before any DB call) ----

const valid = {
  serial_number: "SN-TEST-1",
  product_name: "Charger 48V",
  invoice_number: "INV-1",
  invoice_date: "2025-01-10",
};

const expect400 = async (data, messagePart) => {
  await assert.rejects(registerProduct(data), (err) => {
    assert.equal(err.statusCode, 400);
    assert.match(err.message, messagePart);
    return true;
  });
};

test("registerProduct: requires serial_number", () => expect400({ ...valid, serial_number: "  " }, /serial_number/));
test("registerProduct: requires product_name", () => expect400({ ...valid, product_name: undefined }, /product_name/));
test("registerProduct: requires invoice_number", () => expect400({ ...valid, invoice_number: "" }, /invoice_number/));
test("registerProduct: requires invoice_date", () => expect400({ ...valid, invoice_date: undefined }, /invoice_date/));

test("registerProduct: rejects impossible dates", () =>
  expect400({ ...valid, invoice_date: "2025-02-31" }, /invoice_date must be a valid date/));

test("registerProduct: rejects future GRN date", () =>
  expect400({ ...valid, grn_date: isoDaysFromNow(5) }, /grn_date cannot be in the future/));

test("registerProduct: rejects GRN before invoice", () =>
  expect400({ ...valid, grn_date: "2025-01-01" }, /GRN date cannot be before invoice date/));

test("registerProduct: rejects bad warranty_months", async () => {
  await expect400({ ...valid, warranty_months: 0 }, /warranty_months/);
  await expect400({ ...valid, warranty_months: 12.5 }, /warranty_months/);
  await expect400({ ...valid, warranty_months: "abc" }, /warranty_months/);
});

test("registerProduct: rejects unknown dispatch_mode", () =>
  expect400({ ...valid, dispatch_mode: "TRAIN" }, /dispatch_mode/));

test("verifyProductBySerial: requires a serial", () =>
  assert.rejects(verifyProductBySerial("   "), (err) => err.statusCode === 400));

test("computeWarranty: month math isn't shifted by timezone", () => {
  assert.equal(computeWarranty("2025-02-01", 24).warranty_expiry, "2027-02-01");
  assert.equal(computeWarranty("2025-01-31", 1).warranty_expiry, "2025-02-28"); // clamped to month end
  assert.equal(computeWarranty("2024-02-29", 12).warranty_expiry, "2025-02-28");
});
