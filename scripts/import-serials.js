// Registers a list of serial numbers in the products table (e.g. the passed chargers
// exported from the testing database). Serials that are already registered are skipped,
// so it is safe to run again with a longer list.
//
// Usage: npm run import-serials -- <file.txt> [grn_date YYYY-MM-DD] [product_name]
//   file.txt      one serial number per line (blank lines ignored)
//   grn_date      warranty start date — defaults to today
//   product_name  defaults to "AEIDTH Charger"
//
// Invoice / dispatch details are left empty; admins can fill them in later.
import "dotenv/config";
import fs from "fs";
import pool from "../src/config/db.js";
import { DEFAULT_WARRANTY_MONTHS } from "../src/modules/products/product.schema.js";

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const [file, grnDate = todayLocal(), productName = "AEIDTH Charger"] = process.argv.slice(2);

if (!file) {
  console.error("Usage: npm run import-serials -- <file.txt> [grn_date YYYY-MM-DD] [product_name]");
  process.exit(1);
}
if (!/^\d{4}-\d{2}-\d{2}$/.test(grnDate)) {
  console.error(`grn_date must be YYYY-MM-DD, got "${grnDate}"`);
  process.exit(1);
}

const serials = [
  ...new Set(
    fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
const tooLong = serials.filter((s) => s.length > 100);
if (tooLong.length) {
  console.error(`Serials longer than 100 characters: ${tooLong.slice(0, 5).join(", ")}`);
  process.exit(1);
}

try {
  // One statement, one transaction: either every new serial is added or none is
  const result = await pool.query(
    `INSERT INTO products (serial_number, product_name, grn_date, warranty_months)
     SELECT s, $2, $3::date, $4 FROM UNNEST($1::text[]) AS s
     ON CONFLICT (serial_number) DO NOTHING`,
    [serials, productName, grnDate, DEFAULT_WARRANTY_MONTHS],
  );
  console.log(`Serials in file:        ${serials.length}`);
  console.log(`Added to products:      ${result.rowCount}`);
  console.log(`Skipped (already there): ${serials.length - result.rowCount}`);
  console.log(`Product name "${productName}", warranty ${DEFAULT_WARRANTY_MONTHS} months from ${grnDate}`);
} catch (error) {
  console.error(`Import failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
