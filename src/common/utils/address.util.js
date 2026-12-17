// Address / phone rules shared by registration, profile edits, RMA pickup addresses,
// admin return addresses and the pre-check before calling Shiprocket.
// They mirror what Shiprocket enforces, so bad data is caught when it's entered
// instead of surfacing later as a failed pickup.

export const MIN_ADDRESS_LENGTH = 10; // Shiprocket: "Address line 1 can't be less than 10 characters"

// "+91 98765-43210", "098765 43210", "9876543210" → "9876543210"; anything else → null
export const normalizeIndianMobile = (value) => {
  if (value === undefined || value === null) return null;
  let digits = String(value).replace(/[\s\-().]/g, "");
  if (digits.startsWith("+91")) digits = digits.slice(3);
  else if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
};

export const isValidPincode = (value) => /^[1-9]\d{5}$/.test(String(value ?? "").trim());

const text = (v) => (typeof v === "string" ? v.trim() : v === undefined || v === null ? "" : String(v).trim());

// Returns a list of human-readable problems (empty = valid).
// fields: which keys to check — pass only the ones present for partial updates.
export const addressProblems = (
  { address_line1, city, state, pincode, phone } = {},
  { fields = ["address_line1", "city", "state", "pincode", "phone"], label = "" } = {},
) => {
  const prefix = label ? `${label} ` : "";
  const problems = [];
  if (fields.includes("address_line1") && text(address_line1).length < MIN_ADDRESS_LENGTH) {
    problems.push(`${prefix}address must be at least ${MIN_ADDRESS_LENGTH} characters (house/shop no., street, area)`);
  } else if (fields.includes("address_line1") && !/\d/.test(text(address_line1))) {
    // Shiprocket rejects pickup addresses without a house/flat/road number
    problems.push(`${prefix}address must include a house/flat/shop/road number`);
  }
  if (fields.includes("city") && !text(city)) problems.push(`${prefix}city is required`);
  if (fields.includes("state") && !text(state)) problems.push(`${prefix}state is required`);
  if (fields.includes("pincode") && !isValidPincode(pincode)) problems.push(`${prefix}pincode must be 6 digits`);
  if (fields.includes("phone") && !normalizeIndianMobile(phone)) {
    problems.push(`${prefix}mobile number must be a valid 10-digit Indian number`);
  }
  return problems;
};

// Throws a 400 listing every problem at once (so the user can fix them in one go)
export const assertValidAddress = (address, options) => {
  const problems = addressProblems(address, options);
  if (problems.length) {
    const error = new Error(capitalize(problems.join("; ")));
    error.statusCode = 400;
    throw error;
  }
};

const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
