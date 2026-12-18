-- =============================================================================
-- Study Studio — Initial Supabase Postgres Schema
-- Generated deterministically by scripts/generate-supabase-schema.mjs
-- Logical tables: 77
--
-- Notes:
-- - Integer 0/1 flags and standard counters stay INTEGER so node-postgres
--   returns JS numbers matching SQLite types; *_bytes and *_ms use BIGINT.
-- - SQLite FTS5 `search_index` is converted to a stored tsvector + GIN index.
-- - All foreign keys are emitted via idempotent ALTER TABLE blocks after all
--   CREATE TABLE statements to avoid circular ordering failures.
-- - Local guest seed row (`__local__`) is intentionally NOT seeded in DDL;
--   create it only in local/dev environments or during explicit data migration.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tables
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public."ai_usage_daily" (
  "usage_date" TEXT NOT NULL,
  "scope_key" TEXT NOT NULL,
  "call_count" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("usage_date", "scope_key")
);

CREATE TABLE IF NOT EXISTS public."anomalies" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "chunk_id" TEXT NOT NULL,
  "quoted_text" TEXT NOT NULL,
  "user_note" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_anomalies_1" CHECK (status IN ('open', 'resolved'))
);

CREATE TABLE IF NOT EXISTS public."attempt_windows" (
  "id" TEXT,
  "stage_id" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "registration_start" TEXT,
  "registration_end" TEXT,
  "exam_date" TEXT,
  "aggregation_rule" TEXT NOT NULL DEFAULT 'latest',
  "exemption_min_percent" DOUBLE PRECISION,
  "exemption_valid_attempts" INTEGER,
  "order_index" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_attempt_windows_1" CHECK (aggregation_rule IN ('latest', 'best_of', 'superscore'))
);

CREATE TABLE IF NOT EXISTS public."blueprint_intake_uploads" (
  "id" TEXT,
  "track_id" TEXT,
  "intake_kind" TEXT NOT NULL,
  "source_type" TEXT NOT NULL,
  "file_name" TEXT,
  "source_url" TEXT,
  "extracted_json" TEXT NOT NULL DEFAULT '{}',
  "created_at" TEXT NOT NULL,
  "user_id" TEXT NOT NULL DEFAULT '__local__',
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_blueprint_intake_uploads_1" CHECK (intake_kind IN ('syllabus', 'past_paper', 'timetable', 'notification')),
  CONSTRAINT "chk_blueprint_intake_uploads_2" CHECK (source_type IN ('image', 'pdf', 'url', 'text'))
);

CREATE TABLE IF NOT EXISTS public."bulk_link_queue" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "normalized_url" TEXT NOT NULL,
  "fetched_title" TEXT,
  "fetched_description" TEXT,
  "source_type" TEXT NOT NULL DEFAULT 'webpage',
  "suggested_subject_id" TEXT,
  "suggested_objective_id" TEXT,
  "proposed_new_subject_title" TEXT,
  "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "reasoning" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'pending',
  "error_message" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_bulk_link_queue_1" CHECK (source_type IN ('webpage','youtube','pdf','other')),
  CONSTRAINT "chk_bulk_link_queue_2" CHECK (status IN ('pending','classifying','ready_for_review','ingested','dismissed','failed'))
);

CREATE TABLE IF NOT EXISTS public."ca_clippings" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "job_id" TEXT NOT NULL,
  "pdf_page" INTEGER NOT NULL,
  "printed_page" TEXT,
  "order_on_page" INTEGER NOT NULL,
  "block_type" TEXT NOT NULL,
  "bbox_json" TEXT NOT NULL DEFAULT '{}',
  "headline" TEXT,
  "raw_text" TEXT,
  "text_source" TEXT,
  "repair_log_json" TEXT NOT NULL DEFAULT '[]',
  "needs_review" INTEGER NOT NULL DEFAULT 0,
  "importance_tier" TEXT,
  "importance_score" DOUBLE PRECISION,
  "importance_source" TEXT,
  "importance_reason" TEXT,
  "user_importance_override" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_ca_clippings_job_id_pdf_page_order_on_page" UNIQUE ("job_id", "pdf_page", "order_on_page"),
  CONSTRAINT "chk_ca_clippings_1" CHECK (block_type IN ('article','editorial','column','interview','feature','explainer','brief','letter','cartoon','photo','index','in_brief','ad','notice','tender','classified','weather','quiz','puzzle','table','unknown')),
  CONSTRAINT "chk_ca_clippings_2" CHECK (importance_source IS NULL OR importance_source IN ('ai','user'))
);

CREATE TABLE IF NOT EXISTS public."ca_entries" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "subject_id" TEXT NOT NULL,
  "ca_source_id" TEXT NOT NULL,
  "chunk_id" TEXT,
  "issue_thread_id" TEXT,
  "event_date" TEXT NOT NULL,
  "publication_name" TEXT NOT NULL,
  "headline" TEXT NOT NULL,
  "theme" TEXT NOT NULL,
  "summary_markdown" TEXT NOT NULL,
  "key_facts_json" TEXT NOT NULL DEFAULT '[]',
  "relevance" TEXT NOT NULL DEFAULT 'medium',
  "status" TEXT NOT NULL DEFAULT 'unread',
  "last_tested_at" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_ca_entries_1" CHECK (relevance IN ('high','medium','low')),
  CONSTRAINT "chk_ca_entries_2" CHECK (status IN ('unread','reading','supposedly_consumed','needs_review','verified'))
);

CREATE TABLE IF NOT EXISTS public."ca_ingestion_jobs" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "subject_id" TEXT,
  "file_name" TEXT,
  "source_file_path" TEXT,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "current_stage" TEXT NOT NULL DEFAULT 'gate',
  "lease_expires_at" TEXT,
  "heartbeat_at" TEXT,
  "page_map_json" TEXT NOT NULL DEFAULT '[]',
  "options_json" TEXT NOT NULL DEFAULT '{}',
  "stage_timings_json" TEXT NOT NULL DEFAULT '{}',
  "error_message" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "storage_ref_json" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_ca_ingestion_jobs_1" CHECK (status IN ('queued','running','paused','completed','failed','cancelled'))
);

CREATE TABLE IF NOT EXISTS public."ca_issue_threads" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "subject_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "theme" TEXT NOT NULL,
  "first_date" TEXT NOT NULL,
  "latest_date" TEXT NOT NULL,
  "entry_count" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS public."ca_sources" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "subject_id" TEXT NOT NULL,
  "material_id" TEXT,
  "publication_name" TEXT NOT NULL,
  "language" TEXT NOT NULL DEFAULT 'en',
  "coverage_type" TEXT NOT NULL DEFAULT 'daily',
  "edition_date" TEXT NOT NULL,
  "edition_end_date" TEXT,
  "source_format" TEXT NOT NULL,
  "file_name" TEXT,
  "entry_count" INTEGER NOT NULL DEFAULT 0,
  "created_at" TEXT NOT NULL,
  "storage_file_id" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_ca_sources_1" CHECK (coverage_type IN ('daily','weekly','monthly','clip')),
  CONSTRAINT "chk_ca_sources_2" CHECK (source_format IN ('pdf','url','image','text'))
);

CREATE TABLE IF NOT EXISTS public."cadence_blocks" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "objective_id" TEXT,
  "horizon" TEXT NOT NULL,
  "block_kind" TEXT NOT NULL,
  "effort_bucket" TEXT NOT NULL,
  "scheduled_date" TEXT NOT NULL,
  "planned_minutes" INTEGER NOT NULL DEFAULT 45,
  "actual_minutes" INTEGER NOT NULL DEFAULT 0,
  "syllabus_node_ids_json" TEXT NOT NULL DEFAULT '[]',
  "status" TEXT NOT NULL DEFAULT 'pending',
  "yield_delta_json" TEXT NOT NULL DEFAULT '{}',
  "completed_at" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_cadence_blocks_1" CHECK (horizon IN ('daily', 'weekly', 'monthly', 'quarterly', 'final_weeks')),
  CONSTRAINT "chk_cadence_blocks_2" CHECK (block_kind IN (
          'static_study', 'growing_syllabus', 'spaced_revision',
          'dpp', 'weekly_sectional', 'monthly_cumulative',
          'exam_slot_mock', 'red_sheet_review'
        )),
  CONSTRAINT "chk_cadence_blocks_3" CHECK (effort_bucket IN ('acquire', 'consolidate', 'verify', 'sharpen')),
  CONSTRAINT "chk_cadence_blocks_4" CHECK (status IN ('pending', 'in_progress', 'completed', 'rolled_over'))
);

CREATE TABLE IF NOT EXISTS public."chunk_dwell_segments" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "subject_id" TEXT NOT NULL,
  "chunk_id" TEXT NOT NULL,
  "block_index" INTEGER NOT NULL,
  "block_hash" TEXT NOT NULL,
  "block_excerpt" TEXT NOT NULL,
  "dwell_ms" BIGINT NOT NULL DEFAULT 0,
  "revisit_count" INTEGER NOT NULL DEFAULT 0,
  "last_seen_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_chunk_dwell_segments_user_id_chunk_id_block_index" UNIQUE ("user_id", "chunk_id", "block_index")
);

