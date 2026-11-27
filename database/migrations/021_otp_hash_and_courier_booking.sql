-- 1) OTPs are stored as a 64-char HMAC-SHA256 hex digest (otp.util.js), not the
--    raw 6 digits, so VARCHAR(6) made every OTP insert fail.
ALTER TABLE otps ALTER COLUMN otp TYPE VARCHAR(64);

-- 2) One OTP row per email *per purpose* — a registration OTP and a password-reset
--    OTP for the same address must not overwrite each other.
--    OTPs are short-lived, so existing rows are simply cleared (users re-request one).
DELETE FROM otps;
ALTER TABLE otps DROP CONSTRAINT IF EXISTS otps_email_key;
CREATE UNIQUE INDEX IF NOT EXISTS otps_email_purpose_key ON otps (email, purpose);

-- 3) Emails are case-insensitive: store them lower-cased and enforce uniqueness on that.
--    If this fails with a unique violation, two accounts differ only by case — merge or
--    delete one of them by hand, then re-run the migration.
UPDATE dealers SET email = LOWER(email) WHERE email <> LOWER(email);
UPDATE admins SET email = LOWER(email) WHERE email <> LOWER(email);
CREATE UNIQUE INDEX IF NOT EXISTS dealers_email_lower_key ON dealers (LOWER(email));
CREATE UNIQUE INDEX IF NOT EXISTS admins_email_lower_key ON admins (LOWER(email));

-- 4) Courier booking: a shipment is only SCHEDULED once Shiprocket has actually
--    booked the pickup (courier/generate/pickup), not merely assigned an AWB.
ALTER TABLE rma_shipments
    ADD COLUMN IF NOT EXISTS pickup_generated_at  TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS pickup_token         VARCHAR(100),
    ADD COLUMN IF NOT EXISTS pickup_scheduled_for VARCHAR(50),
    -- latest raw status text from the courier webhook (e.g. "RTO INITIATED"), for admins
    ADD COLUMN IF NOT EXISTS courier_status       VARCHAR(100);

-- 5) The AWB is the tracking number dealers search by — backfill rows created before
--    it was copied across automatically.
UPDATE rma_shipments
   SET tracking_number = awb_code
 WHERE tracking_number IS NULL AND awb_code IS NOT NULL;
