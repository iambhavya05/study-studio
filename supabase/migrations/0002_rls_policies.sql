-- =============================================================================
-- Study Studio — Row Level Security (RLS) Policies for ALL 77 Logical Tables
--
-- Tenant resolution:
--   `public.current_app_user_id()` reads the per-transaction Postgres setting
--   `app.current_user_id` (set via `withPgUserTransaction()` in `lib/db/postgres.ts`),
--   falling back to Supabase Auth's `auth.uid()::text` for direct PostgREST access.
--
-- Service role note:
--   Supabase's `service_role` bypasses RLS automatically for privileged server
--   operations (signup, email verification token creation/lookup, global AI daily
--   ceiling `ai_usage_daily` scope `'__global__'`, `settings`, `exam_scout_cache` writes).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.current_app_user_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT NULLIF(pg_catalog.current_setting('app.current_user_id', true), '')),
    (SELECT auth.uid())::text
  );
$$;

-- -----------------------------------------------------------------------------
-- 1. Enable Row Level Security on ALL 77 logical tables
-- -----------------------------------------------------------------------------

ALTER TABLE public."ai_usage_daily" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."anomalies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."attempt_windows" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."blueprint_intake_uploads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."bulk_link_queue" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ca_clippings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ca_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ca_ingestion_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ca_issue_threads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ca_sources" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."cadence_blocks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."chunk_dwell_segments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."chunks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."coaching_skill_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."corrective_actions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."critical_risks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."doubts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."effort_ledger_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."email_verification_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."evaluation_questions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."evaluations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."exam_mock_attempts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."exam_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."exam_scout_cache" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."exam_sections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."exam_stages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."explanations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."goal_tracks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."highlights" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."knowledge_gaps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."learning_nodes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."live_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."live_turns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."media_assets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."node_chunk_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."node_edges" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."node_mastery_fsrs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."notebook_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."notebook_source_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."notes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."objective_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."objective_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."objective_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."objectives" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."official_notice_diffs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."paper_craft_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."prep_phases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."red_sheets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."research_approaches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."search_index" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."sources" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."stage_node_targets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."storage_egress_daily" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."stored_pdf_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."studio_artifacts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."study_materials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."subject_objectives" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."subjects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."syllabus_node_edges" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."syllabus_node_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."syllabus_nodes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."time_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."track_milestones" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."track_subjects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."track_vault_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."tutor_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."user_clock_preferences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."user_drive_folders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."user_google_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."user_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."video_bookmarks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."video_watch_states" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."visual_explanations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."work_deliverables" ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 2. Direct user-owned tables (24 tables)
-- -----------------------------------------------------------------------------

DO $$
DECLARE
  tbl TEXT;
  direct_tables TEXT[] := ARRAY[
    'subjects',
    'goal_tracks',
    'user_settings',
    'user_clock_preferences',
    'user_google_tokens',
    'user_drive_folders',
    'stored_pdf_files',
    'storage_egress_daily',
    'chunk_dwell_segments',
    'knowledge_gaps',
    'tutor_sessions',
    'bulk_link_queue',
    'exam_mock_attempts',
    'ca_sources',
    'ca_issue_threads',
    'ca_entries',
    'track_vault_files',
    'ca_ingestion_jobs',
    'ca_clippings',
    'exam_profiles',
    'time_events',
    'blueprint_intake_uploads',
    'sessions',
    'email_verification_tokens'
  ];
BEGIN
  FOREACH tbl IN ARRAY direct_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_tenant_isolation', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING ("user_id" = (SELECT public.current_app_user_id())) WITH CHECK ("user_id" = (SELECT public.current_app_user_id()));',
      tbl || '_tenant_isolation',
      tbl
    );
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Identity, quota, cache, and service-only tables (4 tables)
-- -----------------------------------------------------------------------------

DROP POLICY IF EXISTS "users_self_isolation" ON public."users";
CREATE POLICY "users_self_isolation" ON public."users"
  FOR ALL
  USING ("id" = (SELECT public.current_app_user_id()))
  WITH CHECK ("id" = (SELECT public.current_app_user_id()));

-- Users may read only their own daily AI usage row; service_role manages writes
-- and enforces the global '__global__' ceiling row.
DROP POLICY IF EXISTS "ai_usage_daily_self_read" ON public."ai_usage_daily";
CREATE POLICY "ai_usage_daily_self_read" ON public."ai_usage_daily"
  FOR SELECT
  USING ("scope_key" = (SELECT public.current_app_user_id()));

