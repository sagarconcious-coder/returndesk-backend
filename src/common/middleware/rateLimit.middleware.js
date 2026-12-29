import rateLimit from "express-rate-limit";

const jsonHandler = (req, res, _next, options) => {
  res.status(options.statusCode).json({
    success: false,
    message: options.message,
  });
};

// Login endpoints: 10 failed attempts per 15 minutes per IP. Successful logins
// don't count. Generous enough for a real user mistyping a password a few times,
// tight enough to make credential-stuffing/brute-force impractical.
// Each call makes its own limiter with its own counter, so admin and dealer
// logins from the same IP don't use up each other's attempts.
const createLoginLimiter = () =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: "Too many login attempts — please try again later",
    handler: jsonHandler,
  });

export const adminLoginLimiter = createLoginLimiter();
export const dealerLoginLimiter = createLoginLimiter();

// Registration submit: 10 per hour per IP (it needs a fresh OTP token anyway).
export const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: "Too many registration attempts — please try again later",
  handler: jsonHandler,
});

// Serial-number verification: 60 per 15 minutes per IP. Plenty for real RMA entry,
// but stops a dealer account from walking through serial numbers to enumerate products.
export const serialVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: "Too many serial number lookups — please try again later",
  handler: jsonHandler,
});

// Upload presigning: 60 per 15 minutes per IP (an RMA has at most 5 attachments).
export const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: "Too many uploads — please try again later",
  handler: jsonHandler,
});

// Courier webhook: generous (bursts of tracking updates are normal), but bounded.
export const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: "Too many requests",
  handler: jsonHandler,
});

// Whole API: a ceiling per IP against floods / runaway clients. High enough for a busy
// admin office sharing one IP; the per-endpoint limiters above are the real guards.
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 3000,
  standardHeaders: true,
  legacyHeaders: false,
  message: "Too many requests — please slow down",
  handler: jsonHandler,
});

// OTP request: 5 per hour per IP. The service layer already enforces a
// 60s cooldown between sends for a given email; this caps total volume
// per IP across different emails (e.g. spamming many inboxes).
export const otpRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: "Too many OTP requests — please try again later",
  handler: jsonHandler,
});

// OTP verify: 10 per 15 minutes per IP. The service layer separately caps
// wrong attempts per OTP code at 5; this bounds overall verify traffic
// per IP (e.g. cycling through many emails).
export const otpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: "Too many OTP verification attempts — please try again later",
  handler: jsonHandler,
});