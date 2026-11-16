const required = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};

// Comma-separated list of extra allowed CORS origins for the deployed frontend,
// e.g. "https://app.returndesk.com,https://admin.returndesk.com". Optional —
// localhost/LAN origins are always allowed regardless, for local dev.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

// Express "trust proxy" setting. Leave unset when the app is exposed directly
// (otherwise clients could spoof X-Forwarded-For and dodge the rate limiters).
// Behind one load balancer / reverse proxy set TRUST_PROXY=1; a number means
// "trust that many hops", anything else is passed through (e.g. "loopback").
const parseTrustProxy = (value) => {
  if (!value) return false;
  if (value === "true") return true;
  if (value === "false") return false;
  return /^\d+$/.test(value) ? Number(value) : value;
};

export const env = {
  PORT: process.env.PORT || 3000,
  NODE_ENV: process.env.NODE_ENV || "development",
  ALLOWED_ORIGINS,
  TRUST_PROXY: parseTrustProxy(process.env.TRUST_PROXY),
  DATABASE_URL: required("DATABASE_URL"),
  JWT_SECRET: required("JWT_SECRET"),
  S3_ENDPOINT: process.env.S3_ENDPOINT, // optional — omit for real AWS, set for R2/MinIO
  S3_REGION: process.env.S3_REGION || "auto",
  S3_BUCKET: required("S3_BUCKET"),
  S3_ACCESS_KEY_ID: required("S3_ACCESS_KEY_ID"),
  S3_SECRET_ACCESS_KEY: required("S3_SECRET_ACCESS_KEY"),
  S3_PUBLIC_URL: required("S3_PUBLIC_URL"), // base URL used to build the public file_url, e.g. bucket's public domain or CDN
  OTP_SECRET: required("OTP_SECRET"),

  // Email (OTP + password reset)
  GMAIL_USER: required("GMAIL_USER"),
  GMAIL_APP_PASSWORD: required("GMAIL_APP_PASSWORD"),

  // Shiprocket
  SHIPROCKET_EMAIL: required("SHIPROCKET_EMAIL"),
  SHIPROCKET_PASSWORD: required("SHIPROCKET_PASSWORD"),
  SHIPROCKET_WEBHOOK_SECRET: required("SHIPROCKET_WEBHOOK_SECRET"),

  // Warehouse — the return/ship-from address used for every shipment
  WAREHOUSE_NAME: required("WAREHOUSE_NAME"),
  WAREHOUSE_PHONE: required("WAREHOUSE_PHONE"),
  WAREHOUSE_EMAIL: required("WAREHOUSE_EMAIL"),
  WAREHOUSE_ADDRESS_LINE1: required("WAREHOUSE_ADDRESS_LINE1"),
  WAREHOUSE_CITY: required("WAREHOUSE_CITY"),
  WAREHOUSE_STATE: required("WAREHOUSE_STATE"),
  WAREHOUSE_PINCODE: required("WAREHOUSE_PINCODE"),
};
