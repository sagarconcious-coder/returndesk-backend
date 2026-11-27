import express from "express";
import { authenticate, requireDealer } from "../../common/middleware/auth.middleware.js";
import { presignUploadController } from "./uploads.controller.js";
import { uploadLimiter } from "../../common/middleware/rateLimit.middleware.js";

const router = express.Router();

///////////      /api/uploads/presign

router.post("/presign", authenticate, requireDealer, uploadLimiter, presignUploadController);
export default router;
