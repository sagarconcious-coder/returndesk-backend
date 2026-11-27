// Small shared input helpers. Every error carries a statusCode, so the error
// handler returns it as a 4xx with this message instead of a 500.

export const httpError = (message, statusCode) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

export const badRequest = (message) => httpError(message, 400);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Emails are compared case-insensitively everywhere: store and look up lower-cased.
// Returns "" for a missing value so callers can do their own "is required" check.
export const normalizeEmail = (email) => (typeof email === "string" ? email.trim().toLowerCase() : "");

export const isValidEmail = (email) => EMAIL_RE.test(email) && email.length <= 255;

// Normalises and validates in one go; throws 400 if missing or malformed.
export const requireEmail = (email, field = "email") => {
  const normalized = normalizeEmail(email);
  if (!normalized) throw badRequest(`${field} is required`);
  if (!isValidEmail(normalized)) throw badRequest(`${field} must be a valid email address`);
  return normalized;
};

// Trimmed string, or null when empty. Throws 400 if it's longer than `max`
// (so a too-long value never reaches a VARCHAR column and becomes a 500).
export const optionalText = (value, field, max) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" && typeof value !== "number") throw badRequest(`${field} must be text`);
  const text = String(value).trim();
  if (!text) return null;
  if (max && text.length > max) throw badRequest(`${field} must be at most ${max} characters`);
  return text;
};

export const requireText = (value, field, max) => {
  const text = optionalText(value, field, max);
  if (!text) throw badRequest(`${field} is required`);
  return text;
};