CREATE TABLE IF NOT EXISTS public."chunks" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "source_id" TEXT NOT NULL,
  "chapter_title" TEXT NOT NULL,
  "topic_title" TEXT NOT NULL,
  "order_index" INTEGER NOT NULL,
  "content_markdown" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'unopened',
  "scroll_progress" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "last_read_at" TEXT,
  "material_id" TEXT,
  "media_start_sec" DOUBLE PRECISION,
  "media_end_sec" DOUBLE PRECISION,
  "raw_text" TEXT,
  "cleaned_text" TEXT,
  "provenance_type" TEXT DEFAULT 'verbatim',
  "source_page_ref" TEXT,
  "is_verified" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_chunks_1" CHECK (status IN (
            'unopened', 'in_progress', 'supposedly_consumed', 'needs_review', 'verified'
          ))
);

CREATE TABLE IF NOT EXISTS public."coaching_skill_runs" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "skill_slug" TEXT NOT NULL,
  "trigger_event" TEXT NOT NULL DEFAULT 'manual',
  "input_snapshot_json" TEXT NOT NULL DEFAULT '{}',
  "output_json" TEXT NOT NULL DEFAULT '{}',
  "model_used" TEXT NOT NULL DEFAULT 'deterministic',
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_coaching_skill_runs_1" CHECK (skill_slug IN (
          'cutoff-navigator', 'dynamic-pivot-coach', 'paper-craft-strategist',
          'growing-syllabus-curator', 'spaced-revision-architect', 'error-autopsy-mentor'
        ))
);

CREATE TABLE IF NOT EXISTS public."corrective_actions" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "stage_id" TEXT,
  "syllabus_node_id" TEXT,
  "source_attempt_id" TEXT,
  "error_bucket" TEXT NOT NULL,
  "root_cause_note" TEXT NOT NULL,
  "remediation_plan_json" TEXT NOT NULL DEFAULT '{}',
  "deadline_date" TEXT,
  "status" TEXT NOT NULL DEFAULT 'open',
  "verification_evidence_id" TEXT,
  "created_at" TEXT NOT NULL,
  "closed_at" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_corrective_actions_1" CHECK (error_bucket IN ('supply_gap', 'concept_decay', 'silly_misread', 'strategy_time_trap')),
  CONSTRAINT "chk_corrective_actions_2" CHECK (status IN ('open', 'in_progress', 'awaiting_verification', 'verified_closed'))
);

CREATE TABLE IF NOT EXISTS public."critical_risks" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "stage_id" TEXT,
  "syllabus_node_id" TEXT,
  "risk_kind" TEXT NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'high',
  "title" TEXT NOT NULL,
  "metric_snapshot_json" TEXT NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'open',
  "detected_at" TEXT NOT NULL,
  "resolved_at" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_critical_risks_1" CHECK (risk_kind IN (
          'qualifying_gate_floor', 'supply_gap_high_weight',
          'retention_decay', 'ca_backlog', 'speed_deficit'
        )),
  CONSTRAINT "chk_critical_risks_2" CHECK (severity IN ('medium', 'high', 'critical')),
  CONSTRAINT "chk_critical_risks_3" CHECK (status IN ('open', 'mitigated', 'resolved'))
);

CREATE TABLE IF NOT EXISTS public."doubts" (
  "id" TEXT,
  "chunk_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "message_markdown" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_doubts_1" CHECK (role IN ('user', 'assistant'))
);

CREATE TABLE IF NOT EXISTS public."effort_ledger_events" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "syllabus_node_id" TEXT,
  "cadence_block_id" TEXT,
  "effort_bucket" TEXT NOT NULL,
  "active_seconds" INTEGER NOT NULL DEFAULT 0,
  "questions_attempted" INTEGER NOT NULL DEFAULT 0,
  "avg_sec_per_q" DOUBLE PRECISION,
  "exam_benchmark_sec_per_q" DOUBLE PRECISION,
  "recorded_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_effort_ledger_events_1" CHECK (effort_bucket IN ('acquire', 'consolidate', 'verify', 'sharpen'))
);

CREATE TABLE IF NOT EXISTS public."email_verification_tokens" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "token_hash" TEXT NOT NULL,
  "expires_at" TEXT NOT NULL,
  "used_at" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_email_verification_tokens_token_hash" UNIQUE ("token_hash")
);

CREATE TABLE IF NOT EXISTS public."evaluation_questions" (
  "id" TEXT,
  "evaluation_id" TEXT NOT NULL,
  "chunk_id" TEXT NOT NULL,
  "order_index" INTEGER NOT NULL,
  "bloom_level" TEXT NOT NULL,
  "question_type" TEXT NOT NULL,
  "prompt_markdown" TEXT NOT NULL,
  "options_json" TEXT,
  "user_answer_text" TEXT NOT NULL DEFAULT '',
  "user_answer_image_path" TEXT,
  "time_spent_sec" INTEGER NOT NULL DEFAULT 0,
  "ai_score" DOUBLE PRECISION,
  "ai_feedback_markdown" TEXT,
  "ideal_answer_markdown" TEXT,
  "exam_profile_id" TEXT,
  "node_ids_json" TEXT DEFAULT '[]',
  "question_origin" TEXT DEFAULT 'ai_generated',
  "verification_status" TEXT DEFAULT 'unverified',
  "confidence_level" TEXT,
  "error_category" TEXT,
  "time_spent_ms" BIGINT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_evaluation_questions_1" CHECK (bloom_level IN (
        'remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'
      )),
  CONSTRAINT "chk_evaluation_questions_2" CHECK (question_type IN ('mcq', 'short_answer', 'long_case'))
);

CREATE TABLE IF NOT EXISTS public."evaluations" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "syllabus_chunk_ids_json" TEXT NOT NULL,
  "bloom_levels_json" TEXT NOT NULL,
  "difficulty" TEXT NOT NULL,
  "planned_duration_sec" INTEGER NOT NULL,
  "actual_duration_sec" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'in_progress',
  "mastery_score" DOUBLE PRECISION,
  "time_value_score" DOUBLE PRECISION,
  "overall_rating" DOUBLE PRECISION,
  "ai_summary_markdown" TEXT,
  "started_at" TEXT NOT NULL,
  "completed_at" TEXT,
  "exam_profile_id" TEXT,
  "node_ids_json" TEXT DEFAULT '[]',
  "question_origin" TEXT DEFAULT 'ai_generated',
  "verification_status" TEXT DEFAULT 'unverified',
  "confidence_level" TEXT,
  "error_category" TEXT,
  "time_spent_ms" BIGINT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_evaluations_1" CHECK (difficulty IN ('easy', 'medium', 'hard')),
  CONSTRAINT "chk_evaluations_2" CHECK (status IN (
        'in_progress', 'completed', 'overtime_submitted'
      ))
);

CREATE TABLE IF NOT EXISTS public."exam_mock_attempts" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "track_id" TEXT NOT NULL,
  "stage_id" TEXT,
  "mode" TEXT NOT NULL,
  "raw_score" DOUBLE PRECISION,
  "scaled_score" DOUBLE PRECISION,
  "max_score" DOUBLE PRECISION,
  "qualified" INTEGER,
  "section_breakdown_json" TEXT NOT NULL DEFAULT '{}',
  "responses_json" TEXT NOT NULL DEFAULT '[]',
  "duration_used_sec" INTEGER,
  "created_at" TEXT NOT NULL,
  "exam_profile_id" TEXT,
  "node_ids_json" TEXT DEFAULT '[]',
  "question_origin" TEXT DEFAULT 'ai_generated',
  "verification_status" TEXT DEFAULT 'unverified',
  "confidence_level" TEXT,
  "error_category" TEXT,
  "time_spent_ms" BIGINT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_exam_mock_attempts_1" CHECK (mode IN ('full_stage','sectional','adaptive_sim','ca_date_range'))
);

CREATE TABLE IF NOT EXISTS public."exam_profiles" (
  "id" TEXT,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "conducting_body" TEXT NOT NULL DEFAULT '',
  "cycle_year" INTEGER NOT NULL,
  "exam_date" TEXT,
  "application_deadline" TEXT,
  "is_recurring" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "config_json" TEXT NOT NULL DEFAULT '{}',
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "user_id" TEXT NOT NULL DEFAULT '__local__',
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_exam_profiles_slug" UNIQUE ("slug"),
  CONSTRAINT "chk_exam_profiles_1" CHECK (status IN ('draft', 'verified'))
);

CREATE TABLE IF NOT EXISTS public."exam_scout_cache" (
  "cache_key" TEXT,
  "exam_name" TEXT NOT NULL,
  "payload_json" TEXT NOT NULL,
  "sources_json" TEXT NOT NULL DEFAULT '[]',
  "created_at" TEXT NOT NULL,
  "expires_at" TEXT NOT NULL,
  PRIMARY KEY ("cache_key")
);

CREATE TABLE IF NOT EXISTS public."exam_sections" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "stage_id" TEXT NOT NULL,
  "subject_id" TEXT,
  "title" TEXT NOT NULL,
  "modalities_json" TEXT NOT NULL DEFAULT '["mcq_single"]',
  "question_count" INTEGER,
  "marks_weight" DOUBLE PRECISION,
  "section_duration_minutes" INTEGER,
  "scoring_rules_json" TEXT NOT NULL DEFAULT '{}',
  "is_optional" INTEGER NOT NULL DEFAULT 0,
  "is_exempt" INTEGER NOT NULL DEFAULT 0,
  "order_index" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS public."exam_stages" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "stage_kind" TEXT NOT NULL,
  "stage_date" TEXT,
  "duration_minutes" INTEGER,
  "timer_mode" TEXT NOT NULL DEFAULT 'combined',
  "gate_rules_json" TEXT NOT NULL DEFAULT '{}',
  "order_index" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_exam_stages_1" CHECK (stage_kind IN ('objective','subjective','hybrid','adaptive','language_multimodal','oral_viva','practical_training')),
  CONSTRAINT "chk_exam_stages_2" CHECK (timer_mode IN ('combined','strict_sectional_lock','per_module_adaptive','multi_day_periods','untimed_log'))
);

