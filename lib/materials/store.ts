import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { AUDIO_DIR, getDb, newId, nowIso, UPLOAD_DIR } from "@/lib/db";
import { extractYoutubeVideoId, formatTimestamp } from "@/lib/youtube";
import {
  getVideoWatchState,
  listVideoWatchStatesBySubject,
} from "@/lib/youtube-store";
import { resolveSafeMediaPath } from "@/lib/media/store";
import { recomputeIssueThreadStats } from "@/lib/current-affairs/calendar";
import type { Chunk, Source, SourceType } from "@/lib/types";
import type {
  EncodingStatus,
  LanguageMode,
  OcrFallbackMode,
  StudyMaterial,
  StudyMaterialRow,
} from "@/types/study-studio-v4";
import type { VideoWatchState } from "@/types/study-studio-v5";

const VALID_LANGUAGE_MODES = new Set<LanguageMode>([
  "bilingual",
  "english_only",
  "hindi_only",
]);

const VALID_OCR_MODES = new Set<OcrFallbackMode>([
  "off",
  "tesseract_local",
  "gemini_vision",
]);

const VALID_ENCODING_STATUSES = new Set<EncodingStatus>([
  "clean",
  "legacy_converted",
  "ocr_fallback",
  "mixed_repaired",
]);

export function isValidMaterialLanguageMode(
  value: unknown
): value is LanguageMode {
  return (
    typeof value === "string" && VALID_LANGUAGE_MODES.has(value as LanguageMode)
  );
}

export function normalizeLanguageMode(value: unknown): LanguageMode {
  return isValidMaterialLanguageMode(value) ? value : "bilingual";
}

export function isValidOcrFallbackMode(
  value: unknown
): value is OcrFallbackMode {
  return (
    typeof value === "string" && VALID_OCR_MODES.has(value as OcrFallbackMode)
  );
}

export function normalizeOcrFallbackMode(value: unknown): OcrFallbackMode {
  return isValidOcrFallbackMode(value) ? value : "off";
}

export function isValidEncodingStatus(value: unknown): value is EncodingStatus {
  return (
    typeof value === "string" &&
    VALID_ENCODING_STATUSES.has(value as EncodingStatus)
  );
}

export function normalizeEncodingStatus(value: unknown): EncodingStatus {
  return isValidEncodingStatus(value) ? value : "clean";
}

interface StudyMaterialQueryRow extends StudyMaterialRow {
  live_chunk_count?: number;
  source_ref?: string | null;
}

export function mapStudyMaterialRow(
  row: StudyMaterialQueryRow,
  videoProgress?: VideoWatchState | null
): StudyMaterial {
  const chunkCount =
    typeof row.live_chunk_count === "number"
      ? row.live_chunk_count
      : Number(row.chunk_count ?? 0);

  return {
    id: row.id,
    subject_id: row.subject_id,
    title: row.title,
    source_type: row.source_type,
    file_name: row.file_name ?? null,
    source_ref: row.source_ref ?? row.file_name ?? null,
    video_progress: videoProgress ?? null,
    chunk_count: chunkCount,
    is_active: Boolean(row.is_active),
    language_mode: normalizeLanguageMode(row.language_mode),
    encoding_status: normalizeEncodingStatus(row.encoding_status),
    created_at: row.created_at || "",
    updated_at: row.updated_at || row.created_at || "",
  };
}

export function listMaterialsBySubject(subjectId: string): StudyMaterial[] {
  const rows = getDb()
    .prepare(
      `SELECT sm.*,
         s.original_ref AS source_ref,
         (SELECT COUNT(*)
          FROM chunks c
          WHERE c.material_id = sm.id
             OR (c.material_id IS NULL AND c.source_id = sm.id)) AS live_chunk_count
       FROM study_materials sm
       LEFT JOIN sources s ON s.id = sm.id
       WHERE sm.subject_id = ?
       ORDER BY sm.created_at ASC, sm.rowid ASC`
    )
    .all(subjectId) as StudyMaterialQueryRow[];

  const hasYoutube = rows.some((r) => r.source_type === "youtube");
  const videoMap = new Map<string, VideoWatchState>();
  if (hasYoutube) {
    for (const vs of listVideoWatchStatesBySubject(subjectId)) {
      videoMap.set(vs.material_id, vs);
    }
  }

  return rows.map((row) =>
    mapStudyMaterialRow(row, videoMap.get(row.id) ?? null)
  );
}

