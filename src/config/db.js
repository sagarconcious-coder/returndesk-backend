import logger from "./logger.js";
import fs from "fs";
import pg from "pg";
import dotenv from "dotenv";

dotenv.config();

const { Pool, types } = pg;

// Return DATE columns (OID 1082) as plain "YYYY-MM-DD" strings. By default pg turns them
// into JS Dates at *local* midnight, which in IST serialises as the previous day
// (2025-02-01 → 2025-01-31T18:30Z) and made every warranty expiry one day early.
types.setTypeParser(1082, (value) => value);

// TLS to the database. Managed Postgres (RDS, Neon, Supabase…) requires it.
//   DB_SSL unset / "false" → plain connection (local / same-host Postgres)
//   DB_SSL="true"          → TLS, server certificate verified against the system CAs
//   DB_SSL="no-verify"     → TLS without certificate verification (only if the provider's CA isn't trusted)
// DB_SSL_CA (optional) → path to the provider's CA bundle, e.g. RDS's global-bundle.pem
const sslConfig = () => {
  const mode = (process.env.DB_SSL || "false").toLowerCase();
  if (mode === "false" || mode === "") return undefined;
  if (mode === "no-verify") return { rejectUnauthorized: false };
  const ca = process.env.DB_SSL_CA ? fs.readFileSync(process.env.DB_SSL_CA, "utf8") : undefined;
  return { rejectUnauthorized: true, ...(ca && { ca }) };
};

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: sslConfig(),
  max: Number(process.env.DB_POOL_MAX) || 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000, // fail fast instead of hanging requests when the DB is unreachable
});

// pg's Pool is an EventEmitter — an idle client erroring (e.g. connection
// dropped by the DB server) with no "error" listener registered crashes the
// whole process. This just logs it; the pool recovers the connection itself.
pool.on("error", (err) => {
  logger.error(`Unexpected error on idle PG client: ${err.message}`);
});

export default pool;
