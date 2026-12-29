import express from "express";
import {
  loginAdminController,
  getDashboardStatsController,
  createAdminController,
  listAllAdminsController,
  deactivateAdminController,
  reactivateAdminController,
  updateAdminRoleController,
  changeAdminPasswordController,
  forgotAdminPasswordController,
  resetAdminPasswordController,
  getMyAdminProfileController,
  updateMyAdminProfileController,
} from "./admin.controller.js";
import {
  authenticate,
  requireAdmin,
  requireSuperAdmin,
} from "../../common/middleware/auth.middleware.js";
import {
  adminLoginLimiter,
  otpRequestLimiter,
  otpVerifyLimiter,
} from "../../common/middleware/rateLimit.middleware.js";

const router = express.Router();

//////////// Login Admin
router.post("/login", adminLoginLimiter, loginAdminController);
router.post("/forgot-password", otpRequestLimiter, forgotAdminPasswordController);
router.post("/reset-password", otpVerifyLimiter, resetAdminPasswordController);
router.post("/profile/change-password", authenticate, requireAdmin, changeAdminPasswordController);
router.get("/profile", authenticate, requireAdmin, getMyAdminProfileController);
router.put("/profile", authenticate, requireAdmin, updateMyAdminProfileController);
router.get(
  "/dashboard/stats",
  authenticate,
  requireAdmin,
  getDashboardStatsController,
);

///////// Crate Admin
router.post("/admins", authenticate, requireSuperAdmin, createAdminController);

/////////// List Admins
router.get("/admins", authenticate, requireSuperAdmin, listAllAdminsController);

///////////// Deactivate
router.put(
  "/admins/:id/deactivate",
  authenticate,
  requireSuperAdmin,
  deactivateAdminController,
);
router.put(
  "/admins/:id/reactivate",
  authenticate,
  requireSuperAdmin,
  reactivateAdminController,
);
router.put(
  "/admins/:id/role",
  authenticate,
  requireSuperAdmin,
  updateAdminRoleController,
);

export default router;