export function getMaterial(id: string): StudyMaterial | null {
  const row = getDb()
    .prepare(
      `SELECT sm.*,
         s.original_ref AS source_ref,
         (SELECT COUNT(*)
          FROM chunks c
          WHERE c.material_id = sm.id
             OR (c.material_id IS NULL AND c.source_id = sm.id)) AS live_chunk_count
       FROM study_materials sm
       LEFT JOIN sources s ON s.id = sm.id
       WHERE sm.id = ?`
    )
    .get(id) as StudyMaterialQueryRow | undefined;
  if (!row) return null;
  const videoProgress =
    row.source_type === "youtube" ? getVideoWatchState(row.id) : null;
  return mapStudyMaterialRow(row, videoProgress);
}

export const INACTIVE_MATERIAL_AI_ERROR =
  "This study material is disabled in Study Material Manager. Enable it to use AI tools on it.";

export function isChunkMaterialActive(chunk: {
  material_id?: string | null;
  source_id?: string | null;
}): boolean {
  const matId = chunk.material_id || chunk.source_id;
  if (!matId) return true;
  const row = getDb()
    .prepare("SELECT is_active FROM study_materials WHERE id = ?")
    .get(matId) as { is_active: number } | undefined;
  return row ? Boolean(row.is_active) : true;
}

export function filterActiveChunksForSubject(
  subjectId: string,
  chunks: Chunk[]
): Chunk[] {
  const inactiveRows = getDb()
    .prepare(
      "SELECT id FROM study_materials WHERE subject_id = ? AND is_active = 0"
    )
    .all(subjectId) as { id: string }[];
  if (inactiveRows.length === 0) return chunks;
  const inactiveIds = new Set(inactiveRows.map((r) => r.id));
  return chunks.filter((c) => {
    const matId = c.material_id || c.source_id;
    return !matId || !inactiveIds.has(matId);
  });
}

export function getMaterialSource(materialId: string): Source | null {
  const row = getDb()
    .prepare("SELECT * FROM sources WHERE id = ?")
    .get(materialId) as Source | undefined;
  return row ?? null;
}

export function updateMaterial(
  id: string,
  patch: {
    title?: string;
    is_active?: boolean | 0 | 1;
  }
): StudyMaterial | null {
  const existing = getMaterial(id);
  if (!existing) return null;

  const nextTitle =
    patch.title !== undefined ? patch.title.trim() : existing.title;
  if (!nextTitle) {
    throw new Error("Material title cannot be empty.");
  }

  let nextActiveInt = existing.is_active ? 1 : 0;
  if (patch.is_active !== undefined) {
    nextActiveInt =
      patch.is_active === true || patch.is_active === 1 ? 1 : 0;
  }

  const ts = nowIso();
  const db = getDb();

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE study_materials
       SET title = ?, is_active = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextTitle, nextActiveInt, ts, id);

    if (patch.title !== undefined) {
      db.prepare("UPDATE sources SET title = ? WHERE id = ?").run(
        nextTitle,
        id
      );
    }

    db.prepare("UPDATE subjects SET updated_at = ? WHERE id = ?").run(
      ts,
      existing.subject_id
    );
  });

  tx();
  return getMaterial(id);
}

interface ChunkMetaRow {
  id: string;
  chapter_title: string;
  topic_title: string;
  order_index: number;
}

interface AnomalyRow {
  id: string;
  subject_id: string;
  chunk_id: string;
  quoted_text: string;
  user_note: string;
  status: string;
}

interface DoubtRow {
  id: string;
  chunk_id: string;
  role: "user" | "assistant";
  message_markdown: string;
  created_at: string;
}

