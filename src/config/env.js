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

// Secrets that sign tokens / OTP hashes must be long enough not to be guessable
const requiredSecret = (name, minLength = 32) => {
  const value = required(name);
  if (value.length < minLength) {
    const message = `${name} must be at least ${minLength} characters (use a long random string)`;
    // Hard stop in production; just a warning while developing locally
    if (process.env.NODE_ENV === "production") throw new Error(message);
    console.warn(`[env] WARNING: ${message}`);
  }
  return value;
};

// Fails startup with a clear message instead of failing later at the first shipment
const requiredMatching = (name, regex, hint) => {
  const value = required(name).trim();
  if (!regex.test(value)) throw new Error(`${name} is invalid: ${hint}`);
  return value;
};

// Optional positive number with a fallback; a set-but-invalid value fails startup
const positiveNumber = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`);
  return n;
};

// Packed parcel size per product variant, matched by serial-number prefix:
//   PARCEL_PROFILES=CC5825:4.7:30x22x13,CC7325:5.0:30x22x13   (prefix:weight_kg:LxBxH cm)
// Longest prefix wins. Optional; a set-but-invalid value fails startup.
const parseParcelProfiles = (name) => {
  const raw = (process.env[name] || "").trim();
  if (!raw) return [];
  const positive = (v) => Number.isFinite(Number(v)) && Number(v) > 0;
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [prefix, weight, dims = ""] = entry.split(":").map((s) => s.trim());
      const [length, breadth, height] = dims.toLowerCase().split("x");
      if (!prefix || ![weight, length, breadth, height].every(positive)) {
        throw new Error(`${name} entry "${entry}" is invalid — expected PREFIX:weight_kg:LxBxH, e.g. CC5825:4.7:30x22x13`);
      }
      return {
        prefix: prefix.toUpperCase(),
        weight_kg: Number(weight),
        length_cm: Number(length),
        breadth_cm: Number(breadth),
        height_cm: Number(height),
      };
    })
    .sort((a, b) => b.prefix.length - a.prefix.length);
};

export const env = {
  PORT: process.env.PORT || 3000,
  NODE_ENV: process.env.NODE_ENV || "development",
  ALLOWED_ORIGINS,
  TRUST_PROXY: parseTrustProxy(process.env.TRUST_PROXY),
  DATABASE_URL: required("DATABASE_URL"),
  JWT_SECRET: requiredSecret("JWT_SECRET"),
  // RMA attachment storage — files are pushed over SFTP to the file server (EC2)
  SFTP_HOST: required("SFTP_HOST"),
  SFTP_PORT: positiveNumber("SFTP_PORT", 22),
  SFTP_USER: required("SFTP_USER"),
  // Log in with a password OR a private key — one of the two must be set
  SFTP_PASSWORD: process.env.SFTP_PASSWORD || null,
  SFTP_PRIVATE_KEY_PATH:
    process.env.SFTP_PRIVATE_KEY_PATH ||
    (process.env.SFTP_PASSWORD ? null : required("SFTP_PASSWORD or SFTP_PRIVATE_KEY_PATH")),
  SFTP_BASE_DIR: required("SFTP_BASE_DIR").replace(/\/+$/, ""), // e.g. /var/www/rma-files
  FILES_PUBLIC_URL: required("FILES_PUBLIC_URL").replace(/\/+$/, ""), // public base URL serving SFTP_BASE_DIR, e.g. https://files.example.com
  OTP_SECRET: requiredSecret("OTP_SECRET"),

  // Email (OTP + password reset)
  GMAIL_USER: required("GMAIL_USER"),
  GMAIL_APP_PASSWORD: required("GMAIL_APP_PASSWORD"),

  // Shiprocket
  SHIPROCKET_EMAIL: required("SHIPROCKET_EMAIL"),
  SHIPROCKET_PASSWORD: required("SHIPROCKET_PASSWORD"),
  SHIPROCKET_WEBHOOK_SECRET: requiredSecret("SHIPROCKET_WEBHOOK_SECRET", 16),
  // (optional) nickname of a pickup location already set up in the Shiprocket panel for the warehouse
  SHIPROCKET_WAREHOUSE_LOCATION: process.env.SHIPROCKET_WAREHOUSE_LOCATION || null,

  // Default packed-parcel size for products that don't have their own weight/dimensions set
  SHIPMENT_DEFAULT_WEIGHT_KG: positiveNumber("SHIPMENT_DEFAULT_WEIGHT_KG", 0.5),
  SHIPMENT_DEFAULT_LENGTH_CM: positiveNumber("SHIPMENT_DEFAULT_LENGTH_CM", 10),
  SHIPMENT_DEFAULT_BREADTH_CM: positiveNumber("SHIPMENT_DEFAULT_BREADTH_CM", 10),
  SHIPMENT_DEFAULT_HEIGHT_CM: positiveNumber("SHIPMENT_DEFAULT_HEIGHT_CM", 10),
  PARCEL_PROFILES: parseParcelProfiles("PARCEL_PROFILES"),

  // Warehouse — the return/ship-from address used for every shipment
  WAREHOUSE_NAME: required("WAREHOUSE_NAME"),
  WAREHOUSE_PHONE: required("WAREHOUSE_PHONE"),
  WAREHOUSE_EMAIL: required("WAREHOUSE_EMAIL"),
  WAREHOUSE_ADDRESS_LINE1: required("WAREHOUSE_ADDRESS_LINE1"),
  WAREHOUSE_CITY: required("WAREHOUSE_CITY"),
  WAREHOUSE_STATE: required("WAREHOUSE_STATE"),
  WAREHOUSE_PINCODE: requiredMatching("WAREHOUSE_PINCODE", /^[1-9]\d{5}$/, "must be a 6-digit pincode"),
};
