-- =============================================================================
-- Study Studio — Auto-Captured Error Inbox Table + RLS
-- Migration: 0006_error_logs.sql
--
-- Keeps automatically logged API, AI fallback, network, and runtime errors
-- completely separate from manual Beta Feedback Inbox (`feedback_items`).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public."error_logs" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status_code" INTEGER,
  "http_method" TEXT,
  "endpoint" TEXT,
  "route" TEXT NOT NULL DEFAULT '/',
  "feature" TEXT,
  "message" TEXT NOT NULL,
  "detail_json" TEXT NOT NULL DEFAULT '{}',
  "fingerprint" TEXT NOT NULL,
  "occurrence_count" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL DEFAULT 'open',
  "owner_note" TEXT,
  "first_seen_at" TEXT NOT NULL,
  "last_seen_at" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_error_logs_source" CHECK (
    source IN ('api_error', 'ai_fallback', 'runtime_error', 'unhandled_rejection', 'ui_error')
  ),
  CONSTRAINT "chk_error_logs_status" CHECK (
    status IN ('open', 'acknowledged', 'resolved', 'ignored')
  )
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_error_logs_user_id'
  ) THEN
    ALTER TABLE public."error_logs"
      ADD CONSTRAINT "fk_error_logs_user_id"
      FOREIGN KEY ("user_id") REFERENCES public."users"("id") ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "idx_error_logs_status"
  ON public."error_logs" ("status", "last_seen_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_error_logs_user"
  ON public."error_logs" ("user_id", "last_seen_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_error_logs_fp"
  ON public."error_logs" ("fingerprint", "user_id", "status");

ALTER TABLE public."error_logs" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "error_logs_select" ON public."error_logs";
CREATE POLICY "error_logs_select" ON public."error_logs"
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

DROP POLICY IF EXISTS "error_logs_insert" ON public."error_logs";
CREATE POLICY "error_logs_insert" ON public."error_logs"
  FOR INSERT
  WITH CHECK ("user_id" = (SELECT public.current_app_user_id()));

DROP POLICY IF EXISTS "error_logs_update" ON public."error_logs";
CREATE POLICY "error_logs_update" ON public."error_logs"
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

DROP POLICY IF EXISTS "error_logs_delete" ON public."error_logs";
CREATE POLICY "error_logs_delete" ON public."error_logs"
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