-- Official exam scout cache is readable by signed-in clients; writes are service_role only.
DROP POLICY IF EXISTS "exam_scout_cache_public_read" ON public."exam_scout_cache";
CREATE POLICY "exam_scout_cache_public_read" ON public."exam_scout_cache"
  FOR SELECT
  TO authenticated
  USING (true);

-- `settings` is intentionally locked to service_role only (no anon/user policy).

-- -----------------------------------------------------------------------------
-- 4. Full-text search index scoped via subjects (1 table)
-- -----------------------------------------------------------------------------

DROP POLICY IF EXISTS "search_index_subject_isolation" ON public."search_index";
CREATE POLICY "search_index_subject_isolation" ON public."search_index"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."subjects" s
      WHERE s."id" = "search_index"."subject_id"
        AND s."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."subjects" s
      WHERE s."id" = "search_index"."subject_id"
        AND s."user_id" = (SELECT public.current_app_user_id())
    )
  );

-- -----------------------------------------------------------------------------
-- 5. Subject-scoped child tables (`subject_id` -> `subjects.user_id`) (15 tables)
-- -----------------------------------------------------------------------------

DO $$
DECLARE
  tbl TEXT;
  subject_tables TEXT[] := ARRAY[
    'anomalies',
    'chunks',
    'evaluations',
    'highlights',
    'live_sessions',
    'media_assets',
    'notebook_links',
    'notebook_source_links',
    'notes',
    'sources',
    'studio_artifacts',
    'study_materials',
    'subject_objectives',
    'video_bookmarks',
    'video_watch_states'
  ];
BEGIN
  FOREACH tbl IN ARRAY subject_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_subject_isolation', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (EXISTS (SELECT 1 FROM public."subjects" s WHERE s."id" = %I."subject_id" AND s."user_id" = (SELECT public.current_app_user_id()))) WITH CHECK (EXISTS (SELECT 1 FROM public."subjects" s WHERE s."id" = %I."subject_id" AND s."user_id" = (SELECT public.current_app_user_id())));',
      tbl || '_subject_isolation',
      tbl,
      tbl,
      tbl
    );
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 6. Track-scoped child tables (`track_id` -> `goal_tracks.user_id`) (18 tables)
-- -----------------------------------------------------------------------------

DO $$
DECLARE
  tbl TEXT;
  track_tables TEXT[] := ARRAY[
    'cadence_blocks',
    'coaching_skill_runs',
    'corrective_actions',
    'critical_risks',
    'effort_ledger_events',
    'exam_sections',
    'exam_stages',
    'objectives',
    'official_notice_diffs',
    'paper_craft_sessions',
    'prep_phases',
    'red_sheets',
    'research_approaches',
    'syllabus_node_edges',
    'syllabus_nodes',
    'track_milestones',
    'track_subjects',
    'work_deliverables'
  ];
BEGIN
  FOREACH tbl IN ARRAY track_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_track_isolation', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (EXISTS (SELECT 1 FROM public."goal_tracks" gt WHERE gt."id" = %I."track_id" AND gt."user_id" = (SELECT public.current_app_user_id()))) WITH CHECK (EXISTS (SELECT 1 FROM public."goal_tracks" gt WHERE gt."id" = %I."track_id" AND gt."user_id" = (SELECT public.current_app_user_id())));',
      tbl || '_track_isolation',
      tbl,
      tbl,
      tbl
    );
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 7. Grandchild & exam-profile-scoped tables (15 tables)
-- -----------------------------------------------------------------------------

-- Via chunks -> subjects
DO $$
DECLARE
  tbl TEXT;
  chunk_tables TEXT[] := ARRAY[
    'doubts',
    'explanations',
    'visual_explanations'
  ];
BEGIN
  FOREACH tbl IN ARRAY chunk_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_chunk_isolation', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (EXISTS (SELECT 1 FROM public."chunks" c JOIN public."subjects" s ON s."id" = c."subject_id" WHERE c."id" = %I."chunk_id" AND s."user_id" = (SELECT public.current_app_user_id()))) WITH CHECK (EXISTS (SELECT 1 FROM public."chunks" c JOIN public."subjects" s ON s."id" = c."subject_id" WHERE c."id" = %I."chunk_id" AND s."user_id" = (SELECT public.current_app_user_id())));',
      tbl || '_chunk_isolation',
      tbl,
      tbl,
      tbl
    );
  END LOOP;
