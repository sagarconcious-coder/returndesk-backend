import express from "express";
import {
  authenticate,
  requireDealer,
} from "../../common/middleware/auth.middleware.js";
import { verifyProductController } from "./product.controller.js";

const router = express.Router();

// Dealer route — verify a serial's warranty before raising an RMA
router.get("/verify/:serial", authenticate, requireDealer, verifyProductController);

export default router;
