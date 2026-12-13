import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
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
  VisualExplanation,
  VisualMode,
  VisualStage,
} from "./types";
import type {
  EncodingStatus,
  LanguageMode as MaterialLanguageMode,
} from "@/types/study-studio-v4";
import { BLOOM_LEVELS } from "./domains";

const DATA_DIR = path.join(process.cwd(), "data");
export const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
export const VISUALS_DIR = path.join(DATA_DIR, "visuals");
export const AUDIO_DIR = path.join(DATA_DIR, "audio");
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
}

function initSchema(db: Database.Database) {
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");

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
}

export function getDb(): Database.Database {
  if (!globalThis.__studyStudioDb) {
    ensureDirectories();
    const db = new Database(DB_PATH);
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

export function getSetting(key: string): string | null {
  const db = getDb();
  const row = db
    .prepare("SELECT value FROM settings WHERE key = ?")
    .get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setSetting(key: string, value: string): void {
  const db = getDb();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, ts);
}

export function deleteSetting(key: string): void {
  getDb().prepare("DELETE FROM settings WHERE key = ?").run(key);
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

export function getPublicSettings(): AppSettings {
  const rawProvider = getSetting("ai_provider") || "gemini";
  const aiProvider: AIProviderId =
    rawProvider === "openai" ||
    rawProvider === "anthropic" ||
    rawProvider === "openai_compatible"
      ? rawProvider
      : "gemini";

  const geminiKey = (getSetting("gemini_api_key") || "").trim();
  const openaiKey = (getSetting("openai_api_key") || "").trim();
  const anthropicKey = (getSetting("anthropic_api_key") || "").trim();
  const localKey = (getSetting("local_api_key") || "").trim();
  const localBaseUrl =
    (getSetting("local_base_url") || "http://localhost:11434/v1").trim();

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

  const rawModel = getSetting("ai_model") || "gemini-4-hydrogen";
  const aiModel =
    aiProvider === "gemini"
      ? normalizeDeprecatedGeminiModel(rawModel)
      : rawModel;
  const defaultLanguage = (getSetting("default_language") ||
    "english") as LanguageMode;
  const googleOauthClientId = getSetting("google_oauth_client_id") || "";
  const driveConnectedEmail = getSetting("drive_connected_email") || "";

  return {
    aiProvider,
    hasApiKey,
    maskedApiKey: maskKey(activeKey),
    aiModel,
    defaultLanguage,
    localBaseUrl,
    providerKeys,
    googleOauthClientId,
    driveConnectedEmail,
  };
}

// ---------------- SUBJECTS ----------------

export function listSubjects(): Subject[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT s.*,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id) AS total_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status IN ('supposedly_consumed', 'verified')) AS consumed_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status = 'needs_review') AS needs_review_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status = 'verified') AS verified_chunks,
        (SELECT COUNT(*) FROM anomalies a WHERE a.subject_id = s.id AND a.status = 'open') AS open_anomalies,
        (SELECT e.overall_rating FROM evaluations e WHERE e.subject_id = s.id AND e.overall_rating IS NOT NULL ORDER BY e.completed_at DESC LIMIT 1) AS latest_rating
       FROM subjects s
       ORDER BY s.updated_at DESC`
    )
    .all() as Subject[];
}

export function getSubject(id: string): Subject | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT s.*,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id) AS total_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status IN ('supposedly_consumed', 'verified')) AS consumed_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status = 'needs_review') AS needs_review_chunks,
        (SELECT COUNT(*) FROM chunks c WHERE c.subject_id = s.id AND c.status = 'verified') AS verified_chunks,
        (SELECT COUNT(*) FROM anomalies a WHERE a.subject_id = s.id AND a.status = 'open') AS open_anomalies,
        (SELECT e.overall_rating FROM evaluations e WHERE e.subject_id = s.id AND e.overall_rating IS NOT NULL ORDER BY e.completed_at DESC LIMIT 1) AS latest_rating
       FROM subjects s
       WHERE s.id = ?`
    )
    .get(id) as Subject | undefined;
  return row ?? null;
}

