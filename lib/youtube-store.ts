import { newId, nowIso } from "@/lib/db";
import { getDbClient, type DbClient } from "@/lib/db/client";
import type { Chunk, ChunkStatus } from "@/lib/types";
import type {
  VideoBookmark,
  VideoWatchRange,
  VideoWatchState,
} from "@/types/study-studio-v5";
import {
  buildYoutubeWatchUrl,
  computeWatchPercent,
  computeWatchedSeconds,
  extractYoutubeVideoId,
  mergeWatchedIntervals,
} from "@/lib/youtube";

export class YoutubeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "YoutubeValidationError";
  }
}

interface VideoWatchStateRow {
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
}

interface VideoBookmarkRow {
  id: string;
  material_id: string;
  subject_id: string;
  chunk_id: string | null;
  timestamp_sec: number;
  label: string;
  note_markdown: string;
  created_at: string;
}

interface MaterialLookupRow {
  material_id: string;
  subject_id: string;
  source_type: string;
  ref: string;
  created_at: string | null;
}

function parseWatchedRangesJson(raw: string | null | undefined): VideoWatchRange[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ranges: VideoWatchRange[] = [];
    for (const item of parsed) {
      if (
        Array.isArray(item) &&
        item.length >= 2 &&
        typeof item[0] === "number" &&
        typeof item[1] === "number" &&
        Number.isFinite(item[0]) &&
        Number.isFinite(item[1])
      ) {
        const start = Math.max(0, item[0]);
        const end = Math.max(0, item[1]);
        if (end > start) {
          ranges.push([start, end]);
        }
      }
    }
    return ranges;
  } catch {
    return [];
  }
}

function mapWatchStateRow(row: VideoWatchStateRow): VideoWatchState {
  return {
    material_id: row.material_id,
    subject_id: row.subject_id,
    video_id: row.video_id,
    video_url: row.video_url,
    duration_sec: Number(row.duration_sec ?? 0),
    last_position_sec: Number(row.last_position_sec ?? 0),
    max_position_sec: Number(row.max_position_sec ?? 0),
    watched_ranges: parseWatchedRangesJson(row.watched_ranges_json),
    watched_seconds: Number(row.watched_seconds ?? 0),
    watch_percent: Number(row.watch_percent ?? 0),
    completed: Boolean(row.completed),
    playback_rate: Number(row.playback_rate ?? 1),
    last_watched_at: row.last_watched_at ?? null,
    updated_at: row.updated_at,
  };
}

function mapBookmarkRow(row: VideoBookmarkRow): VideoBookmark {
  return {
    id: row.id,
    material_id: row.material_id,
    subject_id: row.subject_id,
    chunk_id: row.chunk_id ?? null,
    timestamp_sec: Number(row.timestamp_sec ?? 0),
    label: row.label,
    note_markdown: row.note_markdown ?? "",
    created_at: row.created_at,
  };
}

async function findYoutubeMaterialSource(
  materialId: string,
  dbClient?: DbClient
): Promise<MaterialLookupRow | null> {
  const db = dbClient ?? (await getDbClient());
  const fromMaterial =
    (await db.queryOne<MaterialLookupRow>(
      `SELECT sm.id AS material_id,
              sm.subject_id,
              sm.source_type,
              COALESCE(s.original_ref, sm.file_name, '') AS ref,
              sm.created_at
       FROM study_materials sm
       LEFT JOIN sources s ON s.id = sm.id
       WHERE sm.id = ?`,
      [materialId]
    )) ?? undefined;

  if (fromMaterial) {
    return fromMaterial.source_type === "youtube" ? fromMaterial : null;
  }

  const fromSource =
    (await db.queryOne<MaterialLookupRow>(
      `SELECT id AS material_id,
              subject_id,
              source_type,
              original_ref AS ref,
              created_at
       FROM sources
       WHERE id = ?`,
      [materialId]
    )) ?? undefined;

  if (fromSource && fromSource.source_type === "youtube") {
    return fromSource;
  }
  return null;
}

