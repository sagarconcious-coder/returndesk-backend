import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeIndianMobile, isValidPincode, addressProblems, assertValidAddress } from "../src/common/utils/address.util.js";
import { describeShiprocketError } from "../src/common/services/shiprocket.service.js";

test("normalizeIndianMobile accepts common formats", () => {
  for (const v of ["9876543210", "+91 98765 43210", "+91-9876543210", "919876543210", "09876543210"]) {
    assert.equal(normalizeIndianMobile(v), "9876543210", v);
  }
});

test("normalizeIndianMobile rejects bad numbers", () => {
  for (const v of ["928", "1234567890", "98765432101", "", null, undefined]) assert.equal(normalizeIndianMobile(v), null);
});

test("isValidPincode", () => {
  assert.ok(isValidPincode("110001"));
  assert.ok(!isValidPincode("11"));
  assert.ok(!isValidPincode("011001"));
});

test("addressProblems reports every problem (the data that broke pickups)", () => {
  const problems = addressProblems({ address_line1: "H.No-53", city: "Delhi", state: "Delhi", pincode: "11", phone: "928" });
  assert.equal(problems.length, 3);
});

test("addressProblems only checks requested fields", () => {
  assert.deepEqual(addressProblems({ pincode: "110001" }, { fields: ["pincode"] }), []);
});

test("assertValidAddress throws a 400", () => {
  assert.throws(() => assertValidAddress({ address_line1: "short" }, { fields: ["address_line1"] }), (e) => e.statusCode === 400);
});

test("describeShiprocketError flattens validation objects", () => {
  const err = {
    response: {
      data: {
        message: {
          address: ["Address line 1 can't be less than 10 characters."],
          pin_code: ["The pin code must be 6 digits."],
        },
      },
    },
  };
  assert.equal(describeShiprocketError(err), "Address line 1 can't be less than 10 characters. The pin code must be 6 digits.");
  assert.equal(describeShiprocketError({ response: { data: { message: "Wallet balance low" } } }), "Wallet balance low");
  assert.equal(describeShiprocketError(new Error("timeout")), "timeout");
});
