import express from "express";
import multer from "multer";
import { authenticate, requireDealer } from "../../common/middleware/auth.middleware.js";
import { uploadFileController } from "./uploads.controller.js";
import { uploadLimiter } from "../../common/middleware/rateLimit.middleware.js";
import { MAX_UPLOAD_SIZE } from "./uploads.service.js";

const router = express.Router();

// Keep the file in memory (max 10 MB) — it's pushed straight on to the file server over SFTP
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_SIZE, files: 1, fields: 0 },
});

// Turn multer's errors (too big, wrong field…) into 400s with a readable message
const receiveFile = (req, res, next) =>
  upload.single("file")(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      err.statusCode = 400;
      if (err.code === "LIMIT_FILE_SIZE") err.message = `File is larger than ${MAX_UPLOAD_SIZE / 1024 / 1024} MB`;
    }
    next(err);
  });

///////////      /api/uploads

router.post("/", authenticate, requireDealer, uploadLimiter, receiveFile, uploadFileController);
export default router;