async function ensureWatchStateRow(
  materialId: string,
  dbClient?: DbClient
): Promise<VideoWatchStateRow | null> {
  const db = dbClient ?? (await getDbClient());
  const existing =
    (await db.queryOne<VideoWatchStateRow>(
      "SELECT * FROM video_watch_states WHERE material_id = ?",
      [materialId]
    )) ?? undefined;
  if (existing) return existing;

  const mat = await findYoutubeMaterialSource(materialId, db);
  if (!mat) return null;

  const videoId = extractYoutubeVideoId(mat.ref) || "";
  const videoUrl =
    mat.ref.trim() || (videoId ? buildYoutubeWatchUrl(videoId) : "");
  const ts = mat.created_at || nowIso();

  await db.execute(
    `INSERT OR IGNORE INTO video_watch_states (
      material_id, subject_id, video_id, video_url, duration_sec,
      last_position_sec, max_position_sec, watched_ranges_json,
      watched_seconds, watch_percent, completed, playback_rate,
      last_watched_at, updated_at
    ) VALUES (?, ?, ?, ?, 0, 0, 0, '[]', 0, 0, 0, 1.0, NULL, ?)`,
    [mat.material_id, mat.subject_id, videoId, videoUrl, ts]
  );

  const created =
    (await db.queryOne<VideoWatchStateRow>(
      "SELECT * FROM video_watch_states WHERE material_id = ?",
      [materialId]
    )) ?? undefined;
  return created ?? null;
}

function isRangeCoveredByWatchedIntervals(
  ranges: VideoWatchRange[],
  startSec: number,
  endSec: number
): boolean {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
    return false;
  }
  const span = endSec - startSec;
  let covered = 0;
  for (const [rStart, rEnd] of ranges) {
    const overlap = Math.min(rEnd, endSec) - Math.max(rStart, startSec);
    if (overlap > 0) {
      covered += overlap;
    }
  }
  return covered / span >= 0.9;
}

export async function getVideoWatchState(
  materialId: string
): Promise<VideoWatchState | null> {
  const row = await ensureWatchStateRow(materialId);
  return row ? mapWatchStateRow(row) : null;
}

export async function listVideoWatchStatesBySubject(
  subjectId: string
): Promise<VideoWatchState[]> {
  const db = await getDbClient();
  const ytMaterials = await db.query<{ material_id: string }>(
    `SELECT sm.id AS material_id
     FROM study_materials sm
     WHERE sm.subject_id = ? AND sm.source_type = 'youtube'
       AND NOT EXISTS (SELECT 1 FROM video_watch_states v WHERE v.material_id = sm.id)`,
    [subjectId]
  );

  for (const item of ytMaterials) {
    await ensureWatchStateRow(item.material_id, db);
  }

  const rows = await db.query<VideoWatchStateRow>(
    `SELECT *
     FROM video_watch_states
     WHERE subject_id = ?
     ORDER BY COALESCE(last_watched_at, updated_at) DESC, updated_at DESC`,
    [subjectId]
  );

  return rows.map(mapWatchStateRow);
}

export interface UpsertVideoWatchProgressInput {
  materialId: string;
  durationSec?: number;
  lastPositionSec?: number;
  watchedSegment?: VideoWatchRange | null;
  playbackRate?: number;
  completed?: boolean;
  activeChunkId?: string | null;
}

export interface UpsertVideoWatchProgressResult {
  watchState: VideoWatchState;
  updatedChunk?: Chunk;
}