export function createSubject(input: {
  title: string;
  objective: string;
  domain_category: DomainCategory;
}): Subject {
  const db = getDb();
  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO subjects (id, title, objective, domain_category, active_chunk_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?)`
  ).run(id, input.title.trim(), input.objective.trim(), input.domain_category, ts, ts);
  return getSubject(id)!;
}

export function updateSubject(
  id: string,
  patch: Partial<
    Pick<Subject, "title" | "objective" | "domain_category" | "active_chunk_id">
  >
): Subject | null {
  const existing = getSubject(id);
  if (!existing) return null;

  const title = patch.title !== undefined ? patch.title.trim() : existing.title;
  const objective =
    patch.objective !== undefined ? patch.objective.trim() : existing.objective;
  const domain_category = patch.domain_category ?? existing.domain_category;
  const active_chunk_id =
    patch.active_chunk_id !== undefined
      ? patch.active_chunk_id
      : existing.active_chunk_id;

  getDb()
    .prepare(
      `UPDATE subjects
       SET title = ?, objective = ?, domain_category = ?, active_chunk_id = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(title, objective, domain_category, active_chunk_id, nowIso(), id);

  return getSubject(id);
}

export function deleteSubject(id: string): boolean {
  const db = getDb();
  const tx = db.transaction(() => {
    const chunkIds = (
      db
        .prepare("SELECT id FROM chunks WHERE subject_id = ?")
        .all(id) as { id: string }[]
    ).map((r) => r.id);
    db.prepare("DELETE FROM highlights WHERE subject_id = ?").run(id);
    db.prepare("DELETE FROM study_materials WHERE subject_id = ?").run(id);
    db.prepare("DELETE FROM search_index WHERE subject_id = ?").run(id);
    const res = db.prepare("DELETE FROM subjects WHERE id = ?").run(id);
    return { deleted: res.changes > 0, chunkIds };
  });
  const { deleted, chunkIds } = tx();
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

export function listSourcesBySubject(subjectId: string): Source[] {
  return getDb()
    .prepare(
      "SELECT * FROM sources WHERE subject_id = ? ORDER BY created_at DESC"
    )
    .all(subjectId) as Source[];
}

export function listChunksBySubject(subjectId: string): Chunk[] {
  return getDb()
    .prepare(
      `SELECT c.*, s.title AS source_title, s.source_type AS source_type
       FROM chunks c
       JOIN sources s ON s.id = c.source_id
       WHERE c.subject_id = ?
       ORDER BY c.order_index ASC`
    )
    .all(subjectId) as Chunk[];
}

export function getChunk(id: string): Chunk | null {
  const row = getDb()
    .prepare(
      `SELECT c.*, s.title AS source_title, s.source_type AS source_type
       FROM chunks c
       JOIN sources s ON s.id = c.source_id
       WHERE c.id = ?`
    )
    .get(id) as Chunk | undefined;
  return row ?? null;
}

export function createSourceWithChunks(input: {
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
  }[];
}): { source: Source; chunks: Chunk[] } {
  const db = getDb();
  const sourceId = newId();
  const ts = nowIso();
  const fileName =
    input.file_name !== undefined
      ? input.file_name
      : input.original_ref || null;
  const languageMode: MaterialLanguageMode = input.language_mode ?? "bilingual";
  const encodingStatus: EncodingStatus = input.encoding_status ?? "clean";
  const isActiveInt = input.is_active === false ? 0 : 1;

  const createdChunkIds: string[] = [];

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO sources (id, subject_id, title, source_type, original_ref, raw_text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      sourceId,
      input.subject_id,
      input.title,
      input.source_type,
      input.original_ref,
      input.raw_text,
      ts
    );

    db.prepare(
      `INSERT INTO study_materials (
         id, subject_id, title, source_type, file_name, chunk_count,
         is_active, language_mode, encoding_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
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
      ts
    );

    const maxOrderRow = db
      .prepare(
        "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM chunks WHERE subject_id = ?"
      )
      .get(input.subject_id) as { max_idx: number };

    let nextOrder = maxOrderRow.max_idx + 1;
    const insertChunk = db.prepare(
      `INSERT INTO chunks (id, subject_id, source_id, material_id, chapter_title, topic_title, order_index, content_markdown, status, scroll_progress, last_read_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unopened', 0, NULL)`
    );

    for (const ch of input.chunks) {
      const chunkId = newId();
      insertChunk.run(
        chunkId,
        input.subject_id,
        sourceId,
        sourceId,
        ch.chapter_title,
        ch.topic_title,
        nextOrder++,
        ch.content_markdown
      );
      createdChunkIds.push(chunkId);
    }

    const subj = db
      .prepare("SELECT active_chunk_id FROM subjects WHERE id = ?")
      .get(input.subject_id) as { active_chunk_id: string | null } | undefined;

    if (subj && !subj.active_chunk_id && createdChunkIds.length > 0) {
      db.prepare(
        "UPDATE subjects SET active_chunk_id = ?, updated_at = ? WHERE id = ?"
      ).run(createdChunkIds[0], ts, input.subject_id);
    } else {
      db.prepare("UPDATE subjects SET updated_at = ? WHERE id = ?").run(
        ts,
        input.subject_id
      );
    }
  });

  tx();

  const source = db
    .prepare("SELECT * FROM sources WHERE id = ?")
    .get(sourceId) as Source;
  const chunks = createdChunkIds.map((cid) => getChunk(cid)!);

  return { source, chunks };
}

