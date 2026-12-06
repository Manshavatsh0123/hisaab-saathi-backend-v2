# HisaabSaathi — Backup & Disaster Recovery

## Plan

The project is on the **Supabase Free plan**, which provides **no automatic backups**.
This runbook covers the manual backup strategy in place until the plan is upgraded.

---

## What is backed up

| Component | Covered | Method |
|---|---|---|
| `profiles`, `customers`, `staff`, `customer_accounts`, `payments`, `notifications`, `audit_logs` | ✅ | `scripts/backup.mjs` |
| SQL schema (tables, constraints, indexes, CHECK) | ✅ | `supabase/migrations/` |
| RPCs (`submit_payment`, `approve_payment`, `reject_payment`, `reverse_payment`) | ✅ | `supabase/migrations/` |
| RLS policies | ✅ | `supabase/migrations/` |
| `auth.users` (Supabase Auth) | ⚠️ **NOT included** | Requires Supabase Pro / manual export |
| Supabase Storage files | N/A | Not used in this project |

**After a restore, users must have their passwords reset via the Supabase Auth dashboard.**
All profile data (name, phone, role, status) is restored from `profiles` table.

---

## Running a manual backup

```bash
cd path/to/backend-clean
node scripts/backup.mjs
```

Output:
- `backups/YYYY-MM-DD/full_backup.json`  — all rows as JSON
- `backups/YYYY-MM-DD/restore.sql`       — idempotent INSERT script
- `backups/YYYY-MM-DD/manifest.json`     — row counts + checksums

**Do NOT commit the `backups/` folder.** It is in `.gitignore`.
Store the output in a **private, encrypted** location (see below).

---

## Automated daily backup (GitHub Actions)

File: `.github/workflows/backup.yml`

- Runs daily at **02:00 IST** (20:30 UTC)
- Also triggerable manually from the Actions tab
- Encrypts output with GPG AES-256 symmetric encryption
- Uploads encrypted archive as a GitHub Actions artifact (30-day retention)
- Sends Slack alert on failure (optional)

### Required GitHub Secrets

Go to **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Value |
|---|---|
| `SUPABASE_URL` | Your Supabase project URL |
| `SUPABASE_SECRET_KEY` | Your `service_role` key |
| `BACKUP_GPG_PASSPHRASE` | A strong random passphrase (save it safely) |
| `SLACK_WEBHOOK_URL` | (Optional) Slack incoming webhook for failure alerts |

---

## Restore procedure

### Step 1 — Get the backup files

**From GitHub Actions artifact:**
1. Go to Actions → `Daily Database Backup` → latest successful run
2. Download `hisaabsaathi-backup-YYYY-MM-DD`
3. Decrypt:
```bash
gpg --batch --passphrase "YOUR_PASSPHRASE" --decrypt backup-YYYY-MM-DD.tar.gz.gpg | tar -xz
```

**From local backup:**
```
backups/YYYY-MM-DD/restore.sql
```

### Step 2 — Create a new Supabase project

1. Create a new project at [supabase.com](https://supabase.com)
2. Note the new `SUPABASE_URL` and keys

### Step 3 — Apply schema + migrations

```bash
# Point the CLI at the new project
npx supabase link --project-ref <NEW_PROJECT_REF>
npx supabase db push
```

This replays all migrations including tables, RPCs, RLS policies, indexes.

### Step 4 — Restore data

```bash
# Using psql (requires PostgreSQL client tools)
psql "postgresql://postgres:<PASSWORD>@db.<NEW_PROJECT_REF>.supabase.co:5432/postgres" \
  -f backups/YYYY-MM-DD/restore.sql
```

Or paste `restore.sql` contents into the Supabase SQL Editor.

### Step 5 — Reset auth.users

For each user, in the Supabase Auth dashboard:
1. Find the user by email
2. Set a temporary password
3. Notify users to log in and change their password

### Step 6 — Verify restore

```bash
SUPABASE_URL=<NEW_URL> SUPABASE_SECRET_KEY=<NEW_KEY> \
  node scripts/verify-restore.mjs backups/YYYY-MM-DD/manifest.json
```

Expected output: all tables ✅, financial consistency ✅, all 4 RPCs ✅.

### Step 7 — Update configuration

Update `.env` with new project credentials and redeploy the backend.

---

## Recovery time estimates

| Scenario | Estimated time |
|---|---|
| Data corruption (restore from yesterday's backup) | 30–60 min |
| Full project recreation | 60–90 min |
| Password resets for all users | 30 min (admin-driven) |

---

## Recommended upgrade path

| When | Action |
|---|---|
| Before go-live | Upgrade to **Supabase Pro** (US$25/month) → daily backups, 7-day retention |
| After significant user growth | Enable **PITR add-on** → recover to any second in the past 7 days |
