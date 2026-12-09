/**
 * auth.routes.js
 *
 * Public authentication endpoints — no token required.
 * Rate limiting is applied by app.js (apiRateLimit on /api).
 * Login routes additionally use the tighter loginRateLimit.
 *
 * POST /api/auth/login          – Admin login
 * POST /api/auth/staff/login    – Staff login
 * POST /api/auth/customer/login – Customer login
 * POST /api/auth/refresh        – Refresh access token (cookie)
 */
const express = require("express");
const {
  login,
  staffLogin,
  customerLogin,
  refreshSession,
  logout,
} = require("../controllers/auth.controller");
const validateRequest = require("../middleware/validation.middleware").validateRequest;
const { loginRateLimit } = require("../middleware/rate-limit.middleware");
const {
  loginSchema,
  staffLoginSchema,
  customerLoginSchema,
} = require("../validators/auth.validator");

const router = express.Router();

router.post("/login",          loginRateLimit, validateRequest(loginSchema), login);
router.post("/staff/login",    loginRateLimit, validateRequest(staffLoginSchema), staffLogin);
router.post("/customer/login", loginRateLimit, validateRequest(customerLoginSchema), customerLogin);

// Refresh — no body schema; token is in an HTTP-only cookie
router.post("/refresh", refreshSession);

// Logout — requires auth; signs out from Supabase and clears the refresh cookie
router.post("/logout", logout);

module.exports = router;
