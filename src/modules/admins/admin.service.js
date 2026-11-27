import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import {
  getAdminByEmail,
  getDashboardCounts,
  createAdmin as createAdminInRepo,
  getAllAdmins as getAllAdminsInRepo,
  updateAdminRole as updateAdminRoleInRepo,
  updateAdminStatus as updateAdminStatusInRepo,
  getAdminByIdWithPassword,
  updateAdminPassword,
  getAdminById,
  updateAdminName,
} from "./admin.repository.js";
import {
  createOtp,
  getPendingOtp,
  getLatestOtp,
  incrementOtpAttempts,
  markOtpVerified,
} from "../dealers/dealer.repository.js";
import { env } from "../../config/env.js";
import {
  ADMIN_ROLE,
  ADMIN_STATUS,
  OTP_PURPOSE,
} from "../../common/constants/status.constants.js";
import { generateOtp, getOtpExpiry, hashOtp, verifyOtpHash } from "../../common/utils/otp.util.js";
import { sendPasswordResetOtpEmail } from "../../common/utils/email.utils.js";
import { assertValidNewPassword } from "../../common/utils/password.util.js";
import { normalizeEmail, requireEmail, requireText } from "../../common/utils/validation.util.js";
import { disconnectUserSockets } from "../../config/socket.js";

const MAX_OTP_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_SECONDS = 60;
const RESET_GENERIC_MESSAGE = "If that email exists, an OTP has been sent";

const httpError = (message, statusCode) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

// Accepts "admin" / "SUPER_ADMIN" / "super_admin"...; returns the DB enum value or throws 400
const parseRole = (role) => {
  const value = String(role ?? "").trim().toUpperCase();
  if (!Object.values(ADMIN_ROLE).includes(value)) {
    throw httpError(`role must be one of: ${Object.values(ADMIN_ROLE).join(", ")}`, 400);
  }
  return value;
};

//////////////////////////////////////////////////////// LOGIN ADMIN
export async function loginAdmin(email, password) {
  /////////////// 1) Check if admin exists
  const admin = await getAdminByEmail(normalizeEmail(email));
  if (!admin) {
    const err = new Error("Invalid email or password");
    err.statusCode = 401;
    throw err;
  }

  /////////////// 2) If admin is found , try mathcing password
  const match = await bcrypt.compare(password, admin.password);
  if (!match) {
    const err = new Error("Invalid email or password");
    err.statusCode = 401;
    throw err;
  }
  ///////////////// 3) Block deactive admins
  if (admin.status !== "ACTIVE") {
    const err = new Error("This admin account has been deactivated");
    err.statusCode = 403;
    throw err;
  }
  ////////////// 4) Both email and password mathces , so generate token (jwt)

  const token = jwt.sign(
    {
      admin_id: admin.id,
      email: admin.email,
      role: admin.role.toLowerCase(),
      tv: admin.token_version, // checked by authenticate() — bumping it revokes this token
    },
    env.JWT_SECRET,
    { expiresIn: "7d" },
  );
  return { token, name: admin.name };
}

//////////////////////////////////////////////////////// MY PROFILE (logged-in admin)
// Name only is editable — the email is the login and the account-recovery address.
const serializeAdminProfile = (admin) => ({
  name: admin.name,
  email: admin.email,
  role: admin.role,
});

export const getMyProfile = async (admin_id) => {
  const admin = await getAdminById(admin_id);
  if (!admin) throw httpError("Admin not found", 404);
  return serializeAdminProfile(admin);
};

export const updateMyProfile = async (admin_id, { name } = {}) => {
  const admin = await updateAdminName(admin_id, requireText(name, "name", 255));
  if (!admin) throw httpError("Admin not found", 404);
  return serializeAdminProfile(admin);
};

//////////////////////////////////////////////////////// CHANGE MY PASSWORD (logged-in admin)
export const changeMyPassword = async (admin_id, current_password, new_password) => {
  if (!current_password) throw httpError("current_password is required", 400);
  assertValidNewPassword(new_password);

  const admin = await getAdminByIdWithPassword(admin_id);
  if (!admin) throw httpError("Admin not found", 404);

  const isMatch = await bcrypt.compare(current_password, admin.password);
  if (!isMatch) throw httpError("Current password is incorrect", 400);

  const hashed = await bcrypt.hash(new_password, 10);
  await updateAdminPassword(admin_id, hashed);
  disconnectUserSockets("admin", admin_id);
  return { message: "Password changed successfully — please log in again" };
};

