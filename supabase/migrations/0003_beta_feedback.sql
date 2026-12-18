-- =============================================================================
-- Study Studio — Beta Tester Feedback & Session Communication Tables + RLS
-- Migration: 0003_beta_feedback.sql
--
-- Adds:
--   - public."feedback_sessions"
--   - public."feedback_items"
--   - public."feedback_prompts"
--
-- Tenant & owner RLS model:
--   - Uses `(SELECT public.current_app_user_id())` matching 0002_rls_policies.sql.
--   - Testers have full isolation on their own feedback_sessions & feedback_items.
--   - Owners/admins (checked via public."users".role IN ('owner', 'admin')) can
--     read feedback_sessions and read/update/delete feedback_items.
--   - feedback_prompts are restricted to owner_user_id or users with role
--     IN ('owner', 'admin').
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tables
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public."feedback_sessions" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "started_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  "current_route" TEXT NOT NULL DEFAULT '/',
  "user_agent" TEXT,
  "viewport_json" TEXT,
  "events_json" TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS public."feedback_items" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "session_id" TEXT,
  "route" TEXT NOT NULL,
  "element_mark" TEXT NOT NULL,
  "target_kind" TEXT NOT NULL DEFAULT 'element',
  "element_label" TEXT,
  "element_selector" TEXT,
  "element_tag" TEXT,
  "feature_key" TEXT,
  "bbox_json" TEXT,
  "point_json" TEXT,
  "note" TEXT NOT NULL DEFAULT '',
  "severity" TEXT NOT NULL DEFAULT 'medium',
  "viewport_json" TEXT,
  "recent_events_json" TEXT NOT NULL DEFAULT '[]',
  "status" TEXT NOT NULL DEFAULT 'open',
  "owner_note" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_feedback_items_mark" CHECK (element_mark IN ('clear', 'confusing', 'missing_needed', 'unwanted')),
  CONSTRAINT "chk_feedback_items_target_kind" CHECK (target_kind IN ('element', 'empty_space', 'session')),
  CONSTRAINT "chk_feedback_items_severity" CHECK (severity IN ('low', 'medium', 'high')),
  CONSTRAINT "chk_feedback_items_status" CHECK (status IN ('open', 'triaged', 'prompted', 'resolved', 'dismissed'))
);

CREATE TABLE IF NOT EXISTS public."feedback_prompts" (
  "id" TEXT,
  "owner_user_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "model_used" TEXT NOT NULL DEFAULT 'gemini-helium',
  "feedback_item_ids_json" TEXT NOT NULL DEFAULT '[]',
  "prompt_markdown" TEXT NOT NULL,
  "summary" TEXT NOT NULL DEFAULT '',
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

-- -----------------------------------------------------------------------------
-- 2. Foreign Keys (idempotent)
-- -----------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_feedback_sessions_user_id'
  ) THEN
    ALTER TABLE public."feedback_sessions"
      ADD CONSTRAINT "fk_feedback_sessions_user_id"
      FOREIGN KEY ("user_id") REFERENCES public."users"("id") ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_feedback_items_user_id'
  ) THEN
    ALTER TABLE public."feedback_items"
      ADD CONSTRAINT "fk_feedback_items_user_id"
      FOREIGN KEY ("user_id") REFERENCES public."users"("id") ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_feedback_items_session_id'
  ) THEN
    ALTER TABLE public."feedback_items"
      ADD CONSTRAINT "fk_feedback_items_session_id"
      FOREIGN KEY ("session_id") REFERENCES public."feedback_sessions"("id") ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_feedback_prompts_owner_user_id'
  ) THEN
    ALTER TABLE public."feedback_prompts"
      ADD CONSTRAINT "fk_feedback_prompts_owner_user_id"
      FOREIGN KEY ("owner_user_id") REFERENCES public."users"("id") ON DELETE CASCADE;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Indexes