END $$;

-- evaluation_questions via evaluations -> subjects
DROP POLICY IF EXISTS "evaluation_questions_isolation" ON public."evaluation_questions";
CREATE POLICY "evaluation_questions_isolation" ON public."evaluation_questions"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."evaluations" e
      JOIN public."subjects" s ON s."id" = e."subject_id"
      WHERE e."id" = "evaluation_questions"."evaluation_id"
        AND s."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."evaluations" e
      JOIN public."subjects" s ON s."id" = e."subject_id"
      WHERE e."id" = "evaluation_questions"."evaluation_id"
        AND s."user_id" = (SELECT public.current_app_user_id())
    )
  );

-- live_turns via live_sessions -> subjects
DROP POLICY IF EXISTS "live_turns_isolation" ON public."live_turns";
CREATE POLICY "live_turns_isolation" ON public."live_turns"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."live_sessions" ls
      JOIN public."subjects" s ON s."id" = ls."subject_id"
      WHERE ls."id" = "live_turns"."session_id"
        AND s."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."live_sessions" ls
      JOIN public."subjects" s ON s."id" = ls."subject_id"
      WHERE ls."id" = "live_turns"."session_id"
        AND s."user_id" = (SELECT public.current_app_user_id())
    )
  );

-- objective_items via subject_objectives -> subjects
DROP POLICY IF EXISTS "objective_items_isolation" ON public."objective_items";
CREATE POLICY "objective_items_isolation" ON public."objective_items"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."subject_objectives" so
      JOIN public."subjects" s ON s."id" = so."subject_id"
      WHERE so."id" = "objective_items"."objective_id"
        AND s."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."subject_objectives" so
      JOIN public."subjects" s ON s."id" = so."subject_id"
      WHERE so."id" = "objective_items"."objective_id"
        AND s."user_id" = (SELECT public.current_app_user_id())
    )
  );

-- attempt_windows & stage_node_targets via exam_stages -> goal_tracks
DROP POLICY IF EXISTS "attempt_windows_isolation" ON public."attempt_windows";
CREATE POLICY "attempt_windows_isolation" ON public."attempt_windows"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."exam_stages" es
      JOIN public."goal_tracks" gt ON gt."id" = es."track_id"
      WHERE es."id" = "attempt_windows"."stage_id"
        AND gt."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."exam_stages" es
      JOIN public."goal_tracks" gt ON gt."id" = es."track_id"
      WHERE es."id" = "attempt_windows"."stage_id"
        AND gt."user_id" = (SELECT public.current_app_user_id())
    )
  );

DROP POLICY IF EXISTS "stage_node_targets_isolation" ON public."stage_node_targets";
CREATE POLICY "stage_node_targets_isolation" ON public."stage_node_targets"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."exam_stages" es
      JOIN public."goal_tracks" gt ON gt."id" = es."track_id"
      WHERE es."id" = "stage_node_targets"."stage_id"
        AND gt."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."exam_stages" es
      JOIN public."goal_tracks" gt ON gt."id" = es."track_id"
      WHERE es."id" = "stage_node_targets"."stage_id"
        AND gt."user_id" = (SELECT public.current_app_user_id())
    )
  );

-- syllabus_node_links via syllabus_nodes -> goal_tracks
DROP POLICY IF EXISTS "syllabus_node_links_isolation" ON public."syllabus_node_links";
CREATE POLICY "syllabus_node_links_isolation" ON public."syllabus_node_links"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."syllabus_nodes" sn
      JOIN public."goal_tracks" gt ON gt."id" = sn."track_id"
      WHERE sn."id" = "syllabus_node_links"."syllabus_node_id"
        AND gt."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."syllabus_nodes" sn
      JOIN public."goal_tracks" gt ON gt."id" = sn."track_id"
      WHERE sn."id" = "syllabus_node_links"."syllabus_node_id"
        AND gt."user_id" = (SELECT public.current_app_user_id())
    )
  );

