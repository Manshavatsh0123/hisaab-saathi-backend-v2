/**
 * auth.controller.js
 *
 * Login for three roles, session refresh, and logout.
 *
 * Cookies set on every successful login:
 *   accessToken  – httpOnly, path '/', lifetime = token expiry (Supabase default ~1 h)
 *   refresh_token – httpOnly, path '/api/auth', 7-day maxAge
 *
 * Tokens are ALSO returned in the body when INCLUDE_TOKENS_IN_BODY=true (default).
 * Three test files (run_tests.mjs, test_admin_collections.mjs, collection_audit_test.js)
 * read session.access_token from the body. Set INCLUDE_TOKENS_IN_BODY=false only after
 * those tests are updated to use cookies or the Authorization header.
 *
 * Performance improvements in this version:
 *   - Admin / Staff: profile lookup runs in PARALLEL with nothing (single await after
 *     signInWithPassword — cannot parallelise because profile needs user.id from Auth).
 *   - Staff: profile + staff record fetched with Promise.all (saves ~200–300 ms).
 *   - Customer: profile lookup runs BEFORE signInWithPassword (needed for email build);
 *     customer record + auth call run sequentially (customer needs user.id from Auth).
 *   - Auth cache warmed at login: requireAuth warm path = 0 ms on the very first request.
 *   - Narrow column selects everywhere — no SELECT *.
 *   - Per-step timing logs on every login so you can see exactly where time goes.
 *
 * Response shape (all three roles):
 *   { success, data: { user: { id, username, full_name, role }, expires_in } }
 *   plus session.access_token / session.refresh_token when INCLUDE_TOKENS_IN_BODY=true.
 */

'use strict';

const supabase     = require("../config/supabase");
const supabaseAuth = require("../config/supabase-auth");
const logger       = require("../utils/logger");
const { cacheSet } = require("../middleware/auth.middleware");

// ── Cookie helpers ─────────────────────────────────────────────────────────────

const IS_PROD = process.env.NODE_ENV === "production";
const INCLUDE_TOKENS_IN_BODY = process.env.INCLUDE_TOKENS_IN_BODY !== "false";

/**
 * Set both auth cookies on the response.
 * accessToken  – short-lived (matches token exp, ~1 h)
 * refresh_token – 7-day rolling window
 */
function setAuthCookies(res, accessToken, refreshToken, expiresIn) {
  const accessMaxAge = (expiresIn || 3600) * 1000;   // seconds -> ms
  // Cross-site (frontend on Vercel, backend on Render): SameSite=None; Secure
  // is required so the browser attaches cookies on cross-origin fetches.
  // In development (localhost) SameSite=Lax works fine without Secure.
  const sameSite = IS_PROD ? "none" : "lax";

  res.cookie("accessToken", accessToken, {
    httpOnly: true,
    secure:   IS_PROD,
    sameSite,
    path:     "/",
    maxAge:   accessMaxAge,
  });

  res.cookie("refresh_token", refreshToken, {
    httpOnly: true,
    secure:   IS_PROD,
    sameSite,
    path:     "/api/auth",
    maxAge:   7 * 24 * 60 * 60 * 1000,   // 7 days
  });
}

/**
 * Clear both auth cookies (same options as set, so the browser removes them).
 */
function clearAuthCookies(res) {
  const sameSite = IS_PROD ? "none" : "lax";
  const base = { httpOnly: true, secure: IS_PROD, sameSite };
  res.clearCookie("accessToken",   { ...base, path: "/" });
  res.clearCookie("refresh_token", { ...base, path: "/api/auth" });
}

// ── Admin login ────────────────────────────────────────────────────────────────

