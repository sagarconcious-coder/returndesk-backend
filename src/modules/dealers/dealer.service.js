import jwt from "jsonwebtoken";
import logger from "../../config/logger.js";
import bcrypt from "bcrypt";
import { DEALER_STATUS, OTP_PURPOSE } from "../../common/constants/status.constants.js";
import { generateOtp, getOtpExpiry, verifyOtpHash, hashOtp } from "../../common/utils/otp.util.js";
import { sendOtpEmail, sendPasswordResetOtpEmail, sendDealerStatusEmail } from "../../common/utils/email.utils.js";
import { normalizeEmail, requireEmail, requireText, optionalText, httpError } from "../../common/utils/validation.util.js";
import { disconnectUserSockets } from "../../config/socket.js";
import { assertValidNewPassword } from "../../common/utils/password.util.js";
import { assertValidAddress, normalizeIndianMobile } from "../../common/utils/address.util.js";
import {
  createOtp,
  getPendingOtp,
  incrementOtpAttempts,
  markOtpVerified,
  createDealer,
  getDealerByEmail,
  getDealerByEmailWithPassword,
  getAllDealers,
  getDealerById as getDealerByIdFromRepo,
  getDealerByIdWithPassword,
  updateDealerStatus,
  updateDealerProfile as updateDealerProfileInRepo,
  updateDealerPassword,
  getLatestOtp,
} from "./dealer.repository.js";

const MAX_OTP_ATTEMPTS = 5;

/////////////////////////////////////////////////////////////////////////////////////// A) requestOtp(email)
// → generates OTP, saves to DB, logs it (no email service yet)
const OTP_RESEND_COOLDOWN_SECONDS = 60;

export const requestOtp = async (rawEmail) => {
  const email = requireEmail(rawEmail);
  // 1. Block if dealer is already ACTIVE
  const dealer = await getDealerByEmail(email);
  if (dealer && dealer.status === DEALER_STATUS.ACTIVE) {
    const error = new Error("Dealer is already active");
    error.statusCode = 409;
    throw error;
  }
  /* 1 b) Check if there is any existing otp in the otps table 
          and if there is , check if next otp is requested within 1min
          if it is , block user from generating another one 
  */
  const existingOtp = await getLatestOtp(email);
  if (existingOtp) {
    const secondsSinceLastSend = (Date.now() - new Date(existingOtp.last_sent_at).getTime()) / 1000;
    const cooldown = OTP_RESEND_COOLDOWN_SECONDS;
    if (secondsSinceLastSend < cooldown) {
      const waitseconds = Math.ceil(cooldown - secondsSinceLastSend);
      const error = new Error(`Please wait ${waitseconds}s before requesting another OTP`);
      error.statusCode = 429;
      error.retryAfter = waitseconds;
      throw error;
    }
  }

  // 2. Generate OTP and expiry (10 min)
  const otp = generateOtp();
  const expiresAt = getOtpExpiry(10);

  // 3. Send email first — if this fails, nothing is saved, so the
  //    60s cooldown doesn't start and the user can retry immediately
  try {
    await sendOtpEmail(email, otp);
  } catch {
    const emailError = new Error("Failed to send OTP email, Please Try again");
    emailError.statusCode = 502;
    throw emailError;
  }

  // 4. Persist OTP only after a successful send (this also sets last_sent_at)
  await createOtp(email, hashOtp(email, OTP_PURPOSE.REGISTRATION, otp), expiresAt);

  return { message: "OTP sent", retryAfter: OTP_RESEND_COOLDOWN_SECONDS };
};

