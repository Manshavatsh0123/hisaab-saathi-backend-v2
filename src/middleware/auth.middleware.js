'use strict';
/**
 * auth.middleware.js
 *
 * Performance: token-keyed in-memory profile cache.
 *
 * Without cache every request does TWO Supabase network calls:
 *   1. supabase.auth.getUser(token)   ~300–400 ms
 *   2. profiles SELECT                ~200–300 ms
 * Total: 500–700 ms on every protected endpoint.
 *
 * With cache the warm path is a single Map lookup (~0 ms).
 *
 * Cache design:
 *   Key  = raw JWT string (already secret — it's the Bearer token the
 *          client must possess to make the request at all).
 *   Value= { user, profile, expiresAt }
 *   TTL  = derived from the token's exp claim, capped at 14 minutes so
 *          a revoked token is never served stale past one refresh window.
 *   Size = capped at 2 000 entries (lazy LRU eviction on overflow).
 *
 * On cache miss the two Supabase calls still happen and populate the cache.
 * Security:
 *   - Cache is in-process only; never serialised, logged or sent anywhere.
 *   - A token revoked at Supabase is still accepted until its TTL expires
 *     (up to 14 min). This matches the standard "short-lived JWT" pattern.
 *   - Inactive status changes also take up to 14 min to propagate. This is
 *     the same trade-off as every stateless JWT system. If you need instant
 *     revocation, set MAX_CACHE_TTL_MS = 0 to disable the cache.
 */

const supabase = require("../config/supabase");

const MAX_CACHE_TTL_MS = 5 * 60 * 1000;  // 5 minutes
const MAX_CACHE_SIZE   = 2_000;

// Map<token, { user, profile, expiresAt }>
const cache = new Map();

function getExpFromToken(token) {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split(".")[1], "base64url").toString("utf8")
    );
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

function cacheSet(token, user, profile) {
  if (cache.size >= MAX_CACHE_SIZE) {
    // Evict the oldest entry (insertion order).
    cache.delete(cache.keys().next().value);
  }
  const tokenExp = getExpFromToken(token);
  const now = Date.now();
  const expiresAt = tokenExp
    ? Math.min(tokenExp, now + MAX_CACHE_TTL_MS)
    : now + MAX_CACHE_TTL_MS;
  cache.set(token, { user, profile, expiresAt });
}

function cacheGet(token) {
  const entry = cache.get(token);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    cache.delete(token);
    return null;
  }
  return entry;
}

async function requireAuth(req, res, next) {
  try {
    // Accept token from Authorization header first, then accessToken cookie.
    const authHeader = req.headers.authorization;
    let token = null;

    if (authHeader && authHeader.startsWith("Bearer ")) {
      token = authHeader.split(" ")[1];
    } else if (req.cookies?.accessToken) {
      token = req.cookies.accessToken;
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: "Missing or invalid Authorization header",
      });
    }

    // ── Cache hit ──────────────────────────────────────────────────────────
    const cached = cacheGet(token);
    if (cached) {
      req.user    = cached.user;
      req.profile = cached.profile;
      return next();
    }

    // ── Cache miss: validate with Supabase ────────────────────────────────
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser(token);

    if (error || !user) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired access token",
      });
    }

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("id, role, username, full_name, phone, status")
      .eq("id", user.id)
      .single();

    if (profileError || !profile) {
      return res.status(403).json({
        success: false,
        message: "User profile not found",
      });
    }

    if (profile.status !== "ACTIVE") {
      return res.status(403).json({
        success: false,
        message: "User account is inactive",
      });
    }

    // Populate cache for future requests with this token.
    cacheSet(token, user, profile);

    req.user    = user;
    req.profile = profile;
    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Evict all cached tokens that belong to a given user ID.
 * Call after: status change, role change, password reset.
 */
function invalidateCacheForUser(userId) {
  for (const [token, entry] of cache) {
    if (entry.user?.id === userId) {
      cache.delete(token);
    }
  }
}

/**
 * Evict one specific token (used by logout).
 */
function invalidateCacheForToken(token) {
  cache.delete(token);
}

module.exports = {
  requireAuth,
  cacheSet,
  invalidateCacheForUser,
  invalidateCacheForToken,
};
