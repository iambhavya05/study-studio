# Study Studio

Next.js 16 study workspace backed by SQLite (`better-sqlite3`) locally, Auth.js v5 (Google OAuth + verified email/password), optional Google Drive (`drive.file`) PDF storage, and managed or BYOK AI providers. Supabase Postgres schema, RLS policies, connection helpers, and migration tooling are prepared for Vercel deployment (see [docs/vercel-supabase-deploy.md](./docs/vercel-supabase-deploy.md); async runtime cutover of synchronous `getDb()` callers is Stage 7.4).

## Getting Started

```bash
npm install
cp .env.example .env.local
# Populate AUTH_SECRET, AUTH_GOOGLE_ID, AUTH_GOOGLE_SECRET, TOKEN_ENCRYPTION_KEY
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

To run locally without Google OAuth during development, explicitly set:

```bash
ALLOW_LOCAL_GUEST=true
```

Guest mode is controlled **only** by `ALLOW_LOCAL_GUEST === "true"` (default `false`). It is never inferred from `NODE_ENV`.

## Environment Variables

See [`.env.example`](./.env.example) for the complete template:

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `AUTH_SECRET` | Yes (when guest mode is off) | — | Auth.js v5 JWT signing/encryption secret (`openssl rand -base64 32`). |
| `AUTH_URL` | Beta / prod | `http://localhost:3000` | Public base URL of the app. |
| `AUTH_TRUST_HOST` | Behind proxy | `true` | Allows Auth.js to trust forwarded host headers in persistent containers. |
| `AUTH_GOOGLE_ID` | Yes (for Google sign-in) | — | Google Cloud OAuth 2.0 Web Client ID. |
| `AUTH_GOOGLE_SECRET` | Yes (for Google sign-in) | — | Google Cloud OAuth 2.0 Web Client Secret. |
| `TOKEN_ENCRYPTION_KEY` | Yes (for Drive refresh tokens) | — | AES-256-GCM key (`openssl rand -hex 32` recommended) for `user_google_tokens`. |
| `RESEND_API_KEY` | Yes (prod email verification) | — | Resend API key for verification emails. |
| `EMAIL_FROM` | Yes (prod email verification) | — | Verified Resend sender address. |
| `EMAIL_VERIFICATION_DEV_PREVIEW` | No | `false` | Local dev only; keep `false` in production. |
| `DB_BACKEND` | No | `sqlite` | `sqlite` locally or `supabase_postgres` after Stage 7.4 runtime cutover. |
| `NEXT_PUBLIC_SUPABASE_URL` | Vercel / Supabase | — | Supabase project URL. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Vercel / Supabase | — | Supabase public anon key. |
| `SUPABASE_SERVICE_ROLE_KEY` | Vercel / Supabase | — | Server-only Supabase `service_role` key. |
| `DATABASE_URL_POOLED` | Vercel / Supabase | — | Supavisor pooled connection string (transaction mode) for serverless runtime. |
| `DATABASE_URL` | Vercel / Supabase | — | Pooled connection string fallback. |
| `DIRECT_URL` | Migrations | — | Direct (non-pooled) Postgres connection string for DDL & data migration. |
| `ALLOW_LOCAL_GUEST` | No | `false` | Set `true` only for explicit local guest access. |
| `STORAGE_DRIVER` | No | `google_drive` | PDF storage backend (`local` or `google_drive`). |
| `STORAGE_EGRESS_DAILY_BYTES` | No | `536870912` | Per-user daily PDF egress limit in bytes (512 MiB). |
| `GEMINI_API_KEY` | Optional | — | Platform key for Managed AI (`gemini-helium` default) when users have no BYOK key. |
| `MANAGED_AI_DAILY_CALLS` | No | `200` | Global daily AI call ceiling across all users (including BYOK). |
| `MANAGED_AI_USER_DAILY_CALLS` | No | `30` | Per-user daily call cap for Managed AI users. |
| `FEEDBACK_OWNER_EMAIL` | Beta feedback | — | Verified email of the owner account allowed to view `/feedback` inbox and generate prompts. |
| `FEEDBACK_OWNER_NAME` | No | `Bhavya Choudhary` | Display label shown in the beta tester feedback widget (`"Send to ..."`). |
| `DISABLE_DB_AUTO_BACKUP` | No | `false` | Set `true` only inside ephemeral automated test suites. |

## Beta Tester Feedback & Helium Prompt Generator