///////////////////////////////////////////////////////////////////////////////////////  B) verifyOtp(email, otp)
// → validates OTP, marks it verified, returns a short-lived JWT
export const verifyOtp = async (rawEmail, otp) => {
  const email = normalizeEmail(rawEmail);
  if (!email || !otp) throw httpError("email and otp are required", 400);
  // 1. Find the OTP row by email only (not by OTP), so we can count wrong tries.
  const otpRecord = await getPendingOtp(email);
  if (!otpRecord) {
    const error = new Error("Invalid or expired OTP");
    error.statusCode = 400;
    throw error;
  }

  if (otpRecord.attempts >= MAX_OTP_ATTEMPTS) {
    const error = new Error("Too many incorrect attempts — please request a new OTP");
    error.statusCode = 429;
    throw error;
  }

  if (!verifyOtpHash(email, OTP_PURPOSE.REGISTRATION, otp, otpRecord.otp)) {
    // Atomic: only counts while under the limit, so parallel guesses can't overshoot it
    const counted = await incrementOtpAttempts(otpRecord.id, MAX_OTP_ATTEMPTS);
    if (!counted) throw httpError("Too many incorrect attempts — please request a new OTP", 429);
    const error = new Error("Invalid or expired OTP");
    error.statusCode = 400;
    throw error;
  }

  // 2. Mark OTP as used so it cannot be replayed (fails if a parallel request already used it)
  if (!(await markOtpVerified(otpRecord.id))) throw httpError("Invalid or expired OTP", 400);

  // 3. Issue a 15-min registration token
  const token = jwt.sign({ email, purpose: OTP_PURPOSE.REGISTRATION }, process.env.JWT_SECRET, { expiresIn: "15m" });
  return { token };
};

/////////////////////////////////////////////////////////////////////////////////////// C) registerDealer(token, data)
// → verifies registration JWT, creates dealer record
export const registerDealer = async (token, data) => {
  // 1. Verify the JWT issued after OTP verification
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    const error = new Error("Registration session expired, please request a new OTP");

    error.statusCode = 401;
    throw error;
  }

  // 2. Ensure token was issued for registration (not some other purpose)
  if (decoded.purpose !== OTP_PURPOSE.REGISTRATION) {
    const error = new Error("Token not valid for registration");
    error.statusCode = 401;
    throw error;
  }

  // 3. Prevent duplicate registration
  const existing = await getDealerByEmail(decoded.email);
  if (existing) {
    const error = new Error("Dealer already registered");
    error.statusCode = 409;
    throw error;
  }
  assertValidNewPassword(data.password, "password");
  const full_name = requireText(data.full_name, "full_name", 255);
  const business_name = optionalText(data.business_name, "business_name", 255);
  const gst_number = optionalText(data.gst_number, "gst_number", 15)?.toUpperCase() ?? null;
  // The registered address is the default pickup address for every RMA — it must be shippable
  assertValidAddress({ ...data, phone: data.mobile });
  const hashedPassword = await bcrypt.hash(data.password, 10);
  // 4. Create dealer (email comes from verified token, not request body)

  try {
    const dealer = await createDealer({
      ...data,
      full_name,
      business_name,
      gst_number,
      mobile: normalizeIndianMobile(data.mobile),
      pincode: String(data.pincode).trim(),
      email: decoded.email,
      password: hashedPassword,
    });
    return { message: "Registration submitted, pending approval", dealer };
  } catch (err) {
    // Postgres unique_violation — covers the race on email too, and mobile/gst_number
    if (err.code === "23505") {
      const error = new Error("Mobile number, email, or GST number already registered");
      error.statusCode = 409;
      throw error;
    }
    throw err;
  }
};

/////////////////////////////////////////////////////////////////////////////////////// D) getDealers(status)
// → returns all dealers, optionally filtered by status: PENDING | ACTIVE | REJECTED
export const getDealers = async (status = null, paging) => {
  return getAllDealers(status, paging);
};

// E) getDealerById(id)
// → returns single dealer or throws 404
export const getDealerById = async (id) => {
  const dealer = await getDealerByIdFromRepo(id);
  if (!dealer) {
    const error = new Error("Dealer not found");
    error.statusCode = 404;
    throw error;
  }
  return dealer;
};

// Best-effort — an email failure must not undo the admin's decision
const emailDealerStatus = (dealer, details) =>
  sendDealerStatusEmail(dealer.email, { name: dealer.full_name, ...details }).catch((error) =>
    logger.error(`Failed to send status email to dealer ${dealer.id}: ${error.message}`),
  );

// F) approveDealer(id)
// → sets dealer status to ACTIVE (from PENDING, or re-approves a REJECTED dealer)
export const approveDealer = async (id) => {
  const current = await getDealerById(id);
  if (current.status === DEALER_STATUS.ACTIVE) throw httpError("Dealer is already active", 409);

  const dealer = await updateDealerStatus(id, DEALER_STATUS.ACTIVE, null);
  if (!dealer) throw httpError("Dealer not found", 404);
  await emailDealerStatus(dealer, { approved: true });
  return dealer;
};

