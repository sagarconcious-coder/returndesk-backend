import { randomInt, createHmac, timingSafeEqual } from "crypto";
import { env } from "../../config/env.js";

export const hashOtp = (email, purpose, otp) =>
  createHmac("sha256", env.OTP_SECRET).update(`${purpose}:${email}:${otp}`).digest("hex");

export const verifyOtpHash = (email, purpose, otp, storedHash) => {
  const a = Buffer.from(hashOtp(email, purpose, String(otp)), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
};

export const generateOtp = () => {
  return randomInt(100000, 1000000).toString();
};

export const getOtpExpiry = (minutes = 10) => {
  return new Date(Date.now() + minutes * 60 * 1000);
};
