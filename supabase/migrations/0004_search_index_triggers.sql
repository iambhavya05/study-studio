-- =============================================================================
-- Study Studio — Postgres Full-Text Search Triggers for public.search_index
-- Migration: 0004_search_index_triggers.sql
--
-- Mirrors SQLite FTS5 triggers for:
--   - chunks
--   - notes
--   - explanations
--   - anomalies
--   - live_turns
--   - ca_entries
-- =============================================================================

-- 1. chunks
CREATE OR REPLACE FUNCTION public.sync_search_index_chunks()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'chunk' AND "entity_id" = OLD."id";
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'chunk' AND "entity_id" = OLD."id";
  END IF;

  INSERT INTO public."search_index" ("entity_type", "entity_id", "subject_id", "chunk_id", "title", "body")
  VALUES (
    'chunk',
    NEW."id",
    NEW."subject_id",
    NEW."id",
    COALESCE(NEW."topic_title", '') || ' — ' || COALESCE(NEW."chapter_title", ''),
    COALESCE(NEW."content_markdown", '')
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_chunks_search_ai ON public."chunks";
CREATE TRIGGER trg_chunks_search_ai
  AFTER INSERT ON public."chunks"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_chunks();

DROP TRIGGER IF EXISTS trg_chunks_search_au ON public."chunks";
CREATE TRIGGER trg_chunks_search_au
  AFTER UPDATE OF "topic_title", "chapter_title", "content_markdown" ON public."chunks"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_chunks();

DROP TRIGGER IF EXISTS trg_chunks_search_ad ON public."chunks";
CREATE TRIGGER trg_chunks_search_ad
  AFTER DELETE ON public."chunks"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_chunks();

-- 2. notes
CREATE OR REPLACE FUNCTION public.sync_search_index_notes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'note' AND "entity_id" = OLD."id";
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'note' AND "entity_id" = OLD."id";
  END IF;

  INSERT INTO public."search_index" ("entity_type", "entity_id", "subject_id", "chunk_id", "title", "body")
  VALUES (
    'note',
    NEW."id",
    NEW."subject_id",
    COALESCE(NEW."chunk_id", ''),
    'Note (' || COALESCE(NEW."note_type", '') || ')',
    COALESCE(NEW."content_markdown", '')
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notes_search_ai ON public."notes";
CREATE TRIGGER trg_notes_search_ai
  AFTER INSERT ON public."notes"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_notes();

DROP TRIGGER IF EXISTS trg_notes_search_au ON public."notes";
CREATE TRIGGER trg_notes_search_au
  AFTER UPDATE OF "content_markdown", "note_type" ON public."notes"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_notes();

DROP TRIGGER IF EXISTS trg_notes_search_ad ON public."notes";
CREATE TRIGGER trg_notes_search_ad
  AFTER DELETE ON public."notes"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_notes();

-- 3. explanations
CREATE OR REPLACE FUNCTION public.sync_search_index_explanations()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'explanation' AND "entity_id" = OLD."id";
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'explanation' AND "entity_id" = OLD."id";
  END IF;

  INSERT INTO public."search_index" ("entity_type", "entity_id", "subject_id", "chunk_id", "title", "body")
  SELECT
    'explanation',
    NEW."id",
    c."subject_id",
    NEW."chunk_id",
    'Explanation: ' || left(COALESCE(NEW."selected_text", ''), 80),
    COALESCE(NEW."explanation_markdown", '')
  FROM public."chunks" c
  WHERE c."id" = NEW."chunk_id";
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_explanations_search_ai ON public."explanations";
CREATE TRIGGER trg_explanations_search_ai
  AFTER INSERT ON public."explanations"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_explanations();

DROP TRIGGER IF EXISTS trg_explanations_search_au ON public."explanations";
CREATE TRIGGER trg_explanations_search_au
  AFTER UPDATE OF "explanation_markdown", "selected_text" ON public."explanations"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_explanations();

DROP TRIGGER IF EXISTS trg_explanations_search_ad ON public."explanations";
CREATE TRIGGER trg_explanations_search_ad
  AFTER DELETE ON public."explanations"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_explanations();

-- 4. anomalies
CREATE OR REPLACE FUNCTION public.sync_search_index_anomalies()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'anomaly' AND "entity_id" = OLD."id";
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'anomaly' AND "entity_id" = OLD."id";
  END IF;

  INSERT INTO public."search_index" ("entity_type", "entity_id", "subject_id", "chunk_id", "title", "body")
  VALUES (
    'anomaly',
    NEW."id",
    NEW."subject_id",
    NEW."chunk_id",
    'Anomaly: ' || left(COALESCE(NEW."quoted_text", ''), 80),
    COALESCE(NEW."user_note", '') || ' — ' || COALESCE(NEW."quoted_text", '')
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_anomalies_search_ai ON public."anomalies";
CREATE TRIGGER trg_anomalies_search_ai
  AFTER INSERT ON public."anomalies"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_anomalies();

DROP TRIGGER IF EXISTS trg_anomalies_search_au ON public."anomalies";
CREATE TRIGGER trg_anomalies_search_au
  AFTER UPDATE OF "user_note", "quoted_text" ON public."anomalies"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_anomalies();

DROP TRIGGER IF EXISTS trg_anomalies_search_ad ON public."anomalies";
CREATE TRIGGER trg_anomalies_search_ad
  AFTER DELETE ON public."anomalies"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_anomalies();

-- 5. live_turns
CREATE OR REPLACE FUNCTION public.sync_search_index_live_turns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'live_turn' AND "entity_id" = OLD."id";
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'live_turn' AND "entity_id" = OLD."id";
  END IF;

  INSERT INTO public."search_index" ("entity_type", "entity_id", "subject_id", "chunk_id", "title", "body")
  SELECT
    'live_turn',
    NEW."id",
    ls."subject_id",
    COALESCE(ls."chunk_id", ''),
    'Voice (' || COALESCE(ls."session_type", '') || ' — ' || COALESCE(NEW."speaker", '') || ')',
    COALESCE(NEW."transcript_text", '')
  FROM public."live_sessions" ls
  WHERE ls."id" = NEW."session_id";
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_live_turns_search_ai ON public."live_turns";
CREATE TRIGGER trg_live_turns_search_ai
  AFTER INSERT ON public."live_turns"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_live_turns();

DROP TRIGGER IF EXISTS trg_live_turns_search_au ON public."live_turns";
CREATE TRIGGER trg_live_turns_search_au
  AFTER UPDATE OF "transcript_text" ON public."live_turns"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_live_turns();

DROP TRIGGER IF EXISTS trg_live_turns_search_ad ON public."live_turns";
CREATE TRIGGER trg_live_turns_search_ad
  AFTER DELETE ON public."live_turns"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_live_turns();

-- 6. ca_entries
CREATE OR REPLACE FUNCTION public.sync_search_index_ca_entries()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'ca_entry' AND "entity_id" = OLD."id";
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    DELETE FROM public."search_index"
    WHERE "entity_type" = 'ca_entry' AND "entity_id" = OLD."id";
  END IF;

  INSERT INTO public."search_index" ("entity_type", "entity_id", "subject_id", "chunk_id", "title", "body")
  VALUES (
    'ca_entry',
    NEW."id",
    NEW."subject_id",
    COALESCE(NEW."chunk_id", ''),
    COALESCE(NEW."headline", '') || ' (' || COALESCE(NEW."publication_name", '') || ' · ' || COALESCE(NEW."event_date", '') || ')',
    COALESCE(NEW."summary_markdown", '')
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ca_entries_search_ai ON public."ca_entries";
CREATE TRIGGER trg_ca_entries_search_ai
  AFTER INSERT ON public."ca_entries"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_ca_entries();

DROP TRIGGER IF EXISTS trg_ca_entries_search_au ON public."ca_entries";
CREATE TRIGGER trg_ca_entries_search_au
  AFTER UPDATE OF "headline", "publication_name", "event_date", "summary_markdown" ON public."ca_entries"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_ca_entries();

DROP TRIGGER IF EXISTS trg_ca_entries_search_ad ON public."ca_entries";
CREATE TRIGGER trg_ca_entries_search_ad
  AFTER DELETE ON public."ca_entries"
  FOR EACH ROW EXECUTE FUNCTION public.sync_search_index_ca_entries();
