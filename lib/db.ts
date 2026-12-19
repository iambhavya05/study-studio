import type Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { getDbClient, type DbClient } from "./db/client";
import { normalizeColorSchemePreference } from "./ui/color-scheme";
import {
  normalizeDeprecatedGeminiModel,
  type AIProviderId,
} from "./ai/models";
import type {
  Anomaly,
  AppSettings,
  BloomLevel,
  BloomProfileStat,
  Chunk,
  ChunkStatus,
  DomainCategory,
  DoubtMessage,
  Evaluation,
  EvaluationDifficulty,
  EvaluationQuestion,
  EvaluationStatus,
  Explanation,
  LanguageMode,
  LiveSession,
  LiveSessionType,
  LiveTurn,
  Note,
  NoteType,
  QuestionType,
  SearchHit,
  SimulationRole,
  Source,
  SourceType,
  Subject,
  SubjectDashboardData,
  SubjectMode,
  VisualExplanation,
  VisualMode,
  VisualStage,
} from "./types";
import type {
  EncodingStatus,
  LanguageMode as MaterialLanguageMode,
  StudyMaterial,
} from "@/types/study-studio-v4";
import type { VideoWatchRange, VideoWatchState } from "@/types/study-studio-v5";
import { computeSubjectProgress } from "./progress";
import { BLOOM_LEVELS } from "./domains";
import { runPreMigrationBackup } from "./db-backup";

const DATA_DIR = path.join(process.cwd(), "data");
export const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
export const VISUALS_DIR = path.join(DATA_DIR, "visuals");
export const AUDIO_DIR = path.join(DATA_DIR, "audio");
export const MEDIA_DIR = path.join(DATA_DIR, "media");
export const VAULT_DIR = path.join(DATA_DIR, "vault");
const DB_PATH = path.join(DATA_DIR, "study-studio.db");

declare global {
  var __studyStudioDb: Database.Database | undefined;
}

function ensureDirectories() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  }
  if (!fs.existsSync(VISUALS_DIR)) {
    fs.mkdirSync(VISUALS_DIR, { recursive: true });
  }
  if (!fs.existsSync(AUDIO_DIR)) {
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
  }
  if (!fs.existsSync(MEDIA_DIR)) {
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
  }
  if (!fs.existsSync(VAULT_DIR)) {
    fs.mkdirSync(VAULT_DIR, { recursive: true });
  }
}

function needsPhase7Migration(db: Database.Database): boolean {
  const existingTables = new Set(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as { name: string }[]
    ).map((r) => r.name)
  );
  if (existingTables.size === 0) return false;

  const requiredTables = [
    "user_google_tokens",
    "user_drive_folders",
    "stored_pdf_files",
    "storage_egress_daily",
    "ai_usage_daily",
    "email_verification_tokens",
    "feedback_sessions",
    "feedback_items",
    "feedback_prompts",
    "intake_upload_chunks",
    "error_logs",
  ];
  if (requiredTables.some((t) => !existingTables.has(t))) {
    return true;
  }

  const hasColumn = (tableName: string, colName: string): boolean => {
    if (!existingTables.has(tableName)) return true;
    const cols = db
      .prepare(`PRAGMA table_info(${tableName})`)
      .all() as { name: string }[];
    return cols.some((c) => c.name === colName);
  };

  const hasBackfillGap = (tableName: string): boolean => {
    if (!existingTables.has(tableName) || !hasColumn(tableName, "user_id")) {
      return false;
    }
    const row = db
      .prepare(`SELECT 1 AS hit FROM ${tableName} WHERE user_id IS NULL OR TRIM(user_id) = '' LIMIT 1`)
      .get() as { hit: number } | undefined;
    return Boolean(row);
  };

  return (
    !hasColumn("ca_ingestion_jobs", "storage_ref_json") ||
    !hasColumn("study_materials", "storage_file_id") ||
    !hasColumn("ca_sources", "storage_file_id") ||
    !hasColumn("exam_profiles", "user_id") ||
    !hasColumn("time_events", "user_id") ||
    !hasColumn("blueprint_intake_uploads", "user_id") ||
    hasBackfillGap("subjects") ||
    !hasColumn("users", "email_verified_at") ||
    !db.prepare("SELECT 1 FROM users WHERE id = '__local__' LIMIT 1").get()
  );
}