CREATE TABLE IF NOT EXISTS public."explanations" (
  "id" TEXT,
  "chunk_id" TEXT NOT NULL,
  "selected_text" TEXT NOT NULL,
  "language_mode" TEXT NOT NULL,
  "explanation_markdown" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "title" TEXT,
  "order_index" INTEGER NOT NULL DEFAULT 0,
  "is_pinned" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_explanations_1" CHECK (language_mode IN (
        'english', 'hindi_devanagari', 'hindi_latin', 'hinglish'
      ))
);

CREATE TABLE IF NOT EXISTS public."goal_tracks" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "track_type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "objective_statement" TEXT NOT NULL DEFAULT '',
  "target_date" TEXT,
  "daily_minutes" INTEGER NOT NULL DEFAULT 120,
  "config_json" TEXT NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'active',
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_goal_tracks_1" CHECK (track_type IN ('exam','research','work')),
  CONSTRAINT "chk_goal_tracks_2" CHECK (status IN ('active','completed','archived'))
);

CREATE TABLE IF NOT EXISTS public."highlights" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "chunk_id" TEXT NOT NULL,
  "color" TEXT NOT NULL,
  "exact_text" TEXT NOT NULL,
  "prefix_context" TEXT,
  "suffix_context" TEXT,
  "start_offset" INTEGER NOT NULL,
  "end_offset" INTEGER NOT NULL,
  "note" TEXT,
  "created_at" TEXT,
  "updated_at" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_highlights_1" CHECK (color IN ('violet','indigo','blue','green','yellow','orange','red'))
);

CREATE TABLE IF NOT EXISTS public."knowledge_gaps" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "subject_id" TEXT NOT NULL,
  "chunk_id" TEXT,
  "block_index" INTEGER,
  "concept_label" TEXT NOT NULL,
  "gap_score" DOUBLE PRECISION NOT NULL,
  "signals_json" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_knowledge_gaps_1" CHECK (status IN ('open','practicing','resolved'))
);

CREATE TABLE IF NOT EXISTS public."learning_nodes" (
  "id" TEXT,
  "exam_profile_id" TEXT NOT NULL,
  "parent_id" TEXT,
  "kind" TEXT NOT NULL,
  "section_key" TEXT NOT NULL DEFAULT '',
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "exam_weightage" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "required_bloom_level" TEXT NOT NULL DEFAULT 'understand',
  "estimated_minutes" INTEGER NOT NULL DEFAULT 30,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_learning_nodes_1" CHECK (kind IN ('knowledge', 'competency')),
  CONSTRAINT "chk_learning_nodes_2" CHECK (exam_weightage >= 0 AND exam_weightage <= 100)
);

CREATE TABLE IF NOT EXISTS public."live_sessions" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "chunk_id" TEXT,
  "session_type" TEXT NOT NULL,
  "simulation_role" TEXT,
  "syllabus_chunk_ids_json" TEXT NOT NULL,
  "bloom_levels_json" TEXT NOT NULL,
  "difficulty" TEXT NOT NULL DEFAULT 'medium',
  "language_mode" TEXT NOT NULL DEFAULT 'english',
  "planned_duration_sec" INTEGER NOT NULL DEFAULT 300,
  "actual_duration_sec" INTEGER NOT NULL DEFAULT 0,
  "mastery_score" DOUBLE PRECISION,
  "clarity_score" DOUBLE PRECISION,
  "time_value_score" DOUBLE PRECISION,
  "overall_rating" DOUBLE PRECISION,
  "ai_debrief_markdown" TEXT,
  "drive_file_id" TEXT,
  "drive_web_view_link" TEXT,
  "local_fallback_filename" TEXT,
  "started_at" TEXT NOT NULL,
  "completed_at" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_live_sessions_1" CHECK (session_type IN ('study_live_chat', 'interview', 'simulation')),
  CONSTRAINT "chk_live_sessions_2" CHECK (difficulty IN ('easy', 'medium', 'hard')),
  CONSTRAINT "chk_live_sessions_3" CHECK (language_mode IN (
        'english', 'hindi_devanagari', 'hindi_latin', 'hinglish'
      ))
);

CREATE TABLE IF NOT EXISTS public."live_turns" (
  "id" TEXT,
  "session_id" TEXT NOT NULL,
  "turn_index" INTEGER NOT NULL,
  "speaker" TEXT NOT NULL,
  "transcript_text" TEXT NOT NULL,
  "timestamp_sec" INTEGER NOT NULL DEFAULT 0,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_live_turns_1" CHECK (speaker IN ('user', 'ai'))
);

CREATE TABLE IF NOT EXISTS public."media_assets" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "material_id" TEXT,
  "chunk_id" TEXT,
  "origin_type" TEXT NOT NULL,
  "page_number" INTEGER,
  "bbox_json" TEXT,
  "caption" TEXT NOT NULL DEFAULT '',
  "alt_text" TEXT NOT NULL DEFAULT '',
  "file_path" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL DEFAULT 'image/png',
  "width" INTEGER,
  "height" INTEGER,
  "source_url" TEXT,
  "parent_asset_id" TEXT,
  "is_isolated_transparent" INTEGER NOT NULL DEFAULT 0,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_media_assets_1" CHECK (origin_type IN ('pdf_xobject', 'pdf_bbox_crop', 'web_image', 'youtube_frame', 'nano_banana_isolated', 'user_upload'))
);

CREATE TABLE IF NOT EXISTS public."node_chunk_links" (
  "id" TEXT,
  "node_id" TEXT NOT NULL,
  "chunk_id" TEXT NOT NULL,
  "provenance_layer" TEXT NOT NULL DEFAULT 'verbatim',
  "relevance_score" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  "conflict_flag" INTEGER NOT NULL DEFAULT 0,
  "conflict_note" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_node_chunk_links_1" CHECK (provenance_layer IN ('verbatim', 'ai_cleaned', 'ai_generated')),
  CONSTRAINT "chk_node_chunk_links_2" CHECK (conflict_flag IN (0, 1))
);

CREATE TABLE IF NOT EXISTS public."node_edges" (
  "id" TEXT,
  "from_node_id" TEXT NOT NULL,
  "to_node_id" TEXT NOT NULL,
  "relation_type" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_node_edges_1" CHECK (relation_type IN ('prerequisite', 'maps_to', 'related'))
);

CREATE TABLE IF NOT EXISTS public."node_mastery_fsrs" (
  "node_id" TEXT,
  "state" TEXT NOT NULL DEFAULT 'untested',
  "stability" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "difficulty" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "elapsed_days" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "scheduled_days" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "reps" INTEGER NOT NULL DEFAULT 0,
  "lapses" INTEGER NOT NULL DEFAULT 0,
  "last_review_at" TEXT,
  "next_review_at" TEXT,
  "evidence_count" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("node_id"),
  CONSTRAINT "chk_node_mastery_fsrs_1" CHECK (state IN ('untested', 'shaky', 'exam_ready', 'review_due'))
);

CREATE TABLE IF NOT EXISTS public."notebook_links" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "notebook_name" TEXT NOT NULL,
  "notebook_id" TEXT NOT NULL,
  "notebook_title" TEXT NOT NULL,
  "google_project_id" TEXT NOT NULL DEFAULT '',
  "last_synced_at" TEXT,
  "sync_status" TEXT NOT NULL DEFAULT 'linked',
  "last_error" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_notebook_links_subject_id" UNIQUE ("subject_id"),
  CONSTRAINT "chk_notebook_links_1" CHECK (sync_status IN ('linked', 'syncing', 'error', 'disconnected'))
);

CREATE TABLE IF NOT EXISTS public."notebook_source_links" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "notebook_link_id" TEXT NOT NULL,
  "entity_type" TEXT NOT NULL,
  "entity_id" TEXT NOT NULL,
  "source_name" TEXT NOT NULL,
  "source_id" TEXT NOT NULL,
  "source_title" TEXT NOT NULL DEFAULT '',
  "sync_status" TEXT NOT NULL DEFAULT 'pending',
  "last_error" TEXT,
  "last_synced_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_notebook_source_links_notebook_link_id_entity_type_entity_id" UNIQUE ("notebook_link_id", "entity_type", "entity_id"),
  CONSTRAINT "chk_notebook_source_links_1" CHECK (entity_type IN ('material', 'note', 'studio_artifact')),
  CONSTRAINT "chk_notebook_source_links_2" CHECK (sync_status IN ('pending', 'processing', 'ready', 'failed'))
);

CREATE TABLE IF NOT EXISTS public."notes" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "chunk_id" TEXT,
  "note_type" TEXT NOT NULL,
  "content_markdown" TEXT NOT NULL DEFAULT '',
  "image_path" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "title" TEXT,
  "order_index" INTEGER NOT NULL DEFAULT 0,
  "is_pinned" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_notes_1" CHECK (note_type IN ('manual', 'ai_generated', 'handwritten_image'))
);