interface HighlightDbRow {
  id: string;
  subject_id: string;
  chunk_id: string;
  color: string;
  exact_text: string;
  prefix_context: string | null;
  suffix_context: string | null;
  start_offset: number;
  end_offset: number;
  note: string | null;
}

export interface ReplacementChunkInput {
  id: string;
  chapter_title: string;
  topic_title: string;
  content_markdown: string;
  media_start_sec?: number | null;
  media_end_sec?: number | null;
}

function handleVideoBookmarksBeforeDelete(
  db: Database.Database,
  params: {
    subjectId: string;
    materialId: string;
    materialTitle: string;
    keepUserAnnotations: boolean;
    ts: string;
  }
) {
  const { subjectId, materialId, materialTitle, keepUserAnnotations, ts } = params;
  if (keepUserAnnotations) {
    const bookmarks = db
      .prepare(
        `SELECT timestamp_sec, label, note_markdown
         FROM video_bookmarks
         WHERE material_id = ?
         ORDER BY timestamp_sec ASC, created_at ASC`
      )
      .all(materialId) as {
      timestamp_sec: number;
      label: string;
      note_markdown: string;
    }[];

    if (bookmarks.length > 0) {
      const lines = bookmarks.map((b) => {
        const stamp = formatTimestamp(b.timestamp_sec);
        const note = b.note_markdown ? ` — ${b.note_markdown}` : "";
        return `- **[${stamp}] ${b.label}**${note}`;
      });
      const body = `### Preserved Video Bookmarks (${materialTitle})\n\n${lines.join("\n")}`;
      db.prepare(
        `INSERT INTO notes (id, subject_id, chunk_id, note_type, content_markdown, image_path, created_at, updated_at)
         VALUES (?, ?, NULL, 'manual', ?, NULL, ?, ?)`
      ).run(newId(), subjectId, body, ts, ts);
    }
  }
  db.prepare("DELETE FROM video_bookmarks WHERE material_id = ?").run(
    materialId
  );
}