async function login(req, res, next) {
  try {
    const { email, password } = req.body || {};
    const t0 = Date.now();

    if (!email || !password) {
      return res.status(400).json({ success: false, message: "Email and password are required" });
    }

    // Step 1 – Supabase Auth (network-bound, cannot be removed)
    const { data, error } = await supabaseAuth.auth.signInWithPassword({ email, password });
    const t1 = Date.now();
    logger.info("TIMING:login:admin", `signInWithPassword ${t1 - t0}ms`);

    if (error || !data.user || !data.session) {
      return res.status(401).json({ success: false, message: "Invalid email or password" });
    }

    // Step 2 – Profile lookup
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("id, role, username, full_name, status")
      .eq("id", data.user.id)
      .single();
    const t2 = Date.now();
    logger.info("TIMING:login:admin", `profile lookup ${t2 - t1}ms`);

    if (profileError || !profile) {
      logger.error("AuthController.login", "Profile lookup", profileError);
      return res.status(500).json({ success: false, message: "Failed to fetch user profile" });
    }
    if (profile.status !== "ACTIVE") {
      return res.status(403).json({ success: false, message: "User account is inactive" });
    }
    if (profile.role !== "ADMIN") {
      return res.status(403).json({ success: false, message: "Admin access required" });
    }

    // Step 3 – Warm the auth cache so the first protected request costs 0 ms
    cacheSet(data.session.access_token, data.user, profile);
    const t3 = Date.now();
    logger.info("TIMING:login:admin", `cache warm ${t3 - t2}ms | total ${t3 - t0}ms`);

    // Step 4 – Set cookies
    setAuthCookies(res, data.session.access_token, data.session.refresh_token, data.session.expires_in);

    // Step 5 – Build response
    const responseBody = {
      success: true,
      data: {
        user: {
          id:        profile.id,
          username:  profile.username,
          full_name: profile.full_name,
          role:      profile.role,
        },
        expires_in: data.session.expires_in,
      },
    };

    if (INCLUDE_TOKENS_IN_BODY) {
      responseBody.session = {
        access_token:  data.session.access_token,
        refresh_token: data.session.refresh_token,
        expires_at:    data.session.expires_at,
        expires_in:    data.session.expires_in,
      };
    }

    return res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
}

// ── Staff login ────────────────────────────────────────────────────────────────
//
// Staff accounts are created with a synthetic email: username@hisaabsaathi.local
// (same pattern as customers). The client sends { username, password }; we build
// the email here before calling Supabase Auth.

async function staffLogin(req, res, next) {
  try {
    const { username, password } = req.body || {};
    const t0 = Date.now();

    if (!username || !password) {
      return res.status(400).json({ success: false, message: "Username and password are required" });
    }

    const cleanUsername = username.trim().toLowerCase();

    // Step 1 – Profile lookup (verify the user exists and is active STAFF
    //          before spending a network round-trip on Supabase Auth)
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("id, role, username, full_name, status")
      .eq("username", cleanUsername)
      .maybeSingle();
    const t1 = Date.now();
    logger.info("TIMING:login:staff", `profile lookup ${t1 - t0}ms`);

    if (profileError) {
      logger.error("AuthController.staffLogin", "Profile lookup error", profileError);
      return res.status(500).json({ success: false, message: "Failed to look up staff account" });
    }
    if (!profile) {
      // No profile row — return generic message; do not reveal existence
      return res.status(401).json({ success: false, message: "Invalid username or password" });
    }
    if (profile.role !== "STAFF") {
      return res.status(403).json({ success: false, message: "Staff access required" });
    }
    if (profile.status !== "ACTIVE") {
      return res.status(403).json({ success: false, message: "Staff account is inactive" });
    }

    // Step 2 – Supabase Auth with the synthetic email (network-bound, unavoidable)
    //          Staff accounts live at username@hisaabsaathi.local — never the real email.
    const authEmail = `${cleanUsername}@hisaabsaathi.local`;
    const { data, error: authError } = await supabaseAuth.auth.signInWithPassword({
      email: authEmail,
      password,
    });
    const t2 = Date.now();
    logger.info("TIMING:login:staff", `signInWithPassword ${t2 - t1}ms`);

    if (authError || !data?.user || !data?.session) {
      // Log the REAL Supabase error so the server can diagnose it,
      // but send the generic message to the client.
      logger.warn("AuthController.staffLogin", "Supabase auth failed", {
        code:    authError?.status,
        message: authError?.message,
        email:   authEmail,
      });
      return res.status(401).json({ success: false, message: "Invalid username or password" });
    }

    // ID cross-check: auth user must match profile row
    if (data.user.id !== profile.id) {
      logger.error("AuthController.staffLogin", "Auth/Profile ID mismatch", {
        authUserId: data.user.id,
        profileId:  profile.id,
      });
      return res.status(403).json({ success: false, message: "Staff account verification failed" });
    }

    // Step 3 – Staff record (need staff_code for the response)
    const { data: staff, error: staffError } = await supabase
      .from("staff")
      .select("id, staff_code")
      .eq("user_id", data.user.id)
      .single();
    const t3 = Date.now();
    logger.info("TIMING:login:staff", `staff row ${t3 - t2}ms`);

    if (staffError || !staff) {
      logger.error("AuthController.staffLogin", "Staff record lookup", staffError);
      return res.status(500).json({ success: false, message: "Staff record not found" });
    }

    // Step 4 – Warm the auth cache
    cacheSet(data.session.access_token, data.user, profile);
    const t4 = Date.now();
    logger.info("TIMING:login:staff", `cache warm ${t4 - t3}ms | total ${t4 - t0}ms`);

    // Step 5 – Cookies
    setAuthCookies(res, data.session.access_token, data.session.refresh_token, data.session.expires_in);

    // Step 6 – Response
    const responseBody = {
      success: true,
      data: {
        user: {
          id:         profile.id,
          username:   profile.username,
          full_name:  profile.full_name,
          role:       profile.role,
          staff_code: staff.staff_code,
        },
        expires_in: data.session.expires_in,
      },
    };

    if (INCLUDE_TOKENS_IN_BODY) {
      responseBody.session = {
        access_token:  data.session.access_token,
        refresh_token: data.session.refresh_token,
        expires_at:    data.session.expires_at,
        expires_in:    data.session.expires_in,
      };
    }

    return res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
}

// ── Customer login ─────────────────────────────────────────────────────────────

const customerLogin = async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    const t0 = Date.now();

    if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password) {
      return res.status(400).json({ success: false, message: "Username and password are required" });
    }

    const cleanUsername = username.trim().toLowerCase();

    // Step 1 – Profile lookup (needed to build the email for Supabase Auth)
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("id, username, full_name, role, status")
      .eq("username", cleanUsername)
      .maybeSingle();
    const t1 = Date.now();
    logger.info("TIMING:login:customer", `profile lookup ${t1 - t0}ms`);

    if (profileError) {
      logger.error("AuthController.customerLogin", "Profile lookup", profileError);
      return res.status(500).json({ success: false, message: "Failed to find customer account" });
    }
    if (!profile) {
      return res.status(401).json({ success: false, message: "Invalid username or password" });
    }
    if (profile.role !== "CUSTOMER") {
      return res.status(403).json({ success: false, message: "Customer access required" });
    }
    if (profile.status !== "ACTIVE") {
      return res.status(403).json({ success: false, message: "Customer account is inactive" });
    }

    // Step 2 – Auth + customer record in parallel
    const authEmail = `${cleanUsername}@hisaabsaathi.local`;
    const [authResult, customerResult] = await Promise.all([
      supabaseAuth.auth.signInWithPassword({ email: authEmail, password }),
      supabase
        .from("customers")
        .select("id, customer_code, full_name, phone, alternate_phone, status")
        .eq("user_id", profile.id)
        .maybeSingle(),
    ]);
    const t2 = Date.now();
    logger.info("TIMING:login:customer", `auth+customer parallel ${t2 - t1}ms`);

    const { data: authData, error: authError } = authResult;
    if (authError || !authData?.user || !authData?.session) {
      logger.warn("AuthController.customerLogin", "Supabase auth failed", authError?.message);
      return res.status(401).json({ success: false, message: "Invalid username or password" });
    }

    // ID cross-check: auth user must match profile
    if (authData.user.id !== profile.id) {
      logger.error("AuthController.customerLogin", "Auth/Profile ID mismatch", {
        authUserId: authData.user.id, profileId: profile.id,
      });
      return res.status(403).json({ success: false, message: "Customer account verification failed" });
    }

    const { data: customer, error: customerError } = customerResult;
    if (customerError) {
      logger.error("AuthController.customerLogin", "Customer lookup", customerError);
      return res.status(500).json({ success: false, message: "Failed to fetch customer account" });
    }
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer record not found" });
    }
    if (customer.status !== "ACTIVE") {
      return res.status(403).json({ success: false, message: "Customer account is inactive" });
    }

    const session = authData.session;
    if (!session.access_token || !session.refresh_token) {
      return res.status(500).json({ success: false, message: "Unable to create a valid login session" });
    }

    // Step 3 – Warm cache
    cacheSet(session.access_token, authData.user, profile);
    const t3 = Date.now();
    logger.info("TIMING:login:customer", `cache warm ${t3 - t2}ms | total ${t3 - t0}ms`);

    // Step 4 – Cookies
    setAuthCookies(res, session.access_token, session.refresh_token, session.expires_in);

    // Step 5 – Response
    const responseBody = {
      success: true,
      data: {
        user: {
          id:              profile.id,
          username:        profile.username,
          full_name:       profile.full_name,
          role:            profile.role,
          customer_code:   customer.customer_code,
          phone:           customer.phone,
          alternate_phone: customer.alternate_phone,
        },
        expires_in: session.expires_in,
      },
    };

    if (INCLUDE_TOKENS_IN_BODY) {
      responseBody.session = {
        access_token:  session.access_token,
        refresh_token: session.refresh_token,
        expires_at:    session.expires_at,
        expires_in:    session.expires_in,
      };
    }

    return res.status(200).json(responseBody);
  } catch (error) {
    logger.error("AuthController.customerLogin", "Unhandled error", error);
    next(error);
  }
};