function initSchema(db: Database.Database) {
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");

  if (needsPhase7Migration(db)) {
    runPreMigrationBackup(db, DB_PATH, "phase7-beta");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      objective TEXT NOT NULL,
      domain_category TEXT NOT NULL CHECK(domain_category IN (
        'medical',
        'legal',
        'infra',
        'grooming_fashion',
        'motor_skills_sports',
        'philosophical_stories',
        'other'
      )),
      active_chunk_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK(source_type IN (
        'pdf', 'doc', 'image', 'youtube', 'website', 'web_import', 'manual'
      )),
      original_ref TEXT NOT NULL,
      raw_text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chunks (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
      chapter_title TEXT NOT NULL,
      topic_title TEXT NOT NULL,
      order_index INTEGER NOT NULL,
      content_markdown TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unopened' CHECK(status IN (
        'unopened', 'in_progress', 'supposedly_consumed', 'needs_review', 'verified'
      )),
      scroll_progress REAL NOT NULL DEFAULT 0,
      last_read_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_chunks_subject_order ON chunks(subject_id, order_index);

    CREATE TABLE IF NOT EXISTS explanations (
      id TEXT PRIMARY KEY,
      chunk_id TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
      selected_text TEXT NOT NULL,
      language_mode TEXT NOT NULL CHECK(language_mode IN (
        'english', 'hindi_devanagari', 'hindi_latin', 'hinglish'
      )),
      explanation_markdown TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_explanations_chunk ON explanations(chunk_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS doubts (
      id TEXT PRIMARY KEY,
      chunk_id TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
      message_markdown TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_doubts_chunk ON doubts(chunk_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS anomalies (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      chunk_id TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
      quoted_text TEXT NOT NULL,
      user_note TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'resolved')),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_anomalies_subject ON anomalies(subject_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_anomalies_chunk ON anomalies(chunk_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      chunk_id TEXT REFERENCES chunks(id) ON DELETE CASCADE,
      note_type TEXT NOT NULL CHECK(note_type IN ('manual', 'ai_generated', 'handwritten_image')),
      content_markdown TEXT NOT NULL DEFAULT '',
      image_path TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notes_subject ON notes(subject_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_chunk ON notes(chunk_id, updated_at DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
      entity_type UNINDEXED,
      entity_id UNINDEXED,
      subject_id UNINDEXED,
      chunk_id UNINDEXED,
      title,
      body,
      tokenize = 'unicode61'
    );

    -- Triggers for chunks
    CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      VALUES ('chunk', NEW.id, NEW.subject_id, NEW.id, NEW.topic_title || ' — ' || NEW.chapter_title, NEW.content_markdown);
    END;

    CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE OF topic_title, chapter_title, content_markdown ON chunks BEGIN
      DELETE FROM search_index WHERE entity_type = 'chunk' AND entity_id = OLD.id;
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      VALUES ('chunk', NEW.id, NEW.subject_id, NEW.id, NEW.topic_title || ' — ' || NEW.chapter_title, NEW.content_markdown);
    END;

    CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
      DELETE FROM search_index WHERE entity_type = 'chunk' AND entity_id = OLD.id;
    END;

    -- Triggers for notes
    CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      VALUES ('note', NEW.id, NEW.subject_id, COALESCE(NEW.chunk_id, ''), 'Note (' || NEW.note_type || ')', NEW.content_markdown);
    END;

    CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE OF content_markdown, note_type ON notes BEGIN
      DELETE FROM search_index WHERE entity_type = 'note' AND entity_id = OLD.id;
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      VALUES ('note', NEW.id, NEW.subject_id, COALESCE(NEW.chunk_id, ''), 'Note (' || NEW.note_type || ')', NEW.content_markdown);
    END;

    CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
      DELETE FROM search_index WHERE entity_type = 'note' AND entity_id = OLD.id;
    END;

    -- Triggers for explanations
    CREATE TRIGGER IF NOT EXISTS explanations_ai AFTER INSERT ON explanations BEGIN
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      SELECT 'explanation', NEW.id, c.subject_id, NEW.chunk_id, 'Explanation: ' || substr(NEW.selected_text, 1, 80), NEW.explanation_markdown
      FROM chunks c WHERE c.id = NEW.chunk_id;
    END;

    CREATE TRIGGER IF NOT EXISTS explanations_au AFTER UPDATE OF explanation_markdown, selected_text ON explanations BEGIN
      DELETE FROM search_index WHERE entity_type = 'explanation' AND entity_id = OLD.id;
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      SELECT 'explanation', NEW.id, c.subject_id, NEW.chunk_id, 'Explanation: ' || substr(NEW.selected_text, 1, 80), NEW.explanation_markdown
      FROM chunks c WHERE c.id = NEW.chunk_id;
    END;

    CREATE TRIGGER IF NOT EXISTS explanations_ad AFTER DELETE ON explanations BEGIN
      DELETE FROM search_index WHERE entity_type = 'explanation' AND entity_id = OLD.id;
    END;

    -- Triggers for anomalies
    CREATE TRIGGER IF NOT EXISTS anomalies_ai AFTER INSERT ON anomalies BEGIN
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      VALUES ('anomaly', NEW.id, NEW.subject_id, NEW.chunk_id, 'Anomaly: ' || substr(NEW.quoted_text, 1, 80), NEW.user_note || ' — ' || NEW.quoted_text);
    END;

    CREATE TRIGGER IF NOT EXISTS anomalies_au AFTER UPDATE OF user_note, quoted_text ON anomalies BEGIN
      DELETE FROM search_index WHERE entity_type = 'anomaly' AND entity_id = OLD.id;
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      VALUES ('anomaly', NEW.id, NEW.subject_id, NEW.chunk_id, 'Anomaly: ' || substr(NEW.quoted_text, 1, 80), NEW.user_note || ' — ' || NEW.quoted_text);
    END;

    CREATE TRIGGER IF NOT EXISTS anomalies_ad AFTER DELETE ON anomalies BEGIN
      DELETE FROM search_index WHERE entity_type = 'anomaly' AND entity_id = OLD.id;
    END;

    -- Phase 2 tables
    CREATE TABLE IF NOT EXISTS visual_explanations (
      id TEXT PRIMARY KEY,
      chunk_id TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
      selected_text TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('staged_diagram', 'storyboard_frames')),
      language_mode TEXT NOT NULL CHECK(language_mode IN (
        'english', 'hindi_devanagari', 'hindi_latin', 'hinglish'
      )),
      stages_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_visuals_chunk ON visual_explanations(chunk_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS evaluations (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      syllabus_chunk_ids_json TEXT NOT NULL,
      bloom_levels_json TEXT NOT NULL,
      difficulty TEXT NOT NULL CHECK(difficulty IN ('easy', 'medium', 'hard')),
      planned_duration_sec INTEGER NOT NULL,
      actual_duration_sec INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'in_progress' CHECK(status IN (
        'in_progress', 'completed', 'overtime_submitted'
      )),
      mastery_score REAL,
      time_value_score REAL,
      overall_rating REAL,
      ai_summary_markdown TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_evaluations_subject ON evaluations(subject_id, started_at DESC);

    CREATE TABLE IF NOT EXISTS evaluation_questions (
      id TEXT PRIMARY KEY,
      evaluation_id TEXT NOT NULL REFERENCES evaluations(id) ON DELETE CASCADE,
      chunk_id TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
      order_index INTEGER NOT NULL,
      bloom_level TEXT NOT NULL CHECK(bloom_level IN (
        'remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'
      )),
      question_type TEXT NOT NULL CHECK(question_type IN ('mcq', 'short_answer', 'long_case')),
      prompt_markdown TEXT NOT NULL,
      options_json TEXT,
      user_answer_text TEXT NOT NULL DEFAULT '',
      user_answer_image_path TEXT,
      time_spent_sec INTEGER NOT NULL DEFAULT 0,
      ai_score REAL,
      ai_feedback_markdown TEXT,
      ideal_answer_markdown TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_eval_questions_eval ON evaluation_questions(evaluation_id, order_index ASC);

    -- Phase 3 tables
    CREATE TABLE IF NOT EXISTS live_sessions (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      chunk_id TEXT REFERENCES chunks(id) ON DELETE SET NULL,
      session_type TEXT NOT NULL CHECK(session_type IN ('study_live_chat', 'interview', 'simulation')),
      simulation_role TEXT,
      syllabus_chunk_ids_json TEXT NOT NULL,
      bloom_levels_json TEXT NOT NULL,
      difficulty TEXT NOT NULL DEFAULT 'medium' CHECK(difficulty IN ('easy', 'medium', 'hard')),
      language_mode TEXT NOT NULL DEFAULT 'english' CHECK(language_mode IN (
        'english', 'hindi_devanagari', 'hindi_latin', 'hinglish'
      )),
      planned_duration_sec INTEGER NOT NULL DEFAULT 300,
      actual_duration_sec INTEGER NOT NULL DEFAULT 0,
      mastery_score REAL,
      clarity_score REAL,
      time_value_score REAL,
      overall_rating REAL,
      ai_debrief_markdown TEXT,
      drive_file_id TEXT,
      drive_web_view_link TEXT,
      local_fallback_filename TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_live_sessions_subject ON live_sessions(subject_id, started_at DESC);

    CREATE TABLE IF NOT EXISTS live_turns (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES live_sessions(id) ON DELETE CASCADE,
      turn_index INTEGER NOT NULL,
      speaker TEXT NOT NULL CHECK(speaker IN ('user', 'ai')),
      transcript_text TEXT NOT NULL,
      timestamp_sec INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_live_turns_session ON live_turns(session_id, turn_index ASC);

    CREATE TRIGGER IF NOT EXISTS live_turns_ai AFTER INSERT ON live_turns BEGIN
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      SELECT 'live_turn', NEW.id, ls.subject_id, COALESCE(ls.chunk_id, ''),
        'Voice (' || ls.session_type || ' — ' || NEW.speaker || ')', NEW.transcript_text
      FROM live_sessions ls WHERE ls.id = NEW.session_id;
    END;

    CREATE TRIGGER IF NOT EXISTS live_turns_au AFTER UPDATE OF transcript_text ON live_turns BEGIN
      DELETE FROM search_index WHERE entity_type = 'live_turn' AND entity_id = OLD.id;
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      SELECT 'live_turn', NEW.id, ls.subject_id, COALESCE(ls.chunk_id, ''),
        'Voice (' || ls.session_type || ' — ' || NEW.speaker || ')', NEW.transcript_text
      FROM live_sessions ls WHERE ls.id = NEW.session_id;
    END;

    CREATE TRIGGER IF NOT EXISTS live_turns_ad AFTER DELETE ON live_turns BEGIN
      DELETE FROM search_index WHERE entity_type = 'live_turn' AND entity_id = OLD.id;
    END;
  `);

  // Safe migration for existing Phase 1 DBs whose chunks CHECK lacked 'needs_review'
  const chunksTable = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chunks'"
    )
    .get() as { sql: string } | undefined;

  if (chunksTable && !chunksTable.sql.includes("'needs_review'")) {
    db.pragma("foreign_keys = OFF");
    db.pragma("legacy_alter_table = ON");
    const migrate = db.transaction(() => {
      db.exec(`
        DROP TRIGGER IF EXISTS chunks_ai;
        DROP TRIGGER IF EXISTS chunks_au;
        DROP TRIGGER IF EXISTS chunks_ad;
        ALTER TABLE chunks RENAME TO chunks_old;
        CREATE TABLE chunks (
          id TEXT PRIMARY KEY,
          subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
          source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
          chapter_title TEXT NOT NULL,
          topic_title TEXT NOT NULL,
          order_index INTEGER NOT NULL,
          content_markdown TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'unopened' CHECK(status IN (
            'unopened', 'in_progress', 'supposedly_consumed', 'needs_review', 'verified'
          )),
          scroll_progress REAL NOT NULL DEFAULT 0,
          last_read_at TEXT
        );
        INSERT INTO chunks SELECT * FROM chunks_old;
        DROP TABLE chunks_old;
        CREATE INDEX IF NOT EXISTS idx_chunks_subject_order ON chunks(subject_id, order_index);
        CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN
          INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
          VALUES ('chunk', NEW.id, NEW.subject_id, NEW.id, NEW.topic_title || ' — ' || NEW.chapter_title, NEW.content_markdown);
        END;
        CREATE TRIGGER chunks_au AFTER UPDATE OF topic_title, chapter_title, content_markdown ON chunks BEGIN
          DELETE FROM search_index WHERE entity_type = 'chunk' AND entity_id = OLD.id;
          INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
          VALUES ('chunk', NEW.id, NEW.subject_id, NEW.id, NEW.topic_title || ' — ' || NEW.chapter_title, NEW.content_markdown);
        END;
        CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN
          DELETE FROM search_index WHERE entity_type = 'chunk' AND entity_id = OLD.id;
        END;
      `);
    });
    migrate();
    db.pragma("legacy_alter_table = OFF");
    db.pragma("foreign_keys = ON");
  }

  // Self-heal any child table whose FK was rewritten to chunks_old without legacy_alter_table
  const brokenTables = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql LIKE '%chunks_old%'"
    )
    .all() as { name: string; sql: string }[];

  if (brokenTables.length > 0) {
    db.pragma("foreign_keys = OFF");
    db.pragma("legacy_alter_table = ON");
    const repair = db.transaction(() => {
      for (const tbl of brokenTables) {
        const fixedSql = tbl.sql
          .replace(/REFERENCES\s+"?chunks_old"?/gi, "REFERENCES chunks")
          .replace(/CREATE TABLE\s+"?(\w+)"?/i, `CREATE TABLE ${tbl.name}_fixed`);
        const tmpName = `${tbl.name}_old_fk`;
        db.exec(`
          ALTER TABLE ${tbl.name} RENAME TO ${tmpName};
          ${fixedSql.replace(`${tbl.name}_fixed`, tbl.name)};
          INSERT INTO ${tbl.name} SELECT * FROM ${tmpName};
          DROP TABLE ${tmpName};
        `);
      }
    });
    repair();
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_explanations_chunk ON explanations(chunk_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_doubts_chunk ON doubts(chunk_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_anomalies_subject ON anomalies(subject_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_anomalies_chunk ON anomalies(chunk_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notes_subject ON notes(subject_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notes_chunk ON notes(chunk_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_visuals_chunk ON visual_explanations(chunk_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_eval_questions_eval ON evaluation_questions(evaluation_id, order_index ASC);
    `);
    db.pragma("legacy_alter_table = OFF");
    db.pragma("foreign_keys = ON");
  }

  // Phase 4 non-destructive migrations: study_materials, chunks.material_id, highlights
  db.exec(`
    CREATE TABLE IF NOT EXISTS study_materials (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL,
      title TEXT NOT NULL,
      source_type TEXT NOT NULL,
      file_name TEXT,
      chunk_count INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      language_mode TEXT DEFAULT 'bilingual',
      encoding_status TEXT DEFAULT 'clean',
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS highlights (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL,
      chunk_id TEXT NOT NULL,
      color TEXT NOT NULL CHECK (color IN ('violet','indigo','blue','green','yellow','orange','red')),
      exact_text TEXT NOT NULL,
      prefix_context TEXT,
      suffix_context TEXT,
      start_offset INTEGER NOT NULL,
      end_offset INTEGER NOT NULL,
      note TEXT,
      created_at TEXT,
      updated_at TEXT
    );
  `);

  const chunkColumns = db
    .prepare("PRAGMA table_info(chunks)")
    .all() as { name: string }[];
  if (!chunkColumns.some((col) => col.name === "material_id")) {
    db.exec("ALTER TABLE chunks ADD COLUMN material_id TEXT;");
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_study_materials_subject ON study_materials(subject_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_chunks_material ON chunks(material_id, order_index);
    CREATE INDEX IF NOT EXISTS idx_highlights_subject ON highlights(subject_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_highlights_chunk ON highlights(chunk_id, start_offset ASC);
  `);

  const backfillPhase4 = db.transaction(() => {
    // 1) Insert missing study_materials rows for all existing sources
    db.exec(`
      INSERT OR IGNORE INTO study_materials (
        id, subject_id, title, source_type, file_name, chunk_count,
        is_active, language_mode, encoding_status, created_at, updated_at
      )
      SELECT
        s.id,
        s.subject_id,
        s.title,
        s.source_type,
        s.original_ref,
        (SELECT COUNT(*) FROM chunks c WHERE c.source_id = s.id),
        1,
        'bilingual',
        'clean',
        s.created_at,
        s.created_at
      FROM sources s
      WHERE NOT EXISTS (
        SELECT 1 FROM study_materials sm WHERE sm.id = s.id
      );
    `);

    // 2) Link existing chunks to their source-backed material
    db.exec("UPDATE chunks SET material_id = source_id WHERE material_id IS NULL;");

    // 3) Create a Default Material for any legacy orphan chunks without a matching study_materials row
    const orphanSubjects = db
      .prepare(
        `SELECT DISTINCT c.subject_id
         FROM chunks c
         WHERE c.material_id IS NULL
            OR NOT EXISTS (SELECT 1 FROM study_materials sm WHERE sm.id = c.material_id)`
      )
      .all() as { subject_id: string }[];

    for (const { subject_id } of orphanSubjects) {
      let defaultMaterial = db
        .prepare(
          `SELECT id FROM study_materials
           WHERE subject_id = ? AND title = 'Default Material'
           LIMIT 1`
        )
        .get(subject_id) as { id: string } | undefined;

      const ts = nowIso();
      if (!defaultMaterial) {
        const materialId = newId();
        db.prepare(
          `INSERT INTO study_materials (
            id, subject_id, title, source_type, file_name, chunk_count,
            is_active, language_mode, encoding_status, created_at, updated_at
          ) VALUES (?, ?, 'Default Material', 'manual', NULL, 0, 1, 'bilingual', 'clean', ?, ?)`
        ).run(materialId, subject_id, ts, ts);
        defaultMaterial = { id: materialId };
      }

      db.prepare(
        `UPDATE chunks
         SET material_id = ?
         WHERE subject_id = ?
           AND (material_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM study_materials sm WHERE sm.id = chunks.material_id
           ))`
      ).run(defaultMaterial.id, subject_id);

      db.prepare(
        `UPDATE study_materials
         SET chunk_count = (SELECT COUNT(*) FROM chunks c WHERE c.material_id = study_materials.id),
             updated_at = ?
         WHERE id = ?`
      ).run(ts, defaultMaterial.id);
    }
  });
  backfillPhase4();

  // Phase 5 Run 1 (5A-5C) non-destructive migrations
  db.exec(`
    CREATE TABLE IF NOT EXISTS video_watch_states (
      material_id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      video_id TEXT NOT NULL,
      video_url TEXT NOT NULL,
      duration_sec REAL NOT NULL DEFAULT 0,
      last_position_sec REAL NOT NULL DEFAULT 0,
      max_position_sec REAL NOT NULL DEFAULT 0,
      watched_ranges_json TEXT NOT NULL DEFAULT '[]',
      watched_seconds REAL NOT NULL DEFAULT 0,
      watch_percent REAL NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      playback_rate REAL NOT NULL DEFAULT 1.0,
      last_watched_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS video_bookmarks (
      id TEXT PRIMARY KEY,
      material_id TEXT NOT NULL,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      chunk_id TEXT REFERENCES chunks(id) ON DELETE SET NULL,
      timestamp_sec REAL NOT NULL,
      label TEXT NOT NULL,
      note_markdown TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subject_objectives (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      parent_id TEXT REFERENCES subject_objectives(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      target_bloom_level TEXT NOT NULL DEFAULT 'apply' CHECK(target_bloom_level IN (
        'remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'
      )),
      order_index INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN (
        'planned', 'in_progress', 'mastered', 'needs_revisit'
      )),
      target_date TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS objective_items (
      id TEXT PRIMARY KEY,
      objective_id TEXT NOT NULL REFERENCES subject_objectives(id) ON DELETE CASCADE,
      item_type TEXT NOT NULL CHECK(item_type IN ('chunk', 'material', 'video_segment')),
      chunk_id TEXT REFERENCES chunks(id) ON DELETE CASCADE,
      material_id TEXT,
      start_sec REAL,
      end_sec REAL,
      order_index INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  const chunkCols5 = db
    .prepare("PRAGMA table_info(chunks)")
    .all() as { name: string }[];
  if (!chunkCols5.some((col) => col.name === "media_start_sec")) {
    db.exec("ALTER TABLE chunks ADD COLUMN media_start_sec REAL;");
  }
  if (!chunkCols5.some((col) => col.name === "media_end_sec")) {
    db.exec("ALTER TABLE chunks ADD COLUMN media_end_sec REAL;");
  }

  const subjectCols5 = db
    .prepare("PRAGMA table_info(subjects)")
    .all() as { name: string }[];
  if (!subjectCols5.some((col) => col.name === "active_objective_id")) {
    db.exec("ALTER TABLE subjects ADD COLUMN active_objective_id TEXT;");
  }
  if (!subjectCols5.some((col) => col.name === "last_studied_at")) {
    db.exec("ALTER TABLE subjects ADD COLUMN last_studied_at TEXT;");
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_video_watch_subject ON video_watch_states(subject_id, last_watched_at DESC);
    CREATE INDEX IF NOT EXISTS idx_video_bookmarks_material ON video_bookmarks(material_id, timestamp_sec ASC);
    CREATE INDEX IF NOT EXISTS idx_video_bookmarks_subject ON video_bookmarks(subject_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_subject_objectives_subject ON subject_objectives(subject_id, order_index ASC);
    CREATE INDEX IF NOT EXISTS idx_objective_items_obj ON objective_items(objective_id, order_index ASC);
    CREATE INDEX IF NOT EXISTS idx_objective_items_chunk ON objective_items(chunk_id);
    CREATE INDEX IF NOT EXISTS idx_objective_items_material ON objective_items(material_id);
  `);

  const backfillPhase5Run1 = db.transaction(() => {
    const missingYt = db
      .prepare(
        `SELECT sm.id AS material_id, sm.subject_id, COALESCE(s.original_ref, sm.file_name, '') AS ref, sm.created_at
         FROM study_materials sm
         LEFT JOIN sources s ON s.id = sm.id
         WHERE sm.source_type = 'youtube'
           AND NOT EXISTS (SELECT 1 FROM video_watch_states v WHERE v.material_id = sm.id)`
      )
      .all() as {
      material_id: string;
      subject_id: string;
      ref: string;
      created_at: string | null;
    }[];

    if (missingYt.length === 0) return;

    const insertWatch = db.prepare(
      `INSERT OR IGNORE INTO video_watch_states (
        material_id, subject_id, video_id, video_url, duration_sec,
        last_position_sec, max_position_sec, watched_ranges_json,
        watched_seconds, watch_percent, completed, playback_rate,
        last_watched_at, updated_at
      ) VALUES (?, ?, ?, ?, 0, 0, 0, '[]', 0, 0, 0, 1.0, NULL, ?)`
    );

    const ts = nowIso();
    for (const row of missingYt) {
      const videoId = parseYoutubeVideoIdForDb(row.ref) || "";
      insertWatch.run(
        row.material_id,
        row.subject_id,
        videoId,
        row.ref || (videoId ? `https://www.youtube.com/watch?v=${videoId}` : ""),
        row.created_at || ts
      );
    }
  });
  backfillPhase5Run1();

  // Phase 5 Run 2: Media Extraction, Studio AI Content Manager & Notebook API
  db.exec(`
    CREATE TABLE IF NOT EXISTS media_assets (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      material_id TEXT,
      chunk_id TEXT,
      origin_type TEXT NOT NULL CHECK(origin_type IN ('pdf_xobject', 'pdf_bbox_crop', 'web_image', 'youtube_frame', 'nano_banana_isolated', 'user_upload')),
      page_number INTEGER,
      bbox_json TEXT,
      caption TEXT NOT NULL DEFAULT '',
      alt_text TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'image/png',
      width INTEGER,
      height INTEGER,
      source_url TEXT,
      parent_asset_id TEXT REFERENCES media_assets(id) ON DELETE SET NULL,
      is_isolated_transparent INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS studio_artifacts (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      chunk_id TEXT REFERENCES chunks(id) ON DELETE CASCADE,
      artifact_type TEXT NOT NULL CHECK(artifact_type IN ('mind_map', 'flashcards', 'infographic', 'comic', 'slide_deck', 'report', 'audio_overview', 'whiteboard', 'lecture_notes')),
      title TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      order_index INTEGER NOT NULL DEFAULT 0,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notebook_links (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL UNIQUE REFERENCES subjects(id) ON DELETE CASCADE,
      notebook_name TEXT NOT NULL,
      notebook_id TEXT NOT NULL,
      notebook_title TEXT NOT NULL,
      google_project_id TEXT NOT NULL DEFAULT '',
      last_synced_at TEXT,
      sync_status TEXT NOT NULL DEFAULT 'linked' CHECK(sync_status IN ('linked', 'syncing', 'error', 'disconnected')),
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notebook_source_links (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      notebook_link_id TEXT NOT NULL REFERENCES notebook_links(id) ON DELETE CASCADE,
      entity_type TEXT NOT NULL CHECK(entity_type IN ('material', 'note', 'studio_artifact')),
      entity_id TEXT NOT NULL,
      source_name TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL DEFAULT '',
      sync_status TEXT NOT NULL DEFAULT 'pending' CHECK(sync_status IN ('pending', 'processing', 'ready', 'failed')),
      last_error TEXT,
      last_synced_at TEXT NOT NULL,
      UNIQUE(notebook_link_id, entity_type, entity_id)
    );
  `);

  for (const tbl of ["visual_explanations", "explanations", "notes"] as const) {
    const cols = db
      .prepare(`PRAGMA table_info(${tbl})`)
      .all() as { name: string }[];
    if (!cols.some((c) => c.name === "title")) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN title TEXT;`);
    }
    if (!cols.some((c) => c.name === "order_index")) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN order_index INTEGER NOT NULL DEFAULT 0;`);
    }
    if (!cols.some((c) => c.name === "is_pinned")) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0;`);
    }
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_media_assets_subject ON media_assets(subject_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_media_assets_material ON media_assets(material_id, page_number ASC);
    CREATE INDEX IF NOT EXISTS idx_media_assets_chunk ON media_assets(chunk_id);
    CREATE INDEX IF NOT EXISTS idx_studio_artifacts_subject ON studio_artifacts(subject_id, is_pinned DESC, order_index ASC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_studio_artifacts_chunk ON studio_artifacts(chunk_id, is_pinned DESC, order_index ASC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notebook_source_links_subject ON notebook_source_links(subject_id, entity_type);
  `);

  // Phase 5 Run 3: Multi-User Auth, Dwell-Time Gap Detection, Socratic Tutor & Bulk Link Router
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      password_hash TEXT,
      google_sub TEXT UNIQUE,
      role TEXT NOT NULL DEFAULT 'learner',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, key)
    );

    CREATE TABLE IF NOT EXISTS chunk_dwell_segments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      chunk_id TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
      block_index INTEGER NOT NULL,
      block_hash TEXT NOT NULL,
      block_excerpt TEXT NOT NULL,
      dwell_ms INTEGER NOT NULL DEFAULT 0,
      revisit_count INTEGER NOT NULL DEFAULT 0,
      last_seen_at TEXT NOT NULL,
      UNIQUE(user_id, chunk_id, block_index)
    );

    CREATE TABLE IF NOT EXISTS knowledge_gaps (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      chunk_id TEXT REFERENCES chunks(id) ON DELETE SET NULL,
      block_index INTEGER,
      concept_label TEXT NOT NULL,
      gap_score REAL NOT NULL,
      signals_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','practicing','resolved')),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tutor_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      chunk_id TEXT REFERENCES chunks(id) ON DELETE SET NULL,
      mode TEXT NOT NULL CHECK(mode IN ('socratic_tutor','visual_solver','whiteboard','live_lecture')),
      title TEXT NOT NULL,
      problem_image_asset_id TEXT REFERENCES media_assets(id) ON DELETE SET NULL,
      turns_json TEXT NOT NULL DEFAULT '[]',
      diagnosed_mistakes_json TEXT NOT NULL DEFAULT '[]',
      whiteboard_steps_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bulk_link_queue (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      url TEXT NOT NULL,
      normalized_url TEXT NOT NULL,
      fetched_title TEXT,
      fetched_description TEXT,
      source_type TEXT NOT NULL DEFAULT 'webpage' CHECK(source_type IN ('webpage','youtube','pdf','other')),
      suggested_subject_id TEXT REFERENCES subjects(id) ON DELETE SET NULL,
      suggested_objective_id TEXT REFERENCES subject_objectives(id) ON DELETE SET NULL,
      proposed_new_subject_title TEXT,
      confidence REAL NOT NULL DEFAULT 0,
      reasoning TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','classifying','ready_for_review','ingested','dismissed','failed')),
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const subjectColsAuth = db
    .prepare("PRAGMA table_info(subjects)")
    .all() as { name: string }[];
  if (!subjectColsAuth.some((c) => c.name === "user_id")) {
    db.exec(
      "ALTER TABLE subjects ADD COLUMN user_id TEXT REFERENCES users(id) ON DELETE CASCADE;"
    );
  }
  if (!subjectColsAuth.some((c) => c.name === "syllabus_text")) {
    db.exec("ALTER TABLE subjects ADD COLUMN syllabus_text TEXT;");
  }
  if (!subjectColsAuth.some((c) => c.name === "syllabus_meta_json")) {
    db.exec("ALTER TABLE subjects ADD COLUMN syllabus_meta_json TEXT;");
  }
  if (!subjectColsAuth.some((c) => c.name === "subject_mode")) {
    db.exec(
      "ALTER TABLE subjects ADD COLUMN subject_mode TEXT NOT NULL DEFAULT 'standard' CHECK(subject_mode IN ('standard','current_affairs'));"
    );
  }

  // Phase 6 tables: Unified Goal Tracks, Universal Exam Engine, Calendar Current Affairs, Research & Work Tracks
  db.exec(`
    CREATE TABLE IF NOT EXISTS goal_tracks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      track_type TEXT NOT NULL CHECK(track_type IN ('exam','research','work')),
      title TEXT NOT NULL,
      objective_statement TEXT NOT NULL DEFAULT '',
      target_date TEXT,
      daily_minutes INTEGER NOT NULL DEFAULT 120,
      config_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed','archived')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS track_milestones (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      stage_id TEXT,
      title TEXT NOT NULL,
      event_date TEXT NOT NULL,
      date_end TEXT,
      badge_type TEXT NOT NULL DEFAULT 'milestone' CHECK(badge_type IN ('official','expected','milestone','deliverable','personal')),
      is_completed INTEGER NOT NULL DEFAULT 0,
      order_index INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS track_subjects (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      role_label TEXT NOT NULL DEFAULT 'core',
      weight REAL NOT NULL DEFAULT 1.0,
      order_index INTEGER NOT NULL DEFAULT 0,
      UNIQUE(track_id, subject_id)
    );

    CREATE TABLE IF NOT EXISTS exam_stages (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      stage_kind TEXT NOT NULL CHECK(stage_kind IN ('objective','subjective','hybrid','adaptive','language_multimodal','oral_viva','practical_training')),
      stage_date TEXT,
      duration_minutes INTEGER,
      timer_mode TEXT NOT NULL DEFAULT 'combined' CHECK(timer_mode IN ('combined','strict_sectional_lock','per_module_adaptive','multi_day_periods','untimed_log')),
      gate_rules_json TEXT NOT NULL DEFAULT '{}',
      order_index INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS exam_sections (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      stage_id TEXT NOT NULL REFERENCES exam_stages(id) ON DELETE CASCADE,
      subject_id TEXT REFERENCES subjects(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      modalities_json TEXT NOT NULL DEFAULT '["mcq_single"]',
      question_count INTEGER,
      marks_weight REAL,
      section_duration_minutes INTEGER,
      scoring_rules_json TEXT NOT NULL DEFAULT '{}',
      is_optional INTEGER NOT NULL DEFAULT 0,
      is_exempt INTEGER NOT NULL DEFAULT 0,
      order_index INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS exam_mock_attempts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      stage_id TEXT REFERENCES exam_stages(id) ON DELETE SET NULL,
      mode TEXT NOT NULL CHECK(mode IN ('full_stage','sectional','adaptive_sim','ca_date_range')),
      raw_score REAL,
      scaled_score REAL,
      max_score REAL,
      qualified INTEGER,
      section_breakdown_json TEXT NOT NULL DEFAULT '{}',
      responses_json TEXT NOT NULL DEFAULT '[]',
      duration_used_sec INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ca_sources (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      material_id TEXT,
      publication_name TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'en',
      coverage_type TEXT NOT NULL DEFAULT 'daily' CHECK(coverage_type IN ('daily','weekly','monthly','clip')),
      edition_date TEXT NOT NULL,
      edition_end_date TEXT,
      source_format TEXT NOT NULL CHECK(source_format IN ('pdf','url','image','text')),
      file_name TEXT,
      entry_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ca_issue_threads (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      theme TEXT NOT NULL,
      first_date TEXT NOT NULL,
      latest_date TEXT NOT NULL,
      entry_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ca_entries (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      ca_source_id TEXT NOT NULL REFERENCES ca_sources(id) ON DELETE CASCADE,
      chunk_id TEXT REFERENCES chunks(id) ON DELETE SET NULL,
      issue_thread_id TEXT REFERENCES ca_issue_threads(id) ON DELETE SET NULL,
      event_date TEXT NOT NULL,
      publication_name TEXT NOT NULL,
      headline TEXT NOT NULL,
      theme TEXT NOT NULL,
      summary_markdown TEXT NOT NULL,
      key_facts_json TEXT NOT NULL DEFAULT '[]',
      relevance TEXT NOT NULL DEFAULT 'medium' CHECK(relevance IN ('high','medium','low')),
      status TEXT NOT NULL DEFAULT 'unread' CHECK(status IN ('unread','reading','supposedly_consumed','needs_review','verified')),
      last_tested_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS ca_entries_ai AFTER INSERT ON ca_entries BEGIN
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      VALUES ('ca_entry', NEW.id, NEW.subject_id, COALESCE(NEW.chunk_id, ''), NEW.headline || ' (' || NEW.publication_name || ' · ' || NEW.event_date || ')', NEW.summary_markdown);
    END;

    CREATE TRIGGER IF NOT EXISTS ca_entries_au AFTER UPDATE OF headline, publication_name, event_date, summary_markdown ON ca_entries BEGIN
      DELETE FROM search_index WHERE entity_type = 'ca_entry' AND entity_id = OLD.id;
      INSERT INTO search_index(entity_type, entity_id, subject_id, chunk_id, title, body)
      VALUES ('ca_entry', NEW.id, NEW.subject_id, COALESCE(NEW.chunk_id, ''), NEW.headline || ' (' || NEW.publication_name || ' · ' || NEW.event_date || ')', NEW.summary_markdown);
    END;

    CREATE TRIGGER IF NOT EXISTS ca_entries_ad AFTER DELETE ON ca_entries BEGIN
      DELETE FROM search_index WHERE entity_type = 'ca_entry' AND entity_id = OLD.id;
    END;

    CREATE TABLE IF NOT EXISTS research_approaches (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      hypothesis TEXT NOT NULL DEFAULT '',
      methodology_markdown TEXT NOT NULL DEFAULT '',
      assumptions_json TEXT NOT NULL DEFAULT '[]',
      findings_markdown TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'exploring' CHECK(status IN ('exploring','active','validated','parked','refuted')),
      order_index INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS track_vault_files (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      approach_id TEXT REFERENCES research_approaches(id) ON DELETE SET NULL,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      file_category TEXT NOT NULL CHECK(file_category IN ('paper','dataset','code','notebook','media','document','other')),
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      summary_notes TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS work_deliverables (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      required_subject_ids_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','in_progress','blocked_by_theory','done')),
      due_date TEXT,
      order_index INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_goal_tracks_user ON goal_tracks(user_id, track_type, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_track_milestones_track ON track_milestones(track_id, event_date ASC, order_index ASC);
    CREATE INDEX IF NOT EXISTS idx_track_subjects_track ON track_subjects(track_id, order_index ASC);
    CREATE INDEX IF NOT EXISTS idx_track_subjects_subject ON track_subjects(subject_id);
    CREATE INDEX IF NOT EXISTS idx_exam_stages_track ON exam_stages(track_id, order_index ASC);
    CREATE INDEX IF NOT EXISTS idx_exam_sections_stage ON exam_sections(stage_id, order_index ASC);
    CREATE INDEX IF NOT EXISTS idx_exam_mock_attempts_track ON exam_mock_attempts(track_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ca_sources_subject_date ON ca_sources(subject_id, edition_date DESC);
    CREATE INDEX IF NOT EXISTS idx_ca_entries_subject_date ON ca_entries(subject_id, event_date DESC);
    CREATE INDEX IF NOT EXISTS idx_ca_entries_thread ON ca_entries(issue_thread_id, event_date ASC);
    CREATE INDEX IF NOT EXISTS idx_ca_threads_subject ON ca_issue_threads(subject_id, latest_date DESC);
    CREATE INDEX IF NOT EXISTS idx_research_approaches_track ON research_approaches(track_id, order_index ASC);
    CREATE INDEX IF NOT EXISTS idx_track_vault_track ON track_vault_files(track_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_work_deliverables_track ON work_deliverables(track_id, order_index ASC);
  `);

  const objCols = db
    .prepare("PRAGMA table_info(subject_objectives)")
    .all() as { name: string }[];
  if (!objCols.some((c) => c.name === "weight_marks")) {
    db.exec("ALTER TABLE subject_objectives ADD COLUMN weight_marks REAL;");
  }
  if (!objCols.some((c) => c.name === "question_format")) {
    db.exec(
      "ALTER TABLE subject_objectives ADD COLUMN question_format TEXT;"
    );
  }

  // Wave 0 / Objective-First Exam Intelligence Schema (Strictly Additive)
  db.exec(`
    CREATE TABLE IF NOT EXISTS exam_profiles (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      conducting_body TEXT NOT NULL DEFAULT '',
      cycle_year INTEGER NOT NULL,
      exam_date TEXT,
      application_deadline TEXT,
      is_recurring INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'verified')),
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS learning_nodes (
      id TEXT PRIMARY KEY,
      exam_profile_id TEXT NOT NULL REFERENCES exam_profiles(id) ON DELETE CASCADE,
      parent_id TEXT REFERENCES learning_nodes(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('knowledge', 'competency')),
      section_key TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      exam_weightage REAL NOT NULL DEFAULT 0 CHECK (exam_weightage >= 0 AND exam_weightage <= 100),
      required_bloom_level TEXT NOT NULL DEFAULT 'understand',
      estimated_minutes INTEGER NOT NULL DEFAULT 30,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS node_edges (
      id TEXT PRIMARY KEY,
      from_node_id TEXT NOT NULL REFERENCES learning_nodes(id) ON DELETE CASCADE,
      to_node_id TEXT NOT NULL REFERENCES learning_nodes(id) ON DELETE CASCADE,
      relation_type TEXT NOT NULL CHECK (relation_type IN ('prerequisite', 'maps_to', 'related'))
    );

    CREATE TABLE IF NOT EXISTS node_chunk_links (
      id TEXT PRIMARY KEY,
      node_id TEXT NOT NULL REFERENCES learning_nodes(id) ON DELETE CASCADE,
      chunk_id TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
      provenance_layer TEXT NOT NULL DEFAULT 'verbatim' CHECK (provenance_layer IN ('verbatim', 'ai_cleaned', 'ai_generated')),
      relevance_score REAL NOT NULL DEFAULT 1.0,
      conflict_flag INTEGER NOT NULL DEFAULT 0 CHECK (conflict_flag IN (0, 1)),
      conflict_note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS node_mastery_fsrs (
      node_id TEXT PRIMARY KEY REFERENCES learning_nodes(id) ON DELETE CASCADE,
      state TEXT NOT NULL DEFAULT 'untested' CHECK (state IN ('untested', 'shaky', 'exam_ready', 'review_due')),
      stability REAL NOT NULL DEFAULT 0,
      difficulty REAL NOT NULL DEFAULT 0,
      elapsed_days REAL NOT NULL DEFAULT 0,
      scheduled_days REAL NOT NULL DEFAULT 0,
      reps INTEGER NOT NULL DEFAULT 0,
      lapses INTEGER NOT NULL DEFAULT 0,
      last_review_at TEXT,
      next_review_at TEXT,
      evidence_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS time_events (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      exam_profile_id TEXT REFERENCES exam_profiles(id) ON DELETE SET NULL,
      node_id TEXT REFERENCES learning_nodes(id) ON DELETE SET NULL,
      activity_type TEXT NOT NULL CHECK (activity_type IN ('read', 'test', 'revise', 'ai_assist', 'voice')),
      active_seconds INTEGER NOT NULL DEFAULT 0 CHECK (active_seconds >= 0),
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_learning_nodes_profile ON learning_nodes(exam_profile_id, section_key, sort_order ASC);
    CREATE INDEX IF NOT EXISTS idx_learning_nodes_parent ON learning_nodes(parent_id);
    CREATE INDEX IF NOT EXISTS idx_node_edges_from ON node_edges(from_node_id, relation_type);
    CREATE INDEX IF NOT EXISTS idx_node_edges_to ON node_edges(to_node_id, relation_type);
    CREATE INDEX IF NOT EXISTS idx_node_chunk_links_node ON node_chunk_links(node_id);
    CREATE INDEX IF NOT EXISTS idx_node_chunk_links_chunk ON node_chunk_links(chunk_id);
    CREATE INDEX IF NOT EXISTS idx_node_chunk_links_conflict ON node_chunk_links(conflict_flag);
    CREATE INDEX IF NOT EXISTS idx_node_mastery_fsrs_due ON node_mastery_fsrs(state, next_review_at ASC);
    CREATE INDEX IF NOT EXISTS idx_time_events_profile_node ON time_events(exam_profile_id, node_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_time_events_session ON time_events(session_id, started_at DESC);
  `);

  const ensureColumns = (
    tableName: string,
    columns: Array<{ name: string; ddl: string }>
  ) => {
    const existing = db
      .prepare(`PRAGMA table_info(${tableName})`)
      .all() as { name: string }[];
    const existingSet = new Set(existing.map((c) => c.name));
    for (const col of columns) {
      if (!existingSet.has(col.name)) {
        db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${col.ddl};`);
      }
    }
  };

  ensureColumns("chunks", [
    { name: "raw_text", ddl: "raw_text TEXT" },
    { name: "cleaned_text", ddl: "cleaned_text TEXT" },
    { name: "provenance_type", ddl: "provenance_type TEXT DEFAULT 'verbatim'" },
    { name: "source_page_ref", ddl: "source_page_ref TEXT" },
    { name: "is_verified", ddl: "is_verified INTEGER NOT NULL DEFAULT 0" },
  ]);
  db.exec(
    "UPDATE chunks SET raw_text = content_markdown WHERE raw_text IS NULL;"
  );

  const attemptTrackingColumns = [
    { name: "exam_profile_id", ddl: "exam_profile_id TEXT" },
    { name: "node_ids_json", ddl: "node_ids_json TEXT DEFAULT '[]'" },
    { name: "question_origin", ddl: "question_origin TEXT DEFAULT 'ai_generated'" },
    { name: "verification_status", ddl: "verification_status TEXT DEFAULT 'unverified'" },
    { name: "confidence_level", ddl: "confidence_level TEXT" },
    { name: "error_category", ddl: "error_category TEXT" },
    { name: "time_spent_ms", ddl: "time_spent_ms INTEGER" },
  ];
  ensureColumns("evaluation_questions", attemptTrackingColumns);
  ensureColumns("evaluations", attemptTrackingColumns);
  ensureColumns("exam_mock_attempts", attemptTrackingColumns);

  // Phase 6.5: Global Exam Catalog, Official Syllabus/Competency Graph, 0-4 Maturity & Notice Diffs
  db.exec(`
    CREATE TABLE IF NOT EXISTS syllabus_nodes (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      subject_id TEXT REFERENCES subjects(id) ON DELETE SET NULL,
      parent_id TEXT REFERENCES syllabus_nodes(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT,
      node_kind TEXT NOT NULL DEFAULT 'knowledge_topic'
        CHECK(node_kind IN ('knowledge_topic', 'skill_competency')),
      weight REAL NOT NULL DEFAULT 1.0,
      estimated_minutes INTEGER NOT NULL DEFAULT 60,
      order_index INTEGER NOT NULL DEFAULT 0,
      source_count INTEGER NOT NULL DEFAULT 0,
      maturity_level INTEGER NOT NULL DEFAULT 0
        CHECK(maturity_level BETWEEN 0 AND 4),
      study_percent REAL NOT NULL DEFAULT 0,
      drill_reps INTEGER NOT NULL DEFAULT 0,
      accuracy_percent REAL NOT NULL DEFAULT 0,
      avg_sec_per_q REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS syllabus_node_edges (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      from_node_id TEXT NOT NULL REFERENCES syllabus_nodes(id) ON DELETE CASCADE,
      to_node_id TEXT NOT NULL REFERENCES syllabus_nodes(id) ON DELETE CASCADE,
      relation_type TEXT NOT NULL DEFAULT 'prerequisite'
        CHECK(relation_type IN ('prerequisite', 'maps_to', 'related')),
      UNIQUE(from_node_id, to_node_id, relation_type)
    );

    CREATE TABLE IF NOT EXISTS stage_node_targets (
      id TEXT PRIMARY KEY,
      stage_id TEXT NOT NULL REFERENCES exam_stages(id) ON DELETE CASCADE,
      syllabus_node_id TEXT NOT NULL REFERENCES syllabus_nodes(id) ON DELETE CASCADE,
      required_modality TEXT NOT NULL DEFAULT 'mcq_single',
      target_bloom_level TEXT NOT NULL DEFAULT 'apply',
      stage_maturity_level INTEGER NOT NULL DEFAULT 0
        CHECK(stage_maturity_level BETWEEN 0 AND 4),
      stage_verified_percent REAL NOT NULL DEFAULT 0,
      last_verified_at TEXT,
      UNIQUE(stage_id, syllabus_node_id)
    );

    CREATE TABLE IF NOT EXISTS syllabus_node_links (
      id TEXT PRIMARY KEY,
      syllabus_node_id TEXT NOT NULL REFERENCES syllabus_nodes(id) ON DELETE CASCADE,
      link_type TEXT NOT NULL CHECK(link_type IN ('material', 'chunk', 'ca_entry', 'video_segment')),
      target_id TEXT NOT NULL,
      provenance_layer TEXT NOT NULL DEFAULT 'ai_cleaned'
        CHECK(provenance_layer IN ('verbatim', 'ai_cleaned', 'ai_generated')),
      relevance_score REAL NOT NULL DEFAULT 1.0,
      dedup_hash TEXT,
      conflict_flag INTEGER NOT NULL DEFAULT 0,
      conflict_note TEXT,
      conflict_resolved_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(syllabus_node_id, link_type, target_id)
    );

    CREATE TABLE IF NOT EXISTS official_notice_diffs (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      source_url TEXT NOT NULL,
      detected_field TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.85,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'applied', 'dismissed')),
      detected_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_syllabus_nodes_track ON syllabus_nodes(track_id, parent_id, order_index ASC);
    CREATE INDEX IF NOT EXISTS idx_syllabus_nodes_subject ON syllabus_nodes(subject_id);
    CREATE INDEX IF NOT EXISTS idx_syllabus_node_edges_track ON syllabus_node_edges(track_id, from_node_id);
    CREATE INDEX IF NOT EXISTS idx_syllabus_node_edges_to ON syllabus_node_edges(to_node_id, relation_type);
    CREATE INDEX IF NOT EXISTS idx_stage_node_targets_stage ON stage_node_targets(stage_id);
    CREATE INDEX IF NOT EXISTS idx_stage_node_targets_node ON stage_node_targets(syllabus_node_id);
    CREATE INDEX IF NOT EXISTS idx_syllabus_node_links_node ON syllabus_node_links(syllabus_node_id, link_type);
    CREATE INDEX IF NOT EXISTS idx_syllabus_node_links_target ON syllabus_node_links(link_type, target_id);
    CREATE INDEX IF NOT EXISTS idx_syllabus_node_links_conflict ON syllabus_node_links(conflict_flag);
    CREATE INDEX IF NOT EXISTS idx_official_notice_diffs_track ON official_notice_diffs(track_id, status, detected_at DESC);
  `);

  // Phase 6.6: Core Accountability Engine, Backward Prep Cadence, Cut-Off ROI, Risk Register & Dynamic Pivots
  db.exec(`
    CREATE TABLE IF NOT EXISTS objectives (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      parent_objective_id TEXT REFERENCES objectives(id) ON DELETE CASCADE,
      stage_id TEXT REFERENCES exam_stages(id) ON DELETE SET NULL,
      syllabus_node_id TEXT REFERENCES syllabus_nodes(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      intent TEXT,
      owner_role TEXT NOT NULL DEFAULT 'aspirant',
      lifecycle_state TEXT NOT NULL DEFAULT 'active'
        CHECK(lifecycle_state IN (
          'draft', 'defined', 'awaiting_agreement', 'active',
          'under_review', 'revision_proposed', 'closed'
        )),
      historical_cutoff REAL,
      safety_buffer REAL NOT NULL DEFAULT 15,
      target_score REAL,
      current_projected_score REAL NOT NULL DEFAULT 0,
      active_version_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS objective_versions (
      id TEXT PRIMARY KEY,
      objective_id TEXT NOT NULL REFERENCES objectives(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      scope_json TEXT NOT NULL DEFAULT '{}',
      start_date TEXT NOT NULL,
      target_date TEXT NOT NULL,
      daily_minutes_weekday INTEGER NOT NULL DEFAULT 120,
      daily_minutes_weekend INTEGER NOT NULL DEFAULT 240,
      measurement_rules_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      UNIQUE(objective_id, version_number)
    );

    CREATE TABLE IF NOT EXISTS objective_revisions (
      id TEXT PRIMARY KEY,
      objective_id TEXT NOT NULL REFERENCES objectives(id) ON DELETE CASCADE,
      from_version_id TEXT REFERENCES objective_versions(id) ON DELETE SET NULL,
      to_version_id TEXT NOT NULL REFERENCES objective_versions(id) ON DELETE CASCADE,
      revision_type TEXT NOT NULL
        CHECK(revision_type IN ('scope', 'timeline', 'measurement', 'ownership', 'strategic')),
      pivot_strategy TEXT NOT NULL DEFAULT 'manual'
        CHECK(pivot_strategy IN ('compress', 'reallocate', 're_sequence', 'manual')),
      trigger_reason TEXT NOT NULL,
      impact_summary_json TEXT NOT NULL DEFAULT '{}',
      fair_review_factors_json TEXT NOT NULL DEFAULT '{}',
      approved_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attempt_windows (
      id TEXT PRIMARY KEY,
      stage_id TEXT NOT NULL REFERENCES exam_stages(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      registration_start TEXT,
      registration_end TEXT,
      exam_date TEXT,
      aggregation_rule TEXT NOT NULL DEFAULT 'latest'
        CHECK(aggregation_rule IN ('latest', 'best_of', 'superscore')),
      exemption_min_percent REAL,
      exemption_valid_attempts INTEGER,
      order_index INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS prep_phases (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      phase_kind TEXT NOT NULL
        CHECK(phase_kind IN (
          'integrated_foundation', 'stage_sprint', 'revision_mock',
          'peak_recall', 'practical_training'
        )),
      deadline_mode TEXT NOT NULL DEFAULT 'normal'
        CHECK(deadline_mode IN (
          'normal', 'intensive', 'final_revision', 'last_7_days', 'last_24_hours'
        )),
      focus_stage_id TEXT REFERENCES exam_stages(id) ON DELETE SET NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      stage_mix_json TEXT NOT NULL DEFAULT '{}',
      order_index INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS cadence_blocks (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      objective_id TEXT REFERENCES objectives(id) ON DELETE SET NULL,
      horizon TEXT NOT NULL
        CHECK(horizon IN ('daily', 'weekly', 'monthly', 'quarterly', 'final_weeks')),
      block_kind TEXT NOT NULL
        CHECK(block_kind IN (
          'static_study', 'growing_syllabus', 'spaced_revision',
          'dpp', 'weekly_sectional', 'monthly_cumulative',
          'exam_slot_mock', 'red_sheet_review'
        )),
      effort_bucket TEXT NOT NULL
        CHECK(effort_bucket IN ('acquire', 'consolidate', 'verify', 'sharpen')),
      scheduled_date TEXT NOT NULL,
      planned_minutes INTEGER NOT NULL DEFAULT 45,
      actual_minutes INTEGER NOT NULL DEFAULT 0,
      syllabus_node_ids_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'in_progress', 'completed', 'rolled_over')),
      yield_delta_json TEXT NOT NULL DEFAULT '{}',
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS critical_risks (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      stage_id TEXT REFERENCES exam_stages(id) ON DELETE SET NULL,
      syllabus_node_id TEXT REFERENCES syllabus_nodes(id) ON DELETE SET NULL,
      risk_kind TEXT NOT NULL
        CHECK(risk_kind IN (
          'qualifying_gate_floor', 'supply_gap_high_weight',
          'retention_decay', 'ca_backlog', 'speed_deficit'
        )),
      severity TEXT NOT NULL DEFAULT 'high'
        CHECK(severity IN ('medium', 'high', 'critical')),
      title TEXT NOT NULL,
      metric_snapshot_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'open'
        CHECK(status IN ('open', 'mitigated', 'resolved')),
      detected_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS effort_ledger_events (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      syllabus_node_id TEXT REFERENCES syllabus_nodes(id) ON DELETE SET NULL,
      cadence_block_id TEXT REFERENCES cadence_blocks(id) ON DELETE SET NULL,
      effort_bucket TEXT NOT NULL
        CHECK(effort_bucket IN ('acquire', 'consolidate', 'verify', 'sharpen')),
      active_seconds INTEGER NOT NULL DEFAULT 0,
      questions_attempted INTEGER NOT NULL DEFAULT 0,
      avg_sec_per_q REAL,
      exam_benchmark_sec_per_q REAL,
      recorded_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_objectives_track ON objectives(track_id, parent_objective_id, stage_id);
    CREATE INDEX IF NOT EXISTS idx_objectives_node ON objectives(syllabus_node_id);
    CREATE INDEX IF NOT EXISTS idx_objective_versions_obj ON objective_versions(objective_id, version_number DESC);
    CREATE INDEX IF NOT EXISTS idx_objective_revisions_obj ON objective_revisions(objective_id, approved_at DESC);
    CREATE INDEX IF NOT EXISTS idx_attempt_windows_stage ON attempt_windows(stage_id, order_index ASC);
    CREATE INDEX IF NOT EXISTS idx_prep_phases_track ON prep_phases(track_id, order_index ASC, start_date ASC);
    CREATE INDEX IF NOT EXISTS idx_cadence_blocks_track ON cadence_blocks(track_id, horizon, scheduled_date ASC, status);
    CREATE INDEX IF NOT EXISTS idx_cadence_blocks_obj ON cadence_blocks(objective_id);
    CREATE INDEX IF NOT EXISTS idx_critical_risks_track ON critical_risks(track_id, status, severity);
    CREATE INDEX IF NOT EXISTS idx_effort_ledger_track ON effort_ledger_events(track_id, effort_bucket, recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_effort_ledger_node ON effort_ledger_events(syllabus_node_id, effort_bucket);
  `);

  // Phase 6.7: Modular Coaching Skills, Paper-Craft Telemetry, Evidence-Gated Corrective Actions & Red Sheets
  db.exec(`
    CREATE TABLE IF NOT EXISTS corrective_actions (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      stage_id TEXT REFERENCES exam_stages(id) ON DELETE SET NULL,
      syllabus_node_id TEXT REFERENCES syllabus_nodes(id) ON DELETE SET NULL,
      source_attempt_id TEXT,
      error_bucket TEXT NOT NULL
        CHECK(error_bucket IN ('supply_gap', 'concept_decay', 'silly_misread', 'strategy_time_trap')),
      root_cause_note TEXT NOT NULL,
      remediation_plan_json TEXT NOT NULL DEFAULT '{}',
      deadline_date TEXT,
      status TEXT NOT NULL DEFAULT 'open'
        CHECK(status IN ('open', 'in_progress', 'awaiting_verification', 'verified_closed')),
      verification_evidence_id TEXT,
      created_at TEXT NOT NULL,
      closed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS paper_craft_sessions (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      stage_id TEXT REFERENCES exam_stages(id) ON DELETE SET NULL,
      mock_attempt_id TEXT,
      pass1_seconds INTEGER NOT NULL DEFAULT 0,
      pass2_seconds INTEGER NOT NULL DEFAULT 0,
      pass3_seconds INTEGER NOT NULL DEFAULT 0,
      sure_shot_count INTEGER NOT NULL DEFAULT 0,
      sure_shot_correct INTEGER NOT NULL DEFAULT 0,
      fifty_fifty_count INTEGER NOT NULL DEFAULT 0,
      fifty_fifty_correct INTEGER NOT NULL DEFAULT 0,
      wild_guess_count INTEGER NOT NULL DEFAULT 0,
      wild_guess_correct INTEGER NOT NULL DEFAULT 0,
      blank_count INTEGER NOT NULL DEFAULT 0,
      blank_penalty_marks_lost REAL NOT NULL DEFAULT 0,
      negative_marks_lost REAL NOT NULL DEFAULT 0,
      ev_delta_fifty_fifty REAL NOT NULL DEFAULT 0,
      dangerous_misconceptions_count INTEGER NOT NULL DEFAULT 0,
      avg_sec_per_q REAL NOT NULL DEFAULT 0,
      exam_benchmark_sec_per_q REAL NOT NULL DEFAULT 60,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS coaching_skill_runs (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      skill_slug TEXT NOT NULL
        CHECK(skill_slug IN (
          'cutoff-navigator', 'dynamic-pivot-coach', 'paper-craft-strategist',
          'growing-syllabus-curator', 'spaced-revision-architect', 'error-autopsy-mentor'
        )),
      trigger_event TEXT NOT NULL DEFAULT 'manual',
      input_snapshot_json TEXT NOT NULL DEFAULT '{}',
      output_json TEXT NOT NULL DEFAULT '{}',
      model_used TEXT NOT NULL DEFAULT 'deterministic',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS red_sheets (
      id TEXT PRIMARY KEY,
      track_id TEXT NOT NULL REFERENCES goal_tracks(id) ON DELETE CASCADE,
      syllabus_node_id TEXT REFERENCES syllabus_nodes(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      markdown_content TEXT NOT NULL,
      audio_summary_script TEXT,
      audio_language TEXT NOT NULL DEFAULT 'hinglish',
      source_highlight_ids_json TEXT NOT NULL DEFAULT '[]',
      source_action_ids_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_corrective_actions_track ON corrective_actions(track_id, status, error_bucket);
    CREATE INDEX IF NOT EXISTS idx_corrective_actions_node ON corrective_actions(syllabus_node_id, status);
    CREATE INDEX IF NOT EXISTS idx_paper_craft_track ON paper_craft_sessions(track_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_paper_craft_stage ON paper_craft_sessions(stage_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_skill_runs_track ON coaching_skill_runs(track_id, skill_slug, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_red_sheets_track ON red_sheets(track_id, syllabus_node_id, updated_at DESC);

    -- Phase 6.5.1: Grounded Scout Cache, Live Clock Preferences & Multimodal Intake Uploads
    CREATE TABLE IF NOT EXISTS exam_scout_cache (
      cache_key TEXT PRIMARY KEY,
      exam_name TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      sources_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_clock_preferences (
      user_id TEXT PRIMARY KEY,
      time_format TEXT NOT NULL DEFAULT '12h'
        CHECK(time_format IN ('12h', '24h', 'compact')),
      date_format TEXT NOT NULL DEFAULT 'DD/MM/YYYY'
        CHECK(date_format IN ('DD/MM/YYYY', 'MM/DD/YYYY', 'DD MMM YYYY', 'YYYY-MM-DD')),
      timezone TEXT NOT NULL DEFAULT 'auto',
      show_seconds INTEGER NOT NULL DEFAULT 1,
      show_exam_countdown INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS blueprint_intake_uploads (
      id TEXT PRIMARY KEY,
      track_id TEXT REFERENCES goal_tracks(id) ON DELETE CASCADE,
      intake_kind TEXT NOT NULL
        CHECK(intake_kind IN ('syllabus', 'past_paper', 'timetable', 'notification')),
      source_type TEXT NOT NULL
        CHECK(source_type IN ('image', 'pdf', 'url', 'text')),
      file_name TEXT,
      source_url TEXT,
      extracted_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_exam_scout_cache_expires ON exam_scout_cache(expires_at);
    CREATE INDEX IF NOT EXISTS idx_blueprint_intake_track ON blueprint_intake_uploads(track_id, created_at DESC);

    -- Phase 6.10: E-Paper Ingestion Jobs & Clippings (Stage A)
    CREATE TABLE IF NOT EXISTS ca_ingestion_jobs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subject_id TEXT,
      file_name TEXT,
      source_file_path TEXT,
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK(status IN ('queued','running','paused','completed','failed','cancelled')),
      current_stage TEXT NOT NULL DEFAULT 'gate',
      lease_expires_at TEXT,
      heartbeat_at TEXT,
      page_map_json TEXT NOT NULL DEFAULT '[]',
      options_json TEXT NOT NULL DEFAULT '{}',
      stage_timings_json TEXT NOT NULL DEFAULT '{}',
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ca_clippings (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      job_id TEXT NOT NULL REFERENCES ca_ingestion_jobs(id) ON DELETE CASCADE,
      pdf_page INTEGER NOT NULL,
      printed_page TEXT,
      order_on_page INTEGER NOT NULL,
      block_type TEXT NOT NULL
        CHECK(block_type IN ('article','editorial','column','interview','feature','explainer','brief','letter','cartoon','photo','index','in_brief','ad','notice','tender','classified','weather','quiz','puzzle','table','unknown')),
      bbox_json TEXT NOT NULL DEFAULT '{}',
      headline TEXT,
      raw_text TEXT,
      text_source TEXT,
      repair_log_json TEXT NOT NULL DEFAULT '[]',
      needs_review INTEGER NOT NULL DEFAULT 0,
      importance_tier TEXT,
      importance_score REAL,
      importance_source TEXT
        CHECK(importance_source IS NULL OR importance_source IN ('ai','user')),
      importance_reason TEXT,
      user_importance_override TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(job_id, pdf_page, order_on_page)
    );

    CREATE INDEX IF NOT EXISTS idx_ca_ingestion_jobs_user ON ca_ingestion_jobs(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ca_ingestion_jobs_subject ON ca_ingestion_jobs(subject_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ca_clippings_job_page_order ON ca_clippings(job_id, pdf_page, order_on_page);
  `);

  // Local single-user mode: preserve any API keys/settings previously stored in user_settings
  db.exec(`
    INSERT OR IGNORE INTO settings (key, value, updated_at)
    SELECT key, value, updated_at
    FROM user_settings
    WHERE TRIM(value) != '';
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, expires_at DESC);
    CREATE INDEX IF NOT EXISTS idx_subjects_user ON subjects(user_id, last_studied_at DESC);
    CREATE INDEX IF NOT EXISTS idx_dwell_subject_user ON chunk_dwell_segments(subject_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_dwell_chunk_user ON chunk_dwell_segments(chunk_id, user_id, block_index ASC);
    CREATE INDEX IF NOT EXISTS idx_knowledge_gaps_subject ON knowledge_gaps(subject_id, user_id, status, gap_score DESC);
    CREATE INDEX IF NOT EXISTS idx_tutor_sessions_subject ON tutor_sessions(subject_id, user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bulk_links_user ON bulk_link_queue(user_id, status, created_at DESC);
  `);

  // Phase 7 Beta: Google Auth tokens, Drive folders, stored PDFs, egress & AI quotas
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_google_tokens (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      google_sub TEXT NOT NULL,
      email TEXT NOT NULL,
      encrypted_refresh_token TEXT NOT NULL,
      scopes TEXT NOT NULL,
      access_token_expires_at TEXT,
      needs_reconsent INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_drive_folders (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      root_folder_id TEXT NOT NULL,
      uploads_folder_id TEXT NOT NULL,
      guest_temp_folder_id TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stored_pdf_files (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subject_id TEXT,
      driver TEXT NOT NULL CHECK(driver IN ('local', 'google_drive')),
      drive_file_id TEXT,
      drive_parent_id TEXT,
      drive_owner_user_id TEXT,
      local_rel_path TEXT,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available', 'unavailable')),
      unavailable_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_stored_pdf_files_user ON stored_pdf_files(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stored_pdf_files_subject ON stored_pdf_files(subject_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_users_role_created ON users(role, created_at);

    CREATE TABLE IF NOT EXISTS storage_egress_daily (
      user_id TEXT NOT NULL,
      usage_date TEXT NOT NULL,
      bytes_served INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(user_id, usage_date)
    );

    CREATE TABLE IF NOT EXISTS ai_usage_daily (
      usage_date TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      call_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(usage_date, scope_key)
    );

    CREATE TABLE IF NOT EXISTS email_verification_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_email_verif_user ON email_verification_tokens(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_email_verif_email ON email_verification_tokens(email, created_at DESC);

    CREATE TABLE IF NOT EXISTS feedback_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      started_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      current_route TEXT NOT NULL DEFAULT '/',
      user_agent TEXT,
      viewport_json TEXT,
      events_json TEXT NOT NULL DEFAULT '[]'
    );

    CREATE INDEX IF NOT EXISTS idx_feedback_sessions_user ON feedback_sessions(user_id, last_seen_at DESC);

    CREATE TABLE IF NOT EXISTS feedback_items (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_id TEXT REFERENCES feedback_sessions(id) ON DELETE SET NULL,
      route TEXT NOT NULL,
      element_mark TEXT NOT NULL CHECK(element_mark IN ('clear', 'confusing', 'missing_needed', 'unwanted')),
      target_kind TEXT NOT NULL DEFAULT 'element' CHECK(target_kind IN ('element', 'empty_space', 'session')),
      element_label TEXT,
      element_selector TEXT,
      element_tag TEXT,
      feature_key TEXT,
      bbox_json TEXT,
      point_json TEXT,
      note TEXT NOT NULL DEFAULT '',
      severity TEXT NOT NULL DEFAULT 'medium' CHECK(severity IN ('low', 'medium', 'high')),
      viewport_json TEXT,
      recent_events_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'triaged', 'prompted', 'resolved', 'dismissed')),
      owner_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_feedback_items_user ON feedback_items(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_feedback_items_status ON feedback_items(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_feedback_items_mark ON feedback_items(element_mark, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_feedback_items_route ON feedback_items(route, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_feedback_items_session ON feedback_items(session_id);

    CREATE TABLE IF NOT EXISTS feedback_prompts (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      model_used TEXT NOT NULL DEFAULT 'gemini-helium',
      feedback_item_ids_json TEXT NOT NULL DEFAULT '[]',
      prompt_markdown TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_feedback_prompts_owner ON feedback_prompts(owner_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS intake_upload_chunks (
      upload_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      total_chunks INTEGER NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_length INTEGER NOT NULL,
      data_b64 TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (upload_id, chunk_index)
    );

    CREATE INDEX IF NOT EXISTS idx_intake_upload_chunks_user ON intake_upload_chunks(user_id, created_at);

    CREATE TABLE IF NOT EXISTS error_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK(source IN ('api_error', 'ai_fallback', 'runtime_error', 'unhandled_rejection', 'ui_error')),
      status_code INTEGER,
      http_method TEXT,
      endpoint TEXT,
      route TEXT NOT NULL DEFAULT '/',
      feature TEXT,
      message TEXT NOT NULL,
      detail_json TEXT NOT NULL DEFAULT '{}',
      fingerprint TEXT NOT NULL,
      occurrence_count INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'acknowledged', 'resolved', 'ignored')),
      owner_note TEXT,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_error_logs_status ON error_logs(status, last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_error_logs_user ON error_logs(user_id, last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_error_logs_fp ON error_logs(fingerprint, user_id, status);
  `);

  ensureColumns("users", [
    { name: "email_verified_at", ddl: "email_verified_at TEXT" },
  ]);
  db.exec(`
    UPDATE users
    SET email_verified_at = updated_at
    WHERE google_sub IS NOT NULL
      AND (email_verified_at IS NULL OR TRIM(email_verified_at) = '');
  `);

  ensureColumns("ca_ingestion_jobs", [
    { name: "storage_ref_json", ddl: "storage_ref_json TEXT" },
  ]);
  ensureColumns("study_materials", [
    { name: "storage_file_id", ddl: "storage_file_id TEXT" },
  ]);
  ensureColumns("ca_sources", [
    { name: "storage_file_id", ddl: "storage_file_id TEXT" },
  ]);
  ensureColumns("exam_profiles", [
    { name: "user_id", ddl: "user_id TEXT NOT NULL DEFAULT '__local__'" },
  ]);
  ensureColumns("time_events", [
    { name: "user_id", ddl: "user_id TEXT NOT NULL DEFAULT '__local__'" },
  ]);
  ensureColumns("blueprint_intake_uploads", [
    { name: "user_id", ddl: "user_id TEXT NOT NULL DEFAULT '__local__'" },
  ]);
  ensureColumns("user_drive_folders", [
    { name: "guest_temp_folder_id", ddl: "guest_temp_folder_id TEXT" },
  ]);
  ensureColumns("stored_pdf_files", [
    { name: "drive_owner_user_id", ddl: "drive_owner_user_id TEXT" },
  ]);

  db.exec(`
    INSERT OR IGNORE INTO users (id, email, display_name, avatar_url, password_hash, google_sub, role, created_at, updated_at)
    VALUES ('__local__', 'local@localhost', 'Local Learner', NULL, NULL, NULL, 'local', datetime('now'), datetime('now'));

    CREATE INDEX IF NOT EXISTS idx_exam_profiles_user ON exam_profiles(user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_time_events_user ON time_events(user_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_blueprint_intake_user ON blueprint_intake_uploads(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stored_pdf_files_drive_owner ON stored_pdf_files(drive_owner_user_id, created_at DESC);

    UPDATE subjects SET user_id = '__local__' WHERE user_id IS NULL OR TRIM(user_id) = '';
    UPDATE exam_profiles SET user_id = '__local__' WHERE user_id IS NULL OR TRIM(user_id) = '';
    UPDATE time_events SET user_id = '__local__' WHERE user_id IS NULL OR TRIM(user_id) = '';
    UPDATE blueprint_intake_uploads SET user_id = '__local__' WHERE user_id IS NULL OR TRIM(user_id) = '';
    UPDATE ca_ingestion_jobs SET user_id = '__local__' WHERE user_id IS NULL OR TRIM(user_id) = '';
    UPDATE ca_clippings SET user_id = '__local__' WHERE user_id IS NULL OR TRIM(user_id) = '';
  `);
}

function parseYoutubeVideoIdForDb(raw: string): string | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (
      host !== "youtube.com" &&
      host !== "www.youtube.com" &&
      host !== "m.youtube.com" &&
      host !== "youtu.be" &&
      host !== "www.youtube-nocookie.com"
    ) {
      return null;
    }
    let candidate: string | null = null;
    if (host === "youtu.be") {
      candidate = u.pathname.replace(/^\/+/, "").split("/")[0] || null;
    } else if (u.searchParams.has("v")) {
      candidate = u.searchParams.get("v");
    } else {
      const m = u.pathname.match(
        /^\/(?:shorts|embed|live|v)\/([a-zA-Z0-9_-]{11})(?:\/|$)/
      );
      if (m) candidate = m[1];
    }
    return candidate && /^[a-zA-Z0-9_-]{11}$/.test(candidate)
      ? candidate
      : null;
  } catch {
    return null;
  }
}

export function getDb(): Database.Database {
  if (!globalThis.__studyStudioDb) {
    ensureDirectories();
    // Load better-sqlite3 lazily so Postgres/serverless runtimes never load the native addon.
    const nodeRequire =
      typeof require === "function" ? require : createRequire(import.meta.url);
    const BetterSqlite3 = nodeRequire(
      "better-sqlite3"
    ) as typeof import("better-sqlite3");
    const db = new BetterSqlite3(DB_PATH);
    initSchema(db);
    globalThis.__studyStudioDb = db;
  }
  return globalThis.__studyStudioDb;
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export function newId(): string {
  return crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

// ---------------- SETTINGS ----------------

export const LOCAL_GUEST_USER_ID = "__local__";

const activeUserScopeStorage = new AsyncLocalStorage<string | null>();

export function runWithUserScope<T>(userId: string | null, fn: () => T): T {
  return activeUserScopeStorage.run(userId, fn);
}

export function getActiveUserScope(): string | null | undefined {
  return activeUserScopeStorage.getStore();
}

function resolveEffectiveUserId(explicitUserId?: string | null): string | null | undefined {
  if (explicitUserId !== undefined) return explicitUserId;
  return activeUserScopeStorage.getStore();
}

function isScopedUserId(userId?: string | null): userId is string {
  return Boolean(
    typeof userId === "string" &&
      userId.trim() &&
      userId.trim() !== LOCAL_GUEST_USER_ID
  );
}

export async function countUsers(): Promise<number> {
  const db = await getDbClient();
  const row = await db.queryOne<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM users WHERE id != ? AND role != 'guest'",
    [LOCAL_GUEST_USER_ID]
  );
  return Number(row?.cnt ?? 0);
}

export async function claimLegacyWorkspaceForFirstUser(
  userId: string
): Promise<void> {
  const db = await getDbClient();
  await db.transaction(async (tx) => {
    const userRow = await tx.queryOne<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM users WHERE id != ? AND role != 'guest'",
      [LOCAL_GUEST_USER_ID]
    );
    if (Number(userRow?.cnt ?? 0) > 1) {
      return;
    }

    await tx.execute(
      "UPDATE subjects SET user_id = ? WHERE user_id IS NULL OR user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );

    const legacySettings = await tx.query<{
      key: string;
      value: string;
      updated_at: string;
    }>("SELECT key, value, updated_at FROM settings");
    for (const s of legacySettings) {
      await tx.execute(
        `INSERT OR IGNORE INTO user_settings (user_id, key, value, updated_at)
         VALUES (?, ?, ?, ?)`,
        [userId, s.key, s.value, s.updated_at]
      );
    }

    await tx.execute(
      `DELETE FROM chunk_dwell_segments
       WHERE user_id = ?
         AND EXISTS (
           SELECT 1 FROM chunk_dwell_segments cur
           WHERE cur.user_id = ?
             AND cur.chunk_id = chunk_dwell_segments.chunk_id
             AND cur.block_index = chunk_dwell_segments.block_index
         )`,
      [LOCAL_GUEST_USER_ID, userId]
    );
    await tx.execute(
      "UPDATE chunk_dwell_segments SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );

    await tx.execute(
      "UPDATE knowledge_gaps SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE tutor_sessions SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE bulk_link_queue SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE goal_tracks SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE exam_mock_attempts SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE ca_sources SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE ca_issue_threads SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE ca_entries SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE track_vault_files SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE exam_profiles SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE time_events SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE blueprint_intake_uploads SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE ca_ingestion_jobs SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE ca_clippings SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      "UPDATE stored_pdf_files SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
    await tx.execute(
      `DELETE FROM storage_egress_daily
       WHERE user_id = ?
         AND EXISTS (
           SELECT 1 FROM storage_egress_daily cur
           WHERE cur.user_id = ?
             AND cur.usage_date = storage_egress_daily.usage_date
         )`,
      [LOCAL_GUEST_USER_ID, userId]
    );
    await tx.execute(
      "UPDATE storage_egress_daily SET user_id = ? WHERE user_id = ?",
      [userId, LOCAL_GUEST_USER_ID]
    );
  });
}

export async function getSetting(
  key: string,
  userId?: string | null
): Promise<string | null> {
  const effectiveUser = resolveEffectiveUserId(userId);
  const db = await getDbClient();
  if (isScopedUserId(effectiveUser)) {
    const uRow = await db.queryOne<{ value: string }>(
      "SELECT value FROM user_settings WHERE user_id = ? AND key = ?",
      [effectiveUser, key]
    );
    return uRow ? uRow.value : null;
  }
  const row = await db.queryOne<{ value: string }>(
    "SELECT value FROM settings WHERE key = ?",
    [key]
  );
  return row ? row.value : null;
}

export async function setSetting(
  key: string,
  value: string,
  userId?: string | null
): Promise<void> {
  const effectiveUser = resolveEffectiveUserId(userId);
  const db = await getDbClient();
  const ts = nowIso();
  if (isScopedUserId(effectiveUser)) {
    await db.execute(
      `INSERT INTO user_settings (user_id, key, value, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [effectiveUser, key, value, ts]
    );
    return;
  }
  await db.execute(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, value, ts]
  );
}

export async function deleteSetting(
  key: string,
  userId?: string | null
): Promise<void> {
  const effectiveUser = resolveEffectiveUserId(userId);
  const db = await getDbClient();
  if (isScopedUserId(effectiveUser)) {
    await db.execute("DELETE FROM user_settings WHERE user_id = ? AND key = ?", [
      effectiveUser,
      key,
    ]);
    return;
  }
  await db.execute("DELETE FROM settings WHERE key = ?", [key]);
}

function maskKey(raw: string): string {
  if (raw.length > 8) return `${raw.slice(0, 4)}••••${raw.slice(-4)}`;
  if (raw.length > 0) return "••••••••";
  return "";
}

export function getProviderKeySettingName(provider: AIProviderId): string {
  switch (provider) {
    case "openai":
      return "openai_api_key";
    case "anthropic":
      return "anthropic_api_key";
    case "openai_compatible":
      return "local_api_key";
    default:
      return "gemini_api_key";
  }
}

export async function getPublicSettings(
  userId?: string | null
): Promise<AppSettings> {
  const rawProvider = (await getSetting("ai_provider", userId)) || "gemini";
  const aiProvider: AIProviderId =
    rawProvider === "openai" ||
    rawProvider === "anthropic" ||
    rawProvider === "openai_compatible"
      ? rawProvider
      : "gemini";

  const geminiKey = ((await getSetting("gemini_api_key", userId)) || "").trim();
  const openaiKey = ((await getSetting("openai_api_key", userId)) || "").trim();
  const anthropicKey = (
    (await getSetting("anthropic_api_key", userId)) || ""
  ).trim();
  const localKey = ((await getSetting("local_api_key", userId)) || "").trim();
  const localBaseUrl = (
    (await getSetting("local_base_url", userId)) ||
    "http://localhost:11434/v1"
  ).trim();

  const providerKeys: AppSettings["providerKeys"] = {
    gemini: { hasKey: geminiKey.length > 0, maskedKey: maskKey(geminiKey) },
    openai: { hasKey: openaiKey.length > 0, maskedKey: maskKey(openaiKey) },
    anthropic: {
      hasKey: anthropicKey.length > 0,
      maskedKey: maskKey(anthropicKey),
    },
    openai_compatible: {
      hasKey: localKey.length > 0,
      maskedKey: maskKey(localKey),
    },
  };

  const activeKey =
    aiProvider === "openai"
      ? openaiKey
      : aiProvider === "anthropic"
        ? anthropicKey
        : aiProvider === "openai_compatible"
          ? localKey
          : geminiKey;

  const hasApiKey =
    aiProvider === "openai_compatible"
      ? localBaseUrl.length > 0
      : activeKey.length > 0;

  const rawModel = (await getSetting("ai_model", userId)) || "gemini-helium";
  const aiModel =
    aiProvider === "gemini"
      ? normalizeDeprecatedGeminiModel(rawModel)
      : rawModel;
  const defaultLanguage = ((await getSetting("default_language", userId)) ||
    "english") as LanguageMode;
  const colorScheme = normalizeColorSchemePreference(
    await getSetting("color_scheme", userId)
  );
  const googleOauthClientId =
    (await getSetting("google_oauth_client_id", userId)) || "";
  const driveConnectedEmail =
    (await getSetting("drive_connected_email", userId)) || "";
  const googleCloudProjectId =
    (await getSetting("google_cloud_project_id", userId)) || "";

  return {
    aiProvider,
    hasApiKey,
    maskedApiKey: maskKey(activeKey),
    aiModel,
    defaultLanguage,
    colorScheme,
    localBaseUrl,
    providerKeys,
    googleOauthClientId,
    driveConnectedEmail,
    googleCloudProjectId,
  };
}

// ---------------- SUBJECTS ----------------

function mapRawVideoWatchRow(row: {
  material_id: string;
  subject_id: string;
  video_id: string;
  video_url: string;
  duration_sec: number;
  last_position_sec: number;
  max_position_sec: number;
  watched_ranges_json: string;
  watched_seconds: number;
  watch_percent: number;
  completed: number;
  playback_rate: number;
  last_watched_at: string | null;
  updated_at: string;
}): VideoWatchState {
  let ranges: VideoWatchRange[] = [];
  try {
    const parsed = JSON.parse(row.watched_ranges_json || "[]");
    if (Array.isArray(parsed)) {
      ranges = parsed.filter(
        (r): r is VideoWatchRange =>
          Array.isArray(r) &&
          r.length >= 2 &&
          typeof r[0] === "number" &&
          typeof r[1] === "number"
      );
    }
  } catch {
    ranges = [];
  }
  return {
    material_id: row.material_id,
    subject_id: row.subject_id,
    video_id: row.video_id,
    video_url: row.video_url,
    duration_sec: Number(row.duration_sec ?? 0),
    last_position_sec: Number(row.last_position_sec ?? 0),
    max_position_sec: Number(row.max_position_sec ?? 0),
    watched_ranges: ranges,
    watched_seconds: Number(row.watched_seconds ?? 0),
    watch_percent: Number(row.watch_percent ?? 0),
    completed: Boolean(row.completed),
    playback_rate: Number(row.playback_rate ?? 1),
    last_watched_at: row.last_watched_at ?? null,
    updated_at: row.updated_at,
  };
}

async function enrichSubjectsWithProgress(
  db: DbClient,
  subjects: Subject[]
): Promise<Subject[]> {
  if (subjects.length === 0) return subjects;
  const ids = subjects.map((s) => s.id);
  const placeholders = ids.map(() => "?").join(",");

  const chunkRows = await db.query<Chunk>(
    `SELECT id, subject_id, source_id, material_id, chapter_title, topic_title,
            order_index, '' AS content_markdown, status, scroll_progress, last_read_at
     FROM chunks WHERE subject_id IN (${placeholders})`,
    ids
  );

  const materialRows = await db.query<{
    id: string;
    subject_id: string;
    title: string;
    source_type: string;
    file_name: string | null;
    chunk_count: number;
    is_active: number;
    language_mode: string;
    encoding_status: string;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT id, subject_id, title, source_type, file_name, chunk_count,
            is_active, language_mode, encoding_status, created_at, updated_at
     FROM study_materials WHERE subject_id IN (${placeholders})`,
    ids
  );

  const videoRows = await db.query<Parameters<typeof mapRawVideoWatchRow>[0]>(
    `SELECT * FROM video_watch_states WHERE subject_id IN (${placeholders})
     ORDER BY COALESCE(last_watched_at, updated_at) DESC, updated_at DESC`,
    ids
  );

  const chunksBySubject = new Map<string, Chunk[]>();
  for (const c of chunkRows) {
    const list = chunksBySubject.get(c.subject_id) ?? [];
    list.push(c);
    chunksBySubject.set(c.subject_id, list);
  }

  const materialsBySubject = new Map<string, StudyMaterial[]>();
  const materialTitleMap = new Map<string, string>();
  for (const m of materialRows) {
    materialTitleMap.set(m.id, m.title);
    const list = materialsBySubject.get(m.subject_id) ?? [];
    list.push({
      id: m.id,
      subject_id: m.subject_id,
      title: m.title,
      source_type: m.source_type,
      file_name: m.file_name ?? null,
      chunk_count: Number(m.chunk_count ?? 0),
      is_active: Boolean(m.is_active),
      language_mode:
        m.language_mode === "english_only" || m.language_mode === "hindi_only"
          ? m.language_mode
          : "bilingual",
      encoding_status:
        m.encoding_status === "legacy_converted" ||
        m.encoding_status === "ocr_fallback" ||
        m.encoding_status === "mixed_repaired"
          ? m.encoding_status
          : "clean",
      created_at: m.created_at || "",
      updated_at: m.updated_at || "",
    });
    materialsBySubject.set(m.subject_id, list);
  }

  const videosBySubject = new Map<string, VideoWatchState[]>();
  for (const vr of videoRows) {
    const mapped = mapRawVideoWatchRow(vr);
    const list = videosBySubject.get(mapped.subject_id) ?? [];
    list.push(mapped);
    videosBySubject.set(mapped.subject_id, list);
  }

  return subjects.map((subj) => {
    const sChunks = chunksBySubject.get(subj.id) ?? [];
    const sMaterials = materialsBySubject.get(subj.id) ?? [];
    const sVideos = videosBySubject.get(subj.id) ?? [];
    const summary = computeSubjectProgress(sChunks, sMaterials, sVideos);
    const latestVideo =
      sVideos.find((v) => v.last_watched_at || v.last_position_sec > 0) ??
      sVideos[0] ??
      null;
    return {
      ...subj,
      study_percent: summary.studyPercent,
      verified_percent: summary.verifiedPercent,
      video_count: summary.videoCount,
      video_watched_sec: summary.videoWatchedSec,
      video_total_sec: summary.videoTotalSec,
      last_video_title: latestVideo
        ? (materialTitleMap.get(latestVideo.material_id) ?? null)
        : null,
      last_video_position_sec: latestVideo?.last_position_sec ?? 0,
      last_video_duration_sec: latestVideo?.duration_sec ?? 0,
    };
  });
}

export async function listSubjects(
  userId?: string | null
): Promise<Subject[]> {
  const db = await getDbClient();
  // In local single-user mode (null / LOCAL_GUEST_USER_ID / undefined), expose all local subjects.
  const whereClause = isScopedUserId(userId) ? "WHERE s.user_id = ?" : "";
  const sql = `SELECT s.*,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id) AS total_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status IN ('supposedly_consumed', 'verified')) AS consumed_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status = 'needs_review') AS needs_review_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status = 'verified') AS verified_chunks,
        (SELECT COUNT(*) FROM anomalies a WHERE a.subject_id = s.id AND a.status = 'open') AS open_anomalies,
        (SELECT e.overall_rating FROM evaluations e WHERE e.subject_id = s.id AND e.overall_rating IS NOT NULL ORDER BY e.completed_at DESC LIMIT 1) AS latest_rating,
        (SELECT c.topic_title FROM chunks c WHERE c.id = s.active_chunk_id LIMIT 1) AS active_chunk_title,
        (SELECT o.title FROM subject_objectives o WHERE o.id = s.active_objective_id LIMIT 1) AS active_objective_title
       FROM subjects s
       ${whereClause}
       ORDER BY COALESCE(s.last_studied_at, s.updated_at) DESC`;
  const rows = isScopedUserId(userId)
    ? await db.query<Subject>(sql, [userId])
    : await db.query<Subject>(sql);
  return enrichSubjectsWithProgress(db, rows);
}

export async function getSubject(
  id: string,
  userId?: string | null
): Promise<Subject | null> {
  const db = await getDbClient();
  const userClause = isScopedUserId(userId) ? "AND s.user_id = ?" : "";
  const sql = `SELECT s.*,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id) AS total_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status IN ('supposedly_consumed', 'verified')) AS consumed_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status = 'needs_review') AS needs_review_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status = 'verified') AS verified_chunks,
        (SELECT COUNT(*) FROM anomalies a WHERE a.subject_id = s.id AND a.status = 'open') AS open_anomalies,
        (SELECT e.overall_rating FROM evaluations e WHERE e.subject_id = s.id AND e.overall_rating IS NOT NULL ORDER BY e.completed_at DESC LIMIT 1) AS latest_rating,
        (SELECT c.topic_title FROM chunks c WHERE c.id = s.active_chunk_id LIMIT 1) AS active_chunk_title,
        (SELECT o.title FROM subject_objectives o WHERE o.id = s.active_objective_id LIMIT 1) AS active_objective_title
       FROM subjects s
       WHERE s.id = ? ${userClause}`;
  const row = isScopedUserId(userId)
    ? await db.queryOne<Subject>(sql, [id, userId])
    : await db.queryOne<Subject>(sql, [id]);
  if (!row) return null;
  const enriched = await enrichSubjectsWithProgress(db, [row]);
  return enriched[0];
}

export async function createSubject(input: {
  title: string;
  objective: string;
  domain_category: DomainCategory;
  subject_mode?: SubjectMode;
  syllabus_text?: string | null;
  syllabus_meta_json?: string | null;
  user_id?: string | null;
}): Promise<Subject> {
  const db = await getDbClient();
  const id = newId();
  const ts = nowIso();
  const ownerId = isScopedUserId(input.user_id) ? input.user_id : null;
  const subjectMode: SubjectMode =
    input.subject_mode === "current_affairs" ? "current_affairs" : "standard";
  const syllabusText =
    typeof input.syllabus_text === "string" && input.syllabus_text.trim().length > 0
      ? input.syllabus_text.trim()
      : null;
  const syllabusMetaJson =
    typeof input.syllabus_meta_json === "string" &&
    input.syllabus_meta_json.trim().length > 0
      ? input.syllabus_meta_json.trim()
      : null;
  await db.execute(
    `INSERT INTO subjects (id, user_id, title, objective, domain_category, subject_mode, syllabus_text, syllabus_meta_json, active_chunk_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    [
      id,
      ownerId,
      input.title.trim(),
      input.objective.trim(),
      input.domain_category,
      subjectMode,
      syllabusText,
      syllabusMetaJson,
      ts,
      ts,
    ]
  );
  return (await getSubject(id))!;
}

export async function updateSubject(
  id: string,
  patch: Partial<
    Pick<
      Subject,
      | "title"
      | "objective"
      | "domain_category"
      | "subject_mode"
      | "syllabus_text"
      | "syllabus_meta_json"
      | "active_chunk_id"
      | "active_objective_id"
      | "last_studied_at"
    >
  >
): Promise<Subject | null> {
  const existing = await getSubject(id);
  if (!existing) return null;

  const title = patch.title !== undefined ? patch.title.trim() : existing.title;
  const objective =
    patch.objective !== undefined ? patch.objective.trim() : existing.objective;
  const domain_category = patch.domain_category ?? existing.domain_category;
  const subject_mode: SubjectMode =
    patch.subject_mode === "current_affairs"
      ? "current_affairs"
      : patch.subject_mode === "standard"
        ? "standard"
        : (existing.subject_mode ?? "standard");
  const syllabus_text =
    patch.syllabus_text !== undefined
      ? typeof patch.syllabus_text === "string" &&
        patch.syllabus_text.trim().length > 0
        ? patch.syllabus_text.trim()
        : null
      : (existing.syllabus_text ?? null);
  const syllabus_meta_json =
    patch.syllabus_meta_json !== undefined
      ? typeof patch.syllabus_meta_json === "string" &&
        patch.syllabus_meta_json.trim().length > 0
        ? patch.syllabus_meta_json.trim()
        : null
      : (existing.syllabus_meta_json ?? null);
  const active_chunk_id =
    patch.active_chunk_id !== undefined
      ? patch.active_chunk_id
      : existing.active_chunk_id;
  const active_objective_id =
    patch.active_objective_id !== undefined
      ? patch.active_objective_id
      : (existing.active_objective_id ?? null);
  const last_studied_at =
    patch.last_studied_at !== undefined
      ? patch.last_studied_at
      : (existing.last_studied_at ?? null);

  const db = await getDbClient();
  await db.execute(
    `UPDATE subjects
     SET title = ?, objective = ?, domain_category = ?, subject_mode = ?, syllabus_text = ?, syllabus_meta_json = ?, active_chunk_id = ?, active_objective_id = ?, last_studied_at = ?, updated_at = ?
     WHERE id = ?`,
    [
      title,
      objective,
      domain_category,
      subject_mode,
      syllabus_text,
      syllabus_meta_json,
      active_chunk_id,
      active_objective_id,
      last_studied_at,
      nowIso(),
      id,
    ]
  );

  return getSubject(id);
}

export async function deleteSubject(id: string): Promise<boolean> {
  const db = await getDbClient();
  const { deleted, chunkIds } = await db.transaction(async (tx) => {
    const chunkIds = (
      await tx.query<{ id: string }>(
        "SELECT id FROM chunks WHERE subject_id = ?",
        [id]
      )
    ).map((r) => r.id);
    await tx.execute(
      "DELETE FROM bulk_link_queue WHERE suggested_subject_id = ?",
      [id]
    );
    await tx.execute("DELETE FROM ca_entries WHERE subject_id = ?", [id]);
    await tx.execute("DELETE FROM ca_issue_threads WHERE subject_id = ?", [id]);
    await tx.execute("DELETE FROM ca_sources WHERE subject_id = ?", [id]);
    await tx.execute("DELETE FROM track_subjects WHERE subject_id = ?", [id]);
    await tx.execute(
      "UPDATE exam_sections SET subject_id = NULL WHERE subject_id = ?",
      [id]
    );
    await tx.execute("DELETE FROM tutor_sessions WHERE subject_id = ?", [id]);
    await tx.execute("DELETE FROM knowledge_gaps WHERE subject_id = ?", [id]);
    await tx.execute("DELETE FROM chunk_dwell_segments WHERE subject_id = ?", [
      id,
    ]);
    await tx.execute("DELETE FROM notebook_source_links WHERE subject_id = ?", [
      id,
    ]);
    await tx.execute("DELETE FROM notebook_links WHERE subject_id = ?", [id]);
    await tx.execute("DELETE FROM studio_artifacts WHERE subject_id = ?", [id]);
    await tx.execute("DELETE FROM media_assets WHERE subject_id = ?", [id]);
    await tx.execute(
      "DELETE FROM objective_items WHERE objective_id IN (SELECT id FROM subject_objectives WHERE subject_id = ?)",
      [id]
    );
    await tx.execute("DELETE FROM subject_objectives WHERE subject_id = ?", [
      id,
    ]);
    await tx.execute("DELETE FROM video_bookmarks WHERE subject_id = ?", [id]);
    await tx.execute("DELETE FROM video_watch_states WHERE subject_id = ?", [
      id,
    ]);
    await tx.execute("DELETE FROM highlights WHERE subject_id = ?", [id]);
    await tx.execute("DELETE FROM study_materials WHERE subject_id = ?", [id]);
    await tx.execute("DELETE FROM search_index WHERE subject_id = ?", [id]);
    const res = await tx.execute("DELETE FROM subjects WHERE id = ?", [id]);
    return { deleted: res.changes > 0, chunkIds };
  });
  if (deleted) {
    const safeId = path.basename(id);
    const uploadRoot = path.resolve(UPLOAD_DIR);
    const subjectUploadDir = path.resolve(uploadRoot, safeId);
    if (
      subjectUploadDir.startsWith(uploadRoot + path.sep) &&
      fs.existsSync(subjectUploadDir)
    ) {
      fs.rmSync(subjectUploadDir, { recursive: true, force: true });
    }

    const visualsRoot = path.resolve(VISUALS_DIR);
    const subjectVisualDir = path.resolve(visualsRoot, safeId);
    if (
      subjectVisualDir.startsWith(visualsRoot + path.sep) &&
      fs.existsSync(subjectVisualDir)
    ) {
      fs.rmSync(subjectVisualDir, { recursive: true, force: true });
    }

    const mediaRoot = path.resolve(MEDIA_DIR);
    const subjectMediaDir = path.resolve(mediaRoot, safeId);
    if (
      subjectMediaDir.startsWith(mediaRoot + path.sep) &&
      fs.existsSync(subjectMediaDir)
    ) {
      fs.rmSync(subjectMediaDir, { recursive: true, force: true });
    }

    if (chunkIds.length > 0 && fs.existsSync(AUDIO_DIR)) {
      const chunkSet = new Set(chunkIds);
      const audioRoot = path.resolve(AUDIO_DIR);
      try {
        for (const entry of fs.readdirSync(audioRoot)) {
          if (!entry.endsWith(".wav")) continue;
          const sepIdx = entry.indexOf("-", 35);
          const prefix = sepIdx > 0 ? entry.slice(0, sepIdx) : "";
          const matched =
            (prefix && chunkSet.has(prefix)) ||
            chunkIds.some((cid) => entry.startsWith(`${cid}-`));
          if (!matched) continue;
          const absAudio = path.resolve(audioRoot, entry);
          if (absAudio.startsWith(audioRoot + path.sep)) {
            try {
              fs.unlinkSync(absAudio);
            } catch {
              // Ignore individual file cleanup failures
            }
          }
        }
      } catch {
        // Ignore AUDIO_DIR listing failures
      }
    }
  }
  return deleted;
}

// ---------------- SOURCES & CHUNKS ----------------

export async function listSourcesBySubject(
  subjectId: string
): Promise<Source[]> {
  const db = await getDbClient();
  return db.query<Source>(
    "SELECT * FROM sources WHERE subject_id = ? ORDER BY created_at DESC",
    [subjectId]
  );
}

export async function listChunksBySubject(subjectId: string): Promise<Chunk[]> {
  const db = await getDbClient();
  return db.query<Chunk>(
    `SELECT c.*, s.title AS source_title, s.source_type AS source_type
     FROM chunks c
     JOIN sources s ON s.id = c.source_id
     WHERE c.subject_id = ?
     ORDER BY c.order_index ASC`,
    [subjectId]
  );
}

export async function getChunk(id: string): Promise<Chunk | null> {
  const db = await getDbClient();
  const row = await db.queryOne<Chunk>(
    `SELECT c.*, s.title AS source_title, s.source_type AS source_type
     FROM chunks c
     JOIN sources s ON s.id = c.source_id
     WHERE c.id = ?`,
    [id]
  );
  return row ?? null;
}

export async function createSourceWithChunks(input: {
  id?: string;
  subject_id: string;
  title: string;
  source_type: SourceType;
  original_ref: string;
  raw_text: string;
  file_name?: string | null;
  language_mode?: MaterialLanguageMode;
  encoding_status?: EncodingStatus;
  is_active?: boolean;
  chunks: {
    chapter_title: string;
    topic_title: string;
    content_markdown: string;
    media_start_sec?: number | null;
    media_end_sec?: number | null;
  }[];
}): Promise<{ source: Source; chunks: Chunk[] }> {
  const db = await getDbClient();
  const sourceId = input.id?.trim() || newId();
  const ts = nowIso();
  const fileName =
    input.file_name !== undefined
      ? input.file_name
      : input.original_ref || null;
  const languageMode: MaterialLanguageMode = input.language_mode ?? "bilingual";
  const encodingStatus: EncodingStatus = input.encoding_status ?? "clean";
  const isActiveInt = input.is_active === false ? 0 : 1;

  const createdChunkIds: string[] = [];

  await db.transaction(async (tx) => {
    await tx.execute(
      `INSERT INTO sources (id, subject_id, title, source_type, original_ref, raw_text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        sourceId,
        input.subject_id,
        input.title,
        input.source_type,
        input.original_ref,
        input.raw_text,
        ts,
      ]
    );

    await tx.execute(
      `INSERT INTO study_materials (
         id, subject_id, title, source_type, file_name, chunk_count,
         is_active, language_mode, encoding_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sourceId,
        input.subject_id,
        input.title,
        input.source_type,
        fileName,
        input.chunks.length,
        isActiveInt,
        languageMode,
        encodingStatus,
        ts,
        ts,
      ]
    );

    const maxOrderRow = await tx.queryOne<{ max_idx: number }>(
      "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM chunks WHERE subject_id = ?",
      [input.subject_id]
    );

    let nextOrder = Number(maxOrderRow?.max_idx ?? -1) + 1;

    for (const ch of input.chunks) {
      const chunkId = newId();
      await tx.execute(
        `INSERT INTO chunks (id, subject_id, source_id, material_id, chapter_title, topic_title, order_index, content_markdown, status, scroll_progress, last_read_at, media_start_sec, media_end_sec)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unopened', 0, NULL, ?, ?)`,
        [
          chunkId,
          input.subject_id,
          sourceId,
          sourceId,
          ch.chapter_title,
          ch.topic_title,
          nextOrder++,
          ch.content_markdown,
          ch.media_start_sec ?? null,
          ch.media_end_sec ?? null,
        ]
      );
      createdChunkIds.push(chunkId);
    }

    if (input.source_type === "youtube") {
      const videoId = parseYoutubeVideoIdForDb(input.original_ref) || "";
      await tx.execute(
        `INSERT OR IGNORE INTO video_watch_states (
          material_id, subject_id, video_id, video_url, duration_sec,
          last_position_sec, max_position_sec, watched_ranges_json,
          watched_seconds, watch_percent, completed, playback_rate,
          last_watched_at, updated_at
        ) VALUES (?, ?, ?, ?, 0, 0, 0, '[]', 0, 0, 0, 1.0, NULL, ?)`,
        [
          sourceId,
          input.subject_id,
          videoId,
          input.original_ref ||
            (videoId ? `https://www.youtube.com/watch?v=${videoId}` : ""),
          ts,
        ]
      );
    }

    const subj = await tx.queryOne<{ active_chunk_id: string | null }>(
      "SELECT active_chunk_id FROM subjects WHERE id = ?",
      [input.subject_id]
    );

    if (subj && !subj.active_chunk_id && createdChunkIds.length > 0) {
      await tx.execute(
        "UPDATE subjects SET active_chunk_id = ?, updated_at = ? WHERE id = ?",
        [createdChunkIds[0], ts, input.subject_id]
      );
    } else {
      await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
        ts,
        input.subject_id,
      ]);
    }
  });

  const source = (await db.queryOne<Source>(
    "SELECT * FROM sources WHERE id = ?",
    [sourceId]
  ))!;
  const chunks =
    createdChunkIds.length === 0
      ? []
      : await db.query<Chunk>(
          `SELECT c.*, s.title AS source_title, s.source_type AS source_type
           FROM chunks c
           JOIN sources s ON s.id = c.source_id
           WHERE c.source_id = ?
           ORDER BY c.order_index ASC`,
          [sourceId]
        );

  return { source, chunks };
}

export async function updateChunk(
  id: string,
  patch: Partial<
    Pick<
      Chunk,
      | "chapter_title"
      | "topic_title"
      | "content_markdown"
      | "status"
      | "scroll_progress"
      | "media_start_sec"
      | "media_end_sec"
    >
  > & { setAsActive?: boolean }
): Promise<Chunk | null> {
  const existing = await getChunk(id);
  if (!existing) return null;

  const chapter_title =
    patch.chapter_title !== undefined
      ? patch.chapter_title.trim()
      : existing.chapter_title;
  const topic_title =
    patch.topic_title !== undefined
      ? patch.topic_title.trim()
      : existing.topic_title;
  const content_markdown =
    patch.content_markdown !== undefined
      ? patch.content_markdown
      : existing.content_markdown;
  const status: ChunkStatus = patch.status ?? existing.status;
  if (
    patch.scroll_progress !== undefined &&
    (!Number.isFinite(patch.scroll_progress) ||
      patch.scroll_progress < 0 ||
      patch.scroll_progress > 1)
  ) {
    throw new Error("scroll_progress must be a finite number between 0 and 1.");
  }
  const scroll_progress =
    patch.scroll_progress !== undefined
      ? patch.scroll_progress
      : existing.scroll_progress;
  const media_start_sec =
    patch.media_start_sec !== undefined
      ? patch.media_start_sec
      : (existing.media_start_sec ?? null);
  const media_end_sec =
    patch.media_end_sec !== undefined
      ? patch.media_end_sec
      : (existing.media_end_sec ?? null);
  const ts = nowIso();

  const db = await getDbClient();
  await db.transaction(async (tx) => {
    await tx.execute(
      `UPDATE chunks
       SET chapter_title = ?, topic_title = ?, content_markdown = ?, status = ?, scroll_progress = ?, media_start_sec = ?, media_end_sec = ?, last_read_at = ?
       WHERE id = ?`,
      [
        chapter_title,
        topic_title,
        content_markdown,
        status,
        scroll_progress,
        media_start_sec,
        media_end_sec,
        ts,
        id,
      ]
    );

    if (patch.setAsActive) {
      await tx.execute(
        "UPDATE subjects SET active_chunk_id = ?, last_studied_at = ?, updated_at = ? WHERE id = ?",
        [id, ts, ts, existing.subject_id]
      );
    } else {
      await tx.execute(
        "UPDATE subjects SET last_studied_at = ?, updated_at = ? WHERE id = ?",
        [ts, ts, existing.subject_id]
      );
    }
  });

  return getChunk(id);
}

// ---------------- EXPLANATIONS ----------------

export async function listExplanationsByChunk(
  chunkId: string
): Promise<Explanation[]> {
  const db = await getDbClient();
  return db.query<Explanation>(
    "SELECT * FROM explanations WHERE chunk_id = ? ORDER BY is_pinned DESC, order_index ASC, created_at DESC",
    [chunkId]
  );
}

export async function createExplanation(input: {
  chunk_id: string;
  selected_text: string;
  language_mode: LanguageMode;
  explanation_markdown: string;
}): Promise<Explanation> {
  const db = await getDbClient();
  const id = newId();
  const ts = nowIso();
  await db.execute(
    `INSERT INTO explanations (id, chunk_id, selected_text, language_mode, explanation_markdown, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.chunk_id,
      input.selected_text,
      input.language_mode,
      input.explanation_markdown,
      ts,
    ]
  );
  return (await db.queryOne<Explanation>(
    "SELECT * FROM explanations WHERE id = ?",
    [id]
  ))!;
}

// ---------------- DOUBTS ----------------

export async function listDoubtsByChunk(
  chunkId: string
): Promise<DoubtMessage[]> {
  const db = await getDbClient();
  return db.query<DoubtMessage>(
    "SELECT * FROM doubts WHERE chunk_id = ? ORDER BY created_at ASC",
    [chunkId]
  );
}

export async function createDoubtMessage(input: {
  chunk_id: string;
  role: "user" | "assistant";
  message_markdown: string;
}): Promise<DoubtMessage> {
  const db = await getDbClient();
  const id = newId();
  const ts = nowIso();
  await db.execute(
    `INSERT INTO doubts (id, chunk_id, role, message_markdown, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id, input.chunk_id, input.role, input.message_markdown, ts]
  );
  return (await db.queryOne<DoubtMessage>("SELECT * FROM doubts WHERE id = ?", [
    id,
  ]))!;
}

export async function clearDoubtsByChunk(chunkId: string): Promise<void> {
  const db = await getDbClient();
  await db.execute("DELETE FROM doubts WHERE chunk_id = ?", [chunkId]);
}

// ---------------- ANOMALIES ----------------

export async function listAnomaliesByChunk(
  chunkId: string
): Promise<Anomaly[]> {
  const db = await getDbClient();
  return db.query<Anomaly>(
    `SELECT a.*, c.topic_title, c.chapter_title
     FROM anomalies a
     JOIN chunks c ON c.id = a.chunk_id
     WHERE a.chunk_id = ?
     ORDER BY a.created_at DESC`,
    [chunkId]
  );
}

export async function listAnomaliesBySubject(
  subjectId: string
): Promise<Anomaly[]> {
  const db = await getDbClient();
  return db.query<Anomaly>(
    `SELECT a.*, c.topic_title, c.chapter_title
     FROM anomalies a
     JOIN chunks c ON c.id = a.chunk_id
     WHERE a.subject_id = ?
     ORDER BY a.created_at DESC`,
    [subjectId]
  );
}

export async function createAnomaly(input: {
  subject_id: string;
  chunk_id: string;
  quoted_text: string;
  user_note: string;
}): Promise<Anomaly> {
  const db = await getDbClient();
  const id = newId();
  const ts = nowIso();
  await db.execute(
    `INSERT INTO anomalies (id, subject_id, chunk_id, quoted_text, user_note, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?)`,
    [
      id,
      input.subject_id,
      input.chunk_id,
      input.quoted_text,
      input.user_note,
      ts,
    ]
  );
  return (await db.queryOne<Anomaly>(
    `SELECT a.*, c.topic_title, c.chapter_title
     FROM anomalies a JOIN chunks c ON c.id = a.chunk_id WHERE a.id = ?`,
    [id]
  ))!;
}

export async function updateAnomalyStatus(
  id: string,
  status: "open" | "resolved"
): Promise<Anomaly | null> {
  const db = await getDbClient();
  const res = await db.execute("UPDATE anomalies SET status = ? WHERE id = ?", [
    status,
    id,
  ]);
  if (res.changes === 0) return null;
  return db.queryOne<Anomaly>(
    `SELECT a.*, c.topic_title, c.chapter_title
     FROM anomalies a JOIN chunks c ON c.id = a.chunk_id WHERE a.id = ?`,
    [id]
  );
}

// ---------------- NOTES ----------------

export async function listNotesByChunk(chunkId: string): Promise<Note[]> {
  const db = await getDbClient();
  return db.query<Note>(
    `SELECT n.*, c.topic_title, c.chapter_title
     FROM notes n
     LEFT JOIN chunks c ON c.id = n.chunk_id
     WHERE n.chunk_id = ?
     ORDER BY n.is_pinned DESC, n.order_index ASC, n.updated_at DESC`,
    [chunkId]
  );
}

export async function listNotesBySubject(subjectId: string): Promise<Note[]> {
  const db = await getDbClient();
  return db.query<Note>(
    `SELECT n.*, c.topic_title, c.chapter_title
     FROM notes n
     LEFT JOIN chunks c ON c.id = n.chunk_id
     WHERE n.subject_id = ?
     ORDER BY n.is_pinned DESC, n.order_index ASC, n.updated_at DESC`,
    [subjectId]
  );
}

export async function getNote(id: string): Promise<Note | null> {
  const db = await getDbClient();
  const row = await db.queryOne<Note>(
    `SELECT n.*, c.topic_title, c.chapter_title
     FROM notes n
     LEFT JOIN chunks c ON c.id = n.chunk_id
     WHERE n.id = ?`,
    [id]
  );
  return row ?? null;
}

export async function createNote(input: {
  subject_id: string;
  chunk_id: string | null;
  note_type: NoteType;
  content_markdown: string;
  image_path?: string | null;
}): Promise<Note> {
  const db = await getDbClient();
  const id = newId();
  const ts = nowIso();
  await db.execute(
    `INSERT INTO notes (id, subject_id, chunk_id, note_type, content_markdown, image_path, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.subject_id,
      input.chunk_id,
      input.note_type,
      input.content_markdown,
      input.image_path ?? null,
      ts,
      ts,
    ]
  );
  return (await getNote(id))!;
}

export async function updateNote(
  id: string,
  patch: Partial<Pick<Note, "content_markdown" | "image_path">>
): Promise<Note | null> {
  const existing = await getNote(id);
  if (!existing) return null;
  const content_markdown =
    patch.content_markdown !== undefined
      ? patch.content_markdown
      : existing.content_markdown;
  const image_path =
    patch.image_path !== undefined ? patch.image_path : existing.image_path;
  const db = await getDbClient();
  await db.execute(
    "UPDATE notes SET content_markdown = ?, image_path = ?, updated_at = ? WHERE id = ?",
    [content_markdown, image_path, nowIso(), id]
  );
  return getNote(id);
}

export async function deleteNote(id: string): Promise<boolean> {
  const existing = await getNote(id);
  if (!existing) return false;
  const db = await getDbClient();
  const res = await db.execute("DELETE FROM notes WHERE id = ?", [id]);
  if (res.changes > 0 && existing.image_path) {
    const root = path.resolve(UPLOAD_DIR);
    const abs = path.resolve(root, existing.image_path);
    if (abs.startsWith(root + path.sep) && fs.existsSync(abs)) {
      fs.unlinkSync(abs);
    }
  }
  return res.changes > 0;
}

// ---------------- GLOBAL FULL-TEXT SEARCH ----------------

export async function searchFts(
  query: string,
  subjectId?: string,
  limit = 30,
  userId?: string | null
): Promise<SearchHit[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const db = await getDbClient();
  try {
    const rows = await db.searchFullText(trimmed, {
      subjectId,
      limit,
      userId,
    });
    return rows.map((row) => ({
      entity_type: row.entity_type as SearchHit["entity_type"],
      entity_id: row.entity_id,
      subject_id: row.subject_id,
      chunk_id: row.chunk_id,
      subject_title: row.subject_title || "Unknown Subject",
      title: row.title,
      snippet: row.snippet,
      rank: Number(row.rank ?? 0),
    }));
  } catch {
    return [];
  }
}

// ---------------- PHASE 2: VISUAL EXPLANATIONS ----------------

interface VisualRow {
  id: string;
  chunk_id: string;
  selected_text: string;
  mode: VisualMode;
  language_mode: LanguageMode;
  stages_json: string;
  title?: string | null;
  order_index?: number;
  is_pinned?: number;
  created_at: string;
}

function mapVisualRow(row: VisualRow): VisualExplanation {
  let stages: VisualStage[] = [];
  try {
    stages = JSON.parse(row.stages_json) as VisualStage[];
  } catch {
    stages = [];
  }
  return {
    id: row.id,
    chunk_id: row.chunk_id,
    selected_text: row.selected_text,
    mode: row.mode,
    language_mode: row.language_mode,
    stages,
    title: row.title ?? null,
    order_index: row.order_index ?? 0,
    is_pinned: Boolean(row.is_pinned),
    created_at: row.created_at,
  };
}

export async function listVisualExplanationsByChunk(
  chunkId: string
): Promise<VisualExplanation[]> {
  const db = await getDbClient();
  const rows = await db.query<VisualRow>(
    "SELECT * FROM visual_explanations WHERE chunk_id = ? ORDER BY is_pinned DESC, order_index ASC, created_at DESC",
    [chunkId]
  );
  return rows.map(mapVisualRow);
}

export async function createVisualExplanation(input: {
  chunk_id: string;
  selected_text: string;
  mode: VisualMode;
  language_mode: LanguageMode;
  stages: VisualStage[];
}): Promise<VisualExplanation> {
  const db = await getDbClient();
  const id = newId();
  const ts = nowIso();
  await db.execute(
    `INSERT INTO visual_explanations (id, chunk_id, selected_text, mode, language_mode, stages_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.chunk_id,
      input.selected_text,
      input.mode,
      input.language_mode,
      JSON.stringify(input.stages),
      ts,
    ]
  );
  const row = (await db.queryOne<VisualRow>(
    "SELECT * FROM visual_explanations WHERE id = ?",
    [id]
  ))!;
  return mapVisualRow(row);
}

// ---------------- PHASE 2: EVALUATIONS & BLOOM QUESTIONS ----------------

interface EvaluationRow {
  id: string;
  subject_id: string;
  title: string;
  syllabus_chunk_ids_json: string;
  bloom_levels_json: string;
  difficulty: EvaluationDifficulty;
  planned_duration_sec: number;
  actual_duration_sec: number;
  status: EvaluationStatus;
  mastery_score: number | null;
  time_value_score: number | null;
  overall_rating: number | null;
  ai_summary_markdown: string | null;
  started_at: string;
  completed_at: string | null;
}

interface EvaluationQuestionRow {
  id: string;
  evaluation_id: string;
  chunk_id: string;
  order_index: number;
  bloom_level: BloomLevel;
  question_type: QuestionType;
  prompt_markdown: string;
  options_json: string | null;
  user_answer_text: string;
  user_answer_image_path: string | null;
  time_spent_sec: number;
  ai_score: number | null;
  ai_feedback_markdown: string | null;
  ideal_answer_markdown: string | null;
  chunk_topic_title?: string;
  chunk_chapter_title?: string;
}

function mapEvaluationRow(row: EvaluationRow): Evaluation {
  let syllabus_chunk_ids: string[] = [];
  let bloom_levels: BloomLevel[] = [];
  try {
    syllabus_chunk_ids = JSON.parse(row.syllabus_chunk_ids_json) as string[];
  } catch {
    syllabus_chunk_ids = [];
  }
  try {
    bloom_levels = JSON.parse(row.bloom_levels_json) as BloomLevel[];
  } catch {
    bloom_levels = [];
  }
  return {
    id: row.id,
    subject_id: row.subject_id,
    title: row.title,
    syllabus_chunk_ids,
    bloom_levels,
    difficulty: row.difficulty,
    planned_duration_sec: row.planned_duration_sec,
    actual_duration_sec: row.actual_duration_sec,
    status: row.status,
    mastery_score: row.mastery_score,
    time_value_score: row.time_value_score,
    overall_rating: row.overall_rating,
    ai_summary_markdown: row.ai_summary_markdown,
    started_at: row.started_at,
    completed_at: row.completed_at,
  };
}

function mapQuestionRow(row: EvaluationQuestionRow): EvaluationQuestion {
  let options: string[] | null = null;
  if (row.options_json) {
    try {
      options = JSON.parse(row.options_json) as string[];
    } catch {
      options = null;
    }
  }
  return {
    id: row.id,
    evaluation_id: row.evaluation_id,
    chunk_id: row.chunk_id,
    order_index: row.order_index,
    bloom_level: row.bloom_level,
    question_type: row.question_type,
    prompt_markdown: row.prompt_markdown,
    options,
    user_answer_text: row.user_answer_text,
    user_answer_image_path: row.user_answer_image_path,
    time_spent_sec: row.time_spent_sec,
    ai_score: row.ai_score,
    ai_feedback_markdown: row.ai_feedback_markdown,
    ideal_answer_markdown: row.ideal_answer_markdown,
    chunk_topic_title: row.chunk_topic_title,
    chunk_chapter_title: row.chunk_chapter_title,
  };
}

export async function listEvaluationsBySubject(
  subjectId: string
): Promise<Evaluation[]> {
  const db = await getDbClient();
  const rows = await db.query<EvaluationRow>(
    "SELECT * FROM evaluations WHERE subject_id = ? ORDER BY started_at DESC",
    [subjectId]
  );
  return rows.map(mapEvaluationRow);
}

export async function getEvaluationWithQuestions(evaluationId: string): Promise<{
  evaluation: Evaluation;
  questions: EvaluationQuestion[];
} | null> {
  const db = await getDbClient();
  const row = await db.queryOne<EvaluationRow>(
    "SELECT * FROM evaluations WHERE id = ?",
    [evaluationId]
  );
  if (!row) return null;

  const qRows = await db.query<EvaluationQuestionRow>(
    `SELECT q.*, c.topic_title AS chunk_topic_title, c.chapter_title AS chunk_chapter_title
     FROM evaluation_questions q
     LEFT JOIN chunks c ON c.id = q.chunk_id
     WHERE q.evaluation_id = ?
     ORDER BY q.order_index ASC`,
    [evaluationId]
  );

  return {
    evaluation: mapEvaluationRow(row),
    questions: qRows.map(mapQuestionRow),
  };
}

export async function createEvaluationWithQuestions(input: {
  subject_id: string;
  title: string;
  syllabus_chunk_ids: string[];
  bloom_levels: BloomLevel[];
  difficulty: EvaluationDifficulty;
  planned_duration_sec: number;
  questions: {
    chunk_id: string;
    bloom_level: BloomLevel;
    question_type: QuestionType;
    prompt_markdown: string;
    options: string[] | null;
  }[];
}): Promise<{ evaluation: Evaluation; questions: EvaluationQuestion[] }> {
  const db = await getDbClient();
  const evalId = newId();
  const ts = nowIso();

  await db.transaction(async (tx) => {
    await tx.execute(
      `INSERT INTO evaluations (
        id, subject_id, title, syllabus_chunk_ids_json, bloom_levels_json,
        difficulty, planned_duration_sec, actual_duration_sec, status, started_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'in_progress', ?)`,
      [
        evalId,
        input.subject_id,
        input.title,
        JSON.stringify(input.syllabus_chunk_ids),
        JSON.stringify(input.bloom_levels),
        input.difficulty,
        input.planned_duration_sec,
        ts,
      ]
    );

    for (let idx = 0; idx < input.questions.length; idx++) {
      const q = input.questions[idx];
      await tx.execute(
        `INSERT INTO evaluation_questions (
          id, evaluation_id, chunk_id, order_index, bloom_level, question_type,
          prompt_markdown, options_json, user_answer_text, time_spent_sec
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 0)`,
        [
          newId(),
          evalId,
          q.chunk_id,
          idx,
          q.bloom_level,
          q.question_type,
          q.prompt_markdown,
          q.options ? JSON.stringify(q.options) : null,
        ]
      );
    }
  });

  return (await getEvaluationWithQuestions(evalId))!;
}

export async function updateEvaluationQuestionAnswer(
  questionId: string,
  patch: {
    user_answer_text?: string;
    user_answer_image_path?: string | null;
    time_spent_sec?: number;
  }
): Promise<EvaluationQuestion | null> {
  const db = await getDbClient();
  const existing = await db.queryOne<EvaluationQuestionRow>(
    "SELECT * FROM evaluation_questions WHERE id = ?",
    [questionId]
  );
  if (!existing) return null;

  const user_answer_text =
    patch.user_answer_text !== undefined
      ? patch.user_answer_text
      : existing.user_answer_text;
  const user_answer_image_path =
    patch.user_answer_image_path !== undefined
      ? patch.user_answer_image_path
      : existing.user_answer_image_path;
  const time_spent_sec =
    patch.time_spent_sec !== undefined
      ? Math.max(0, Math.round(patch.time_spent_sec))
      : existing.time_spent_sec;

  await db.execute(
    `UPDATE evaluation_questions
     SET user_answer_text = ?, user_answer_image_path = ?, time_spent_sec = ?
     WHERE id = ?`,
    [user_answer_text, user_answer_image_path, time_spent_sec, questionId]
  );

  const updated = (await db.queryOne<EvaluationQuestionRow>(
    `SELECT q.*, c.topic_title AS chunk_topic_title, c.chapter_title AS chunk_chapter_title
     FROM evaluation_questions q
     LEFT JOIN chunks c ON c.id = q.chunk_id
     WHERE q.id = ?`,
    [questionId]
  ))!;
  return mapQuestionRow(updated);
}

export async function updateEvaluationElapsedTime(
  evaluationId: string,
  actualDurationSec: number
): Promise<void> {
  const db = await getDbClient();
  await db.execute(
    "UPDATE evaluations SET actual_duration_sec = ? WHERE id = ? AND status = 'in_progress'",
    [Math.max(0, Math.round(actualDurationSec)), evaluationId]
  );
}

export async function completeEvaluationAndUpdateChunks(input: {
  evaluation_id: string;
  actual_duration_sec: number;
  status: "completed" | "overtime_submitted";
  mastery_score: number;
  time_value_score: number;
  overall_rating: number;
  ai_summary_markdown: string;
  questionGrades: {
    question_id: string;
    ai_score: number;
    ai_feedback_markdown: string;
    ideal_answer_markdown: string;
  }[];
}): Promise<{
  evaluation: Evaluation;
  questions: EvaluationQuestion[];
  updatedChunks: { chunk_id: string; status: ChunkStatus; avgScore: number }[];
} | null> {
  const db = await getDbClient();
  const current = await getEvaluationWithQuestions(input.evaluation_id);
  if (!current) return null;

  const ts = nowIso();
  const updatedChunks: {
    chunk_id: string;
    status: ChunkStatus;
    avgScore: number;
  }[] = [];

  const committed = await db.transaction(async (tx) => {
    const updateRes = await tx.execute(
      `UPDATE evaluations
       SET actual_duration_sec = ?, status = ?, mastery_score = ?, time_value_score = ?,
           overall_rating = ?, ai_summary_markdown = ?, completed_at = ?
       WHERE id = ? AND status = 'in_progress'`,
      [
        Math.max(0, Math.round(input.actual_duration_sec)),
        input.status,
        input.mastery_score,
        input.time_value_score,
        input.overall_rating,
        input.ai_summary_markdown,
        ts,
        input.evaluation_id,
      ]
    );

    if (updateRes.changes === 0) {
      return false;
    }

    const chunkScores = new Map<string, number[]>();
    const qToChunk = new Map<string, string>(
      current.questions.map((q) => [q.id, q.chunk_id])
    );

    for (const g of input.questionGrades) {
      const clamped = Math.min(100, Math.max(0, Math.round(g.ai_score)));
      await tx.execute(
        `UPDATE evaluation_questions
         SET ai_score = ?, ai_feedback_markdown = ?, ideal_answer_markdown = ?
         WHERE id = ? AND evaluation_id = ?`,
        [
          clamped,
          g.ai_feedback_markdown,
          g.ideal_answer_markdown,
          g.question_id,
          input.evaluation_id,
        ]
      );
      const cid = qToChunk.get(g.question_id);
      if (cid) {
        const list = chunkScores.get(cid) || [];
        list.push(clamped);
        chunkScores.set(cid, list);
      }
    }

    for (const [cid, scores] of chunkScores.entries()) {
      const avg = Math.round(
        scores.reduce((a, b) => a + b, 0) / scores.length
      );
      let nextStatus: ChunkStatus | null = null;
      if (avg >= 75) {
        nextStatus = "verified";
      } else if (avg < 55) {
        nextStatus = "needs_review";
      }
      if (nextStatus) {
        await tx.execute("UPDATE chunks SET status = ? WHERE id = ?", [
          nextStatus,
          cid,
        ]);
        updatedChunks.push({ chunk_id: cid, status: nextStatus, avgScore: avg });
      }
    }

    await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
      ts,
      current.evaluation.subject_id,
    ]);
    return true;
  });

  if (!committed) {
    throw new ConflictError("This evaluation has already been submitted.");
  }
  const refreshed = (await getEvaluationWithQuestions(input.evaluation_id))!;
  return { ...refreshed, updatedChunks };
}

export async function getSubjectDashboardData(
  subjectId: string
): Promise<SubjectDashboardData> {
  const db = await getDbClient();
  const chunks = await listChunksBySubject(subjectId);

  const counts = {
    total: chunks.length,
    unopened: chunks.filter((c) => c.status === "unopened").length,
    in_progress: chunks.filter((c) => c.status === "in_progress").length,
    supposedly_consumed: chunks.filter(
      (c) => c.status === "supposedly_consumed"
    ).length,
    needs_review: chunks.filter((c) => c.status === "needs_review").length,
    verified: chunks.filter((c) => c.status === "verified").length,
  };

  const bloomRows = await db.query<{
    bloom_level: BloomLevel;
    cnt: number;
    avg_score: number | null;
  }>(
    `SELECT q.bloom_level, COUNT(*) AS cnt, AVG(q.ai_score) AS avg_score
     FROM evaluation_questions q
     JOIN evaluations e ON e.id = q.evaluation_id
     WHERE e.subject_id = ? AND q.ai_score IS NOT NULL
     GROUP BY q.bloom_level`,
    [subjectId]
  );

  const bloomMap = new Map(bloomRows.map((r) => [r.bloom_level, r]));
  const bloomProfile: BloomProfileStat[] = BLOOM_LEVELS.map((b) => {
    const row = bloomMap.get(b.id);
    return {
      level: b.id,
      label: b.label,
      question_count: row ? Number(row.cnt) : 0,
      average_score:
        row && row.avg_score !== null ? Math.round(Number(row.avg_score)) : null,
    };
  });

  const evaluations = await listEvaluationsBySubject(subjectId);
  const liveSessions = await listLiveSessionsBySubject(subjectId);
  const needsReviewChunks = chunks.filter((c) => c.status === "needs_review");
  const openAnomaliesRow = await db.queryOne<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM anomalies WHERE subject_id = ? AND status = 'open'",
    [subjectId]
  );

  return {
    counts,
    bloomProfile,
    evaluations,
    liveSessions,
    needsReviewChunks,
    openAnomaliesCount: Number(openAnomaliesRow?.cnt ?? 0),
  };
}

// ---------------- PHASE 3: LIVE SESSIONS & TURNS ----------------

interface LiveSessionRow {
  id: string;
  subject_id: string;
  chunk_id: string | null;
  session_type: LiveSessionType;
  simulation_role: SimulationRole | null;
  syllabus_chunk_ids_json: string;
  bloom_levels_json: string;
  difficulty: EvaluationDifficulty;
  language_mode: LanguageMode;
  planned_duration_sec: number;
  actual_duration_sec: number;
  mastery_score: number | null;
  clarity_score: number | null;
  time_value_score: number | null;
  overall_rating: number | null;
  ai_debrief_markdown: string | null;
  drive_file_id: string | null;
  drive_web_view_link: string | null;
  local_fallback_filename: string | null;
  started_at: string;
  completed_at: string | null;
}

function mapLiveSessionRow(row: LiveSessionRow): LiveSession {
  let syllabus_chunk_ids: string[] = [];
  let bloom_levels: BloomLevel[] = [];
  try {
    syllabus_chunk_ids = JSON.parse(row.syllabus_chunk_ids_json) as string[];
  } catch {
    syllabus_chunk_ids = [];
  }
  try {
    bloom_levels = JSON.parse(row.bloom_levels_json) as BloomLevel[];
  } catch {
    bloom_levels = [];
  }
  return {
    id: row.id,
    subject_id: row.subject_id,
    chunk_id: row.chunk_id,
    session_type: row.session_type,
    simulation_role: row.simulation_role,
    syllabus_chunk_ids,
    bloom_levels,
    difficulty: row.difficulty,
    language_mode: row.language_mode,
    planned_duration_sec: row.planned_duration_sec,
    actual_duration_sec: row.actual_duration_sec,
    mastery_score: row.mastery_score,
    clarity_score: row.clarity_score,
    time_value_score: row.time_value_score,
    overall_rating: row.overall_rating,
    ai_debrief_markdown: row.ai_debrief_markdown,
    drive_file_id: row.drive_file_id,
    drive_web_view_link: row.drive_web_view_link,
    local_fallback_filename: row.local_fallback_filename,
    started_at: row.started_at,
    completed_at: row.completed_at,
  };
}

export async function listLiveSessionsBySubject(
  subjectId: string
): Promise<LiveSession[]> {
  const db = await getDbClient();
  const rows = await db.query<LiveSessionRow>(
    "SELECT * FROM live_sessions WHERE subject_id = ? ORDER BY started_at DESC",
    [subjectId]
  );
  return rows.map(mapLiveSessionRow);
}

export async function getLiveSessionWithTurns(sessionId: string): Promise<{
  session: LiveSession;
  turns: LiveTurn[];
} | null> {
  const db = await getDbClient();
  const row = await db.queryOne<LiveSessionRow>(
    "SELECT * FROM live_sessions WHERE id = ?",
    [sessionId]
  );
  if (!row) return null;

  const turns = await db.query<LiveTurn>(
    "SELECT * FROM live_turns WHERE session_id = ? ORDER BY turn_index ASC, created_at ASC",
    [sessionId]
  );

  return {
    session: mapLiveSessionRow(row),
    turns,
  };
}

export async function createLiveSession(input: {
  subject_id: string;
  chunk_id: string | null;
  session_type: LiveSessionType;
  simulation_role: SimulationRole | null;
  syllabus_chunk_ids: string[];
  bloom_levels: BloomLevel[];
  difficulty: EvaluationDifficulty;
  language_mode: LanguageMode;
  planned_duration_sec: number;
}): Promise<LiveSession> {
  const db = await getDbClient();
  const id = newId();
  const ts = nowIso();
  await db.execute(
    `INSERT INTO live_sessions (
      id, subject_id, chunk_id, session_type, simulation_role,
      syllabus_chunk_ids_json, bloom_levels_json, difficulty, language_mode,
      planned_duration_sec, actual_duration_sec, started_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    [
      id,
      input.subject_id,
      input.chunk_id,
      input.session_type,
      input.simulation_role,
      JSON.stringify(input.syllabus_chunk_ids),
      JSON.stringify(input.bloom_levels),
      input.difficulty,
      input.language_mode,
      input.planned_duration_sec,
      ts,
    ]
  );
  return (await getLiveSessionWithTurns(id))!.session;
}

export async function updateLiveSession(
  sessionId: string,
  patch: Partial<
    Pick<
      LiveSession,
      | "actual_duration_sec"
      | "drive_file_id"
      | "drive_web_view_link"
      | "local_fallback_filename"
    >
  >
): Promise<LiveSession | null> {
  const current = await getLiveSessionWithTurns(sessionId);
  if (!current) return null;
  const s = current.session;

  const db = await getDbClient();
  await db.execute(
    `UPDATE live_sessions
     SET actual_duration_sec = ?, drive_file_id = ?, drive_web_view_link = ?, local_fallback_filename = ?
     WHERE id = ?`,
    [
      patch.actual_duration_sec !== undefined
        ? Math.max(0, Math.round(patch.actual_duration_sec))
        : s.actual_duration_sec,
      patch.drive_file_id !== undefined ? patch.drive_file_id : s.drive_file_id,
      patch.drive_web_view_link !== undefined
        ? patch.drive_web_view_link
        : s.drive_web_view_link,
      patch.local_fallback_filename !== undefined
        ? patch.local_fallback_filename
        : s.local_fallback_filename,
      sessionId,
    ]
  );
  return (await getLiveSessionWithTurns(sessionId))!.session;
}

export async function appendLiveTurn(input: {
  session_id: string;
  speaker: "user" | "ai";
  transcript_text: string;
  timestamp_sec: number;
}): Promise<LiveTurn> {
  const db = await getDbClient();
  const id = newId();
  const ts = nowIso();
  const safeTimestamp = Number.isFinite(input.timestamp_sec)
    ? Math.max(0, Math.round(input.timestamp_sec))
    : 0;

  return db.transaction(async (tx) => {
    const maxRow = await tx.queryOne<{ max_idx: number }>(
      "SELECT COALESCE(MAX(turn_index), -1) AS max_idx FROM live_turns WHERE session_id = ?",
      [input.session_id]
    );
    const turnIndex = Number(maxRow?.max_idx ?? -1) + 1;

    await tx.execute(
      `INSERT INTO live_turns (id, session_id, turn_index, speaker, transcript_text, timestamp_sec, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.session_id,
        turnIndex,
        input.speaker,
        input.transcript_text.trim(),
        safeTimestamp,
        ts,
      ]
    );

    return (await tx.queryOne<LiveTurn>(
      "SELECT * FROM live_turns WHERE id = ?",
      [id]
    ))!;
  });
}

export async function completeLiveSessionAndUpdateChunks(input: {
  session_id: string;
  actual_duration_sec: number;
  mastery_score: number;
  clarity_score: number;
  time_value_score: number;
  overall_rating: number;
  ai_debrief_markdown: string;
  chunkScores?: { chunk_id: string; score: number }[];
}): Promise<{
  session: LiveSession;
  turns: LiveTurn[];
  updatedChunks: { chunk_id: string; status: ChunkStatus; score: number }[];
} | null> {
  const db = await getDbClient();
  const existing = await getLiveSessionWithTurns(input.session_id);
  if (!existing) return null;

  const ts = nowIso();
  const updatedChunks: {
    chunk_id: string;
    status: ChunkStatus;
    score: number;
  }[] = [];

  const committed = await db.transaction(async (tx) => {
    const updateRes = await tx.execute(
      `UPDATE live_sessions
       SET actual_duration_sec = ?, mastery_score = ?, clarity_score = ?,
           time_value_score = ?, overall_rating = ?, ai_debrief_markdown = ?, completed_at = ?
       WHERE id = ? AND completed_at IS NULL`,
      [
        Math.max(0, Math.round(input.actual_duration_sec)),
        input.mastery_score,
        input.clarity_score,
        input.time_value_score,
        input.overall_rating,
        input.ai_debrief_markdown,
        ts,
        input.session_id,
      ]
    );

    if (updateRes.changes === 0) {
      return false;
    }

    const scoresList =
      input.chunkScores && input.chunkScores.length > 0
        ? input.chunkScores
        : existing.session.syllabus_chunk_ids.map((cid) => ({
            chunk_id: cid,
            score: input.mastery_score,
          }));

    for (const item of scoresList) {
      let nextStatus: ChunkStatus | null = null;
      if (item.score >= 75) nextStatus = "verified";
      else if (item.score < 55) nextStatus = "needs_review";
      if (nextStatus) {
        await tx.execute("UPDATE chunks SET status = ? WHERE id = ?", [
          nextStatus,
          item.chunk_id,
        ]);
        updatedChunks.push({
          chunk_id: item.chunk_id,
          status: nextStatus,
          score: item.score,
        });
      }
    }

    await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
      ts,
      existing.session.subject_id,
    ]);
    return true;
  });

  if (!committed) {
    throw new ConflictError("This live session has already been completed.");
  }
  const refreshed = (await getLiveSessionWithTurns(input.session_id))!;
  return { ...refreshed, updatedChunks };
}

