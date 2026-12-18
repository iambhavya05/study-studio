# SQLite Table User-Scope Audit

Complete audit of all **80** logical SQLite tables defined in `lib/db.ts` (76 base + `email_verification_tokens` + 3 beta feedback tables + `search_index` FTS5 virtual table).

## Conventions

- **`user_id` (direct column):** Table carries its own `user_id` column. Additive Phase 7 migration added `user_id TEXT NOT NULL DEFAULT '__local__'` where missing on top-level tables and backfilled `NULL`/empty rows to `'__local__'`.
- **Parent-scoped:** Table has no standalone `user_id` column because every row belongs to a parent entity with a direct `user_id` (`subjects`, `goal_tracks`, `exam_profiles`, or `users`). Route guards verify ownership of the parent entity via `withSubjectAccess`, `withTrackAccess`, or `withUserScope`.
- **Global / Auth:** Shared non-tenant cache, auth identity/session tables, or legacy local-guest fallback table.

---

## 1. Global & Auth Tables (5)

| Table | Scope Category | Notes |
| --- | --- | --- |
| `users` | Auth identity | Primary key `id`; `email` and `google_sub` unique. |
| `sessions` | Auth session | Legacy/DB session tokens referencing `users(id)` (`ON DELETE CASCADE`). |
| `settings` | Local fallback | Global key-value fallback used only when `userId` is `__local__` / unscoped. Scoped users read/write `user_settings`. |
| `exam_scout_cache` | Global cache | Shared official-exam scout cache keyed by `cache_key`. |
| `search_index` | FTS5 virtual table | Indexed rows store `subject_id`; `searchFts()` joins `subjects` and filters `s.user_id = ?` for scoped users. |

## 2. Tables with Direct `user_id` / `scope_key` / `owner_user_id` (27)

| Table | Column | Phase 7 Action |
| --- | --- | --- |
| `user_settings` | `user_id` (PK, FK -> `users`) | Existing |
| `user_clock_preferences` | `user_id` (PK) | Existing |
| `user_google_tokens` | `user_id` (PK, FK -> `users`) | **Added (Phase 7)** — stores AES-256-GCM encrypted refresh token |
| `user_drive_folders` | `user_id` (PK, FK -> `users`) | **Added (Phase 7)** — Drive root & uploads folder IDs |
| `stored_pdf_files` | `user_id NOT NULL` | **Added (Phase 7)** — indexed `(user_id, created_at DESC)` |
| `storage_egress_daily` | `user_id` (PK part) | **Added (Phase 7)** — per-user daily byte/request cap |
| `ai_usage_daily` | `scope_key` (PK part) | **Added (Phase 7)** — `'__global__'` ceiling + per-user managed cap |
| `subjects` | `user_id` (nullable FK -> `users`) | Existing; backfilled `NULL`/empty rows to `'__local__'` on migration |
| `chunk_dwell_segments` | `user_id NOT NULL` | Existing |
| `knowledge_gaps` | `user_id NOT NULL` | Existing |
| `tutor_sessions` | `user_id NOT NULL` | Existing |
| `bulk_link_queue` | `user_id NOT NULL` | Existing |
| `goal_tracks` | `user_id NOT NULL` | Existing |
| `exam_mock_attempts` | `user_id NOT NULL` | Existing |
| `ca_sources` | `user_id NOT NULL` | Existing; added `storage_file_id TEXT` |
| `ca_issue_threads` | `user_id NOT NULL` | Existing |
| `ca_entries` | `user_id NOT NULL` | Existing |
| `track_vault_files` | `user_id NOT NULL` | Existing |
| `ca_ingestion_jobs` | `user_id NOT NULL` | Existing; added `storage_ref_json TEXT`, backfilled empty -> `'__local__'` |
| `ca_clippings` | `user_id NOT NULL` | Existing; backfilled empty -> `'__local__'` |
| `exam_profiles` | `user_id NOT NULL DEFAULT '__local__'` | **Added `user_id` (Phase 7)** + backfill + `idx_exam_profiles_user` |
| `time_events` | `user_id NOT NULL DEFAULT '__local__'` | **Added `user_id` (Phase 7)** + backfill + `idx_time_events_user` |
| `blueprint_intake_uploads` | `user_id NOT NULL DEFAULT '__local__'` | **Added `user_id` (Phase 7)** + backfill + `idx_blueprint_intake_user` |
| `email_verification_tokens` | `user_id NOT NULL` (FK -> `users`) | **Added (Phase 7)** — hashed single-use email verification tokens (`idx_email_verif_user`, `idx_email_verif_email`) |
| `feedback_sessions` | `user_id NOT NULL` (FK -> `users`) | **Added (Beta Feedback)** — sanitized interaction buffer capped at 50 events (`idx_feedback_sessions_user`); owner/admin read via RLS |
| `feedback_items` | `user_id NOT NULL` (FK -> `users`) | **Added (Beta Feedback)** — pinned element/empty-space/session feedback items with `status` & `owner_note` (`idx_feedback_items_user/status/mark/route/session`); owner/admin read/update/delete via RLS |
| `feedback_prompts` | `owner_user_id NOT NULL` (FK -> `users`) | **Added (Beta Feedback)** — generated `gemini-helium` Antigravity prompts (`idx_feedback_prompts_owner`); owner/admin-only via RLS |

