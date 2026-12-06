/**
 * env.js
 *
 * Validates that every required environment variable is present
 * before the server starts. If any are missing the process exits
 * immediately with a clear message — far better than a cryptic
 * crash deep inside the app.
 *
 * Import this file once, at the top of server.js (after dotenv).
 * It exports nothing; its side-effect is the validation.
 *
 * Required variables:
 *   SUPABASE_URL             – Project URL from Supabase dashboard.
 *   SUPABASE_SECRET_KEY      – service_role key (bypasses RLS).
 *   SUPABASE_PUBLISHABLE_KEY – anon key (used only for auth sign-in).
 *   CLIENT_URLS              – Comma-separated allowed CORS origins.
 *
 * Optional (defaults shown):
 *   NODE_ENV  – "development" | "production" | "test"  (default: development)
 *   PORT      – HTTP port                               (default: 5000)
 */

const REQUIRED = [
  "SUPABASE_URL",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_PUBLISHABLE_KEY",
  "CLIENT_URLS",
];

const missing = REQUIRED.filter((key) => !process.env[key]);

if (missing.length > 0) {
  console.error(
    `[env] Missing required environment variables: ${missing.join(", ")}\n` +
    `      Copy .env.example to .env and fill in the values.`
  );
  process.exit(1);
}

// Convenience re-exports so other files can import from config/env
// instead of using process.env directly.
module.exports = {
  NODE_ENV:   process.env.NODE_ENV  || "development",
  PORT:       Number(process.env.PORT) || 5000,

  SUPABASE_URL:             process.env.SUPABASE_URL,
  SUPABASE_SECRET_KEY:      process.env.SUPABASE_SECRET_KEY,
  SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,

  CLIENT_URLS: process.env.CLIENT_URLS
    .split(",")
    .map((u) => u.trim().replace(/\/+$/, ""))
    .filter(Boolean),
};