function handleAnnotationsBeforeChunkDelete(
  db: Database.Database,
  params: {
    subjectId: string;
    materialId: string;
    materialTitle: string;
    keepUserAnnotations: boolean;
    replacementChunks?: ReplacementChunkInput[];
  }
): { orphanedNoteImages: string[] } {
  const { subjectId, materialId, materialTitle, keepUserAnnotations } = params;
  const ts = nowIso();
  const chunkFilterSql = `(c.material_id = ? OR (c.material_id IS NULL AND c.source_id = ?))`;

  const chunkMetaRows = db
    .prepare(
      `SELECT c.id, c.chapter_title, c.topic_title, c.order_index
       FROM chunks c
       WHERE ${chunkFilterSql}`
    )
    .all(materialId, materialId) as ChunkMetaRow[];

  if (chunkMetaRows.length === 0) {
    return { orphanedNoteImages: [] };
  }

  const chunkMetaMap = new Map(chunkMetaRows.map((c) => [c.id, c]));

  const chunkIdSubquery = `SELECT c.id FROM chunks c WHERE ${chunkFilterSql}`;

  if (!keepUserAnnotations) {
    const noteImageRows = db
      .prepare(
        `SELECT image_path FROM notes
         WHERE chunk_id IN (${chunkIdSubquery}) AND image_path IS NOT NULL`
      )
      .all(materialId, materialId) as { image_path: string }[];

    // highlights has no FK constraint on chunks, so remove them explicitly
    db.prepare(
      `DELETE FROM highlights WHERE chunk_id IN (${chunkIdSubquery})`
    ).run(materialId, materialId);

    return {
      orphanedNoteImages: noteImageRows
        .map((r) => r.image_path)
        .filter(Boolean),
    };
  }

  // 1. Preserve notes: notes.chunk_id has ON DELETE CASCADE in SQLite, so unlink
  //    to subject-level notes BEFORE deleting chunks. Updating note_type = note_type
  //    also triggers notes_au so FTS5 search_index updates chunk_id = ''.
  db.prepare(
    `UPDATE notes
     SET chunk_id = NULL, note_type = note_type, updated_at = ?
     WHERE chunk_id IN (${chunkIdSubquery})`
  ).run(ts, materialId, materialId);

  const insertPreservedNote = db.prepare(
    `INSERT INTO notes (id, subject_id, chunk_id, note_type, content_markdown, image_path, created_at, updated_at)
     VALUES (?, ?, NULL, 'manual', ?, NULL, ?, ?)`
  );

  // 2. Preserve anomalies (anomalies.chunk_id is NOT NULL ON DELETE CASCADE)
  const anomalies = db
    .prepare(
      `SELECT * FROM anomalies WHERE chunk_id IN (${chunkIdSubquery}) ORDER BY created_at ASC`
    )
    .all(materialId, materialId) as AnomalyRow[];

  for (const a of anomalies) {
    const meta = chunkMetaMap.get(a.chunk_id);
    const location = meta
      ? `${meta.chapter_title} — ${meta.topic_title}`
      : materialTitle;
    const body = [
      `### Preserved Anomaly (${location})`,
      `Status: **${a.status}**`,
      `> ${a.quoted_text}`,
      a.user_note ? a.user_note : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    insertPreservedNote.run(newId(), subjectId, body, ts, ts);
  }

  // 3. Preserve doubts (doubts.chunk_id is NOT NULL ON DELETE CASCADE)
  const doubts = db
    .prepare(
      `SELECT * FROM doubts WHERE chunk_id IN (${chunkIdSubquery}) ORDER BY created_at ASC`
    )
    .all(materialId, materialId) as DoubtRow[];

  const doubtsByChunk = new Map<string, DoubtRow[]>();
  for (const d of doubts) {
    const list = doubtsByChunk.get(d.chunk_id) ?? [];
    list.push(d);
    doubtsByChunk.set(d.chunk_id, list);
  }

  for (const [cid, thread] of doubtsByChunk.entries()) {
    const meta = chunkMetaMap.get(cid);
    const location = meta
      ? `${meta.chapter_title} — ${meta.topic_title}`
      : materialTitle;
    const transcript = thread
      .map(
        (d) =>
          `**${d.role === "user" ? "Question" : "Tutor"}:** ${d.message_markdown}`
      )
      .join("\n\n");
    const body = `### Preserved Doubt Thread (${location})\n\n${transcript}`;
    insertPreservedNote.run(newId(), subjectId, body, ts, ts);
  }

  // 4. Preserve highlights: re-anchor to matching replacement chunks when possible,
  //    or unlink (chunk_id = '') and record a preserved subject note for margin notes/quotes.
  const highlights = db
    .prepare(
      `SELECT * FROM highlights WHERE chunk_id IN (${chunkIdSubquery}) ORDER BY created_at ASC`
    )
    .all(materialId, materialId) as HighlightDbRow[];

  const updateHighlightAnchor = db.prepare(
    `UPDATE highlights
     SET chunk_id = ?, start_offset = ?, end_offset = ?, updated_at = ?
     WHERE id = ?`
  );
  const unlinkHighlight = db.prepare(
    `UPDATE highlights SET chunk_id = '', updated_at = ? WHERE id = ?`
  );

  for (const h of highlights) {
    let reanchored = false;
    if (params.replacementChunks && params.replacementChunks.length > 0 && h.exact_text) {
      for (const nextChunk of params.replacementChunks) {
        const idx = nextChunk.content_markdown.indexOf(h.exact_text);
        if (idx !== -1) {
          updateHighlightAnchor.run(
            nextChunk.id,
            idx,
            idx + h.exact_text.length,
            ts,
            h.id
          );
          reanchored = true;
          break;
        }
      }
    }

    if (!reanchored) {
      unlinkHighlight.run(ts, h.id);
      const meta = chunkMetaMap.get(h.chunk_id);
      const location = meta
        ? `${meta.chapter_title} — ${meta.topic_title}`
        : materialTitle;
      const body = [
        `### Preserved Highlight (${location})`,
        `> ${h.exact_text}`,
        h.note ? `**Note:** ${h.note}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      insertPreservedNote.run(newId(), subjectId, body, ts, ts);
    }
  }

  return { orphanedNoteImages: [] };
}

function cleanupUploadFileIfUnused(relativePath: string | null | undefined) {
  if (!relativePath) return;
  // Ignore URLs and sentinel refs
  if (
    relativePath.startsWith("http://") ||
    relativePath.startsWith("https://") ||
    relativePath.startsWith("topic:") ||
    relativePath === "manual-paste"
  ) {
    return;
  }

  const stillReferenced = getDb()
    .prepare("SELECT 1 FROM sources WHERE original_ref = ? LIMIT 1")
    .get(relativePath);
  if (stillReferenced) return;

  const uploadRoot = path.resolve(UPLOAD_DIR);
  const abs = path.resolve(uploadRoot, relativePath);
  if (abs.startsWith(uploadRoot + path.sep) && fs.existsSync(abs)) {
    try {
      if (fs.statSync(abs).isFile()) {
        fs.unlinkSync(abs);
      }
    } catch {
      // Ignore individual cleanup errors
    }
  }
}

function cleanupNoteImages(imagePaths: string[]) {
  if (imagePaths.length === 0) return;
  const uploadRoot = path.resolve(UPLOAD_DIR);
  for (const rel of imagePaths) {
    const abs = path.resolve(uploadRoot, rel);
    if (abs.startsWith(uploadRoot + path.sep) && fs.existsSync(abs)) {
      try {
        if (fs.statSync(abs).isFile()) {
          fs.unlinkSync(abs);
        }
      } catch {
        // Ignore individual cleanup errors
      }
    }
  }
}

function cleanupAudioFilesForChunks(chunkIds: string[]) {
  if (chunkIds.length === 0 || !fs.existsSync(AUDIO_DIR)) return;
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
          // Ignore individual audio cleanup errors
        }
      }
    }
  } catch {
    // Ignore AUDIO_DIR listing failures
  }
}

export interface ReplaceMaterialInput {
  materialId: string;
  title: string;
  sourceType: SourceType;
  originalRef: string;
  fileName: string | null;
  rawText: string;
  languageMode: LanguageMode;
  encodingStatus: EncodingStatus;
  keepUserAnnotations: boolean;
  durationSec?: number;
  chunks: {
    chapter_title: string;
    topic_title: string;
    content_markdown: string;
    media_start_sec?: number | null;
    media_end_sec?: number | null;
  }[];
}

export function replaceMaterialContent(input: ReplaceMaterialInput): {
  material: StudyMaterial;
  replacedChunkIds: string[];
  newChunkIds: string[];
} | null {
  const existing = getMaterial(input.materialId);
  if (!existing) return null;

  const db = getDb();
  const ts = nowIso();
  const existingSource = getMaterialSource(input.materialId);
  const oldOriginalRef = existingSource?.original_ref ?? null;

  const replacementChunks: ReplacementChunkInput[] = input.chunks.map((c) => ({
    id: newId(),
    chapter_title: c.chapter_title,
    topic_title: c.topic_title,
    content_markdown: c.content_markdown,
    media_start_sec: c.media_start_sec ?? null,
    media_end_sec: c.media_end_sec ?? null,
  }));

  let oldChunkIds: string[] = [];
  let orphanedNoteImages: string[] = [];

  const tx = db.transaction(() => {
    const oldChunks = db
      .prepare(
        `SELECT id, order_index
         FROM chunks
         WHERE material_id = ? OR (material_id IS NULL AND source_id = ?)
         ORDER BY order_index ASC`
      )
      .all(input.materialId, input.materialId) as {
      id: string;
      order_index: number;
    }[];

    oldChunkIds = oldChunks.map((c) => c.id);
    const oldChunkSet = new Set(oldChunkIds);

    const subj = db
      .prepare("SELECT active_chunk_id FROM subjects WHERE id = ?")
      .get(existing.subject_id) as { active_chunk_id: string | null } | undefined;

    // Ensure sources row exists so chunks.source_id FK is always satisfied
    if (existingSource) {
      db.prepare(
        `UPDATE sources
         SET title = ?, source_type = ?, original_ref = ?, raw_text = ?
         WHERE id = ?`
      ).run(
        input.title,
        input.sourceType,
        input.originalRef,
        input.rawText,
        input.materialId
      );
    } else {
      db.prepare(
        `INSERT INTO sources (id, subject_id, title, source_type, original_ref, raw_text, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        input.materialId,
        existing.subject_id,
        input.title,
        input.sourceType,
        input.originalRef,
        input.rawText,
        existing.created_at || ts
      );
    }

    const annotationRes = handleAnnotationsBeforeChunkDelete(db, {
      subjectId: existing.subject_id,
      materialId: input.materialId,
      materialTitle: existing.title,
      keepUserAnnotations: input.keepUserAnnotations,
      replacementChunks,
    });
    orphanedNoteImages = annotationRes.orphanedNoteImages;

    const oldVideoId =
      existing.source_type === "youtube"
        ? extractYoutubeVideoId(oldOriginalRef || "")
        : null;
    const newVideoId =
      input.sourceType === "youtube"
        ? extractYoutubeVideoId(input.originalRef || "")
        : null;
    if (input.sourceType !== "youtube" || oldVideoId !== newVideoId) {
      handleVideoBookmarksBeforeDelete(db, {
        subjectId: existing.subject_id,
        materialId: input.materialId,
        materialTitle: existing.title,
        keepUserAnnotations: input.keepUserAnnotations,
        ts,
      });
    }

    // Delete old chunks belonging to this material
    db.prepare(
      `DELETE FROM chunks
       WHERE material_id = ? OR (material_id IS NULL AND source_id = ?)`
    ).run(input.materialId, input.materialId);

    // Determine starting order_index: preserve relative position if chunks existed
    let startOrder = 0;
    if (oldChunks.length > 0) {
      const minOldOrder = oldChunks[0].order_index;
      const maxOldOrder = oldChunks[oldChunks.length - 1].order_index;
      const delta = replacementChunks.length - oldChunks.length;
      if (delta !== 0) {
        db.prepare(
          `UPDATE chunks
           SET order_index = order_index + ?
           WHERE subject_id = ? AND order_index > ?`
        ).run(delta, existing.subject_id, maxOldOrder);
      }
      startOrder = minOldOrder;
    } else {
      const maxRow = db
        .prepare(
          "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM chunks WHERE subject_id = ?"
        )
        .get(existing.subject_id) as { max_idx: number };
      startOrder = maxRow.max_idx + 1;
    }

    const insertChunk = db.prepare(
      `INSERT INTO chunks (
         id, subject_id, source_id, material_id, chapter_title, topic_title,
         order_index, content_markdown, status, scroll_progress, last_read_at,
         media_start_sec, media_end_sec
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unopened', 0, NULL, ?, ?)`
    );

    let orderIdx = startOrder;
    for (const ch of replacementChunks) {
      insertChunk.run(
        ch.id,
        existing.subject_id,
        input.materialId,
        input.materialId,
        ch.chapter_title,
        ch.topic_title,
        orderIdx++,
        ch.content_markdown,
        ch.media_start_sec ?? null,
        ch.media_end_sec ?? null
      );
    }

    if (input.sourceType === "youtube") {
      const vid = newVideoId || "";
      const dur =
        typeof input.durationSec === "number" &&
        Number.isFinite(input.durationSec) &&
        input.durationSec > 0
          ? input.durationSec
          : 0;
      if (oldVideoId && vid && oldVideoId === vid) {
        db.prepare(
          `UPDATE video_watch_states
           SET video_url = ?, duration_sec = CASE WHEN duration_sec <= 0 THEN ? ELSE duration_sec END, updated_at = ?
           WHERE material_id = ?`
        ).run(input.originalRef, dur, ts, input.materialId);
      } else {
        db.prepare("DELETE FROM video_watch_states WHERE material_id = ?").run(
          input.materialId
        );
        db.prepare(
          `INSERT INTO video_watch_states (
            material_id, subject_id, video_id, video_url, duration_sec,
            last_position_sec, max_position_sec, watched_ranges_json,
            watched_seconds, watch_percent, completed, playback_rate,
            last_watched_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 0, 0, '[]', 0, 0, 0, 1.0, NULL, ?)`
        ).run(
          input.materialId,
          existing.subject_id,
          vid,
          input.originalRef,
          dur,
          ts
        );
      }
    } else {
      db.prepare("DELETE FROM video_watch_states WHERE material_id = ?").run(
        input.materialId
      );
    }

    // Update study_materials metadata
    db.prepare(
      `UPDATE study_materials
       SET title = ?, source_type = ?, file_name = ?, chunk_count = ?,
           language_mode = ?, encoding_status = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      input.title,
      input.sourceType,
      input.fileName,
      replacementChunks.length,
      input.languageMode,
      input.encodingStatus,
      ts,
      input.materialId
    );

    // Update active_chunk_id if it pointed to one of the replaced chunks
    if (subj?.active_chunk_id && oldChunkSet.has(subj.active_chunk_id)) {
      const nextActive = replacementChunks[0]?.id ?? null;
      db.prepare(
        "UPDATE subjects SET active_chunk_id = ?, updated_at = ? WHERE id = ?"
      ).run(nextActive, ts, existing.subject_id);
    } else if (subj && !subj.active_chunk_id && replacementChunks.length > 0) {
      db.prepare(
        "UPDATE subjects SET active_chunk_id = ?, updated_at = ? WHERE id = ?"
      ).run(replacementChunks[0].id, ts, existing.subject_id);
    } else {
      db.prepare("UPDATE subjects SET updated_at = ? WHERE id = ?").run(
        ts,
        existing.subject_id
      );
    }
  });

  tx();

  // Post-commit filesystem cleanup
  cleanupAudioFilesForChunks(oldChunkIds);
  if (oldOriginalRef && oldOriginalRef !== input.originalRef) {
    cleanupUploadFileIfUnused(oldOriginalRef);
  }
  if (!input.keepUserAnnotations) {
    cleanupNoteImages(orphanedNoteImages);
  }

  return {
    material: getMaterial(input.materialId)!,
    replacedChunkIds: oldChunkIds,
    newChunkIds: replacementChunks.map((c) => c.id),
  };
}

export function deleteMaterial(
  id: string,
  keepUserAnnotations = true
): { deleted: boolean; deletedChunkIds: string[] } | null {
  const existing = getMaterial(id);
  if (!existing) return null;

  const db = getDb();
  const ts = nowIso();
  const existingSource = getMaterialSource(id);

  let chunkIds: string[] = [];
  let orphanedNoteImages: string[] = [];
  let orphanedMediaPaths: string[] = [];
  let affectedCaThreadIds: string[] = [];

  const tx = db.transaction(() => {
    const chunkRows = db
      .prepare(
        `SELECT id
         FROM chunks
         WHERE material_id = ? OR (material_id IS NULL AND source_id = ?)`
      )
      .all(id, id) as { id: string }[];
    chunkIds = chunkRows.map((c) => c.id);
    const chunkSet = new Set(chunkIds);

    const caSourceRows = db
      .prepare("SELECT id FROM ca_sources WHERE material_id = ?")
      .all(id) as { id: string }[];
    const caSourceIds = caSourceRows.map((r) => r.id);

    const threadIdSet = new Set<string>();
    if (caSourceIds.length > 0) {
      const ph = caSourceIds.map(() => "?").join(",");
      const tRows = db
        .prepare(
          `SELECT DISTINCT issue_thread_id FROM ca_entries WHERE ca_source_id IN (${ph}) AND issue_thread_id IS NOT NULL`
        )
        .all(...caSourceIds) as { issue_thread_id: string }[];
      for (const r of tRows) threadIdSet.add(r.issue_thread_id);
      db.prepare(`DELETE FROM ca_entries WHERE ca_source_id IN (${ph})`).run(
        ...caSourceIds
      );
      db.prepare("DELETE FROM ca_sources WHERE material_id = ?").run(id);
    }
    if (chunkIds.length > 0) {
      const phChunks = chunkIds.map(() => "?").join(",");
      const tRows2 = db
        .prepare(
          `SELECT DISTINCT issue_thread_id FROM ca_entries WHERE chunk_id IN (${phChunks}) AND issue_thread_id IS NOT NULL`
        )
        .all(...chunkIds) as { issue_thread_id: string }[];
      for (const r of tRows2) threadIdSet.add(r.issue_thread_id);
      db.prepare(`DELETE FROM ca_entries WHERE chunk_id IN (${phChunks})`).run(
        ...chunkIds
      );
    }
    affectedCaThreadIds = Array.from(threadIdSet);

    const mediaRows = db
      .prepare("SELECT file_path FROM media_assets WHERE material_id = ?")
      .all(id) as { file_path: string }[];
    orphanedMediaPaths = mediaRows.map((r) => r.file_path);

    const annotationRes = handleAnnotationsBeforeChunkDelete(db, {
      subjectId: existing.subject_id,
      materialId: id,
      materialTitle: existing.title,
      keepUserAnnotations,
    });
    orphanedNoteImages = annotationRes.orphanedNoteImages;

    handleVideoBookmarksBeforeDelete(db, {
      subjectId: existing.subject_id,
      materialId: id,
      materialTitle: existing.title,
      keepUserAnnotations,
      ts,
    });
    db.prepare("DELETE FROM media_assets WHERE material_id = ?").run(id);
    db.prepare(
      "DELETE FROM notebook_source_links WHERE entity_type = 'material' AND entity_id = ?"
    ).run(id);
    db.prepare("DELETE FROM video_watch_states WHERE material_id = ?").run(id);
    db.prepare("DELETE FROM objective_items WHERE material_id = ?").run(id);

    const subj = db
      .prepare("SELECT active_chunk_id FROM subjects WHERE id = ?")
      .get(existing.subject_id) as { active_chunk_id: string | null } | undefined;

    // Delete material chunks explicitly (covers chunks linked by material_id or source_id)
    db.prepare(
      `DELETE FROM chunks
       WHERE material_id = ? OR (material_id IS NULL AND source_id = ?)`
    ).run(id, id);

    // Delete matching sources row if present
    db.prepare("DELETE FROM sources WHERE id = ?").run(id);

    // Delete study_materials row
    db.prepare("DELETE FROM study_materials WHERE id = ?").run(id);

    // Update subjects.active_chunk_id if it pointed to a deleted chunk
    if (subj?.active_chunk_id && chunkSet.has(subj.active_chunk_id)) {
      const nextChunk = db
        .prepare(
          `SELECT id FROM chunks WHERE subject_id = ? ORDER BY order_index ASC LIMIT 1`
        )
        .get(existing.subject_id) as { id: string } | undefined;
      db.prepare(
        "UPDATE subjects SET active_chunk_id = ?, updated_at = ? WHERE id = ?"
      ).run(nextChunk?.id ?? null, ts, existing.subject_id);
    } else {
      db.prepare("UPDATE subjects SET updated_at = ? WHERE id = ?").run(
        ts,
        existing.subject_id
      );
    }
  });

  tx();

  for (const tid of affectedCaThreadIds) {
    try {
      recomputeIssueThreadStats(tid);
      db.prepare(
        "DELETE FROM ca_issue_threads WHERE id = ? AND entry_count <= 0"
      ).run(tid);
    } catch {
      // Ignore thread stats cleanup failures
    }
  }

  // Post-commit filesystem cleanup
  cleanupAudioFilesForChunks(chunkIds);
  cleanupUploadFileIfUnused(existingSource?.original_ref);
  if (!keepUserAnnotations) {
    cleanupNoteImages(orphanedNoteImages);
  }
  for (const relPath of orphanedMediaPaths) {
    const absPath = resolveSafeMediaPath(relPath);
    if (absPath) {
      try {
        fs.rmSync(absPath, { force: true });
      } catch {
        // Ignore individual media cleanup failures
      }
    }
  }

  return { deleted: true, deletedChunkIds: chunkIds };
}
