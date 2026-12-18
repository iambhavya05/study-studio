import fs from "node:fs";
import path from "node:path";
import { AUDIO_DIR, newId, nowIso, UPLOAD_DIR } from "@/lib/db";
import { getDbClient, type DbClient } from "@/lib/db/client";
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

export async function listMaterialsBySubject(
  subjectId: string
): Promise<StudyMaterial[]> {
  const db = await getDbClient();
  const tieBreaker = db.dialect === "postgres" ? "sm.id" : "sm.rowid";
  const rows = await db.query<StudyMaterialQueryRow>(
    `SELECT sm.*,
       s.original_ref AS source_ref,
       (SELECT COUNT(*)
        FROM chunks c
        WHERE c.material_id = sm.id
           OR (c.material_id IS NULL AND c.source_id = sm.id)) AS live_chunk_count
     FROM study_materials sm
     LEFT JOIN sources s ON s.id = sm.id
     WHERE sm.subject_id = ?
     ORDER BY sm.created_at ASC, ${tieBreaker} ASC`,
    [subjectId]
  );

  const hasYoutube = rows.some((r) => r.source_type === "youtube");
  const videoMap = new Map<string, VideoWatchState>();
  if (hasYoutube) {
    for (const vs of await listVideoWatchStatesBySubject(subjectId)) {
      videoMap.set(vs.material_id, vs);
    }
  }

  return rows.map((row) =>
    mapStudyMaterialRow(row, videoMap.get(row.id) ?? null)
  );
}

export async function getMaterial(id: string): Promise<StudyMaterial | null> {
  const db = await getDbClient();
  const row =
    (await db.queryOne<StudyMaterialQueryRow>(
      `SELECT sm.*,
         s.original_ref AS source_ref,
         (SELECT COUNT(*)
          FROM chunks c
          WHERE c.material_id = sm.id
             OR (c.material_id IS NULL AND c.source_id = sm.id)) AS live_chunk_count
       FROM study_materials sm
       LEFT JOIN sources s ON s.id = sm.id
       WHERE sm.id = ?`,
      [id]
    )) ?? undefined;
  if (!row) return null;
  const videoProgress =
    row.source_type === "youtube" ? await getVideoWatchState(row.id) : null;
  return mapStudyMaterialRow(row, videoProgress);
}

export const INACTIVE_MATERIAL_AI_ERROR =
  "This study material is disabled in Study Material Manager. Enable it to use AI tools on it.";

export async function isChunkMaterialActive(chunk: {
  material_id?: string | null;
  source_id?: string | null;
}): Promise<boolean> {
  const matId = chunk.material_id || chunk.source_id;
  if (!matId) return true;
  const db = await getDbClient();
  const row =
    (await db.queryOne<{ is_active: number }>(
      "SELECT is_active FROM study_materials WHERE id = ?",
      [matId]
    )) ?? undefined;
  return row ? Boolean(row.is_active) : true;
}

export async function filterActiveChunksForSubject(
  subjectId: string,
  chunks: Chunk[]
): Promise<Chunk[]> {
  const db = await getDbClient();
  const inactiveRows = await db.query<{ id: string }>(
    "SELECT id FROM study_materials WHERE subject_id = ? AND is_active = 0",
    [subjectId]
  );
  if (inactiveRows.length === 0) return chunks;
  const inactiveIds = new Set(inactiveRows.map((r) => r.id));
  return chunks.filter((c) => {
    const matId = c.material_id || c.source_id;
    return !matId || !inactiveIds.has(matId);
  });
}

export async function getMaterialSource(
  materialId: string
): Promise<Source | null> {
  const db = await getDbClient();
  const row =
    (await db.queryOne<Source>("SELECT * FROM sources WHERE id = ?", [
      materialId,
    ])) ?? undefined;
  return row ?? null;
}