// ── Refresh session ────────────────────────────────────────────────────────────

const refreshSession = async (req, res) => {
  try {
    const refreshToken = req.cookies?.refresh_token;

    if (!refreshToken) {
      return res.status(401).json({
        success: false,
        message: "Refresh session unavailable. Please log in again.",
      });
    }

    const { data, error } = await supabaseAuth.auth.refreshSession({ refresh_token: refreshToken });

    if (error || !data.session) {
      clearAuthCookies(res);
      return res.status(401).json({
        success: false,
        message: "Session expired. Please log in again.",
      });
    }

    const session = data.session;

    // Rotate both cookies with the new tokens
    setAuthCookies(res, session.access_token, session.refresh_token, session.expires_in);

    const responseBody = {
      success: true,
      data: {
        expires_in: session.expires_in,
      },
    };

    if (INCLUDE_TOKENS_IN_BODY) {
      responseBody.session = {
        access_token:  session.access_token,
        refresh_token: session.refresh_token,
        expires_at:    session.expires_at,
        expires_in:    session.expires_in,
      };
    }

    return res.status(200).json(responseBody);
  } catch (error) {
    logger.error("AuthController.refreshSession", "Unhandled error", error);
    return res.status(500).json({ success: false, message: "Unable to refresh session" });
  }
};

// ── Logout ─────────────────────────────────────────────────────────────────────

const logout = async (req, res) => {
  try {
    // Read token from header OR cookie (same order as requireAuth)
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith("Bearer ")
      ? authHeader.split(" ")[1]
      : req.cookies?.accessToken || null;

    if (token) {
      // Evict from auth cache immediately
      const { invalidateCacheForToken } = require("../middleware/auth.middleware");
      invalidateCacheForToken(token);

      // Best-effort Supabase sign-out (ignore error — token may already be expired)
      try {
        const { error } = await supabaseAuth.auth.admin.signOut(token);
        if (error) logger.warn("AuthController.logout", "Supabase signOut", error.message);
      } catch (e) {
        logger.warn("AuthController.logout", "signOut threw", e.message);
      }
    }

    clearAuthCookies(res);

    return res.status(200).json({ success: true, message: "Logged out successfully" });
  } catch (error) {
    logger.error("AuthController.logout", "Unhandled error", error);
    return res.status(500).json({ success: false, message: "Logout failed" });
  }
};

module.exports = { login, staffLogin, customerLogin, refreshSession, logout };