export function updateChunk(
  id: string,
  patch: Partial<
    Pick<
      Chunk,
      | "chapter_title"
      | "topic_title"
      | "content_markdown"
      | "status"
      | "scroll_progress"
    >
  > & { setAsActive?: boolean }
): Chunk | null {
  const existing = getChunk(id);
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
  const ts = nowIso();

  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE chunks
       SET chapter_title = ?, topic_title = ?, content_markdown = ?, status = ?, scroll_progress = ?, last_read_at = ?
       WHERE id = ?`
    ).run(
      chapter_title,
      topic_title,
      content_markdown,
      status,
      scroll_progress,
      ts,
      id
    );

    if (patch.setAsActive) {
      db.prepare(
        "UPDATE subjects SET active_chunk_id = ?, updated_at = ? WHERE id = ?"
      ).run(id, ts, existing.subject_id);
    } else {
      db.prepare("UPDATE subjects SET updated_at = ? WHERE id = ?").run(
        ts,
        existing.subject_id
      );
    }
  });
  tx();

  return getChunk(id);
}

// ---------------- EXPLANATIONS ----------------

export function listExplanationsByChunk(chunkId: string): Explanation[] {
  return getDb()
    .prepare(
      "SELECT * FROM explanations WHERE chunk_id = ? ORDER BY created_at DESC"
    )
    .all(chunkId) as Explanation[];
}

export function createExplanation(input: {
  chunk_id: string;
  selected_text: string;
  language_mode: LanguageMode;
  explanation_markdown: string;
}): Explanation {
  const db = getDb();
  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO explanations (id, chunk_id, selected_text, language_mode, explanation_markdown, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.chunk_id,
    input.selected_text,
    input.language_mode,
    input.explanation_markdown,
    ts
  );
  return db
    .prepare("SELECT * FROM explanations WHERE id = ?")
    .get(id) as Explanation;
}

// ---------------- DOUBTS ----------------

export function listDoubtsByChunk(chunkId: string): DoubtMessage[] {
  return getDb()
    .prepare("SELECT * FROM doubts WHERE chunk_id = ? ORDER BY created_at ASC")
    .all(chunkId) as DoubtMessage[];
}

export function createDoubtMessage(input: {
  chunk_id: string;
  role: "user" | "assistant";
  message_markdown: string;
}): DoubtMessage {
  const db = getDb();
  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO doubts (id, chunk_id, role, message_markdown, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(id, input.chunk_id, input.role, input.message_markdown, ts);
  return db
    .prepare("SELECT * FROM doubts WHERE id = ?")
    .get(id) as DoubtMessage;
}

export function clearDoubtsByChunk(chunkId: string): void {
  getDb().prepare("DELETE FROM doubts WHERE chunk_id = ?").run(chunkId);
}

// ---------------- ANOMALIES ----------------

export function listAnomaliesByChunk(chunkId: string): Anomaly[] {
  return getDb()
    .prepare(
      `SELECT a.*, c.topic_title, c.chapter_title
       FROM anomalies a
       JOIN chunks c ON c.id = a.chunk_id
       WHERE a.chunk_id = ?
       ORDER BY a.created_at DESC`
    )
    .all(chunkId) as Anomaly[];
}

export function listAnomaliesBySubject(subjectId: string): Anomaly[] {
  return getDb()
    .prepare(
      `SELECT a.*, c.topic_title, c.chapter_title
       FROM anomalies a
       JOIN chunks c ON c.id = a.chunk_id
       WHERE a.subject_id = ?
       ORDER BY a.created_at DESC`
    )
    .all(subjectId) as Anomaly[];
}

export function createAnomaly(input: {
  subject_id: string;
  chunk_id: string;
  quoted_text: string;
  user_note: string;
}): Anomaly {
  const db = getDb();
  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO anomalies (id, subject_id, chunk_id, quoted_text, user_note, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?)`
  ).run(id, input.subject_id, input.chunk_id, input.quoted_text, input.user_note, ts);
  return db
    .prepare(
      `SELECT a.*, c.topic_title, c.chapter_title
       FROM anomalies a JOIN chunks c ON c.id = a.chunk_id WHERE a.id = ?`
    )
    .get(id) as Anomaly;
}