//////////////////////////////////////////////////////// FORGOT PASSWORD (admin) — sends an OTP
// Uses its own OTP purpose so an admin reset OTP can never be used on the dealer reset endpoint.
export const forgotPassword = async (rawEmail) => {
  const email = requireEmail(rawEmail);
  const admin = await getAdminByEmail(email);

  // Same response whether or not the account exists — don't reveal which emails are admins
  if (!admin || admin.status !== ADMIN_STATUS.ACTIVE) return { message: RESET_GENERIC_MESSAGE };

  const existingOtp = await getLatestOtp(email, OTP_PURPOSE.ADMIN_PASSWORD_RESET);
  if (existingOtp) {
    const secondsSinceLastSend = (Date.now() - new Date(existingOtp.last_sent_at).getTime()) / 1000;
    if (secondsSinceLastSend < OTP_RESEND_COOLDOWN_SECONDS) {
      const wait = Math.ceil(OTP_RESEND_COOLDOWN_SECONDS - secondsSinceLastSend);
      const err = httpError(`Please wait ${wait}s before requesting another OTP`, 429);
      err.retryAfter = wait;
      throw err;
    }
  }

  // Send first, store second: if the email can't be sent, no cooldown starts and the
  // previous OTP (if any) stays valid.
  const otp = generateOtp();
  try {
    await sendPasswordResetOtpEmail(email, otp);
  } catch {
    throw httpError("Failed to send OTP email, please try again", 502);
  }
  await createOtp(
    email,
    hashOtp(email, OTP_PURPOSE.ADMIN_PASSWORD_RESET, otp),
    getOtpExpiry(10),
    OTP_PURPOSE.ADMIN_PASSWORD_RESET,
  );

  return { message: RESET_GENERIC_MESSAGE, retryAfter: OTP_RESEND_COOLDOWN_SECONDS };
};

//////////////////////////////////////////////////////// RESET PASSWORD (admin) — verifies OTP, sets new password
export const resetPassword = async (rawEmail, otp, new_password) => {
  const email = normalizeEmail(rawEmail);
  if (!email || !otp) throw httpError("email and otp are required", 400);
  assertValidNewPassword(new_password);

  const otpRecord = await getPendingOtp(email, OTP_PURPOSE.ADMIN_PASSWORD_RESET);
  if (!otpRecord) throw httpError("Invalid or expired OTP", 400);
  if (otpRecord.attempts >= MAX_OTP_ATTEMPTS) {
    throw httpError("Too many incorrect attempts - please request a new OTP", 429);
  }
  if (!verifyOtpHash(email, OTP_PURPOSE.ADMIN_PASSWORD_RESET, otp, otpRecord.otp)) {
    // Atomic: only counts while still under the limit, so parallel guesses can't overshoot it
    const counted = await incrementOtpAttempts(otpRecord.id, MAX_OTP_ATTEMPTS);
    if (!counted) throw httpError("Too many incorrect attempts - please request a new OTP", 429);
    throw httpError("Invalid or expired OTP", 400);
  }

  const admin = await getAdminByEmail(email);
  if (!admin || admin.status !== ADMIN_STATUS.ACTIVE) throw httpError("Invalid or expired OTP", 400);

  // Single-use: if a parallel request already consumed this OTP, stop here
  if (!(await markOtpVerified(otpRecord.id))) throw httpError("Invalid or expired OTP", 400);
  const hashed = await bcrypt.hash(new_password, 10);
  await updateAdminPassword(admin.id, hashed);
  disconnectUserSockets("admin", admin.id);
  return { message: "Password reset successfully" };
};

export async function getDashboardStats() {
  const counts = await getDashboardCounts();
  return {
    pendingDealers: Number(counts.pending_dealers),
    pendingRmas: Number(counts.pending_rmas),
    activeRepairs: Number(counts.active_repairs),
    openShipments: Number(counts.open_shipments),
  };
}

////////////////////////////////// CREATE ADMIN

export const createAdmin = async ({ name: rawName, email: rawEmail, password, role }) => {
  const name = requireText(rawName, "name", 255);
  const email = requireEmail(rawEmail);
  const existing = await getAdminByEmail(email);
  if (existing) {
    const err = new Error("An Admin with this email already exists");
    err.statusCode = 409;
    throw err;
  }

  assertValidNewPassword(password, "password");
  const hashed = await bcrypt.hash(password, 10);
  const admin = await createAdminInRepo({
    name,
    email,
    password: hashed,
    role: role ? parseRole(role) : ADMIN_ROLE.ADMIN,
  });
  return admin;
};

/////////////////////////////// LIST ALL ADMINs

export const listAllAdmins = async () => getAllAdminsInRepo();

///////////////////////////// DEACTIVATE ADMIN

export const deactivateAdmin = async (id, requesting_admin_id) => {
  if (id === requesting_admin_id) {
    const err = new Error("You cannot deactivate your own account");
    err.statusCode = 400;
    throw err;
  }

  const admin = await updateAdminStatusInRepo(id, ADMIN_STATUS.INACTIVE);
  if (!admin) throw httpError("Admin not found", 404);
  disconnectUserSockets("admin", id);
  return admin;
};

export const reactivateAdmin = async (id) => {
  const admin = await updateAdminStatusInRepo(id, ADMIN_STATUS.ACTIVE);
  if (!admin) throw httpError("Admin not found", 404);
  return admin;
};

export const updateAdminRole = async (id, role, requesting_admin_id) => {
  if (id === requesting_admin_id) {
    const err = new Error("You cannot change your own role");
    err.statusCode = 400;
    throw err;
  }
  const admin = await updateAdminRoleInRepo(id, parseRole(role));
  if (!admin) throw httpError("Admin not found", 404);
  return admin;
};
