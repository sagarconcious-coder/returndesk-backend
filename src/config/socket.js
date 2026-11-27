import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import logger from "./logger.js";
import { corsOriginCheck } from "./cors.js";
import { resolveActiveUser } from "../common/middleware/auth.middleware.js";

let io = null;

export const initSocket = (httpServer) => {
  io = new Server(httpServer, {
    cors: {
      origin: corsOriginCheck,
      credentials: true,
    },
  });

  // Same checks as the HTTP authenticate() middleware: a valid signature isn't enough —
  // the account must still be ACTIVE and the token version current, so a deactivated
  // admin / rejected dealer / changed password can't keep receiving live notifications.
  io.use(async (socket, next) => {
    let decoded;
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error("Authentication required"));
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
      return next(new Error("Invalid or expired token"));
    }
    try {
      const user = await resolveActiveUser(decoded);
      if (!user) return next(new Error("Account is no longer active"));
      socket.user = user;
      next();
    } catch (error) {
      logger.error(`Socket auth failed: ${error.message}`);
      next(new Error("Authentication failed"));
    }
  });

  io.on("connection", (socket) => {
    const { role, dealer_id } = socket.user;
    if (role === "dealer" && dealer_id) {
      socket.join(`dealer:${dealer_id}`);
    } else if (role === "admin" || role === "super_admin") {
      socket.join("admins");
      socket.join(`admin:${socket.user.admin_id}`); // per-admin room, so one admin can be kicked
    }
    logger.info(`Socket connected: ${socket.id} (role=${role})`);
  });

  return io;
};

export const getIO = () => io;

// Drops every live socket of one account — used when it's deactivated / rejected or its
// password changes. The handshake re-check then refuses the client's reconnect attempt.
// kind: "dealer" | "admin"
export const disconnectUserSockets = (kind, id) => {
  if (!io || !id) return;
  io.in(`${kind}:${id}`).disconnectSockets(true);
};

// Stops accepting socket connections and closes the open ones, so the HTTP
// server's close() during shutdown isn't held open by long-lived websockets.
export const closeSocket = () =>
  new Promise((resolve) => {
    if (!io) return resolve();
    io.close(() => resolve());
  });