-- -----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS "idx_feedback_sessions_user"
  ON public."feedback_sessions" ("user_id", "last_seen_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_feedback_items_user"
  ON public."feedback_items" ("user_id", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_feedback_items_status"
  ON public."feedback_items" ("status", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_feedback_items_mark"
  ON public."feedback_items" ("element_mark", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_feedback_items_route"
  ON public."feedback_items" ("route", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_feedback_items_session"
  ON public."feedback_items" ("session_id");

CREATE INDEX IF NOT EXISTS "idx_feedback_prompts_owner"
  ON public."feedback_prompts" ("owner_user_id", "created_at" DESC);

-- -----------------------------------------------------------------------------
-- 4. Row Level Security
-- -----------------------------------------------------------------------------

ALTER TABLE public."feedback_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."feedback_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."feedback_prompts" ENABLE ROW LEVEL SECURITY;

-- feedback_sessions: tester full access; owner/admin read (single policy per action)
DROP POLICY IF EXISTS "feedback_sessions_tenant_isolation" ON public."feedback_sessions";
DROP POLICY IF EXISTS "feedback_sessions_owner_read" ON public."feedback_sessions";
DROP POLICY IF EXISTS "feedback_sessions_select" ON public."feedback_sessions";
CREATE POLICY "feedback_sessions_select" ON public."feedback_sessions"
  FOR SELECT
  USING (
    "user_id" = (SELECT public.current_app_user_id())
    OR EXISTS (
      SELECT 1
      FROM public."users" u
      WHERE u."id" = (SELECT public.current_app_user_id())
        AND u."role" IN ('owner', 'admin')
    )
  );

DROP POLICY IF EXISTS "feedback_sessions_insert" ON public."feedback_sessions";
CREATE POLICY "feedback_sessions_insert" ON public."feedback_sessions"
  FOR INSERT
  WITH CHECK ("user_id" = (SELECT public.current_app_user_id()));

DROP POLICY IF EXISTS "feedback_sessions_update" ON public."feedback_sessions";
CREATE POLICY "feedback_sessions_update" ON public."feedback_sessions"
  FOR UPDATE
  USING ("user_id" = (SELECT public.current_app_user_id()))
  WITH CHECK ("user_id" = (SELECT public.current_app_user_id()));

DROP POLICY IF EXISTS "feedback_sessions_delete" ON public."feedback_sessions";
CREATE POLICY "feedback_sessions_delete" ON public."feedback_sessions"
  FOR DELETE
  USING ("user_id" = (SELECT public.current_app_user_id()));

-- feedback_items: tester full access; owner/admin read/update/delete (single policy per action)
DROP POLICY IF EXISTS "feedback_items_tenant_isolation" ON public."feedback_items";
DROP POLICY IF EXISTS "feedback_items_owner_read" ON public."feedback_items";
DROP POLICY IF EXISTS "feedback_items_owner_update" ON public."feedback_items";
DROP POLICY IF EXISTS "feedback_items_owner_delete" ON public."feedback_items";
DROP POLICY IF EXISTS "feedback_items_select" ON public."feedback_items";
CREATE POLICY "feedback_items_select" ON public."feedback_items"
  FOR SELECT
  USING (
    "user_id" = (SELECT public.current_app_user_id())
    OR EXISTS (
      SELECT 1
      FROM public."users" u
      WHERE u."id" = (SELECT public.current_app_user_id())
        AND u."role" IN ('owner', 'admin')
    )
  );

DROP POLICY IF EXISTS "feedback_items_insert" ON public."feedback_items";
CREATE POLICY "feedback_items_insert" ON public."feedback_items"
  FOR INSERT
  WITH CHECK ("user_id" = (SELECT public.current_app_user_id()));

DROP POLICY IF EXISTS "feedback_items_update" ON public."feedback_items";
CREATE POLICY "feedback_items_update" ON public."feedback_items"
  FOR UPDATE
  USING (
    "user_id" = (SELECT public.current_app_user_id())
    OR EXISTS (
      SELECT 1
      FROM public."users" u
      WHERE u."id" = (SELECT public.current_app_user_id())
        AND u."role" IN ('owner', 'admin')
    )
  )
  WITH CHECK (
    "user_id" = (SELECT public.current_app_user_id())
    OR EXISTS (
      SELECT 1
      FROM public."users" u
      WHERE u."id" = (SELECT public.current_app_user_id())
        AND u."role" IN ('owner', 'admin')
    )
  );

DROP POLICY IF EXISTS "feedback_items_delete" ON public."feedback_items";
CREATE POLICY "feedback_items_delete" ON public."feedback_items"
  FOR DELETE
  USING (
    "user_id" = (SELECT public.current_app_user_id())
    OR EXISTS (
      SELECT 1
      FROM public."users" u
      WHERE u."id" = (SELECT public.current_app_user_id())
        AND u."role" IN ('owner', 'admin')
    )
  );

-- feedback_prompts: owner_user_id or owner/admin role only
DROP POLICY IF EXISTS "feedback_prompts_owner_isolation" ON public."feedback_prompts";
CREATE POLICY "feedback_prompts_owner_isolation" ON public."feedback_prompts"
  FOR ALL
  USING (
    "owner_user_id" = (SELECT public.current_app_user_id())
    OR EXISTS (
      SELECT 1
      FROM public."users" u
      WHERE u."id" = (SELECT public.current_app_user_id())
        AND u."role" IN ('owner', 'admin')
    )
  )
  WITH CHECK (
    "owner_user_id" = (SELECT public.current_app_user_id())
    OR EXISTS (
      SELECT 1
      FROM public."users" u
      WHERE u."id" = (SELECT public.current_app_user_id())
        AND u."role" IN ('owner', 'admin')
    )
  );
