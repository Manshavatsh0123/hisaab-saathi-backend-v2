'use strict';
/**
 * rate-limit-store.js
 *
 * Pluggable counter store for the rate limiter.
 *
 * Two implementations, one interface:
 *
 *   hit(key, windowMs) -> { count, resetAt }
 *
 *   MemoryStore  – per-process Map. Used when REDIS_URL is not set
 *                 (local development, tests, single-instance deploys).
 *
 *   RedisStore  – shared across every server instance and survives
 *                 application restarts (keys live in Redis, not the
 *                 process). Used automatically when REDIS_URL is set.
 *
 * Failure policy — EXPLICIT FAIL-OPEN with per-process fallback:
 *   If Redis errors, the limiter logs an ERROR (throttled to one per
 *   30 s so logs are not flooded) and falls back to the in-process
 *   MemoryStore for that request. Rate limiting is therefore never
 *   silently disabled; it degrades to per-instance limits and the
 *   degradation is loudly visible in the logs.
 *
 * The Redis path uses one Lua script so INCR + PEXPIRE are atomic —
 * two concurrent requests can never both see count === 1.
 */

const logger = require("./logger");

// ─── MemoryStore ──────────────────────────────────────────────────────────────

class MemoryStore {
  constructor() { this.hits = new Map(); }

  async hit(key, windowMs) {
    const now = Date.now();
    const existing = this.hits.get(key);

    if (!existing || now >= existing.resetAt) {
      this.hits.set(key, { count: 1, resetAt: now + windowMs });
      return { count: 1, resetAt: now + windowMs };
    }

    existing.count += 1;
    return { count: existing.count, resetAt: existing.resetAt };
  }
}

// ─── RedisStore ──────────────────────────────────────────────────────────────

// Atomic sliding-window increment:
//   INCR key; if first hit, PEXPIRE key window; return {count, ttl}
const HIT_SCRIPT = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
return {c, ttl}
`;

class RedisStore {
  constructor(url) {
    this.url = url;
    this.ready = false;
    this.client = null;
    this._lastErrorLog = 0;
    this._connect();
  }

  async _connect() {
    try {
      // Lazy require: machines that never set REDIS_URL do not even
      // need the package installed (they run on MemoryStore).
      const { createClient } = require("redis");
      this.client = createClient({ url: this.url });

      this.client.on("error", (err) => this._logThrottled(err));
      this.client.on("end",   ()  => { this.ready = false; });

      await this.client.connect();
      this.ready = true;
      logger.info("RateLimitStore", `Redis connected (${this._maskedUrl()})`);
    } catch (err) {
      this.ready = false;
      this._logThrottled(err);
    }
  }

  _maskedUrl() {
    // Never log credentials embedded in the URL.
    return this.url.replace(/:\/\/[^@]*@/, "://***@");
  }

  _logThrottled(err) {
    const now = Date.now();
    if (now - this._lastErrorLog > 30_000) {
      this._lastErrorLog = now;
      logger.error(
        "RateLimitStore",
        "RATE LIMIT DEGRADED — Redis unavailable, falling back to per-instance in-memory limits",
        { message: err?.message || String(err) }
      );
    }
  }

  async hit(key, windowMs) {
    if (!this.ready || !this.client?.isReady) {
      throw new Error("redis not ready");
    }
    const res = await this.client.eval(HIT_SCRIPT, {
      keys: [key],
      arguments: [String(windowMs)],
    });
    const [count, ttl] = Array.isArray(res) ? res : [1, windowMs];
    return { count: Number(count), resetAt: Date.now() + Number(ttl) };
  }
}

// ─── Store selection ─────────────────────────────────────────────────────────

const memoryStore = new MemoryStore();

let redisStore = null;
if (process.env.REDIS_URL) {
  redisStore = new RedisStore(process.env.REDIS_URL);
}

// The store actually used by hit(). Redis when available, memory otherwise.
let activeStore = redisStore || memoryStore;

/**
 * One hit against the active store.
 * Always resolves — never throws into the middleware.
 */
async function hit(key, windowMs) {
  if (activeStore instanceof RedisStore && !activeStore.ready) {
    // Redis configured but not (yet) connected — degrade per request.
    activeStore._logThrottled(new Error("redis not ready"));
    return memoryStore.hit(key, windowMs);
  }
  try {
    return await activeStore.hit(key, windowMs);
  } catch (err) {
    if (activeStore instanceof RedisStore) activeStore._logThrottled(err);
    return memoryStore.hit(key, windowMs);
  }
}

/**
 * Test hook: inject a shared store to prove limits are shared
 * across independent limiter instances.
 */
function _setStoreForTests(store) {
  activeStore = store;
}

module.exports = { hit, MemoryStore, RedisStore, _setStoreForTests };