export async function updateMaterial(
  id: string,
  patch: {
    title?: string;
    is_active?: boolean | 0 | 1;
  }
): Promise<StudyMaterial | null> {
  const existing = await getMaterial(id);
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
  const db = await getDbClient();

  await db.transaction(async (tx) => {
    await tx.execute(
      `UPDATE study_materials
       SET title = ?, is_active = ?, updated_at = ?
       WHERE id = ?`,
      [nextTitle, nextActiveInt, ts, id]
    );

    if (patch.title !== undefined) {
      await tx.execute("UPDATE sources SET title = ? WHERE id = ?", [
        nextTitle,
        id,
      ]);
    }

    await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
      ts,
      existing.subject_id,
    ]);
  });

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

async function handleVideoBookmarksBeforeDelete(
  db: DbClient,
  params: {
    subjectId: string;
    materialId: string;
    materialTitle: string;
    keepUserAnnotations: boolean;
    ts: string;
  }
): Promise<void> {
  const { subjectId, materialId, materialTitle, keepUserAnnotations, ts } = params;
  if (keepUserAnnotations) {
    const bookmarks = await db.query<{
      timestamp_sec: number;
      label: string;
      note_markdown: string;
    }>(
      `SELECT timestamp_sec, label, note_markdown
       FROM video_bookmarks
       WHERE material_id = ?
       ORDER BY timestamp_sec ASC, created_at ASC`,
      [materialId]
    );

    if (bookmarks.length > 0) {
      const lines = bookmarks.map((b) => {
        const stamp = formatTimestamp(b.timestamp_sec);
        const note = b.note_markdown ? ` — ${b.note_markdown}` : "";
        return `- **[${stamp}] ${b.label}**${note}`;
      });
      const body = `### Preserved Video Bookmarks (${materialTitle})\n\n${lines.join("\n")}`;
      await db.execute(
        `INSERT INTO notes (id, subject_id, chunk_id, note_type, content_markdown, image_path, created_at, updated_at)
         VALUES (?, ?, NULL, 'manual', ?, NULL, ?, ?)`,
        [newId(), subjectId, body, ts, ts]
      );
    }
  }
  await db.execute("DELETE FROM video_bookmarks WHERE material_id = ?", [
    materialId,
  ]);
}

