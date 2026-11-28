import { pagingSql } from "../../common/utils/paging.util.js";
import pool from "../../config/db.js";

export const createOtp = async (email, otp, expiresAt, purpose = "REGISTRATION") => {
  const result = await pool.query(
    `INSERT INTO otps (email, otp,purpose, expires_at, verified, attempts)
     VALUES ($1, $2, $3, $4, false, 0)
     ON CONFLICT (email, purpose)
     DO UPDATE SET otp = $2, expires_at = $4, verified = false, attempts = 0, last_sent_at = NOW()
     RETURNING *`,
    [email, otp, purpose, expiresAt],
  );
  return result.rows[0];
};

// Returns the pending (unverified, unexpired) OTP record for this email
// regardless of whether the submitted code matches — callers need this to
// track/increment wrong-attempt counts even on a mismatch.
export const getPendingOtp = async (email, purpose = "REGISTRATION") => {
  const result = await pool.query(
    `SELECT * FROM otps
     WHERE email = $1 AND purpose=$2 AND verified = false AND expires_at > NOW()`,
    [email, purpose],
  );
  return result.rows[0];
};

// Counts one wrong attempt. With maxAttempts, only counts while still under the limit and
// returns undefined once it's reached — atomic, so parallel wrong guesses can't overshoot it.
export const incrementOtpAttempts = async (id, maxAttempts = null) => {
  const result = await pool.query(
    `UPDATE otps SET attempts = attempts + 1
      WHERE id = $1 AND ($2::int IS NULL OR attempts < $2)
      RETURNING *`,
    [id, maxAttempts],
  );
  return result.rows[0];
};

export const getLatestOtp = async (email, purpose = "REGISTRATION") => {
  const result = await pool.query(`SELECT * FROM otps WHERE email=$1 AND purpose=$2`, [email, purpose]);
  return result.rows[0];
};
// Single-use: returns undefined if the OTP was already consumed (e.g. by a parallel request)
export const markOtpVerified = async (id) => {
  const result = await pool.query(`UPDATE otps SET verified = true WHERE id = $1 AND verified = false RETURNING *`, [id]);
  return result.rows[0];
};

export const createDealer = async (data) => {
  const { full_name, mobile, email, business_name, address_line1, city, state, pincode, gst_number, password } = data;
  const result = await pool.query(
    `INSERT INTO dealers (full_name, mobile, email, business_name,   address_line1,
    city,
    state,
    pincode, gst_number,password)
     VALUES ($1, $2, $3, $4, $5, $6,$7,$8,$9,$10)
      RETURNING id, full_name ,mobile, email, business_name,  address_line1,
      city,
      state,
      pincode, gst_number, status, created_at, updated_at`,
    [full_name, mobile, email, business_name, address_line1, city, state, pincode, gst_number, password],
  );
  return result.rows[0];
};

////////////////////////////////////////////////////////////// Get dealer by mobile
export const getDealerByMobile = async (mobile) => {
  const result = await pool.query(
    `SELECT id, full_name ,mobile, email, business_name, address_line1, city, state, pincode, gst_number, status, created_at, updated_at FROM dealers WHERE mobile = $1
    `,
    [mobile],
  );
  return result.rows[0];
};

////////////////////////////////////////////////////////////// Get dealer by Email

// Public fields only (no password hash) — for existence checks
export const getDealerByEmail = async (email) => {
  const result = await pool.query(
    `SELECT id, full_name, mobile, email, business_name, address_line1, city, state, pincode, gst_number,
            status, rejection_reason, token_version, created_at, updated_at
       FROM dealers WHERE LOWER(email) = LOWER($1)`,
    [email],
  );
  return result.rows[0];
};

// Includes the password hash — login only, never returned to a client
export const getDealerByEmailWithPassword = async (email) => {
  const result = await pool.query(`SELECT * FROM dealers WHERE LOWER(email) = LOWER($1)`, [email]);
  return result.rows[0];
};

////////////////////////////////////////////////////////////// Get All dealers

export const getAllDealers = async (status = null, paging) => {
  let query = `SELECT id, full_name ,mobile, email, business_name, address_line1, city, state, pincode, gst_number, status, created_at, updated_at FROM dealers`;
  const params = [];
  if (status) {
    query += ` WHERE status = $1`;
    params.push(status);
  }
  query += ` ORDER BY created_at DESC 
`;
  query += pagingSql(params, paging);

  const result = await pool.query(query, params);
  return result.rows;
};