// G) rejectDealer(id, reason)
// → sets dealer status to REJECTED with a reason. Works on a PENDING registration
//   and on an ACTIVE dealer (suspends them: their sessions end immediately).
export const rejectDealer = async (id, rawReason) => {
  const reason = requireText(rawReason, "reason", 1000);
  const current = await getDealerById(id);
  if (current.status === DEALER_STATUS.REJECTED) throw httpError("Dealer is already rejected", 409);

  const dealer = await updateDealerStatus(id, DEALER_STATUS.REJECTED, reason);
  if (!dealer) throw httpError("Dealer not found", 404);
  disconnectUserSockets("dealer", id);
  await emailDealerStatus(dealer, { approved: false, reason });
  return dealer;
};

/////////////////////////////////////////////////////////////////////////////////////// loginDealer

export const loginDealer = async (email, password) => {
  const dealer = await getDealerByEmailWithPassword(normalizeEmail(email));

  //// A) Unknown email or wrong password — same message, so it doesn't reveal which emails exist
  if (!dealer || !(await bcrypt.compare(String(password ?? ""), dealer.password))) {
    const error = new Error("Invalid email or password");
    error.statusCode = 401;
    throw error;
  }

  //// B) Correct password, but the account can't log in (yet) — now it's safe to say why
  if (dealer.status === DEALER_STATUS.PENDING) {
    throw httpError("Your account is awaiting admin approval", 403);
  }
  if (dealer.status === DEALER_STATUS.REJECTED) {
    throw httpError(
      `Your account was not approved${dealer.rejection_reason ? `: ${dealer.rejection_reason}` : ""}. Please contact support.`,
      403,
    );
  }
  if (dealer.status !== DEALER_STATUS.ACTIVE) throw httpError("Account is not active", 403);

  const token = jwt.sign(
    {
      dealer_id: dealer.id,
      email: dealer.email,
      role: "dealer",
      tv: dealer.token_version,
    },
    process.env.JWT_SECRET,
    { expiresIn: "7d" },
  );

  return { token, username: dealer.full_name };
};

/////////////////////////////////////////////////////////////////////////////////////// getMyProfile(dealer_id)
// → returns the dealer's own profile, reshaped for the frontend (full_name -> name)
export const getMyProfile = async (dealer_id) => {
  const dealer = await getDealerById(dealer_id);
  return serializeProfile(dealer);
};

/////////////////////////////////////////////////////////////////////////////////////// updateMyProfile(dealer_id, data)
// → dealer edits their own name/mobile/business info; email and gst_number are not editable here
export const updateMyProfile = async (dealer_id, data) => {
  const { business_name, address_line1, city, state, pincode } = data;
  // The profile API returns the dealer's name as `name` (see serializeProfile), so accept it
  // back under that key too — otherwise edits from the profile page are silently dropped.
  const full_name = data.full_name ?? data.name;

  // Validate only the fields being changed (null/undefined = keep current value)
  const provided = { address_line1, city, state, pincode, phone: data.mobile };
  const fields = Object.keys(provided).filter((k) => provided[k] !== undefined && provided[k] !== null);
  assertValidAddress(provided, { fields });
  const mobile = data.mobile === undefined || data.mobile === null ? undefined : normalizeIndianMobile(data.mobile);
  const dealer = await updateDealerProfileInRepo(dealer_id, {
    full_name,
    mobile,
    business_name,
    address_line1,
    city,
    state,
    pincode,
  });
  if (!dealer) {
    const error = new Error("Dealer not found");
    error.statusCode = 404;
    throw error;
  }
  return serializeProfile(dealer);
};