async function handleAnnotationsBeforeChunkDelete(
  db: DbClient,
  params: {
    subjectId: string;
    materialId: string;
    materialTitle: string;
    keepUserAnnotations: boolean;
    replacementChunks?: ReplacementChunkInput[];
  }
): Promise<{ orphanedNoteImages: string[] }> {
  const { subjectId, materialId, materialTitle, keepUserAnnotations } = params;
  const ts = nowIso();
  const chunkFilterSql = `(c.material_id = ? OR (c.material_id IS NULL AND c.source_id = ?))`;

  const chunkMetaRows = await db.query<ChunkMetaRow>(
    `SELECT c.id, c.chapter_title, c.topic_title, c.order_index
     FROM chunks c
     WHERE ${chunkFilterSql}`,
    [materialId, materialId]
  );

  if (chunkMetaRows.length === 0) {
    return { orphanedNoteImages: [] };
  }

  const chunkMetaMap = new Map(chunkMetaRows.map((c) => [c.id, c]));

  const chunkIdSubquery = `SELECT c.id FROM chunks c WHERE ${chunkFilterSql}`;

  if (!keepUserAnnotations) {
    const noteImageRows = await db.query<{ image_path: string }>(
      `SELECT image_path FROM notes
       WHERE chunk_id IN (${chunkIdSubquery}) AND image_path IS NOT NULL`,
      [materialId, materialId]
    );

    // highlights has no FK constraint on chunks, so remove them explicitly
    await db.execute(
      `DELETE FROM highlights WHERE chunk_id IN (${chunkIdSubquery})`,
      [materialId, materialId]
    );

    return {
      orphanedNoteImages: noteImageRows
        .map((r) => r.image_path)
        .filter(Boolean),
    };
  }

  // 1. Preserve notes: notes.chunk_id has ON DELETE CASCADE in SQLite, so unlink
  //    to subject-level notes BEFORE deleting chunks. Updating note_type = note_type
  //    also triggers notes_au so FTS5 search_index updates chunk_id = ''.
  await db.execute(
    `UPDATE notes
     SET chunk_id = NULL, note_type = note_type, updated_at = ?
     WHERE chunk_id IN (${chunkIdSubquery})`,
    [ts, materialId, materialId]
  );

  const insertPreservedNoteSql = `INSERT INTO notes (id, subject_id, chunk_id, note_type, content_markdown, image_path, created_at, updated_at)
     VALUES (?, ?, NULL, 'manual', ?, NULL, ?, ?)`;

  // 2. Preserve anomalies (anomalies.chunk_id is NOT NULL ON DELETE CASCADE)
  const anomalies = await db.query<AnomalyRow>(
    `SELECT * FROM anomalies WHERE chunk_id IN (${chunkIdSubquery}) ORDER BY created_at ASC`,
    [materialId, materialId]
  );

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
    await db.execute(insertPreservedNoteSql, [newId(), subjectId, body, ts, ts]);
  }

  // 3. Preserve doubts (doubts.chunk_id is NOT NULL ON DELETE CASCADE)
  const doubts = await db.query<DoubtRow>(
    `SELECT * FROM doubts WHERE chunk_id IN (${chunkIdSubquery}) ORDER BY created_at ASC`,
    [materialId, materialId]
  );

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
    await db.execute(insertPreservedNoteSql, [newId(), subjectId, body, ts, ts]);
  }

  // 4. Preserve highlights: re-anchor to matching replacement chunks when possible,
  //    or unlink (chunk_id = '') and record a preserved subject note for margin notes/quotes.
  const highlights = await db.query<HighlightDbRow>(
    `SELECT * FROM highlights WHERE chunk_id IN (${chunkIdSubquery}) ORDER BY created_at ASC`,
    [materialId, materialId]
  );

  const updateHighlightAnchorSql = `UPDATE highlights
     SET chunk_id = ?, start_offset = ?, end_offset = ?, updated_at = ?
     WHERE id = ?`;
  const unlinkHighlightSql = `UPDATE highlights SET chunk_id = '', updated_at = ? WHERE id = ?`;

  for (const h of highlights) {
    let reanchored = false;
    if (params.replacementChunks && params.replacementChunks.length > 0 && h.exact_text) {
      for (const nextChunk of params.replacementChunks) {
        const idx = nextChunk.content_markdown.indexOf(h.exact_text);
        if (idx !== -1) {
          await db.execute(updateHighlightAnchorSql, [
            nextChunk.id,
            idx,
            idx + h.exact_text.length,
            ts,
            h.id,
          ]);
          reanchored = true;
          break;
        }
      }
    }

    if (!reanchored) {
      await db.execute(unlinkHighlightSql, [ts, h.id]);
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
      await db.execute(insertPreservedNoteSql, [newId(), subjectId, body, ts, ts]);
    }
  }

  return { orphanedNoteImages: [] };
}