export async function upsertVideoWatchProgressWithResult(
  input: UpsertVideoWatchProgressInput
): Promise<UpsertVideoWatchProgressResult | null> {
  const db = await getDbClient();

  return db.transaction(async (tx): Promise<UpsertVideoWatchProgressResult | null> => {
    const existing = await ensureWatchStateRow(input.materialId, tx);
    if (!existing) return null;

    const ts = nowIso();

    const nextDuration =
      input.durationSec !== undefined &&
      Number.isFinite(input.durationSec) &&
      input.durationSec > 0
        ? input.durationSec
        : Number(existing.duration_sec ?? 0);

    let nextLastPos = Number(existing.last_position_sec ?? 0);
    if (
      input.lastPositionSec !== undefined &&
      Number.isFinite(input.lastPositionSec) &&
      input.lastPositionSec >= 0
    ) {
      nextLastPos =
        nextDuration > 0
          ? Math.min(nextDuration, Math.max(0, input.lastPositionSec))
          : Math.max(0, input.lastPositionSec);
    }

    const nextMaxPos = Math.max(Number(existing.max_position_sec ?? 0), nextLastPos);

    const existingRanges = parseWatchedRangesJson(existing.watched_ranges_json);
    const nextRanges =
      input.watchedSegment !== undefined && input.watchedSegment !== null
        ? mergeWatchedIntervals(existingRanges, input.watchedSegment)
        : mergeWatchedIntervals(existingRanges, [0, 0]);

    const nextWatchedSec = computeWatchedSeconds(
      nextRanges,
      nextDuration > 0 ? nextDuration : undefined
    );
    const nextPercent = computeWatchPercent(nextWatchedSec, nextDuration);
    const nextCompleted =
      input.completed === true ||
      nextPercent >= 90 ||
      (input.completed !== false && Boolean(existing.completed));

    const nextPlaybackRate =
      input.playbackRate !== undefined &&
      Number.isFinite(input.playbackRate) &&
      input.playbackRate >= 0.25 &&
      input.playbackRate <= 4
        ? input.playbackRate
        : Number(existing.playback_rate ?? 1);

    await tx.execute(
      `UPDATE video_watch_states
       SET duration_sec = ?,
           last_position_sec = ?,
           max_position_sec = ?,
           watched_ranges_json = ?,
           watched_seconds = ?,
           watch_percent = ?,
           completed = ?,
           playback_rate = ?,
           last_watched_at = ?,
           updated_at = ?
       WHERE material_id = ?`,
      [
        nextDuration,
        nextLastPos,
        nextMaxPos,
        JSON.stringify(nextRanges),
        nextWatchedSec,
        nextPercent,
        nextCompleted ? 1 : 0,
        nextPlaybackRate,
        ts,
        ts,
        input.materialId,
      ]
    );

    await tx.execute(
      "UPDATE subjects SET last_studied_at = ?, updated_at = ? WHERE id = ?",
      [ts, ts, existing.subject_id]
    );

    let updatedChunk: Chunk | undefined;
    if (input.activeChunkId) {
      const chunk =
        (await tx.queryOne<Chunk>(
          `SELECT c.*, s.title AS source_title, s.source_type AS source_type
           FROM chunks c
           JOIN sources s ON s.id = c.source_id
           WHERE c.id = ?`,
          [input.activeChunkId]
        )) ?? undefined;

      const belongsToMaterial =
        chunk &&
        chunk.subject_id === existing.subject_id &&
        (chunk.material_id === input.materialId ||
          chunk.source_id === input.materialId);

      const playbackStarted =
        (input.lastPositionSec !== undefined
          ? input.lastPositionSec > 0
          : nextLastPos > 0) || nextWatchedSec > 0;

      if (chunk && belongsToMaterial && playbackStarted) {
        let nextStatus: ChunkStatus = chunk.status;

        if (nextStatus === "unopened") {
          nextStatus = "in_progress";
        }

        if (nextStatus === "in_progress") {
          const hasStart =
            typeof chunk.media_start_sec === "number" &&
            Number.isFinite(chunk.media_start_sec);
          const hasEnd =
            typeof chunk.media_end_sec === "number" &&
            Number.isFinite(chunk.media_end_sec);

          let chunkCovered = false;
          if (hasStart && hasEnd && chunk.media_end_sec! > chunk.media_start_sec!) {
            chunkCovered = isRangeCoveredByWatchedIntervals(
              nextRanges,
              chunk.media_start_sec!,
              chunk.media_end_sec!
            );
          } else if (
            hasStart &&
            !hasEnd &&
            nextDuration > chunk.media_start_sec!
          ) {
            chunkCovered = isRangeCoveredByWatchedIntervals(
              nextRanges,
              chunk.media_start_sec!,
              nextDuration
            );
          } else if (!hasStart && !hasEnd) {
            chunkCovered = nextPercent >= 90;
          }

          if (chunkCovered) {
            nextStatus = "supposedly_consumed";
          }
        }

        // Never auto-promote a chunk to `verified` from passive watching.
        if (nextStatus !== chunk.status && nextStatus !== "verified") {
          await tx.execute(
            "UPDATE chunks SET status = ?, last_read_at = ? WHERE id = ?",
            [nextStatus, ts, chunk.id]
          );
          updatedChunk = {
            ...chunk,
            status: nextStatus,
            last_read_at: ts,
          };
        }
      }
    }

    const updatedRow = (await tx.queryOne<VideoWatchStateRow>(
      "SELECT * FROM video_watch_states WHERE material_id = ?",
      [input.materialId]
    ))!;

    return {
      watchState: mapWatchStateRow(updatedRow),
      ...(updatedChunk ? { updatedChunk } : {}),
    };
  });
}