/////////////////////////////////////////////////////////////////////////////////////// changeMyPassword(dealer_id, current_password, new_password)
export const changeMyPassword = async (dealer_id, current_password, new_password) => {
  if (!current_password) throw httpError("current_password is required", 400);
  assertValidNewPassword(new_password);
  const dealer = await getDealerByIdWithPassword(dealer_id);
  if (!dealer) {
    const error = new Error("Dealer not found");
    error.statusCode = 404;
    throw error;
  }

  const isMatch = await bcrypt.compare(current_password, dealer.password);
  if (!isMatch) {
    const error = new Error("Current password is incorrect");
    error.statusCode = 400;
    throw error;
  }

  const hashedPassword = await bcrypt.hash(new_password, 10);
  await updateDealerPassword(dealer_id, hashedPassword);
  disconnectUserSockets("dealer", dealer_id);
  return { message: "Password changed successfully" };
};

const serializeProfile = (dealer) => ({
  name: dealer.full_name,
  email: dealer.email,
  mobile: dealer.mobile,
  business_name: dealer.business_name,
  address_line1: dealer.address_line1,
  city: dealer.city,
  state: dealer.state,
  pincode: dealer.pincode,
  gst_number: dealer.gst_number,
});

///////////////////////////////////// Forgot Password

export const forgotPassword = async (rawEmail) => {
  const email = requireEmail(rawEmail);
  const dealer = await getDealerByEmail(email);

  if (!dealer || dealer.status !== DEALER_STATUS.ACTIVE) {
    return { message: "If that email exists , an OTP has been sent" };
  }

  const existingOtp = await getLatestOtp(email, OTP_PURPOSE.PASSWORD_RESET);
  if (existingOtp) {
    const secondsSinceLastSend = (Date.now() - new Date(existingOtp.last_sent_at).getTime()) / 1000;
    if (secondsSinceLastSend < OTP_RESEND_COOLDOWN_SECONDS) {
      const waitseconds = Math.ceil(OTP_RESEND_COOLDOWN_SECONDS - secondsSinceLastSend);
      const error = new Error(`Please wait ${waitseconds}s before requesting another OTP`);
      error.statusCode = 429;
      error.retryAfter = waitseconds;
      throw error;
    }
  }

  // Send first, store second (same as requestOtp): a failed send starts no cooldown
  const otp = generateOtp();
  const expiresAt = getOtpExpiry(10);
  try {
    await sendPasswordResetOtpEmail(email, otp);
  } catch {
    const emailError = new Error("Failed to send OTP email, please try again");
    emailError.statusCode = 502;
    throw emailError;
  }
  await createOtp(email, hashOtp(email, OTP_PURPOSE.PASSWORD_RESET, otp), expiresAt, OTP_PURPOSE.PASSWORD_RESET);

  return {
    message: "If that email exists , an OTP has been sent",
    retryAfter: OTP_RESEND_COOLDOWN_SECONDS,
  };
};

export const resetPassword = async (rawEmail, otp, new_password) => {
  const email = normalizeEmail(rawEmail);
  if (!email || !otp) throw httpError("email and otp are required", 400);
  assertValidNewPassword(new_password);
  const otpRecord = await getPendingOtp(email, OTP_PURPOSE.PASSWORD_RESET);
  if (!otpRecord) {
    const error = new Error("Invalid or expired OTP");
    error.statusCode = 400;
    throw error;
  }

  if (otpRecord.attempts >= MAX_OTP_ATTEMPTS) {
    const error = new Error("Too many incorrect attempts- please request a new OTP");
    error.statusCode = 429;
    throw error;
  }
  if (!verifyOtpHash(email, OTP_PURPOSE.PASSWORD_RESET, otp, otpRecord.otp)) {
    const counted = await incrementOtpAttempts(otpRecord.id, MAX_OTP_ATTEMPTS);
    if (!counted) throw httpError("Too many incorrect attempts- please request a new OTP", 429);
    const error = new Error("Invalid or expired OTP");
    error.statusCode = 400;
    throw error;
  }
  if (!(await markOtpVerified(otpRecord.id))) throw httpError("Invalid or expired OTP", 400);

  const dealer = await getDealerByEmail(email);
  if (!dealer || dealer.status !== DEALER_STATUS.ACTIVE) throw httpError("Invalid or expired OTP", 400);
  const hashedPassword = await bcrypt.hash(new_password, 10);
  await updateDealerPassword(dealer.id, hashedPassword);
  disconnectUserSockets("dealer", dealer.id);

  return { message: "Password reset successfully" };
};