- A floating **Feedback** pill (bottom-right, suppressed on `/signin` and `/verify-email`) lets testers inspect and mark any UI element—or click an empty space—as **Clear**, **Confusing**, **Missing / Needed**, or **Unwanted**, or send a general session note.
- A sanitized client-side interaction ring buffer (max 40 events: routes, clicks, runtime errors, failed fetch statuses — never input values or secrets) attaches to each submission.
- The owner (**Bhavya Choudhary**, gated by `users.role IN ('owner','admin')` or `FEEDBACK_OWNER_EMAIL` — never by self-registered `display_name`) reviews submissions at `/feedback` and generates copy-ready **Antigravity prompts** via **`gemini-helium`** (`POST /api/feedback/generate-prompt`), honoring BYOK keys and managed daily AI quotas with explicit `503`/`429` raw-context fallback (no fabricated output).
- Default fast Gemini model across the app is **`gemini-helium`**; saved legacy `gemini-4-hydrogen` (and `gemini-2.5-*` except `gemini-2.5-pro` → `gemini-4-carbon`) automatically normalize to `gemini-helium`.

## Google Cloud OAuth Setup (Beta Checklist)

> Note: Google Cloud Console configuration must be completed manually by the project owner; it is **not** automated or pre-verified by this repo.

1. **Create OAuth 2.0 Client ID** (Application type: **Web application**).
2. **Register exact Authorized redirect URIs:**
   - Localhost (3000): `http://localhost:3000/api/auth/callback/google`
   - Localhost (3001): `http://localhost:3001/api/auth/callback/google`
   - Vercel / production: `https://<your-app>.vercel.app/api/auth/callback/google`
3. **OAuth Consent Screen scopes:**
   - `openid`
   - `email`
   - `profile`
   - `https://www.googleapis.com/auth/drive.file` (non-sensitive per-file Drive scope)
4. **Testing mode (fastest for private beta):**
   - Add up to **100 Gmail accounts** under **OAuth consent screen -> Test users**.
   - **Important limitation:** Refresh tokens issued while the app is in **Testing** publishing status expire after **7 days**. Users whose tokens expire will receive an HTTP `401` (`DRIVE_RECONSENT_REQUIRED`) and be routed to `/signin?reason=reconsent` to re-authorize.
5. **Production mode ("unverified app" checklist placeholder):**
   - [ ] Privacy policy URL published and linked on the consent screen.
   - [ ] App home page URL published (`https://<beta-host>`).
   - [ ] Authorized domain verified in Google Search Console.
   - [ ] Decide whether to remain unverified (users see Google's "unverified app" warning) or submit for Google OAuth verification (not yet completed).

## SQLite Persistence & Backups

Study Studio keeps SQLite (`data/study-studio.db`) on a persistent volume.

- **Automatic pre-migration backup:** `lib/db-backup.ts` snapshots an existing DB synchronously using `VACUUM INTO` into `backups/` before Phase 7 additive migrations run, retaining the newest 14 `.db` backups.
- **Manual / cron backup:** Run [`scripts/backup-sqlite.sh`](./scripts/backup-sqlite.sh) (requires the `sqlite3` CLI on Linux/macOS containers):

```sh
./scripts/backup-sqlite.sh data/study-studio.db backups
```

- `data/` contents are gitignored **except** tracked catalog files under `data/exam-catalog/`.

## Vercel + Supabase Deployment Prep

Full deployment runbook: [docs/vercel-supabase-deploy.md](./docs/vercel-supabase-deploy.md).

```bash
node scripts/generate-supabase-schema.mjs
node scripts/migrate-sqlite-to-supabase.mjs --dry-run
```

> **Note:** Stage 7.4 async runtime cutover is complete (`lib/db/client.ts` + `lib/db/postgres-adapter.ts` + `lib/db/sqlite-adapter.ts`, enforced by `lib/__tests__/async-db-gate.test.mjs`). `supabase/migrations/0001_initial_schema.sql` (77 tables), `0002_rls_policies.sql` (77/77 RLS), `0003_beta_feedback.sql` (3 feedback tables + RLS = 80 Study Studio tables total), `0004_search_index_triggers.sql` (18 FTS triggers), `lib/supabase/*`, `app/api/health/route.ts`, and `vercel.json` are all ready.

## Scripts

```bash
npm run dev
npm run typecheck
npm run lint
npm test
```
