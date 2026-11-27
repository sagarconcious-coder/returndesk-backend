import express from "express";
import helmet from "helmet";
import cors from "cors";
import dealerRoutes from "./modules/dealers/dealers.routes.js";
import adminDealerRoutes from "./modules/dealers/admin.dealer.routes.js";
import rmaRoutes from "./modules/rmas/rma.routes.js";
import adminRmaRoutes from "./modules/rmas/admin.rma.routes.js";
import uploadsRoutes from "./modules/uploads/uploads.routes.js";
import adminRoutes from "./modules/admins/admin.routes.js";
import notificationRoutes from "./modules/notifications/notification.routes.js";
import adminNotificationRoutes from "./modules/notifications/admin.notification.routes.js";
import repairRoutes from "./modules/repairs/repair.routes.js";
import shipmentRoutes from "./modules/shipments/shipment.routes.js";
import productRoutes from "./modules/products/product.routes.js";
import adminProductRoutes from "./modules/products/admin.product.routes.js";
import { errorHandler } from "./common/middleware/error.middleware.js";
import pool from "./config/db.js";
import { corsOriginCheck } from "./config/cors.js";
import { env } from "./config/env.js";
import logger from "./config/logger.js";
import { apiLimiter, webhookLimiter } from "./common/middleware/rateLimit.middleware.js";
import { shiprocketWebhookController } from "./modules/shipments/shipment.controller.js";

const app = express();

// Behind a load balancer / reverse proxy, req.ip must come from X-Forwarded-For,
// otherwise every client shares the proxy's IP and the rate limiters throttle everyone together.
app.set("trust proxy", env.TRUST_PROXY);

// Middlewares
app.use(
  cors({
    origin: corsOriginCheck,
    credentials: true,
  }),
);
app.use(helmet());
app.use(express.json({ limit: "1mb" })); // bulk product imports can exceed the 100kb default
app.use(express.urlencoded({ extended: true }));

// Log every successful request once the response is sent (4xx/5xx are already logged by errorHandler)
app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    if (res.statusCode < 400) {
      logger.info(`${req.method} ${req.originalUrl} → ${res.statusCode} (${Date.now() - start}ms)`);
    }
  });
  next();
});

// Routes

///////////////////////////// 0) Health check — for load balancers / container orchestrators.
// Verifies the DB is actually reachable, not just that the process is running.
app.get("/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.status(200).json({ success: true, status: "ok" });
  } catch (error) {
    res.status(503).json({ success: false, status: "unavailable" });
  }
});

// Per-IP ceiling for the whole API (health check above stays unlimited for load balancers)
app.use("/api", apiLimiter);

///////////////////////////// 0b) Courier tracking webhook (Shiprocket). Shiprocket rejects webhook
// URLs containing words like "shiprocket", so register THIS one in their panel:
//   https://<api-domain>/api/webhooks/courier-tracking
// (the old /api/admin/shipments/webhook/shiprocket path still works for manual testing)
app.post("/api/webhooks/courier-tracking", webhookLimiter, shiprocketWebhookController);

///////////////////////////// 1) Routes for dealers
app.use("/api/dealers", dealerRoutes);
app.use("/api/admin/dealers", adminDealerRoutes);

/////////////////////////////  2) Routes for RMA
app.use("/api/admin/rmas", adminRmaRoutes);
app.use("/api/rmas", rmaRoutes);

/////////////////////////////   3) Routes for uploads
app.use("/api/uploads", uploadsRoutes);

/////////////////////////////   3b) Routes for repairs (admin)
app.use("/api/admin/repairs", repairRoutes);

/////////////////////////////   3c) Routes for shipments (admin)
app.use("/api/admin/shipments", shipmentRoutes);

/////////////////////////////   3d) Routes for products / warranty verification
app.use("/api/products", productRoutes);
app.use("/api/admin/products", adminProductRoutes);

/////////////////// Admin Routes
app.use("/api/admin", adminRoutes);

/////////////////////////////   4) Routes for notifications
app.use("/api/notifications", notificationRoutes);
app.use("/api/admin/notifications", adminNotificationRoutes);

// Unknown API route → JSON 404 (instead of Express's HTML page the frontend can't parse)
app.use((req, res) => {
  res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.path}` });
});

// Global error handler — must be last
app.use(errorHandler);

export default app;