CREATE TABLE IF NOT EXISTS public."objective_items" (
  "id" TEXT,
  "objective_id" TEXT NOT NULL,
  "item_type" TEXT NOT NULL,
  "chunk_id" TEXT,
  "material_id" TEXT,
  "start_sec" DOUBLE PRECISION,
  "end_sec" DOUBLE PRECISION,
  "order_index" INTEGER NOT NULL,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_objective_items_1" CHECK (item_type IN ('chunk', 'material', 'video_segment'))
);

CREATE TABLE IF NOT EXISTS public."objective_revisions" (
  "id" TEXT,
  "objective_id" TEXT NOT NULL,
  "from_version_id" TEXT,
  "to_version_id" TEXT NOT NULL,
  "revision_type" TEXT NOT NULL,
  "pivot_strategy" TEXT NOT NULL DEFAULT 'manual',
  "trigger_reason" TEXT NOT NULL,
  "impact_summary_json" TEXT NOT NULL DEFAULT '{}',
  "fair_review_factors_json" TEXT NOT NULL DEFAULT '{}',
  "approved_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_objective_revisions_1" CHECK (revision_type IN ('scope', 'timeline', 'measurement', 'ownership', 'strategic')),
  CONSTRAINT "chk_objective_revisions_2" CHECK (pivot_strategy IN ('compress', 'reallocate', 're_sequence', 'manual'))
);

CREATE TABLE IF NOT EXISTS public."objective_versions" (
  "id" TEXT,
  "objective_id" TEXT NOT NULL,
  "version_number" INTEGER NOT NULL,
  "scope_json" TEXT NOT NULL DEFAULT '{}',
  "start_date" TEXT NOT NULL,
  "target_date" TEXT NOT NULL,
  "daily_minutes_weekday" INTEGER NOT NULL DEFAULT 120,
  "daily_minutes_weekend" INTEGER NOT NULL DEFAULT 240,
  "measurement_rules_json" TEXT NOT NULL DEFAULT '{}',
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_objective_versions_objective_id_version_number" UNIQUE ("objective_id", "version_number")
);

CREATE TABLE IF NOT EXISTS public."objectives" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "parent_objective_id" TEXT,
  "stage_id" TEXT,
  "syllabus_node_id" TEXT,
  "title" TEXT NOT NULL,
  "intent" TEXT,
  "owner_role" TEXT NOT NULL DEFAULT 'aspirant',
  "lifecycle_state" TEXT NOT NULL DEFAULT 'active',
  "historical_cutoff" DOUBLE PRECISION,
  "safety_buffer" DOUBLE PRECISION NOT NULL DEFAULT 15,
  "target_score" DOUBLE PRECISION,
  "current_projected_score" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "active_version_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_objectives_1" CHECK (lifecycle_state IN (
          'draft', 'defined', 'awaiting_agreement', 'active',
          'under_review', 'revision_proposed', 'closed'
        ))
);

CREATE TABLE IF NOT EXISTS public."official_notice_diffs" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "source_url" TEXT NOT NULL,
  "detected_field" TEXT NOT NULL,
  "old_value" TEXT,
  "new_value" TEXT NOT NULL,
  "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.85,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "detected_at" TEXT NOT NULL,
  "resolved_at" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_official_notice_diffs_1" CHECK (status IN ('pending', 'applied', 'dismissed'))
);

CREATE TABLE IF NOT EXISTS public."paper_craft_sessions" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "stage_id" TEXT,
  "mock_attempt_id" TEXT,
  "pass1_seconds" INTEGER NOT NULL DEFAULT 0,
  "pass2_seconds" INTEGER NOT NULL DEFAULT 0,
  "pass3_seconds" INTEGER NOT NULL DEFAULT 0,
  "sure_shot_count" INTEGER NOT NULL DEFAULT 0,
  "sure_shot_correct" INTEGER NOT NULL DEFAULT 0,
  "fifty_fifty_count" INTEGER NOT NULL DEFAULT 0,
  "fifty_fifty_correct" INTEGER NOT NULL DEFAULT 0,
  "wild_guess_count" INTEGER NOT NULL DEFAULT 0,
  "wild_guess_correct" INTEGER NOT NULL DEFAULT 0,
  "blank_count" INTEGER NOT NULL DEFAULT 0,
  "blank_penalty_marks_lost" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "negative_marks_lost" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "ev_delta_fifty_fifty" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "dangerous_misconceptions_count" INTEGER NOT NULL DEFAULT 0,
  "avg_sec_per_q" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "exam_benchmark_sec_per_q" DOUBLE PRECISION NOT NULL DEFAULT 60,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS public."prep_phases" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "phase_kind" TEXT NOT NULL,
  "deadline_mode" TEXT NOT NULL DEFAULT 'normal',
  "focus_stage_id" TEXT,
  "start_date" TEXT NOT NULL,
  "end_date" TEXT NOT NULL,
  "stage_mix_json" TEXT NOT NULL DEFAULT '{}',
  "order_index" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_prep_phases_1" CHECK (phase_kind IN (
          'integrated_foundation', 'stage_sprint', 'revision_mock',
          'peak_recall', 'practical_training'
        )),
  CONSTRAINT "chk_prep_phases_2" CHECK (deadline_mode IN (
          'normal', 'intensive', 'final_revision', 'last_7_days', 'last_24_hours'
        ))
);

CREATE TABLE IF NOT EXISTS public."red_sheets" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "syllabus_node_id" TEXT,
  "title" TEXT NOT NULL,
  "markdown_content" TEXT NOT NULL,
  "audio_summary_script" TEXT,
  "audio_language" TEXT NOT NULL DEFAULT 'hinglish',
  "source_highlight_ids_json" TEXT NOT NULL DEFAULT '[]',
  "source_action_ids_json" TEXT NOT NULL DEFAULT '[]',
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS public."research_approaches" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "hypothesis" TEXT NOT NULL DEFAULT '',
  "methodology_markdown" TEXT NOT NULL DEFAULT '',
  "assumptions_json" TEXT NOT NULL DEFAULT '[]',
  "findings_markdown" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'exploring',
  "order_index" INTEGER NOT NULL DEFAULT 0,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_research_approaches_1" CHECK (status IN ('exploring','active','validated','parked','refuted'))
);

CREATE TABLE IF NOT EXISTS public."search_index" (
  "id" BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  "entity_type" TEXT NOT NULL,
  "entity_id" TEXT NOT NULL,
  "subject_id" TEXT NOT NULL,
  "chunk_id" TEXT,
  "title" TEXT,
  "body" TEXT,
  "tsv" tsvector GENERATED ALWAYS AS (to_tsvector('english', COALESCE("title", '') || ' ' || COALESCE("body", ''))) STORED
);

CREATE TABLE IF NOT EXISTS public."sessions" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "token_hash" TEXT NOT NULL,
  "expires_at" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_sessions_token_hash" UNIQUE ("token_hash")
);

CREATE TABLE IF NOT EXISTS public."settings" (
  "key" TEXT,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("key")
);

CREATE TABLE IF NOT EXISTS public."sources" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source_type" TEXT NOT NULL,
  "original_ref" TEXT NOT NULL,
  "raw_text" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_sources_1" CHECK (source_type IN (
        'pdf', 'doc', 'image', 'youtube', 'website', 'web_import', 'manual'
      ))
);

CREATE TABLE IF NOT EXISTS public."stage_node_targets" (
  "id" TEXT,
  "stage_id" TEXT NOT NULL,
  "syllabus_node_id" TEXT NOT NULL,
  "required_modality" TEXT NOT NULL DEFAULT 'mcq_single',
  "target_bloom_level" TEXT NOT NULL DEFAULT 'apply',
  "stage_maturity_level" INTEGER NOT NULL DEFAULT 0,
  "stage_verified_percent" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "last_verified_at" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_stage_node_targets_stage_id_syllabus_node_id" UNIQUE ("stage_id", "syllabus_node_id"),
  CONSTRAINT "chk_stage_node_targets_1" CHECK (stage_maturity_level BETWEEN 0 AND 4)
);

CREATE TABLE IF NOT EXISTS public."storage_egress_daily" (
  "user_id" TEXT NOT NULL,
  "usage_date" TEXT NOT NULL,
  "bytes_served" BIGINT NOT NULL DEFAULT 0,
  "request_count" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("user_id", "usage_date")
);

CREATE TABLE IF NOT EXISTS public."stored_pdf_files" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "subject_id" TEXT,
  "driver" TEXT NOT NULL,
  "drive_file_id" TEXT,
  "drive_parent_id" TEXT,
  "local_rel_path" TEXT,
  "file_name" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL,
  "size_bytes" BIGINT NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'available',
  "unavailable_reason" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_stored_pdf_files_1" CHECK (driver IN ('local', 'google_drive')),
  CONSTRAINT "chk_stored_pdf_files_2" CHECK (status IN ('available', 'unavailable'))
);

CREATE TABLE IF NOT EXISTS public."studio_artifacts" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "chunk_id" TEXT,
  "artifact_type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "payload_json" TEXT NOT NULL,
  "order_index" INTEGER NOT NULL DEFAULT 0,
  "is_pinned" INTEGER NOT NULL DEFAULT 0,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_studio_artifacts_1" CHECK (artifact_type IN ('mind_map', 'flashcards', 'infographic', 'comic', 'slide_deck', 'report', 'audio_overview', 'whiteboard', 'lecture_notes'))
);

