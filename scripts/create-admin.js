// Creates a SUPER_ADMIN.
// Usage: npm run create-admin -- <email> <password> [name]
import "dotenv/config";
import bcrypt from "bcrypt";
import pool from "../src/config/db.js";
import { assertValidNewPassword } from "../src/common/utils/password.util.js";

const [email, password, name = "Admin"] = process.argv.slice(2);

if (!email || !password) {
  console.error("Usage: npm run create-admin -- <email> <password> [name]");
  process.exit(1);
}

try {
  assertValidNewPassword(password, "password");
  const hashed = await bcrypt.hash(password, 10);
  await pool.query(`INSERT INTO admins (name, email, password, role) VALUES ($1, $2, $3, 'SUPER_ADMIN')`, [
    name,
    email,
    hashed,
  ]);
  console.log("Super Admin created:", email);
} catch (error) {
  console.error(error.code === "23505" ? `An admin with email ${email} already exists` : error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