export async function upsertVideoWatchProgress(
  input: UpsertVideoWatchProgressInput
): Promise<VideoWatchState | null> {
  return (await upsertVideoWatchProgressWithResult(input))?.watchState ?? null;
}

export async function listVideoBookmarks(
  materialId: string
): Promise<VideoBookmark[]> {
  const db = await getDbClient();
  const rows = await db.query<VideoBookmarkRow>(
    `SELECT *
     FROM video_bookmarks
     WHERE material_id = ?
     ORDER BY timestamp_sec ASC, created_at ASC`,
    [materialId]
  );

  return rows.map(mapBookmarkRow);
}

export async function listVideoBookmarksBySubject(
  subjectId: string
): Promise<VideoBookmark[]> {
  const db = await getDbClient();
  const rows = await db.query<VideoBookmarkRow>(
    `SELECT *
     FROM video_bookmarks
     WHERE subject_id = ?
     ORDER BY timestamp_sec ASC, created_at ASC`,
    [subjectId]
  );

  return rows.map(mapBookmarkRow);
}

export async function createVideoBookmark(input: {
  materialId: string;
  chunkId?: string | null;
  timestampSec: number;
  label: string;
  noteMarkdown?: string;
}): Promise<VideoBookmark | null> {
  const db = await getDbClient();

  if (
    typeof input.timestampSec !== "number" ||
    !Number.isFinite(input.timestampSec) ||
    input.timestampSec < 0
  ) {
    throw new YoutubeValidationError(
      "timestampSec must be a finite number >= 0."
    );
  }

  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label) {
    throw new YoutubeValidationError("Bookmark label is required.");
  }

  const noteMarkdown =
    typeof input.noteMarkdown === "string" ? input.noteMarkdown.trim() : "";

  // Resolve subject_id from study_materials, sources, or video_watch_states
  const matRow =
    (await db.queryOne<{ subject_id: string }>(
      `SELECT subject_id FROM study_materials WHERE id = ?
       UNION ALL
       SELECT subject_id FROM sources WHERE id = ?
       UNION ALL
       SELECT subject_id FROM video_watch_states WHERE material_id = ?
       LIMIT 1`,
      [input.materialId, input.materialId, input.materialId]
    )) ?? undefined;

  if (!matRow) return null;

  let resolvedChunkId: string | null = null;
  if (input.chunkId) {
    const chunkRow =
      (await db.queryOne<{ id: string; subject_id: string }>(
        "SELECT id, subject_id FROM chunks WHERE id = ?",
        [input.chunkId]
      )) ?? undefined;
    if (!chunkRow || chunkRow.subject_id !== matRow.subject_id) {
      throw new YoutubeValidationError(
        "chunkId does not belong to this study material's subject."
      );
    }
    resolvedChunkId = chunkRow.id;
  }

  const id = newId();
  const ts = nowIso();
  const roundedTimestamp = Math.round(input.timestampSec * 1000) / 1000;

  await db.execute(
    `INSERT INTO video_bookmarks (
      id, material_id, subject_id, chunk_id, timestamp_sec, label, note_markdown, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.materialId,
      matRow.subject_id,
      resolvedChunkId,
      roundedTimestamp,
      label,
      noteMarkdown,
      ts,
    ]
  );

  const created = (await db.queryOne<VideoBookmarkRow>(
    "SELECT * FROM video_bookmarks WHERE id = ?",
    [id]
  ))!;

  return mapBookmarkRow(created);
}

export async function deleteVideoBookmark(bookmarkId: string): Promise<boolean> {
  const db = await getDbClient();
  const res = await db.execute("DELETE FROM video_bookmarks WHERE id = ?", [
    bookmarkId,
  ]);
  return res.changes > 0;
}