CREATE TABLE IF NOT EXISTS public."study_materials" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source_type" TEXT NOT NULL,
  "file_name" TEXT,
  "chunk_count" INTEGER DEFAULT 0,
  "is_active" INTEGER DEFAULT 1,
  "language_mode" TEXT DEFAULT 'bilingual',
  "encoding_status" TEXT DEFAULT 'clean',
  "created_at" TEXT,
  "updated_at" TEXT,
  "storage_file_id" TEXT,
  PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS public."subject_objectives" (
  "id" TEXT,
  "subject_id" TEXT NOT NULL,
  "parent_id" TEXT,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "target_bloom_level" TEXT NOT NULL DEFAULT 'apply',
  "order_index" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'planned',
  "target_date" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "weight_marks" DOUBLE PRECISION,
  "question_format" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_subject_objectives_1" CHECK (target_bloom_level IN (
        'remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'
      )),
  CONSTRAINT "chk_subject_objectives_2" CHECK (status IN (
        'planned', 'in_progress', 'mastered', 'needs_revisit'
      ))
);

CREATE TABLE IF NOT EXISTS public."subjects" (
  "id" TEXT,
  "title" TEXT NOT NULL,
  "objective" TEXT NOT NULL,
  "domain_category" TEXT NOT NULL,
  "active_chunk_id" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "active_objective_id" TEXT,
  "last_studied_at" TEXT,
  "user_id" TEXT,
  "syllabus_text" TEXT,
  "syllabus_meta_json" TEXT,
  "subject_mode" TEXT NOT NULL DEFAULT 'standard',
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_subjects_1" CHECK (domain_category IN (
        'medical',
        'legal',
        'infra',
        'grooming_fashion',
        'motor_skills_sports',
        'philosophical_stories',
        'other'
      )),
  CONSTRAINT "chk_subjects_2" CHECK (subject_mode IN ('standard','current_affairs'))
);

CREATE TABLE IF NOT EXISTS public."syllabus_node_edges" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "from_node_id" TEXT NOT NULL,
  "to_node_id" TEXT NOT NULL,
  "relation_type" TEXT NOT NULL DEFAULT 'prerequisite',
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_syllabus_node_edges_from_node_id_to_node_id_relation_type" UNIQUE ("from_node_id", "to_node_id", "relation_type"),
  CONSTRAINT "chk_syllabus_node_edges_1" CHECK (relation_type IN ('prerequisite', 'maps_to', 'related'))
);

CREATE TABLE IF NOT EXISTS public."syllabus_node_links" (
  "id" TEXT,
  "syllabus_node_id" TEXT NOT NULL,
  "link_type" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "provenance_layer" TEXT NOT NULL DEFAULT 'ai_cleaned',
  "relevance_score" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  "dedup_hash" TEXT,
  "conflict_flag" INTEGER NOT NULL DEFAULT 0,
  "conflict_note" TEXT,
  "conflict_resolved_at" TEXT,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_syllabus_node_links_syllabus_node_id_link_type_target_id" UNIQUE ("syllabus_node_id", "link_type", "target_id"),
  CONSTRAINT "chk_syllabus_node_links_1" CHECK (link_type IN ('material', 'chunk', 'ca_entry', 'video_segment')),
  CONSTRAINT "chk_syllabus_node_links_2" CHECK (provenance_layer IN ('verbatim', 'ai_cleaned', 'ai_generated'))
);

CREATE TABLE IF NOT EXISTS public."syllabus_nodes" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "subject_id" TEXT,
  "parent_id" TEXT,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "node_kind" TEXT NOT NULL DEFAULT 'knowledge_topic',
  "weight" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  "estimated_minutes" INTEGER NOT NULL DEFAULT 60,
  "order_index" INTEGER NOT NULL DEFAULT 0,
  "source_count" INTEGER NOT NULL DEFAULT 0,
  "maturity_level" INTEGER NOT NULL DEFAULT 0,
  "study_percent" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "drill_reps" INTEGER NOT NULL DEFAULT 0,
  "accuracy_percent" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "avg_sec_per_q" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_syllabus_nodes_1" CHECK (node_kind IN ('knowledge_topic', 'skill_competency')),
  CONSTRAINT "chk_syllabus_nodes_2" CHECK (maturity_level BETWEEN 0 AND 4)
);

CREATE TABLE IF NOT EXISTS public."time_events" (
  "id" TEXT,
  "session_id" TEXT NOT NULL,
  "exam_profile_id" TEXT,
  "node_id" TEXT,
  "activity_type" TEXT NOT NULL,
  "active_seconds" INTEGER NOT NULL DEFAULT 0,
  "started_at" TEXT NOT NULL,
  "ended_at" TEXT NOT NULL,
  "user_id" TEXT NOT NULL DEFAULT '__local__',
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_time_events_1" CHECK (activity_type IN ('read', 'test', 'revise', 'ai_assist', 'voice')),
  CONSTRAINT "chk_time_events_2" CHECK (active_seconds >= 0)
);

CREATE TABLE IF NOT EXISTS public."track_milestones" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "stage_id" TEXT,
  "title" TEXT NOT NULL,
  "event_date" TEXT NOT NULL,
  "date_end" TEXT,
  "badge_type" TEXT NOT NULL DEFAULT 'milestone',
  "is_completed" INTEGER NOT NULL DEFAULT 0,
  "order_index" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_track_milestones_1" CHECK (badge_type IN ('official','expected','milestone','deliverable','personal'))
);

CREATE TABLE IF NOT EXISTS public."track_subjects" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "subject_id" TEXT NOT NULL,
  "role_label" TEXT NOT NULL DEFAULT 'core',
  "weight" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  "order_index" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_track_subjects_track_id_subject_id" UNIQUE ("track_id", "subject_id")
);

CREATE TABLE IF NOT EXISTS public."track_vault_files" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "track_id" TEXT NOT NULL,
  "approach_id" TEXT,
  "file_name" TEXT NOT NULL,
  "file_path" TEXT NOT NULL,
  "file_category" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL,
  "size_bytes" BIGINT NOT NULL DEFAULT 0,
  "summary_notes" TEXT NOT NULL DEFAULT '',
  "tags_json" TEXT NOT NULL DEFAULT '[]',
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_track_vault_files_1" CHECK (file_category IN ('paper','dataset','code','notebook','media','document','other'))
);

CREATE TABLE IF NOT EXISTS public."tutor_sessions" (
  "id" TEXT,
  "user_id" TEXT NOT NULL,
  "subject_id" TEXT NOT NULL,
  "chunk_id" TEXT,
  "mode" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "problem_image_asset_id" TEXT,
  "turns_json" TEXT NOT NULL DEFAULT '[]',
  "diagnosed_mistakes_json" TEXT NOT NULL DEFAULT '[]',
  "whiteboard_steps_json" TEXT NOT NULL DEFAULT '[]',
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_tutor_sessions_1" CHECK (mode IN ('socratic_tutor','visual_solver','whiteboard','live_lecture'))
);

CREATE TABLE IF NOT EXISTS public."user_clock_preferences" (
  "user_id" TEXT,
  "time_format" TEXT NOT NULL DEFAULT '12h',
  "date_format" TEXT NOT NULL DEFAULT 'DD/MM/YYYY',
  "timezone" TEXT NOT NULL DEFAULT 'auto',
  "show_seconds" INTEGER NOT NULL DEFAULT 1,
  "show_exam_countdown" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("user_id"),
  CONSTRAINT "chk_user_clock_preferences_1" CHECK (time_format IN ('12h', '24h', 'compact')),
  CONSTRAINT "chk_user_clock_preferences_2" CHECK (date_format IN ('DD/MM/YYYY', 'MM/DD/YYYY', 'DD MMM YYYY', 'YYYY-MM-DD'))
);

CREATE TABLE IF NOT EXISTS public."user_drive_folders" (
  "user_id" TEXT,
  "root_folder_id" TEXT NOT NULL,
  "uploads_folder_id" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("user_id")
);

CREATE TABLE IF NOT EXISTS public."user_google_tokens" (
  "user_id" TEXT,
  "google_sub" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "encrypted_refresh_token" TEXT NOT NULL,
  "scopes" TEXT NOT NULL,
  "access_token_expires_at" TEXT,
  "needs_reconsent" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("user_id")
);

CREATE TABLE IF NOT EXISTS public."user_settings" (
  "user_id" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("user_id", "key")
);

CREATE TABLE IF NOT EXISTS public."users" (
  "id" TEXT,
  "email" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "avatar_url" TEXT,
  "password_hash" TEXT,
  "google_sub" TEXT,
  "role" TEXT NOT NULL DEFAULT 'learner',
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  "email_verified_at" TEXT,
  PRIMARY KEY ("id"),
  CONSTRAINT "uq_users_email" UNIQUE ("email"),
  CONSTRAINT "uq_users_google_sub" UNIQUE ("google_sub")
);