async function cleanupUploadFileIfUnused(
  relativePath: string | null | undefined
): Promise<void> {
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

  const db = await getDbClient();
  const stillReferenced = await db.queryOne(
    "SELECT 1 FROM sources WHERE original_ref = ? LIMIT 1",
    [relativePath]
  );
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

export async function replaceMaterialContent(
  input: ReplaceMaterialInput
): Promise<{
  material: StudyMaterial;
  replacedChunkIds: string[];
  newChunkIds: string[];
} | null> {
  const existing = await getMaterial(input.materialId);
  if (!existing) return null;

  const db = await getDbClient();
  const ts = nowIso();
  const existingSource = await getMaterialSource(input.materialId);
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

  await db.transaction(async (tx) => {
    const oldChunks = await tx.query<{ id: string; order_index: number }>(
      `SELECT id, order_index
       FROM chunks
       WHERE material_id = ? OR (material_id IS NULL AND source_id = ?)
       ORDER BY order_index ASC`,
      [input.materialId, input.materialId]
    );

    oldChunkIds = oldChunks.map((c) => c.id);
    const oldChunkSet = new Set(oldChunkIds);

    const subj =
      (await tx.queryOne<{ active_chunk_id: string | null }>(
        "SELECT active_chunk_id FROM subjects WHERE id = ?",
        [existing.subject_id]
      )) ?? undefined;

    // Ensure sources row exists so chunks.source_id FK is always satisfied
    if (existingSource) {
      await tx.execute(
        `UPDATE sources
         SET title = ?, source_type = ?, original_ref = ?, raw_text = ?
         WHERE id = ?`,
        [
          input.title,
          input.sourceType,
          input.originalRef,
          input.rawText,
          input.materialId,
        ]
      );
    } else {
      await tx.execute(
        `INSERT INTO sources (id, subject_id, title, source_type, original_ref, raw_text, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          input.materialId,
          existing.subject_id,
          input.title,
          input.sourceType,
          input.originalRef,
          input.rawText,
          existing.created_at || ts,
        ]
      );
    }

    const annotationRes = await handleAnnotationsBeforeChunkDelete(tx, {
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
      await handleVideoBookmarksBeforeDelete(tx, {
        subjectId: existing.subject_id,
        materialId: input.materialId,
        materialTitle: existing.title,
        keepUserAnnotations: input.keepUserAnnotations,
        ts,
      });
    }

    // Delete old chunks belonging to this material
    await tx.execute(
      `DELETE FROM chunks
       WHERE material_id = ? OR (material_id IS NULL AND source_id = ?)`,
      [input.materialId, input.materialId]
    );

    // Determine starting order_index: preserve relative position if chunks existed
    let startOrder = 0;
    if (oldChunks.length > 0) {
      const minOldOrder = oldChunks[0].order_index;
      const maxOldOrder = oldChunks[oldChunks.length - 1].order_index;
      const delta = replacementChunks.length - oldChunks.length;
      if (delta !== 0) {
        await tx.execute(
          `UPDATE chunks
           SET order_index = order_index + ?
           WHERE subject_id = ? AND order_index > ?`,
          [delta, existing.subject_id, maxOldOrder]
        );
      }
      startOrder = minOldOrder;
    } else {
      const maxRow = await tx.queryOne<{ max_idx: number }>(
        "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM chunks WHERE subject_id = ?",
        [existing.subject_id]
      );
      startOrder = Number(maxRow?.max_idx ?? -1) + 1;
    }

    const insertChunkSql = `INSERT INTO chunks (
         id, subject_id, source_id, material_id, chapter_title, topic_title,
         order_index, content_markdown, status, scroll_progress, last_read_at,
         media_start_sec, media_end_sec
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unopened', 0, NULL, ?, ?)`;

    let orderIdx = startOrder;
    for (const ch of replacementChunks) {
      await tx.execute(insertChunkSql, [
        ch.id,
        existing.subject_id,
        input.materialId,
        input.materialId,
        ch.chapter_title,
        ch.topic_title,
        orderIdx++,
        ch.content_markdown,
        ch.media_start_sec ?? null,
        ch.media_end_sec ?? null,
      ]);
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
        await tx.execute(
          `UPDATE video_watch_states
           SET video_url = ?, duration_sec = CASE WHEN duration_sec <= 0 THEN ? ELSE duration_sec END, updated_at = ?
           WHERE material_id = ?`,
          [input.originalRef, dur, ts, input.materialId]
        );
      } else {
        await tx.execute(
          "DELETE FROM video_watch_states WHERE material_id = ?",
          [input.materialId]
        );
        await tx.execute(
          `INSERT INTO video_watch_states (
            material_id, subject_id, video_id, video_url, duration_sec,
            last_position_sec, max_position_sec, watched_ranges_json,
            watched_seconds, watch_percent, completed, playback_rate,
            last_watched_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 0, 0, '[]', 0, 0, 0, 1.0, NULL, ?)`,
          [
            input.materialId,
            existing.subject_id,
            vid,
            input.originalRef,
            dur,
            ts,
          ]
        );
      }
    } else {
      await tx.execute(
        "DELETE FROM video_watch_states WHERE material_id = ?",
        [input.materialId]
      );
    }

    // Update study_materials metadata
    await tx.execute(
      `UPDATE study_materials
       SET title = ?, source_type = ?, file_name = ?, chunk_count = ?,
           language_mode = ?, encoding_status = ?, updated_at = ?
       WHERE id = ?`,
      [
        input.title,
        input.sourceType,
        input.fileName,
        replacementChunks.length,
        input.languageMode,
        input.encodingStatus,
        ts,
        input.materialId,
      ]
    );

    // Update active_chunk_id if it pointed to one of the replaced chunks
    if (subj?.active_chunk_id && oldChunkSet.has(subj.active_chunk_id)) {
      const nextActive = replacementChunks[0]?.id ?? null;
      await tx.execute(
        "UPDATE subjects SET active_chunk_id = ?, updated_at = ? WHERE id = ?",
        [nextActive, ts, existing.subject_id]
      );
    } else if (subj && !subj.active_chunk_id && replacementChunks.length > 0) {
      await tx.execute(
        "UPDATE subjects SET active_chunk_id = ?, updated_at = ? WHERE id = ?",
        [replacementChunks[0].id, ts, existing.subject_id]
      );
    } else {
      await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
        ts,
        existing.subject_id,
      ]);
    }
  });

  // Post-commit filesystem cleanup
  cleanupAudioFilesForChunks(oldChunkIds);
  if (oldOriginalRef && oldOriginalRef !== input.originalRef) {
    await cleanupUploadFileIfUnused(oldOriginalRef);
  }
  if (!input.keepUserAnnotations) {
    cleanupNoteImages(orphanedNoteImages);
  }

  return {
    material: (await getMaterial(input.materialId))!,
    replacedChunkIds: oldChunkIds,
    newChunkIds: replacementChunks.map((c) => c.id),
  };
}

export async function deleteMaterial(
  id: string,
  keepUserAnnotations = true
): Promise<{ deleted: boolean; deletedChunkIds: string[] } | null> {
  const existing = await getMaterial(id);
  if (!existing) return null;

  const db = await getDbClient();
  const ts = nowIso();
  const existingSource = await getMaterialSource(id);

  let chunkIds: string[] = [];
  let orphanedNoteImages: string[] = [];
  let orphanedMediaPaths: string[] = [];
  let affectedCaThreadIds: string[] = [];

  await db.transaction(async (tx) => {
    const chunkRows = await tx.query<{ id: string }>(
      `SELECT id
       FROM chunks
       WHERE material_id = ? OR (material_id IS NULL AND source_id = ?)`,
      [id, id]
    );
    chunkIds = chunkRows.map((c) => c.id);
    const chunkSet = new Set(chunkIds);

    const caSourceRows = await tx.query<{ id: string }>(
      "SELECT id FROM ca_sources WHERE material_id = ?",
      [id]
    );
    const caSourceIds = caSourceRows.map((r) => r.id);

    const threadIdSet = new Set<string>();
    if (caSourceIds.length > 0) {
      const ph = caSourceIds.map(() => "?").join(",");
      const tRows = await tx.query<{ issue_thread_id: string }>(
        `SELECT DISTINCT issue_thread_id FROM ca_entries WHERE ca_source_id IN (${ph}) AND issue_thread_id IS NOT NULL`,
        caSourceIds
      );
      for (const r of tRows) threadIdSet.add(r.issue_thread_id);
      await tx.execute(
        `DELETE FROM ca_entries WHERE ca_source_id IN (${ph})`,
        caSourceIds
      );
      await tx.execute("DELETE FROM ca_sources WHERE material_id = ?", [id]);
    }
    if (chunkIds.length > 0) {
      const phChunks = chunkIds.map(() => "?").join(",");
      const tRows2 = await tx.query<{ issue_thread_id: string }>(
        `SELECT DISTINCT issue_thread_id FROM ca_entries WHERE chunk_id IN (${phChunks}) AND issue_thread_id IS NOT NULL`,
        chunkIds
      );
      for (const r of tRows2) threadIdSet.add(r.issue_thread_id);
      await tx.execute(
        `DELETE FROM ca_entries WHERE chunk_id IN (${phChunks})`,
        chunkIds
      );
    }
    affectedCaThreadIds = Array.from(threadIdSet);

    const mediaRows = await tx.query<{ file_path: string }>(
      "SELECT file_path FROM media_assets WHERE material_id = ?",
      [id]
    );
    orphanedMediaPaths = mediaRows.map((r) => r.file_path);

    const annotationRes = await handleAnnotationsBeforeChunkDelete(tx, {
      subjectId: existing.subject_id,
      materialId: id,
      materialTitle: existing.title,
      keepUserAnnotations,
    });
    orphanedNoteImages = annotationRes.orphanedNoteImages;

    await handleVideoBookmarksBeforeDelete(tx, {
      subjectId: existing.subject_id,
      materialId: id,
      materialTitle: existing.title,
      keepUserAnnotations,
      ts,
    });
    await tx.execute("DELETE FROM media_assets WHERE material_id = ?", [id]);
    await tx.execute(
      "DELETE FROM notebook_source_links WHERE entity_type = 'material' AND entity_id = ?",
      [id]
    );
    await tx.execute("DELETE FROM video_watch_states WHERE material_id = ?", [
      id,
    ]);
    await tx.execute("DELETE FROM objective_items WHERE material_id = ?", [id]);

    const subj =
      (await tx.queryOne<{ active_chunk_id: string | null }>(
        "SELECT active_chunk_id FROM subjects WHERE id = ?",
        [existing.subject_id]
      )) ?? undefined;

    // Delete material chunks explicitly (covers chunks linked by material_id or source_id)
    await tx.execute(
      `DELETE FROM chunks
       WHERE material_id = ? OR (material_id IS NULL AND source_id = ?)`,
      [id, id]
    );

    // Delete matching sources row if present
    await tx.execute("DELETE FROM sources WHERE id = ?", [id]);

    // Delete study_materials row
    await tx.execute("DELETE FROM study_materials WHERE id = ?", [id]);

    // Update subjects.active_chunk_id if it pointed to a deleted chunk
    if (subj?.active_chunk_id && chunkSet.has(subj.active_chunk_id)) {
      const nextChunk =
        (await tx.queryOne<{ id: string }>(
          `SELECT id FROM chunks WHERE subject_id = ? ORDER BY order_index ASC LIMIT 1`,
          [existing.subject_id]
        )) ?? undefined;
      await tx.execute(
        "UPDATE subjects SET active_chunk_id = ?, updated_at = ? WHERE id = ?",
        [nextChunk?.id ?? null, ts, existing.subject_id]
      );
    } else {
      await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
        ts,
        existing.subject_id,
      ]);
    }
  });

  for (const tid of affectedCaThreadIds) {
    try {
      await recomputeIssueThreadStats(tid);
      await db.execute(
        "DELETE FROM ca_issue_threads WHERE id = ? AND entry_count <= 0",
        [tid]
      );
    } catch {
      // Ignore thread stats cleanup failures
    }
  }

  // Post-commit filesystem cleanup
  cleanupAudioFilesForChunks(chunkIds);
  await cleanupUploadFileIfUnused(existingSource?.original_ref);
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
