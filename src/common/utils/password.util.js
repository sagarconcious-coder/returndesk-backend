export const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 72; // bcrypt silently ignores bytes past 72

// Throws a 400 if a new password doesn't meet the minimum policy.
export const assertValidNewPassword = (password, field = "new_password") => {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    const error = new Error(`${field} must be at least ${MIN_PASSWORD_LENGTH} characters`);
    error.statusCode = 400;
    throw error;
  }
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_LENGTH) {
    const error = new Error(`${field} must be at most ${MAX_PASSWORD_LENGTH} bytes`);
    error.statusCode = 400;
    throw error;
  }
};