CREATE TABLE IF NOT EXISTS public."video_bookmarks" (
  "id" TEXT,
  "material_id" TEXT NOT NULL,
  "subject_id" TEXT NOT NULL,
  "chunk_id" TEXT,
  "timestamp_sec" DOUBLE PRECISION NOT NULL,
  "label" TEXT NOT NULL,
  "note_markdown" TEXT NOT NULL DEFAULT '',
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS public."video_watch_states" (
  "material_id" TEXT,
  "subject_id" TEXT NOT NULL,
  "video_id" TEXT NOT NULL,
  "video_url" TEXT NOT NULL,
  "duration_sec" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "last_position_sec" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "max_position_sec" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "watched_ranges_json" TEXT NOT NULL DEFAULT '[]',
  "watched_seconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "watch_percent" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "completed" INTEGER NOT NULL DEFAULT 0,
  "playback_rate" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  "last_watched_at" TEXT,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("material_id")
);

CREATE TABLE IF NOT EXISTS public."visual_explanations" (
  "id" TEXT,
  "chunk_id" TEXT NOT NULL,
  "selected_text" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "language_mode" TEXT NOT NULL,
  "stages_json" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "title" TEXT,
  "order_index" INTEGER NOT NULL DEFAULT 0,
  "is_pinned" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_visual_explanations_1" CHECK (mode IN ('staged_diagram', 'storyboard_frames')),
  CONSTRAINT "chk_visual_explanations_2" CHECK (language_mode IN (
        'english', 'hindi_devanagari', 'hindi_latin', 'hinglish'
      ))
);

CREATE TABLE IF NOT EXISTS public."work_deliverables" (
  "id" TEXT,
  "track_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "required_subject_ids_json" TEXT NOT NULL DEFAULT '[]',
  "status" TEXT NOT NULL DEFAULT 'planned',
  "due_date" TEXT,
  "order_index" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("id"),
  CONSTRAINT "chk_work_deliverables_1" CHECK (status IN ('planned','in_progress','blocked_by_theory','done'))
);

-- -----------------------------------------------------------------------------
-- 2. Foreign Keys (deferred and idempotent for cycle safety)
-- -----------------------------------------------------------------------------

DO $$ BEGIN
  ALTER TABLE public."anomalies"
    ADD CONSTRAINT "fk_anomalies_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."anomalies"
    ADD CONSTRAINT "fk_anomalies_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."attempt_windows"
    ADD CONSTRAINT "fk_attempt_windows_stage_id_exam_stages" FOREIGN KEY ("stage_id")
    REFERENCES public."exam_stages" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."blueprint_intake_uploads"
    ADD CONSTRAINT "fk_blueprint_intake_uploads_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."bulk_link_queue"
    ADD CONSTRAINT "fk_bulk_link_queue_suggested_objective_id_subject_objectives" FOREIGN KEY ("suggested_objective_id")
    REFERENCES public."subject_objectives" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."bulk_link_queue"
    ADD CONSTRAINT "fk_bulk_link_queue_suggested_subject_id_subjects" FOREIGN KEY ("suggested_subject_id")
    REFERENCES public."subjects" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."ca_clippings"
    ADD CONSTRAINT "fk_ca_clippings_job_id_ca_ingestion_jobs" FOREIGN KEY ("job_id")
    REFERENCES public."ca_ingestion_jobs" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."ca_entries"
    ADD CONSTRAINT "fk_ca_entries_ca_source_id_ca_sources" FOREIGN KEY ("ca_source_id")
    REFERENCES public."ca_sources" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."ca_entries"
    ADD CONSTRAINT "fk_ca_entries_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."ca_entries"
    ADD CONSTRAINT "fk_ca_entries_issue_thread_id_ca_issue_threads" FOREIGN KEY ("issue_thread_id")
    REFERENCES public."ca_issue_threads" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."ca_entries"
    ADD CONSTRAINT "fk_ca_entries_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."ca_issue_threads"
    ADD CONSTRAINT "fk_ca_issue_threads_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."ca_sources"
    ADD CONSTRAINT "fk_ca_sources_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."cadence_blocks"
    ADD CONSTRAINT "fk_cadence_blocks_objective_id_objectives" FOREIGN KEY ("objective_id")
    REFERENCES public."objectives" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."cadence_blocks"
    ADD CONSTRAINT "fk_cadence_blocks_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."chunk_dwell_segments"
    ADD CONSTRAINT "fk_chunk_dwell_segments_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."chunk_dwell_segments"
    ADD CONSTRAINT "fk_chunk_dwell_segments_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."chunks"
    ADD CONSTRAINT "fk_chunks_source_id_sources" FOREIGN KEY ("source_id")
    REFERENCES public."sources" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."chunks"
    ADD CONSTRAINT "fk_chunks_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."coaching_skill_runs"
    ADD CONSTRAINT "fk_coaching_skill_runs_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."corrective_actions"
    ADD CONSTRAINT "fk_corrective_actions_stage_id_exam_stages" FOREIGN KEY ("stage_id")
    REFERENCES public."exam_stages" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."corrective_actions"
    ADD CONSTRAINT "fk_corrective_actions_syllabus_node_id_syllabus_nodes" FOREIGN KEY ("syllabus_node_id")
    REFERENCES public."syllabus_nodes" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."corrective_actions"
    ADD CONSTRAINT "fk_corrective_actions_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."critical_risks"
    ADD CONSTRAINT "fk_critical_risks_stage_id_exam_stages" FOREIGN KEY ("stage_id")
    REFERENCES public."exam_stages" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."critical_risks"
    ADD CONSTRAINT "fk_critical_risks_syllabus_node_id_syllabus_nodes" FOREIGN KEY ("syllabus_node_id")
    REFERENCES public."syllabus_nodes" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."critical_risks"
    ADD CONSTRAINT "fk_critical_risks_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."doubts"
    ADD CONSTRAINT "fk_doubts_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."effort_ledger_events"
    ADD CONSTRAINT "fk_effort_ledger_events_cadence_block_id_cadence_blocks" FOREIGN KEY ("cadence_block_id")
    REFERENCES public."cadence_blocks" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."effort_ledger_events"
    ADD CONSTRAINT "fk_effort_ledger_events_syllabus_node_id_syllabus_nodes" FOREIGN KEY ("syllabus_node_id")
    REFERENCES public."syllabus_nodes" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."effort_ledger_events"
    ADD CONSTRAINT "fk_effort_ledger_events_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."email_verification_tokens"
    ADD CONSTRAINT "fk_email_verification_tokens_user_id_users" FOREIGN KEY ("user_id")
    REFERENCES public."users" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."evaluation_questions"
    ADD CONSTRAINT "fk_evaluation_questions_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."evaluation_questions"
    ADD CONSTRAINT "fk_evaluation_questions_evaluation_id_evaluations" FOREIGN KEY ("evaluation_id")
    REFERENCES public."evaluations" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."evaluations"
    ADD CONSTRAINT "fk_evaluations_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."exam_mock_attempts"
    ADD CONSTRAINT "fk_exam_mock_attempts_stage_id_exam_stages" FOREIGN KEY ("stage_id")
    REFERENCES public."exam_stages" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."exam_mock_attempts"
    ADD CONSTRAINT "fk_exam_mock_attempts_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."exam_sections"
    ADD CONSTRAINT "fk_exam_sections_stage_id_exam_stages" FOREIGN KEY ("stage_id")
    REFERENCES public."exam_stages" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."exam_sections"
    ADD CONSTRAINT "fk_exam_sections_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."exam_sections"
    ADD CONSTRAINT "fk_exam_sections_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."exam_stages"
    ADD CONSTRAINT "fk_exam_stages_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."explanations"
    ADD CONSTRAINT "fk_explanations_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."knowledge_gaps"
    ADD CONSTRAINT "fk_knowledge_gaps_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."knowledge_gaps"
    ADD CONSTRAINT "fk_knowledge_gaps_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."learning_nodes"
    ADD CONSTRAINT "fk_learning_nodes_exam_profile_id_exam_profiles" FOREIGN KEY ("exam_profile_id")
    REFERENCES public."exam_profiles" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."learning_nodes"
    ADD CONSTRAINT "fk_learning_nodes_parent_id_learning_nodes" FOREIGN KEY ("parent_id")
    REFERENCES public."learning_nodes" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."live_sessions"
    ADD CONSTRAINT "fk_live_sessions_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."live_sessions"
    ADD CONSTRAINT "fk_live_sessions_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."live_turns"
    ADD CONSTRAINT "fk_live_turns_session_id_live_sessions" FOREIGN KEY ("session_id")
    REFERENCES public."live_sessions" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."media_assets"
    ADD CONSTRAINT "fk_media_assets_parent_asset_id_media_assets" FOREIGN KEY ("parent_asset_id")
    REFERENCES public."media_assets" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."media_assets"
    ADD CONSTRAINT "fk_media_assets_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."node_chunk_links"
    ADD CONSTRAINT "fk_node_chunk_links_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."node_chunk_links"
    ADD CONSTRAINT "fk_node_chunk_links_node_id_learning_nodes" FOREIGN KEY ("node_id")
    REFERENCES public."learning_nodes" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."node_edges"
    ADD CONSTRAINT "fk_node_edges_from_node_id_learning_nodes" FOREIGN KEY ("from_node_id")
    REFERENCES public."learning_nodes" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."node_edges"
    ADD CONSTRAINT "fk_node_edges_to_node_id_learning_nodes" FOREIGN KEY ("to_node_id")
    REFERENCES public."learning_nodes" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."node_mastery_fsrs"
    ADD CONSTRAINT "fk_node_mastery_fsrs_node_id_learning_nodes" FOREIGN KEY ("node_id")
    REFERENCES public."learning_nodes" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."notebook_links"
    ADD CONSTRAINT "fk_notebook_links_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."notebook_source_links"
    ADD CONSTRAINT "fk_notebook_source_links_notebook_link_id_notebook_links" FOREIGN KEY ("notebook_link_id")
    REFERENCES public."notebook_links" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."notebook_source_links"
    ADD CONSTRAINT "fk_notebook_source_links_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."notes"
    ADD CONSTRAINT "fk_notes_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."notes"
    ADD CONSTRAINT "fk_notes_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."objective_items"
    ADD CONSTRAINT "fk_objective_items_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."objective_items"
    ADD CONSTRAINT "fk_objective_items_objective_id_subject_objectives" FOREIGN KEY ("objective_id")
    REFERENCES public."subject_objectives" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."objective_revisions"
    ADD CONSTRAINT "fk_objective_revisions_from_version_id_objective_versions" FOREIGN KEY ("from_version_id")
    REFERENCES public."objective_versions" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."objective_revisions"
    ADD CONSTRAINT "fk_objective_revisions_objective_id_objectives" FOREIGN KEY ("objective_id")
    REFERENCES public."objectives" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."objective_revisions"
    ADD CONSTRAINT "fk_objective_revisions_to_version_id_objective_versions" FOREIGN KEY ("to_version_id")
    REFERENCES public."objective_versions" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."objective_versions"
    ADD CONSTRAINT "fk_objective_versions_objective_id_objectives" FOREIGN KEY ("objective_id")
    REFERENCES public."objectives" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."objectives"
    ADD CONSTRAINT "fk_objectives_parent_objective_id_objectives" FOREIGN KEY ("parent_objective_id")
    REFERENCES public."objectives" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."objectives"
    ADD CONSTRAINT "fk_objectives_stage_id_exam_stages" FOREIGN KEY ("stage_id")
    REFERENCES public."exam_stages" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."objectives"
    ADD CONSTRAINT "fk_objectives_syllabus_node_id_syllabus_nodes" FOREIGN KEY ("syllabus_node_id")
    REFERENCES public."syllabus_nodes" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."objectives"
    ADD CONSTRAINT "fk_objectives_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."official_notice_diffs"
    ADD CONSTRAINT "fk_official_notice_diffs_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."paper_craft_sessions"
    ADD CONSTRAINT "fk_paper_craft_sessions_stage_id_exam_stages" FOREIGN KEY ("stage_id")
    REFERENCES public."exam_stages" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."paper_craft_sessions"
    ADD CONSTRAINT "fk_paper_craft_sessions_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."prep_phases"
    ADD CONSTRAINT "fk_prep_phases_focus_stage_id_exam_stages" FOREIGN KEY ("focus_stage_id")
    REFERENCES public."exam_stages" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."prep_phases"
    ADD CONSTRAINT "fk_prep_phases_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."red_sheets"
    ADD CONSTRAINT "fk_red_sheets_syllabus_node_id_syllabus_nodes" FOREIGN KEY ("syllabus_node_id")
    REFERENCES public."syllabus_nodes" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."red_sheets"
    ADD CONSTRAINT "fk_red_sheets_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."research_approaches"
    ADD CONSTRAINT "fk_research_approaches_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."sessions"
    ADD CONSTRAINT "fk_sessions_user_id_users" FOREIGN KEY ("user_id")
    REFERENCES public."users" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."sources"
    ADD CONSTRAINT "fk_sources_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."stage_node_targets"
    ADD CONSTRAINT "fk_stage_node_targets_stage_id_exam_stages" FOREIGN KEY ("stage_id")
    REFERENCES public."exam_stages" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."stage_node_targets"
    ADD CONSTRAINT "fk_stage_node_targets_syllabus_node_id_syllabus_nodes" FOREIGN KEY ("syllabus_node_id")
    REFERENCES public."syllabus_nodes" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."studio_artifacts"
    ADD CONSTRAINT "fk_studio_artifacts_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."studio_artifacts"
    ADD CONSTRAINT "fk_studio_artifacts_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."subject_objectives"
    ADD CONSTRAINT "fk_subject_objectives_parent_id_subject_objectives" FOREIGN KEY ("parent_id")
    REFERENCES public."subject_objectives" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."subject_objectives"
    ADD CONSTRAINT "fk_subject_objectives_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."subjects"
    ADD CONSTRAINT "fk_subjects_user_id_users" FOREIGN KEY ("user_id")
    REFERENCES public."users" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."syllabus_node_edges"
    ADD CONSTRAINT "fk_syllabus_node_edges_from_node_id_syllabus_nodes" FOREIGN KEY ("from_node_id")
    REFERENCES public."syllabus_nodes" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."syllabus_node_edges"
    ADD CONSTRAINT "fk_syllabus_node_edges_to_node_id_syllabus_nodes" FOREIGN KEY ("to_node_id")
    REFERENCES public."syllabus_nodes" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."syllabus_node_edges"
    ADD CONSTRAINT "fk_syllabus_node_edges_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."syllabus_node_links"
    ADD CONSTRAINT "fk_syllabus_node_links_syllabus_node_id_syllabus_nodes" FOREIGN KEY ("syllabus_node_id")
    REFERENCES public."syllabus_nodes" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."syllabus_nodes"
    ADD CONSTRAINT "fk_syllabus_nodes_parent_id_syllabus_nodes" FOREIGN KEY ("parent_id")
    REFERENCES public."syllabus_nodes" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."syllabus_nodes"
    ADD CONSTRAINT "fk_syllabus_nodes_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."syllabus_nodes"
    ADD CONSTRAINT "fk_syllabus_nodes_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."time_events"
    ADD CONSTRAINT "fk_time_events_exam_profile_id_exam_profiles" FOREIGN KEY ("exam_profile_id")
    REFERENCES public."exam_profiles" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."time_events"
    ADD CONSTRAINT "fk_time_events_node_id_learning_nodes" FOREIGN KEY ("node_id")
    REFERENCES public."learning_nodes" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."track_milestones"
    ADD CONSTRAINT "fk_track_milestones_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."track_subjects"
    ADD CONSTRAINT "fk_track_subjects_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."track_subjects"
    ADD CONSTRAINT "fk_track_subjects_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."track_vault_files"
    ADD CONSTRAINT "fk_track_vault_files_approach_id_research_approaches" FOREIGN KEY ("approach_id")
    REFERENCES public."research_approaches" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."track_vault_files"
    ADD CONSTRAINT "fk_track_vault_files_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."tutor_sessions"
    ADD CONSTRAINT "fk_tutor_sessions_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."tutor_sessions"
    ADD CONSTRAINT "fk_tutor_sessions_problem_image_asset_id_media_assets" FOREIGN KEY ("problem_image_asset_id")
    REFERENCES public."media_assets" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."tutor_sessions"
    ADD CONSTRAINT "fk_tutor_sessions_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."user_drive_folders"
    ADD CONSTRAINT "fk_user_drive_folders_user_id_users" FOREIGN KEY ("user_id")
    REFERENCES public."users" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."user_google_tokens"
    ADD CONSTRAINT "fk_user_google_tokens_user_id_users" FOREIGN KEY ("user_id")
    REFERENCES public."users" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."user_settings"
    ADD CONSTRAINT "fk_user_settings_user_id_users" FOREIGN KEY ("user_id")
    REFERENCES public."users" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."video_bookmarks"
    ADD CONSTRAINT "fk_video_bookmarks_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."video_bookmarks"
    ADD CONSTRAINT "fk_video_bookmarks_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."video_watch_states"
    ADD CONSTRAINT "fk_video_watch_states_subject_id_subjects" FOREIGN KEY ("subject_id")
    REFERENCES public."subjects" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."visual_explanations"
    ADD CONSTRAINT "fk_visual_explanations_chunk_id_chunks" FOREIGN KEY ("chunk_id")
    REFERENCES public."chunks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public."work_deliverables"
    ADD CONSTRAINT "fk_work_deliverables_track_id_goal_tracks" FOREIGN KEY ("track_id")
    REFERENCES public."goal_tracks" ("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Indexes
-- -----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS "idx_anomalies_chunk" ON public."anomalies" ("chunk_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_anomalies_subject" ON public."anomalies" ("subject_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_attempt_windows_stage" ON public."attempt_windows" ("stage_id", "order_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_blueprint_intake_track" ON public."blueprint_intake_uploads" ("track_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_blueprint_intake_user" ON public."blueprint_intake_uploads" ("user_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_bulk_links_user" ON public."bulk_link_queue" ("user_id", "status", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_ca_clippings_job_page_order" ON public."ca_clippings" ("job_id", "pdf_page", "order_on_page");
CREATE INDEX IF NOT EXISTS "idx_ca_entries_subject_date" ON public."ca_entries" ("subject_id", "event_date" DESC);
CREATE INDEX IF NOT EXISTS "idx_ca_entries_thread" ON public."ca_entries" ("issue_thread_id", "event_date" ASC);
CREATE INDEX IF NOT EXISTS "idx_ca_ingestion_jobs_subject" ON public."ca_ingestion_jobs" ("subject_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_ca_ingestion_jobs_user" ON public."ca_ingestion_jobs" ("user_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_ca_threads_subject" ON public."ca_issue_threads" ("subject_id", "latest_date" DESC);
CREATE INDEX IF NOT EXISTS "idx_ca_sources_subject_date" ON public."ca_sources" ("subject_id", "edition_date" DESC);
CREATE INDEX IF NOT EXISTS "idx_cadence_blocks_obj" ON public."cadence_blocks" ("objective_id");
CREATE INDEX IF NOT EXISTS "idx_cadence_blocks_track" ON public."cadence_blocks" ("track_id", "horizon", "scheduled_date" ASC, "status");
CREATE INDEX IF NOT EXISTS "idx_dwell_chunk_user" ON public."chunk_dwell_segments" ("chunk_id", "user_id", "block_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_dwell_subject_user" ON public."chunk_dwell_segments" ("subject_id", "user_id");
CREATE INDEX IF NOT EXISTS "idx_chunks_material" ON public."chunks" ("material_id", "order_index");
CREATE INDEX IF NOT EXISTS "idx_chunks_subject_order" ON public."chunks" ("subject_id", "order_index");
CREATE INDEX IF NOT EXISTS "idx_skill_runs_track" ON public."coaching_skill_runs" ("track_id", "skill_slug", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_corrective_actions_node" ON public."corrective_actions" ("syllabus_node_id", "status");
CREATE INDEX IF NOT EXISTS "idx_corrective_actions_track" ON public."corrective_actions" ("track_id", "status", "error_bucket");
CREATE INDEX IF NOT EXISTS "idx_critical_risks_track" ON public."critical_risks" ("track_id", "status", "severity");
CREATE INDEX IF NOT EXISTS "idx_doubts_chunk" ON public."doubts" ("chunk_id", "created_at" ASC);
CREATE INDEX IF NOT EXISTS "idx_effort_ledger_node" ON public."effort_ledger_events" ("syllabus_node_id", "effort_bucket");
CREATE INDEX IF NOT EXISTS "idx_effort_ledger_track" ON public."effort_ledger_events" ("track_id", "effort_bucket", "recorded_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_email_verif_email" ON public."email_verification_tokens" ("email", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_email_verif_user" ON public."email_verification_tokens" ("user_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_eval_questions_eval" ON public."evaluation_questions" ("evaluation_id", "order_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_evaluations_subject" ON public."evaluations" ("subject_id", "started_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_exam_mock_attempts_track" ON public."exam_mock_attempts" ("track_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_exam_profiles_user" ON public."exam_profiles" ("user_id", "updated_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_exam_scout_cache_expires" ON public."exam_scout_cache" ("expires_at");
CREATE INDEX IF NOT EXISTS "idx_exam_sections_stage" ON public."exam_sections" ("stage_id", "order_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_exam_stages_track" ON public."exam_stages" ("track_id", "order_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_explanations_chunk" ON public."explanations" ("chunk_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_goal_tracks_user" ON public."goal_tracks" ("user_id", "track_type", "updated_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_highlights_chunk" ON public."highlights" ("chunk_id", "start_offset" ASC);
CREATE INDEX IF NOT EXISTS "idx_highlights_subject" ON public."highlights" ("subject_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_knowledge_gaps_subject" ON public."knowledge_gaps" ("subject_id", "user_id", "status", "gap_score" DESC);
CREATE INDEX IF NOT EXISTS "idx_learning_nodes_parent" ON public."learning_nodes" ("parent_id");
CREATE INDEX IF NOT EXISTS "idx_learning_nodes_profile" ON public."learning_nodes" ("exam_profile_id", "section_key", "sort_order" ASC);
CREATE INDEX IF NOT EXISTS "idx_live_sessions_subject" ON public."live_sessions" ("subject_id", "started_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_live_turns_session" ON public."live_turns" ("session_id", "turn_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_media_assets_chunk" ON public."media_assets" ("chunk_id");
CREATE INDEX IF NOT EXISTS "idx_media_assets_material" ON public."media_assets" ("material_id", "page_number" ASC);
CREATE INDEX IF NOT EXISTS "idx_media_assets_subject" ON public."media_assets" ("subject_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_node_chunk_links_chunk" ON public."node_chunk_links" ("chunk_id");
CREATE INDEX IF NOT EXISTS "idx_node_chunk_links_conflict" ON public."node_chunk_links" ("conflict_flag");
CREATE INDEX IF NOT EXISTS "idx_node_chunk_links_node" ON public."node_chunk_links" ("node_id");
CREATE INDEX IF NOT EXISTS "idx_node_edges_from" ON public."node_edges" ("from_node_id", "relation_type");
CREATE INDEX IF NOT EXISTS "idx_node_edges_to" ON public."node_edges" ("to_node_id", "relation_type");
CREATE INDEX IF NOT EXISTS "idx_node_mastery_fsrs_due" ON public."node_mastery_fsrs" ("state", "next_review_at" ASC);
CREATE INDEX IF NOT EXISTS "idx_notebook_source_links_subject" ON public."notebook_source_links" ("subject_id", "entity_type");
CREATE INDEX IF NOT EXISTS "idx_notes_chunk" ON public."notes" ("chunk_id", "updated_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_notes_subject" ON public."notes" ("subject_id", "updated_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_objective_items_chunk" ON public."objective_items" ("chunk_id");
CREATE INDEX IF NOT EXISTS "idx_objective_items_material" ON public."objective_items" ("material_id");
CREATE INDEX IF NOT EXISTS "idx_objective_items_obj" ON public."objective_items" ("objective_id", "order_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_objective_revisions_obj" ON public."objective_revisions" ("objective_id", "approved_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_objective_versions_obj" ON public."objective_versions" ("objective_id", "version_number" DESC);
CREATE INDEX IF NOT EXISTS "idx_objectives_node" ON public."objectives" ("syllabus_node_id");
CREATE INDEX IF NOT EXISTS "idx_objectives_track" ON public."objectives" ("track_id", "parent_objective_id", "stage_id");
CREATE INDEX IF NOT EXISTS "idx_official_notice_diffs_track" ON public."official_notice_diffs" ("track_id", "status", "detected_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_paper_craft_stage" ON public."paper_craft_sessions" ("stage_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_paper_craft_track" ON public."paper_craft_sessions" ("track_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_prep_phases_track" ON public."prep_phases" ("track_id", "order_index" ASC, "start_date" ASC);
CREATE INDEX IF NOT EXISTS "idx_red_sheets_track" ON public."red_sheets" ("track_id", "syllabus_node_id", "updated_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_research_approaches_track" ON public."research_approaches" ("track_id", "order_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_search_index_subject" ON public."search_index" ("subject_id");
CREATE INDEX IF NOT EXISTS "idx_search_index_tsv" ON public."search_index" USING GIN ("tsv");
CREATE INDEX IF NOT EXISTS "idx_sessions_user" ON public."sessions" ("user_id", "expires_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_stage_node_targets_node" ON public."stage_node_targets" ("syllabus_node_id");
CREATE INDEX IF NOT EXISTS "idx_stage_node_targets_stage" ON public."stage_node_targets" ("stage_id");
CREATE INDEX IF NOT EXISTS "idx_stored_pdf_files_subject" ON public."stored_pdf_files" ("subject_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_stored_pdf_files_user" ON public."stored_pdf_files" ("user_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_studio_artifacts_chunk" ON public."studio_artifacts" ("chunk_id", "is_pinned" DESC, "order_index" ASC, "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_studio_artifacts_subject" ON public."studio_artifacts" ("subject_id", "is_pinned" DESC, "order_index" ASC, "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_study_materials_subject" ON public."study_materials" ("subject_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_subject_objectives_subject" ON public."subject_objectives" ("subject_id", "order_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_subjects_user" ON public."subjects" ("user_id", "last_studied_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_syllabus_node_edges_to" ON public."syllabus_node_edges" ("to_node_id", "relation_type");
CREATE INDEX IF NOT EXISTS "idx_syllabus_node_edges_track" ON public."syllabus_node_edges" ("track_id", "from_node_id");
CREATE INDEX IF NOT EXISTS "idx_syllabus_node_links_conflict" ON public."syllabus_node_links" ("conflict_flag");
CREATE INDEX IF NOT EXISTS "idx_syllabus_node_links_node" ON public."syllabus_node_links" ("syllabus_node_id", "link_type");
CREATE INDEX IF NOT EXISTS "idx_syllabus_node_links_target" ON public."syllabus_node_links" ("link_type", "target_id");
CREATE INDEX IF NOT EXISTS "idx_syllabus_nodes_subject" ON public."syllabus_nodes" ("subject_id");
CREATE INDEX IF NOT EXISTS "idx_syllabus_nodes_track" ON public."syllabus_nodes" ("track_id", "parent_id", "order_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_time_events_profile_node" ON public."time_events" ("exam_profile_id", "node_id", "started_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_time_events_session" ON public."time_events" ("session_id", "started_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_time_events_user" ON public."time_events" ("user_id", "started_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_track_milestones_track" ON public."track_milestones" ("track_id", "event_date" ASC, "order_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_track_subjects_subject" ON public."track_subjects" ("subject_id");
CREATE INDEX IF NOT EXISTS "idx_track_subjects_track" ON public."track_subjects" ("track_id", "order_index" ASC);
CREATE INDEX IF NOT EXISTS "idx_track_vault_track" ON public."track_vault_files" ("track_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_tutor_sessions_subject" ON public."tutor_sessions" ("subject_id", "user_id", "updated_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_video_bookmarks_material" ON public."video_bookmarks" ("material_id", "timestamp_sec" ASC);
CREATE INDEX IF NOT EXISTS "idx_video_bookmarks_subject" ON public."video_bookmarks" ("subject_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_video_watch_subject" ON public."video_watch_states" ("subject_id", "last_watched_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_visuals_chunk" ON public."visual_explanations" ("chunk_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_work_deliverables_track" ON public."work_deliverables" ("track_id", "order_index" ASC);