-- objective_versions & objective_revisions via objectives -> goal_tracks
DROP POLICY IF EXISTS "objective_versions_isolation" ON public."objective_versions";
CREATE POLICY "objective_versions_isolation" ON public."objective_versions"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."objectives" o
      JOIN public."goal_tracks" gt ON gt."id" = o."track_id"
      WHERE o."id" = "objective_versions"."objective_id"
        AND gt."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."objectives" o
      JOIN public."goal_tracks" gt ON gt."id" = o."track_id"
      WHERE o."id" = "objective_versions"."objective_id"
        AND gt."user_id" = (SELECT public.current_app_user_id())
    )
  );

DROP POLICY IF EXISTS "objective_revisions_isolation" ON public."objective_revisions";
CREATE POLICY "objective_revisions_isolation" ON public."objective_revisions"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."objectives" o
      JOIN public."goal_tracks" gt ON gt."id" = o."track_id"
      WHERE o."id" = "objective_revisions"."objective_id"
        AND gt."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."objectives" o
      JOIN public."goal_tracks" gt ON gt."id" = o."track_id"
      WHERE o."id" = "objective_revisions"."objective_id"
        AND gt."user_id" = (SELECT public.current_app_user_id())
    )
  );

-- learning_nodes via exam_profiles
DROP POLICY IF EXISTS "learning_nodes_isolation" ON public."learning_nodes";
CREATE POLICY "learning_nodes_isolation" ON public."learning_nodes"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."exam_profiles" ep
      WHERE ep."id" = "learning_nodes"."exam_profile_id"
        AND ep."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."exam_profiles" ep
      WHERE ep."id" = "learning_nodes"."exam_profile_id"
        AND ep."user_id" = (SELECT public.current_app_user_id())
    )
  );

-- node_edges, node_chunk_links, node_mastery_fsrs via learning_nodes -> exam_profiles
DROP POLICY IF EXISTS "node_edges_isolation" ON public."node_edges";
CREATE POLICY "node_edges_isolation" ON public."node_edges"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."learning_nodes" ln_from
      JOIN public."exam_profiles" ep_from ON ep_from."id" = ln_from."exam_profile_id"
      JOIN public."learning_nodes" ln_to ON ln_to."id" = "node_edges"."to_node_id"
      JOIN public."exam_profiles" ep_to ON ep_to."id" = ln_to."exam_profile_id"
      WHERE ln_from."id" = "node_edges"."from_node_id"
        AND ep_from."user_id" = (SELECT public.current_app_user_id())
        AND ep_to."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."learning_nodes" ln_from
      JOIN public."exam_profiles" ep_from ON ep_from."id" = ln_from."exam_profile_id"
      JOIN public."learning_nodes" ln_to ON ln_to."id" = "node_edges"."to_node_id"
      JOIN public."exam_profiles" ep_to ON ep_to."id" = ln_to."exam_profile_id"
      WHERE ln_from."id" = "node_edges"."from_node_id"
        AND ep_from."user_id" = (SELECT public.current_app_user_id())
        AND ep_to."user_id" = (SELECT public.current_app_user_id())
    )
  );

DROP POLICY IF EXISTS "node_chunk_links_isolation" ON public."node_chunk_links";
CREATE POLICY "node_chunk_links_isolation" ON public."node_chunk_links"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."learning_nodes" ln
      JOIN public."exam_profiles" ep ON ep."id" = ln."exam_profile_id"
      WHERE ln."id" = "node_chunk_links"."node_id"
        AND ep."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."learning_nodes" ln
      JOIN public."exam_profiles" ep ON ep."id" = ln."exam_profile_id"
      WHERE ln."id" = "node_chunk_links"."node_id"
        AND ep."user_id" = (SELECT public.current_app_user_id())
    )
  );

DROP POLICY IF EXISTS "node_mastery_fsrs_isolation" ON public."node_mastery_fsrs";
CREATE POLICY "node_mastery_fsrs_isolation" ON public."node_mastery_fsrs"
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public."learning_nodes" ln
      JOIN public."exam_profiles" ep ON ep."id" = ln."exam_profile_id"
      WHERE ln."id" = "node_mastery_fsrs"."node_id"
        AND ep."user_id" = (SELECT public.current_app_user_id())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public."learning_nodes" ln
      JOIN public."exam_profiles" ep ON ep."id" = ln."exam_profile_id"
      WHERE ln."id" = "node_mastery_fsrs"."node_id"
        AND ep."user_id" = (SELECT public.current_app_user_id())
    )
  );
