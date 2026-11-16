import { test } from "node:test";
import assert from "node:assert/strict";
import { assertValidNewPassword } from "../src/common/utils/password.util.js";

test("accepts a password of 8+ characters", () => {
  assert.doesNotThrow(() => assertValidNewPassword("abcdefgh"));
});

test("rejects short, missing or non-string passwords with a 400", () => {
  for (const bad of ["short", "", undefined, null, 12345678]) {
    assert.throws(
      () => assertValidNewPassword(bad),
      (err) => err.statusCode === 400,
    );
  }
});

test("rejects passwords longer than bcrypt's 72-byte limit", () => {
  assert.throws(
    () => assertValidNewPassword("a".repeat(73)),
    (err) => err.statusCode === 400 && /72/.test(err.message),
  );
});

test("uses the given field name in the message", () => {
  assert.throws(() => assertValidNewPassword("x", "password"), /^Error: password must be/);
});