export function updateAnomalyStatus(
  id: string,
  status: "open" | "resolved"
): Anomaly | null {
  const db = getDb();
  const res = db
    .prepare("UPDATE anomalies SET status = ? WHERE id = ?")
    .run(status, id);
  if (res.changes === 0) return null;
  return db
    .prepare(
      `SELECT a.*, c.topic_title, c.chapter_title
       FROM anomalies a JOIN chunks c ON c.id = a.chunk_id WHERE a.id = ?`
    )
    .get(id) as Anomaly;
}

// ---------------- NOTES ----------------

export function listNotesByChunk(chunkId: string): Note[] {
  return getDb()
    .prepare(
      `SELECT n.*, c.topic_title, c.chapter_title
       FROM notes n
       LEFT JOIN chunks c ON c.id = n.chunk_id
       WHERE n.chunk_id = ?
       ORDER BY n.updated_at DESC`
    )
    .all(chunkId) as Note[];
}

export function listNotesBySubject(subjectId: string): Note[] {
  return getDb()
    .prepare(
      `SELECT n.*, c.topic_title, c.chapter_title
       FROM notes n
       LEFT JOIN chunks c ON c.id = n.chunk_id
       WHERE n.subject_id = ?
       ORDER BY n.updated_at DESC`
    )
    .all(subjectId) as Note[];
}

export function getNote(id: string): Note | null {
  const row = getDb()
    .prepare(
      `SELECT n.*, c.topic_title, c.chapter_title
       FROM notes n
       LEFT JOIN chunks c ON c.id = n.chunk_id
       WHERE n.id = ?`
    )
    .get(id) as Note | undefined;
  return row ?? null;
}

export function createNote(input: {
  subject_id: string;
  chunk_id: string | null;
  note_type: NoteType;
  content_markdown: string;
  image_path?: string | null;
}): Note {
  const db = getDb();
  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO notes (id, subject_id, chunk_id, note_type, content_markdown, image_path, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.subject_id,
    input.chunk_id,
    input.note_type,
    input.content_markdown,
    input.image_path ?? null,
    ts,
    ts
  );
  return getNote(id)!;
}

export function updateNote(
  id: string,
  patch: Partial<Pick<Note, "content_markdown" | "image_path">>
): Note | null {
  const existing = getNote(id);
  if (!existing) return null;
  const content_markdown =
    patch.content_markdown !== undefined
      ? patch.content_markdown
      : existing.content_markdown;
  const image_path =
    patch.image_path !== undefined ? patch.image_path : existing.image_path;
  getDb()
    .prepare(
      "UPDATE notes SET content_markdown = ?, image_path = ?, updated_at = ? WHERE id = ?"
    )
    .run(content_markdown, image_path, nowIso(), id);
  return getNote(id);
}

export function deleteNote(id: string): boolean {
  const existing = getNote(id);
  if (!existing) return false;
  const res = getDb().prepare("DELETE FROM notes WHERE id = ?").run(id);
  if (res.changes > 0 && existing.image_path) {
    const root = path.resolve(UPLOAD_DIR);
    const abs = path.resolve(root, existing.image_path);
    if (abs.startsWith(root + path.sep) && fs.existsSync(abs)) {
      fs.unlinkSync(abs);
    }
  }
  return res.changes > 0;
}

// ---------------- FTS5 GLOBAL SEARCH ----------------