*(Count note: 27 tables in Section 2; total across Sections 1–5 = 5 + 27 + 21 + 23 + 4 = 80.)*

## 3. Parent-Scoped via `subjects.id` (21)

| Table | Parent Link |
| --- | --- |
| `sources` | `subject_id -> subjects(id)` |
| `chunks` | `subject_id -> subjects(id)` |
| `anomalies` | `subject_id -> subjects(id)` |
| `notes` | `subject_id -> subjects(id)` |
| `evaluations` | `subject_id -> subjects(id)` |
| `live_sessions` | `subject_id -> subjects(id)` |
| `study_materials` | `subject_id` (+ added `storage_file_id TEXT` in Phase 7) |
| `highlights` | `subject_id` |
| `video_watch_states` | `subject_id -> subjects(id)` |
| `video_bookmarks` | `subject_id -> subjects(id)` |
| `subject_objectives` | `subject_id -> subjects(id)` |
| `media_assets` | `subject_id -> subjects(id)` |
| `studio_artifacts` | `subject_id -> subjects(id)` |
| `notebook_links` | `subject_id -> subjects(id)` |
| `notebook_source_links` | `subject_id -> subjects(id)` |
| `explanations` | `chunk_id -> chunks(id) -> subjects(id)` |
| `doubts` | `chunk_id -> chunks(id) -> subjects(id)` |
| `visual_explanations` | `chunk_id -> chunks(id) -> subjects(id)` |
| `evaluation_questions` | `evaluation_id -> evaluations(id) -> subjects(id)` |
| `live_turns` | `session_id -> live_sessions(id) -> subjects(id)` |
| `objective_items` | `objective_id -> subject_objectives(id) -> subjects(id)` |

## 4. Parent-Scoped via `goal_tracks.id` (23)

| Table | Parent Link |
| --- | --- |
| `track_milestones` | `track_id -> goal_tracks(id)` |
| `track_subjects` | `track_id -> goal_tracks(id)` |
| `exam_stages` | `track_id -> goal_tracks(id)` |
| `exam_sections` | `track_id -> goal_tracks(id)` |
| `research_approaches` | `track_id -> goal_tracks(id)` |
| `work_deliverables` | `track_id -> goal_tracks(id)` |
| `syllabus_nodes` | `track_id -> goal_tracks(id)` |
| `syllabus_node_edges` | `track_id -> goal_tracks(id)` |
| `official_notice_diffs` | `track_id -> goal_tracks(id)` |
| `objectives` | `track_id -> goal_tracks(id)` |
| `prep_phases` | `track_id -> goal_tracks(id)` |
| `cadence_blocks` | `track_id -> goal_tracks(id)` |
| `critical_risks` | `track_id -> goal_tracks(id)` |
| `effort_ledger_events` | `track_id -> goal_tracks(id)` |
| `corrective_actions` | `track_id -> goal_tracks(id)` |
| `paper_craft_sessions` | `track_id -> goal_tracks(id)` |
| `coaching_skill_runs` | `track_id -> goal_tracks(id)` |
| `red_sheets` | `track_id -> goal_tracks(id)` |
| `stage_node_targets` | `stage_id -> exam_stages(id) -> goal_tracks(id)` |
| `syllabus_node_links` | `syllabus_node_id -> syllabus_nodes(id) -> goal_tracks(id)` |
| `objective_versions` | `objective_id -> objectives(id) -> goal_tracks(id)` |
| `objective_revisions` | `objective_id -> objectives(id) -> goal_tracks(id)` |
| `attempt_windows` | `stage_id -> exam_stages(id) -> goal_tracks(id)` |

## 5. Parent-Scoped via `exam_profiles.id` (4)

| Table | Parent Link |
| --- | --- |
| `learning_nodes` | `exam_profile_id -> exam_profiles(id)` |
| `node_edges` | `from_node_id / to_node_id -> learning_nodes(id) -> exam_profiles(id)` |
| `node_chunk_links` | `node_id -> learning_nodes(id) -> exam_profiles(id)` |
| `node_mastery_fsrs` | `node_id -> learning_nodes(id) -> exam_profiles(id)` |

## API Route Enforcement Status

- All **128** API route files under `app/api/**/route.ts` are accounted for:
  - **121** guarded by `withUserScope` / `requireUserScope` / `requireUser` / `withSubjectAccess` / `withTrackAccess` (including all 10 `app/api/exam/*` routes, `app/api/auth/me/route.ts`, and all 5 `app/api/feedback/**` routes).
  - **7** genuinely public routes listed in `lib/auth/public-routes.ts`: `app/api/auth/[...nextauth]/route.ts`, `app/api/auth/register/route.ts`, `app/api/auth/login/route.ts`, `app/api/auth/logout/route.ts`, `app/api/auth/verify-email/route.ts`, `app/api/auth/resend-verification/route.ts`, and `app/api/health/route.ts`.
- Follow-up beta hardening note: `app/api/exam/*` routes are now wrapped in `withUserScope(req, ...)` (returning `401` when unauthenticated and `ALLOW_LOCAL_GUEST !== "true"`). Query-level `user_id` filtering on `exam_profiles` / `time_events` inside `lib/exam/*` helpers should be added when multiple beta users create distinct custom exam profiles.