////////////////////////////////////////////////////////////// Get dealer by Id

export const getDealerById = async (id) => {
  const result = await pool.query(
    `SELECT id, full_name ,mobile, email, business_name, address_line1, city, state, pincode, gst_number, status,
            shiprocket_pickup_location, created_at, updated_at
     FROM dealers WHERE id = $1 `,
    [id],
  );
  return result.rows[0];
};

////////////////////////////////////////////////////////////// Store the dealer's registered Shiprocket pickup location nickname
export const updateDealerShiprocketPickupLocation = async (id, shiprocket_pickup_location) => {
  const result = await pool.query(
    `UPDATE dealers SET shiprocket_pickup_location = $1, updated_at = NOW() WHERE id = $2 RETURNING id, shiprocket_pickup_location`,
    [shiprocket_pickup_location, id],
  );
  return result.rows[0];
};

// Includes the password hash — internal use only (e.g. change-password verification), never returned to a client
export const getDealerByIdWithPassword = async (id) => {
  const result = await pool.query(`SELECT * FROM dealers WHERE id = $1`, [id]);
  return result.rows[0];
};

/////////////////////////////////////////////// UPDATE DEALER'S STATUS
// Moving a dealer out of ACTIVE bumps token_version, so approving them again later
// doesn't bring their old (possibly leaked) tokens back to life.
export const updateDealerStatus = async (id, status, rejectionReason = null) => {
  const result = await pool.query(
    `UPDATE dealers
     SET status = $1::varchar, rejection_reason = $2, updated_at = NOW(),
         token_version = token_version + CASE WHEN status = 'ACTIVE' AND $1::varchar <> 'ACTIVE' THEN 1 ELSE 0 END
     WHERE id = $3 RETURNING id, full_name ,mobile, email, business_name, address_line1, city, state, pincode, gst_number, status, created_at, updated_at`,
    [status, rejectionReason, id],
  );
  return result.rows[0];
};

////////////////////////////////////////////////////////////// Update dealer profile fields
export const updateDealerProfile = async (id, fields) => {
  const { full_name, mobile, business_name, address_line1, city, state, pincode } = fields;
  const result = await pool.query(
    `UPDATE dealers
     SET full_name = COALESCE($1, full_name),
         mobile = COALESCE($2, mobile),
         business_name = COALESCE($3, business_name),
         address_line1 = COALESCE($4,address_line1),
         city = COALESCE($5,city),
         state = COALESCE($6,state), 
         pincode=COALESCE($7,pincode),
         -- the cached Shiprocket pickup location was registered with the old address/contact;
         -- drop it when any of those change so the next pickup registers the new one
         shiprocket_pickup_location = CASE
           WHEN COALESCE($1, full_name) IS DISTINCT FROM full_name
             OR COALESCE($2, mobile) IS DISTINCT FROM mobile
             OR COALESCE($4, address_line1) IS DISTINCT FROM address_line1
             OR COALESCE($5, city) IS DISTINCT FROM city
             OR COALESCE($6, state) IS DISTINCT FROM state
             OR COALESCE($7, pincode) IS DISTINCT FROM pincode
           THEN NULL ELSE shiprocket_pickup_location END,
         updated_at = NOW()
     WHERE id = $8
     RETURNING id, full_name, mobile, email, business_name, address_line1, city, state, pincode, gst_number, status, created_at, updated_at`,
    [
      full_name ?? null,
      mobile ?? null,
      business_name ?? null,
      address_line1 ?? null,
      city ?? null,
      state ?? null,
      pincode ?? null,
      id,
    ],
  );
  return result.rows[0];
};

////////////////////////////////////////////////////////////// Update dealer password (expects an already-hashed value)
export const updateDealerPassword = async (id, hashedPassword) => {
  const result = await pool.query(
    `UPDATE dealers SET password = $1,token_version=token_version+1, updated_at = NOW() WHERE id = $2 RETURNING id`,
    [hashedPassword, id],
  );
  return result.rows[0];
};

/////////////////////////////////////////
export const getDealerAuthState = async (id) => {
  const result = await pool.query(
    `SELECT id, status, token_version FROM dealers
    WHERE id=$1`,
    [id],
  );
  return result.rows[0];
};
