import express from "express";
import {
  authenticate,
  requireDealer,
} from "../../common/middleware/auth.middleware.js";
import {
  createRmaController,
  getRmaByIdController,
  getRmasByDealerIdController,
  getRmaShipmentsController,
  getRmaRepairController,
  cancelRmaController,
  addRmaAttachmentsController,
} from "./rma.controller.js";
import { uploadLimiter } from "../../common/middleware/rateLimit.middleware.js";

const router = express.Router();

// Dealer routes — require valid JWT + dealer role; identity comes from the token, not the request
router.post("/create", authenticate, requireDealer, createRmaController);
router.get(
  "/my-rmas",
  authenticate,
  requireDealer,
  getRmasByDealerIdController,
);

// TODO : Keep it might need in future
// router.get(
//   "/shipping-estimate",
//   authenticate,
//   requireDealer,
//   getShippingEstimateForDealerController,
// );

router.get(
  "/:id/shipments",
  authenticate,
  requireDealer,
  getRmaShipmentsController,
);
router.get("/:id/repair", authenticate, requireDealer, getRmaRepairController);
router.get("/:id", authenticate, requireDealer, getRmaByIdController);
router.post("/:id/cancel", authenticate, requireDealer, cancelRmaController);
router.post("/:id/attachments", authenticate, requireDealer, uploadLimiter, addRmaAttachmentsController);

export default router;
