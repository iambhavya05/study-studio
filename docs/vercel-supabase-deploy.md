# Deploying Study Studio on Vercel with Supabase Postgres

This runbook covers provisioning Supabase Postgres, applying the generated 80-table schema, RLS policies, and full-text triggers, migrating existing SQLite data, configuring Vercel environment variables and Google OAuth callbacks, and verifying the deployment.

> [!NOTE]
> **Runtime Cutover Status (Stage 7.4 — Complete):**
> All runtime application code (`lib/`, `app/api/`, `app/**/page.tsx`, and `auth.ts`) now executes asynchronously through the dual-driver `DbClient` interface (`lib/db/client.ts`), backed by SQLite (`lib/db/sqlite-adapter.ts`) locally and Supabase Postgres (`lib/db/postgres-adapter.ts` + `lib/db/dialect.ts`) when `DB_BACKEND=supabase_postgres` (or `VERCEL=1` with `DATABASE_URL_POOLED`).
>
> Static AST enforcement (`lib/__tests__/async-db-gate.test.mjs`) fails the build if any synchronous `getDb()`, `.prepare()`, or top-level `better-sqlite3` runtime import reappears outside the SQLite adapter/init layer. Live Postgres schema (`0001_initial_schema.sql`, `0002_rls_policies.sql`, `0003_beta_feedback.sql`, `0004_search_index_triggers.sql`) is applied on `study-studio` (`eimeilzvmjiyoefydogh`).

---

## 1. Provision Supabase Postgres & Link Vercel

