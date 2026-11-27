import "dotenv/config";
import http from "http";
import app from "./src/app.js";
import pool from "./src/config/db.js";
import logger from "./src/config/logger.js";
import { env } from "./src/config/env.js";
import { initSocket, closeSocket } from "./src/config/socket.js";

// A single uncaught async error anywhere in the app must not silently crash
// the process (Node terminates on unhandled rejections by default since v15)
// or leave the server in a half-dead state with no log trail.
process.on("unhandledRejection", (reason) => {
  logger.error(`Unhandled promise rejection: ${reason?.stack || reason}`);
});

let httpServer;

// After an uncaught exception the process is in an unknown state (half-finished
// requests, leaked DB clients, broken invariants) — Node's docs say not to resume.
// Log, try to close cleanly, and exit non-zero so the process manager
// (pm2 / systemd / Docker restart policy) starts a fresh instance.
process.on("uncaughtException", (error) => {
  logger.error(`Uncaught exception — exiting: ${error?.stack || error}`);
  const forceExit = setTimeout(() => process.exit(1), 5000);
  forceExit.unref();
  Promise.resolve(httpServer && new Promise((resolve) => httpServer.close(resolve)))
    .then(() => pool.end())
    .catch(() => {})
    .finally(() => process.exit(1));
});

let shuttingDown = false;
const shutdown = async (signal) => {
  if (shuttingDown) return; // a second Ctrl+C / SIGTERM while already stopping
  shuttingDown = true;
  logger.info(`${signal} received — shutting down gracefully`);
  // Hard stop if something hangs (PM2 kills after its own kill_timeout anyway)
  const forceExit = setTimeout(() => process.exit(1), 7000);
  forceExit.unref();
  try {
    // io.close() also closes the underlying HTTP server and its open websockets
    await closeSocket();
    if (httpServer?.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await pool.end();
    logger.info("Shutdown complete");
    process.exit(0);
  } catch (error) {
    logger.error(`Shutdown error: ${error.message}`);
    process.exit(1);
  }
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

const startServer = async () => {
  try {
    // Validate DB connection before accepting traffic
    await pool.query("SELECT NOW()");
    logger.info("Database connected");

    httpServer = http.createServer(app);
    initSocket(httpServer);

    httpServer.listen(env.PORT, () => {
      logger.info(`Server running on port ${env.PORT} [${env.NODE_ENV}]`);
    });
  } catch (error) {
    logger.error(`Startup failed: ${error.message}`);
    process.exit(1);
  }
};

startServer();
