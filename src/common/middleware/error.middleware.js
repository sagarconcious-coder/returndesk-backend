import logger from "../../config/logger.js";

export const errorHandler = (err, req, res, next) => {
  // Malformed JSON body from express.json() — a client mistake, not a server error
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ success: false, message: "Invalid JSON in request body" });
  }

  // Postgres "invalid input syntax" (e.g. a malformed UUID in the URL) — bad client input
  if (err.code === "22P02") {
    return res.status(400).json({ success: false, message: "Invalid identifier or value in request" });
  }

  const statusCode = err.statusCode || 500;
  const isServerError = statusCode >= 500;

  if (isServerError) {
    logger.error(`${req.method} ${req.originalUrl} → ${statusCode}: ${err.stack || err.message}`);
  } else {
    logger.warn(`${req.method} ${req.originalUrl} → ${statusCode}: ${err.message}`);
  }

  // Never leak internal details (Postgres errors, S3/Shiprocket messages, stack traces)
  // to the client for unexpected failures. Errors we throw deliberately with a
  // statusCode carry a user-facing message and are passed through.
  const message = err.statusCode ? err.message : "Internal Server Error";

  res.status(statusCode).json({
    success: false,
    message,
    ...(err.retryAfter !== undefined && { retryAfter: err.retryAfter }),
    ...(err.statusCode && err.details && { details: err.details }), // e.g. per-row bulk import errors
    ...(process.env.NODE_ENV === "development" && { stack: err.stack }),
  });
};