### Option A: Via Vercel Marketplace (Recommended)
1. Push this repository to GitHub and import it in the [Vercel Dashboard](https://vercel.com/new) (framework preset: **Next.js**).
2. Add the Supabase integration via Vercel CLI or Dashboard:
   ```bash
   vercel integration add supabase
   ```
3. Pull the generated environment variables locally if you want to test against your Supabase database (never commit `.env.local`):
   ```bash
   vercel env pull .env.local
   ```

### Option B: Standalone Supabase Project
1. Create a project at [supabase.com/dashboard](https://supabase.com/dashboard).
2. Under **Project Settings -> API**, copy:
   - **Project URL** -> `NEXT_PUBLIC_SUPABASE_URL`
   - **anon public key** -> `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - **service_role key** (server-only!) -> `SUPABASE_SERVICE_ROLE_KEY`
3. Under **Project Settings -> Database -> Connection string**:
   - **Transaction Pooler (port 6543)** -> `DATABASE_URL_POOLED` (and `DATABASE_URL`)
   - **Direct connection (port 5432)** -> `DIRECT_URL`

---

## 2. Apply Schema & RLS Migrations

All migrations are idempotent and live in `supabase/migrations/`:

| File | Purpose |
| --- | --- |
| `supabase/migrations/0001_initial_schema.sql` | 77 logical tables (`users.email_verified_at` and `email_verification_tokens` included), 86 `CHECK` constraints, 112 deferred cycle-safe foreign keys, 101 indexes (including `search_index` `tsvector` + GIN index). |
| `supabase/migrations/0002_rls_policies.sql` | Enables Row Level Security on **all 77/77 tables**, defines `public.current_app_user_id()`, and creates tenant-isolation policies (plus service-role-only protection for `settings` and global `ai_usage_daily` rows). |
| `supabase/migrations/0003_beta_feedback.sql` | Adds `feedback_sessions`, `feedback_items`, and `feedback_prompts` (+ FKs, indexes, and single-policy-per-action RLS), bringing Study Studio to **80 logical tables**. |
| `supabase/migrations/0004_search_index_triggers.sql` | Mirrors SQLite FTS5 `AFTER INSERT OR UPDATE OR DELETE` triggers onto Postgres `public.search_index` (`chunks`, `notes`, `explanations`, `anomalies`, `live_turns`, `ca_entries`). |

Apply via Supabase CLI:
```bash
supabase link --project-ref <your-project-ref>
supabase db push
```

Or run both files directly with `psql` against **`DIRECT_URL`** (never the transaction pooler):
```bash
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/0001_initial_schema.sql
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/0002_rls_policies.sql
```

Or paste `0001_initial_schema.sql` then `0002_rls_policies.sql` into the Supabase SQL Editor.

### Regenerating the Schema After SQLite Changes
`scripts/generate-supabase-schema.mjs` opens `data/study-studio.db` in **read-only** mode and emits deterministic DDL:
```bash
node scripts/generate-supabase-schema.mjs
```
Re-run whenever new tables/columns/indexes are added to `lib/db.ts`, and add matching RLS rules to `supabase/migrations/0002_rls_policies.sql`.

---

## 3. Migrate Existing SQLite Data

1. **Dry run first** (reads `data/study-studio.db` read-only, opens **zero** network connections):
   ```bash
   node scripts/migrate-sqlite-to-supabase.mjs --dry-run
   ```
   Verify all logical tables appear in parent-first topological order and the 5 SQLite FTS5 shadow tables (`search_index_config`, `search_index_content`, `search_index_data`, `search_index_docsize`, `search_index_idx`) are skipped.

2. **Live migration** (against `DIRECT_URL`, idempotent batch inserts inside a transaction):
   ```bash
   DIRECT_URL="postgresql://..." node scripts/migrate-sqlite-to-supabase.mjs --live
   ```
   - Uses `SAVEPOINT` + `SET LOCAL session_replication_role = 'replica'` when permitted by your Postgres role, falling back cleanly to topological parent-first order if restricted.
   - Uses `ON CONFLICT DO NOTHING` on standard tables and cleanly reloads `search_index` (letting Postgres regenerate `tsv`).
   - Prints an exact `sqlite_count` vs `pg_count` summary and exits non-zero on any mismatch.

---

## 4. Environment Variables (Vercel Project Settings)

Configure these in **Vercel -> Project Settings -> Environment Variables** (Production & Preview as appropriate):

| Variable | Required | Recommended Value / Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Supabase project URL (`https://<ref>.supabase.co`). |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Supabase public anon key. |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | **Server-only** service role key (bypasses RLS). |
| `DATABASE_URL_POOLED` | Yes | Supavisor transaction pooler URI (port `6543`) for serverless routes. |
| `DATABASE_URL` | Yes | Pooled connection URI fallback (`DATABASE_URL_POOLED ?? DATABASE_URL ?? POSTGRES_URL`). |
| `DIRECT_URL` | Migrations | Direct Postgres URI (port `5432`) for DDL & `migrate-sqlite-to-supabase.mjs`. |
| `DB_BACKEND` | Stage 7.4 | Leave unset or `"sqlite"` until Stage 7.4 cutover; set `"supabase_postgres"` once async repos are wired. |
| `RESEND_API_KEY` | Yes | Resend API key for transactional email verification. |
| `EMAIL_FROM` | Yes | Verified sender address (e.g., `Study Studio <noreply@yourdomain.com>`). |
| `EMAIL_VERIFICATION_DEV_PREVIEW` | Yes | **`false`** in production (never expose verification links in API responses!). |
| `AUTH_SECRET` | Yes | Auth.js v5 secret (`openssl rand -base64 32`). |
| `AUTH_URL` | Yes | Production URL (`https://<your-app>.vercel.app` or custom domain). |
| `AUTH_TRUST_HOST` | Yes | `true` behind Vercel's proxy. |
| `AUTH_GOOGLE_ID` | Yes | Google Cloud OAuth 2.0 Web Client ID. |
| `AUTH_GOOGLE_SECRET` | Yes | Google Cloud OAuth 2.0 Web Client Secret. |
| `TOKEN_ENCRYPTION_KEY` | Yes | 64-char hex or 32-byte base64 key (`openssl rand -hex 32`) for AES-256-GCM encryption of `user_google_tokens`. |
| `ALLOW_LOCAL_GUEST` | Yes | **`false`** in production! |
| `STORAGE_DRIVER` | Yes | **`google_drive`** (Vercel's filesystem is ephemeral; store PDFs in users' Drive `drive.file` folder). |
| `STORAGE_EGRESS_DAILY_BYTES` | Optional | Default `536870912` (512 MiB/user/day). |
| `GEMINI_API_KEY` | Optional | Managed AI platform key (users can still bring their own BYOK key). |
| `MANAGED_AI_DAILY_CALLS` | Optional | Global daily AI ceiling (default `200`). |
| `MANAGED_AI_USER_DAILY_CALLS` | Optional | Per-user daily Managed AI cap (default `30`). |

> [!WARNING]
> Never set `ALLOW_LOCAL_GUEST=true` or `EMAIL_VERIFICATION_DEV_PREVIEW=true` in Production. Never commit `.env.local` or paste `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, or `TOKEN_ENCRYPTION_KEY` into client-side variables (`NEXT_PUBLIC_*`).

---

## 5. Google Cloud OAuth Callback URIs

In **Google Cloud Console -> APIs & Services -> Credentials -> OAuth 2.0 Client ID (Web application)**, register these **exact** Authorized redirect URIs:

- `http://localhost:3000/api/auth/callback/google`
- `http://localhost:3001/api/auth/callback/google`
- `https://<your-app>.vercel.app/api/auth/callback/google`

(If you attach a custom domain, also add `https://<your-custom-domain>/api/auth/callback/google` and update `AUTH_URL`.)

Required OAuth consent screen scopes:
- `openid`
- `email`
- `profile`
- `https://www.googleapis.com/auth/drive.file`

---

## 6. Vercel Function Config (`vercel.json`)

[`vercel.json`](../vercel.json) configures Next.js and raises `maxDuration` to `60` seconds for ingestion, prompt generation, and upload routes:
- `app/api/ca/jobs/route.ts`
- `app/api/ca/jobs/[id]/step/route.ts`
- `app/api/storage/upload-pdf/route.ts`
- `app/api/subjects/[id]/ingest/route.ts`
- `app/api/subjects/[id]/current-affairs/upload/route.ts`
- `app/api/feedback/generate-prompt/route.ts`

Note: `lib/db/postgres.ts` calls `attachDatabasePool(pool)` from `@vercel/functions` so idle `pg.Pool` connections close cleanly under Vercel Fluid Compute. Key API routes also emit low-cardinality `metric()` events via `@vercel/functions` (`auth.login`, `ca.job.step_ms`, `exam.mock.submit`).

---

## 7. Post-Deploy Verification

1. **Health endpoint:**
   ```bash
   curl -i https://<your-app>.vercel.app/api/health
   ```
   Expect HTTP `200` with JSON `{ "backend": "supabase_postgres", "ok": true, "latencyMs": ..., "tableCount": 77 }` (once `DB_BACKEND=supabase_postgres` or `VERCEL=1` with `DATABASE_URL_POOLED` is configured). No DSN or secrets are ever returned.
2. **RLS spot-check in Supabase SQL Editor:**
   ```sql
   SELECT tablename, rowsecurity
   FROM pg_tables
   WHERE schemaname = 'public'
   ORDER BY tablename;
   ```
   Confirm `rowsecurity = true` on all **77** tables.
3. **Full-text search check:**
   ```sql
   SELECT COUNT(*) FROM public.search_index WHERE tsv @@ plainto_tsquery('english', 'constitution');
   ```
4. **Auth smoke test:**
   - Sign in with Google OAuth and confirm redirect back to `/`.
   - Register an email/password account, verify delivery via Resend, confirm `/api/auth/login` returns `403 EMAIL_NOT_VERIFIED` before clicking the link and `200` afterward.

---

## 8. Stage 7.4 Runtime Cutover Status (Completed)

- `lib/db/client.ts`, `lib/db/dialect.ts`, `lib/db/sqlite-adapter.ts`, and `lib/db/postgres-adapter.ts` implement the async `DbClient` interface across all 80 logical tables, `SAVEPOINT`-safe nested transactions, and unified full-text search (`FTS5` locally, stored `tsvector` + `GIN` + triggers on Postgres).
- All 128 `app/api/**/route.ts` handlers, Server Component pages, `auth.ts`, and `lib/` modules use async `DbClient`, enforced by `lib/__tests__/async-db-gate.test.mjs`.
- Before pointing production traffic to Vercel, ensure `DATABASE_URL_POOLED`, `DATABASE_URL`, `DIRECT_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, and `EMAIL_FROM` are populated in Vercel, run `node scripts/migrate-sqlite-to-supabase.mjs --live`, and register `https://study-studio-six.vercel.app/api/auth/callback/google` in Google Cloud Console.