const FTS_BOOLEAN_OPS = new Set(["AND", "OR", "NOT"]);

/**
 * Converts free-form user input into a safe FTS5 query string:
 * - Strips FTS5 syntax/punctuation (`"`, `'`, `*`, `:`, `^`, brackets) so
 *   column filters like `title:foo` or unmatched quotes never throw syntax errors.
 * - Preserves explicit uppercase `AND` / `OR` / `NOT` only when positioned as
 *   a binary operator between two valid terms.
 */
function buildFtsQuery(rawQuery: string): string {
  const rawTokens = rawQuery.trim().split(/\s+/).filter(Boolean);
  const parts: string[] = [];
  let pendingOp: string | null = null;

  for (const token of rawTokens) {
    if (FTS_BOOLEAN_OPS.has(token)) {
      if (parts.length > 0 && pendingOp === null) {
        pendingOp = token;
      }
      continue;
    }

    const cleaned = token.replace(/["'*:^(){}[\]]/g, "").trim();
    if (!cleaned) continue;

    if (parts.length > 0 && pendingOp) {
      parts.push(pendingOp);
    }
    pendingOp = null;
    parts.push(`"${cleaned}"*`);
  }

  return parts.join(" ");
}

export function searchFts(
  query: string,
  subjectId?: string,
  limit = 30
): SearchHit[] {
  const ftsQuery = buildFtsQuery(query);
  if (!ftsQuery) return [];

  const db = getDb();
  const baseSql = `
    SELECT
      si.entity_type,
      si.entity_id,
      si.subject_id,
      si.chunk_id,
      COALESCE(s.title, 'Unknown Subject') AS subject_title,
      si.title,
      snippet(search_index, 5, '[[MARK]]', '[[/MARK]]', '…', 20) AS snippet,
      bm25(search_index) AS rank
    FROM search_index si
    LEFT JOIN subjects s ON s.id = si.subject_id
    LEFT JOIN chunks c ON si.entity_type = 'chunk' AND c.id = si.entity_id
    LEFT JOIN study_materials m ON m.id = COALESCE(c.material_id, c.source_id)
    WHERE search_index MATCH ?
    AND (si.entity_type != 'chunk' OR COALESCE(m.is_active, 1) = 1)
    ${subjectId ? "AND si.subject_id = ?" : ""}
    ORDER BY rank
    LIMIT ?
  `;

  try {
    if (subjectId) {
      return db.prepare(baseSql).all(ftsQuery, subjectId, limit) as SearchHit[];
    }
    return db.prepare(baseSql).all(ftsQuery, limit) as SearchHit[];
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
    created_at: row.created_at,
  };
}

export function listVisualExplanationsByChunk(
  chunkId: string
): VisualExplanation[] {
  const rows = getDb()
    .prepare(
      "SELECT * FROM visual_explanations WHERE chunk_id = ? ORDER BY created_at DESC"
    )
    .all(chunkId) as VisualRow[];
  return rows.map(mapVisualRow);
}

export function createVisualExplanation(input: {
  chunk_id: string;
  selected_text: string;
  mode: VisualMode;
  language_mode: LanguageMode;
  stages: VisualStage[];
}): VisualExplanation {
  const db = getDb();
  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO visual_explanations (id, chunk_id, selected_text, mode, language_mode, stages_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.chunk_id,
    input.selected_text,
    input.mode,
    input.language_mode,
    JSON.stringify(input.stages),
    ts
  );
  const row = db
    .prepare("SELECT * FROM visual_explanations WHERE id = ?")
    .get(id) as VisualRow;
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

export function listEvaluationsBySubject(subjectId: string): Evaluation[] {
  const rows = getDb()
    .prepare(
      "SELECT * FROM evaluations WHERE subject_id = ? ORDER BY started_at DESC"
    )
    .all(subjectId) as EvaluationRow[];
  return rows.map(mapEvaluationRow);
}

export function getEvaluationWithQuestions(evaluationId: string): {
  evaluation: Evaluation;
  questions: EvaluationQuestion[];
} | null {
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM evaluations WHERE id = ?")
    .get(evaluationId) as EvaluationRow | undefined;
  if (!row) return null;

  const qRows = db
    .prepare(
      `SELECT q.*, c.topic_title AS chunk_topic_title, c.chapter_title AS chunk_chapter_title
       FROM evaluation_questions q
       LEFT JOIN chunks c ON c.id = q.chunk_id
       WHERE q.evaluation_id = ?
       ORDER BY q.order_index ASC`
    )
    .all(evaluationId) as EvaluationQuestionRow[];

  return {
    evaluation: mapEvaluationRow(row),
    questions: qRows.map(mapQuestionRow),
  };
}

export function createEvaluationWithQuestions(input: {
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
}): { evaluation: Evaluation; questions: EvaluationQuestion[] } {
  const db = getDb();
  const evalId = newId();
  const ts = nowIso();

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO evaluations (
        id, subject_id, title, syllabus_chunk_ids_json, bloom_levels_json,
        difficulty, planned_duration_sec, actual_duration_sec, status, started_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'in_progress', ?)`
    ).run(
      evalId,
      input.subject_id,
      input.title,
      JSON.stringify(input.syllabus_chunk_ids),
      JSON.stringify(input.bloom_levels),
      input.difficulty,
      input.planned_duration_sec,
      ts
    );

    const insertQ = db.prepare(
      `INSERT INTO evaluation_questions (
        id, evaluation_id, chunk_id, order_index, bloom_level, question_type,
        prompt_markdown, options_json, user_answer_text, time_spent_sec
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 0)`
    );

    input.questions.forEach((q, idx) => {
      insertQ.run(
        newId(),
        evalId,
        q.chunk_id,
        idx,
        q.bloom_level,
        q.question_type,
        q.prompt_markdown,
        q.options ? JSON.stringify(q.options) : null
      );
    });
  });

  tx();
  return getEvaluationWithQuestions(evalId)!;
}

export function updateEvaluationQuestionAnswer(
  questionId: string,
  patch: {
    user_answer_text?: string;
    user_answer_image_path?: string | null;
    time_spent_sec?: number;
  }
): EvaluationQuestion | null {
  const db = getDb();
  const existing = db
    .prepare("SELECT * FROM evaluation_questions WHERE id = ?")
    .get(questionId) as EvaluationQuestionRow | undefined;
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

  db.prepare(
    `UPDATE evaluation_questions
     SET user_answer_text = ?, user_answer_image_path = ?, time_spent_sec = ?
     WHERE id = ?`
  ).run(user_answer_text, user_answer_image_path, time_spent_sec, questionId);

  const updated = db
    .prepare(
      `SELECT q.*, c.topic_title AS chunk_topic_title, c.chapter_title AS chunk_chapter_title
       FROM evaluation_questions q
       LEFT JOIN chunks c ON c.id = q.chunk_id
       WHERE q.id = ?`
    )
    .get(questionId) as EvaluationQuestionRow;
  return mapQuestionRow(updated);
}

export function updateEvaluationElapsedTime(
  evaluationId: string,
  actualDurationSec: number
): void {
  getDb()
    .prepare(
      "UPDATE evaluations SET actual_duration_sec = ? WHERE id = ? AND status = 'in_progress'"
    )
    .run(Math.max(0, Math.round(actualDurationSec)), evaluationId);
}

export function completeEvaluationAndUpdateChunks(input: {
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
}): {
  evaluation: Evaluation;
  questions: EvaluationQuestion[];
  updatedChunks: { chunk_id: string; status: ChunkStatus; avgScore: number }[];
} | null {
  const db = getDb();
  const current = getEvaluationWithQuestions(input.evaluation_id);
  if (!current) return null;

  const ts = nowIso();
  const updatedChunks: {
    chunk_id: string;
    status: ChunkStatus;
    avgScore: number;
  }[] = [];

  const tx = db.transaction(() => {
    const updateRes = db
      .prepare(
        `UPDATE evaluations
         SET actual_duration_sec = ?, status = ?, mastery_score = ?, time_value_score = ?,
             overall_rating = ?, ai_summary_markdown = ?, completed_at = ?
         WHERE id = ? AND status = 'in_progress'`
      )
      .run(
        Math.max(0, Math.round(input.actual_duration_sec)),
        input.status,
        input.mastery_score,
        input.time_value_score,
        input.overall_rating,
        input.ai_summary_markdown,
        ts,
        input.evaluation_id
      );

    if (updateRes.changes === 0) {
      return false;
    }

    const updateQ = db.prepare(
      `UPDATE evaluation_questions
       SET ai_score = ?, ai_feedback_markdown = ?, ideal_answer_markdown = ?
       WHERE id = ? AND evaluation_id = ?`
    );

    const chunkScores = new Map<string, number[]>();
    const qToChunk = new Map<string, string>(
      current.questions.map((q) => [q.id, q.chunk_id])
    );

    for (const g of input.questionGrades) {
      const clamped = Math.min(100, Math.max(0, Math.round(g.ai_score)));
      updateQ.run(
        clamped,
        g.ai_feedback_markdown,
        g.ideal_answer_markdown,
        g.question_id,
        input.evaluation_id
      );
      const cid = qToChunk.get(g.question_id);
      if (cid) {
        const list = chunkScores.get(cid) || [];
        list.push(clamped);
        chunkScores.set(cid, list);
      }
    }

    const updateChunkStmt = db.prepare(
      "UPDATE chunks SET status = ? WHERE id = ?"
    );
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
        updateChunkStmt.run(nextStatus, cid);
        updatedChunks.push({ chunk_id: cid, status: nextStatus, avgScore: avg });
      }
    }

    db.prepare("UPDATE subjects SET updated_at = ? WHERE id = ?").run(
      ts,
      current.evaluation.subject_id
    );
    return true;
  });

  const committed = tx();
  if (!committed) {
    throw new ConflictError("This evaluation has already been submitted.");
  }
  const refreshed = getEvaluationWithQuestions(input.evaluation_id)!;
  return { ...refreshed, updatedChunks };
}

export function getSubjectDashboardData(subjectId: string): SubjectDashboardData {
  const db = getDb();
  const chunks = listChunksBySubject(subjectId);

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

  const bloomRows = db
    .prepare(
      `SELECT q.bloom_level, COUNT(*) AS cnt, AVG(q.ai_score) AS avg_score
       FROM evaluation_questions q
       JOIN evaluations e ON e.id = q.evaluation_id
       WHERE e.subject_id = ? AND q.ai_score IS NOT NULL
       GROUP BY q.bloom_level`
    )
    .all(subjectId) as {
    bloom_level: BloomLevel;
    cnt: number;
    avg_score: number | null;
  }[];

  const bloomMap = new Map(bloomRows.map((r) => [r.bloom_level, r]));
  const bloomProfile: BloomProfileStat[] = BLOOM_LEVELS.map((b) => {
    const row = bloomMap.get(b.id);
    return {
      level: b.id,
      label: b.label,
      question_count: row ? row.cnt : 0,
      average_score:
        row && row.avg_score !== null ? Math.round(row.avg_score) : null,
    };
  });

  const evaluations = listEvaluationsBySubject(subjectId);
  const liveSessions = listLiveSessionsBySubject(subjectId);
  const needsReviewChunks = chunks.filter((c) => c.status === "needs_review");
  const openAnomaliesRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM anomalies WHERE subject_id = ? AND status = 'open'"
    )
    .get(subjectId) as { cnt: number };

  return {
    counts,
    bloomProfile,
    evaluations,
    liveSessions,
    needsReviewChunks,
    openAnomaliesCount: openAnomaliesRow.cnt,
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

export function listLiveSessionsBySubject(subjectId: string): LiveSession[] {
  const rows = getDb()
    .prepare(
      "SELECT * FROM live_sessions WHERE subject_id = ? ORDER BY started_at DESC"
    )
    .all(subjectId) as LiveSessionRow[];
  return rows.map(mapLiveSessionRow);
}

export function getLiveSessionWithTurns(sessionId: string): {
  session: LiveSession;
  turns: LiveTurn[];
} | null {
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM live_sessions WHERE id = ?")
    .get(sessionId) as LiveSessionRow | undefined;
  if (!row) return null;

  const turns = db
    .prepare(
      "SELECT * FROM live_turns WHERE session_id = ? ORDER BY turn_index ASC, created_at ASC"
    )
    .all(sessionId) as LiveTurn[];

  return {
    session: mapLiveSessionRow(row),
    turns,
  };
}

export function createLiveSession(input: {
  subject_id: string;
  chunk_id: string | null;
  session_type: LiveSessionType;
  simulation_role: SimulationRole | null;
  syllabus_chunk_ids: string[];
  bloom_levels: BloomLevel[];
  difficulty: EvaluationDifficulty;
  language_mode: LanguageMode;
  planned_duration_sec: number;
}): LiveSession {
  const db = getDb();
  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO live_sessions (
      id, subject_id, chunk_id, session_type, simulation_role,
      syllabus_chunk_ids_json, bloom_levels_json, difficulty, language_mode,
      planned_duration_sec, actual_duration_sec, started_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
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
    ts
  );
  return getLiveSessionWithTurns(id)!.session;
}

export function updateLiveSession(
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
): LiveSession | null {
  const current = getLiveSessionWithTurns(sessionId);
  if (!current) return null;
  const s = current.session;

  getDb()
    .prepare(
      `UPDATE live_sessions
       SET actual_duration_sec = ?, drive_file_id = ?, drive_web_view_link = ?, local_fallback_filename = ?
       WHERE id = ?`
    )
    .run(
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
      sessionId
    );
  return getLiveSessionWithTurns(sessionId)!.session;
}

export function appendLiveTurn(input: {
  session_id: string;
  speaker: "user" | "ai";
  transcript_text: string;
  timestamp_sec: number;
}): LiveTurn {
  const db = getDb();
  const id = newId();
  const ts = nowIso();
  const safeTimestamp = Number.isFinite(input.timestamp_sec)
    ? Math.max(0, Math.round(input.timestamp_sec))
    : 0;

  const tx = db.transaction(() => {
    const maxRow = db
      .prepare(
        "SELECT COALESCE(MAX(turn_index), -1) AS max_idx FROM live_turns WHERE session_id = ?"
      )
      .get(input.session_id) as { max_idx: number };
    const turnIndex = maxRow.max_idx + 1;

    db.prepare(
      `INSERT INTO live_turns (id, session_id, turn_index, speaker, transcript_text, timestamp_sec, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.session_id,
      turnIndex,
      input.speaker,
      input.transcript_text.trim(),
      safeTimestamp,
      ts
    );

    return db
      .prepare("SELECT * FROM live_turns WHERE id = ?")
      .get(id) as LiveTurn;
  });

  return tx();
}

export function completeLiveSessionAndUpdateChunks(input: {
  session_id: string;
  actual_duration_sec: number;
  mastery_score: number;
  clarity_score: number;
  time_value_score: number;
  overall_rating: number;
  ai_debrief_markdown: string;
  chunkScores?: { chunk_id: string; score: number }[];
}): {
  session: LiveSession;
  turns: LiveTurn[];
  updatedChunks: { chunk_id: string; status: ChunkStatus; score: number }[];
} | null {
  const db = getDb();
  const existing = getLiveSessionWithTurns(input.session_id);
  if (!existing) return null;

  const ts = nowIso();
  const updatedChunks: {
    chunk_id: string;
    status: ChunkStatus;
    score: number;
  }[] = [];

  const tx = db.transaction(() => {
    const updateRes = db
      .prepare(
        `UPDATE live_sessions
         SET actual_duration_sec = ?, mastery_score = ?, clarity_score = ?,
             time_value_score = ?, overall_rating = ?, ai_debrief_markdown = ?, completed_at = ?
         WHERE id = ? AND completed_at IS NULL`
      )
      .run(
        Math.max(0, Math.round(input.actual_duration_sec)),
        input.mastery_score,
        input.clarity_score,
        input.time_value_score,
        input.overall_rating,
        input.ai_debrief_markdown,
        ts,
        input.session_id
      );

    if (updateRes.changes === 0) {
      return false;
    }

    const updateChunkStmt = db.prepare(
      "UPDATE chunks SET status = ? WHERE id = ?"
    );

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
        updateChunkStmt.run(nextStatus, item.chunk_id);
        updatedChunks.push({
          chunk_id: item.chunk_id,
          status: nextStatus,
          score: item.score,
        });
      }
    }

    db.prepare("UPDATE subjects SET updated_at = ? WHERE id = ?").run(
      ts,
      existing.session.subject_id
    );
    return true;
  });

  const committed = tx();
  if (!committed) {
    throw new ConflictError("This live session has already been completed.");
  }
  const refreshed = getLiveSessionWithTurns(input.session_id)!;
  return { ...refreshed, updatedChunks };
}

