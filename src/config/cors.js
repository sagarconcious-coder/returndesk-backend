import { env } from "./env.js";

const LOCAL_ORIGIN_RE = /^http:\/\/(localhost|192\.168\.\d+\.\d+)(:\d+)?$/;

// Shared between Express CORS (app.js) and Socket.io CORS (socket.js) so the
// two never drift. Always allows localhost/LAN (dev convenience); anything
// else must be explicitly listed in ALLOWED_ORIGINS (deployed frontend URLs).
// In production only the explicitly listed origins are allowed.
const allowLocal = env.NODE_ENV !== "production";

export const corsOriginCheck = (origin, callback) => {
  if (!origin || (allowLocal && LOCAL_ORIGIN_RE.test(origin)) || env.ALLOWED_ORIGINS.includes(origin)) {
    callback(null, true);
  } else {
    const error = new Error("Not allowed by CORS");
    error.statusCode = 403; // a client/config problem, not a server error
    callback(error);
  }
};
