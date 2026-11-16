import express from "express";
import {
  authenticate,
  requireAdmin,
} from "../../common/middleware/auth.middleware.js";
import {
  registerProductController,
  registerProductsBulkController,
  updateProductController,
  deleteProductController,
  getProductsController,
} from "./product.controller.js";

const router = express.Router();

// Admin routes — manage the products registry (invoice + GRN + warranty period per serial)
router.get("/", authenticate, requireAdmin, getProductsController);
router.post("/", authenticate, requireAdmin, registerProductController);
router.post("/bulk", authenticate, requireAdmin, registerProductsBulkController);
router.put("/:id", authenticate, requireAdmin, updateProductController);
router.delete("/:id", authenticate, requireAdmin, deleteProductController);

export default router;
