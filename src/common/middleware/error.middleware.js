import logger from "../../config/logger.js";

export const errorHandler = (err, req, res, next) => {
  // Malformed JSON body from express.json() — a client mistake, not a server error
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ success: false, message: "Invalid JSON in request body" });
  }

  // Postgres errors caused by bad client input — answer 4xx instead of a 500.
  // (Services validate first; this is the safety net for anything they miss.)
  const PG_CLIENT_ERRORS = {
    "22P02": [400, "Invalid identifier or value in request"], // e.g. malformed UUID in the URL
    22001: [400, "A value in the request is too long"],
    23502: [400, `Missing required field${err.column ? `: ${err.column}` : ""}`],
    23514: [400, "A value in the request is not allowed"],
    23503: [409, "The referenced record does not exist or is still in use"],
    23505: [409, "This record already exists"],
  };
  const pgError = PG_CLIENT_ERRORS[err.code];
  if (pgError && !err.statusCode) {
    logger.warn(`${req.method} ${req.originalUrl} → ${pgError[0]}: Postgres ${err.code} ${err.message}`);
    return res.status(pgError[0]).json({ success: false, message: pgError[1] });
  }

  const statusCode = err.statusCode || 500;
  const isServerError = statusCode >= 500;

  if (isServerError) {
    logger.error(`${req.method} ${req.originalUrl} → ${statusCode}: ${err.stack || err.message}`);
  } else {
    logger.warn(`${req.method} ${req.originalUrl} → ${statusCode}: ${err.message}`);
  }

  // Never leak internal details (Postgres errors, SFTP/Shiprocket messages, stack traces)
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
