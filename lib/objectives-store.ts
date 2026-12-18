import { newId, nowIso } from "@/lib/db";
import { getDbClient, type DbClient } from "@/lib/db/client";
import { isValidBloomLevel } from "@/lib/domains";
import type { DraftObjectiveMilestone } from "@/lib/ai/provider";
import type {
  BloomLevel,
  Chunk,
  ChunkStatus,
  SyllabusBlueprint,
  SyllabusQuestionFormat,
} from "@/lib/types";
import type {
  ObjectiveItem,
  ObjectiveItemType,
  ObjectiveStatus,
  ObjectiveWithMetrics,
  VideoWatchRange,
  VideoWatchState,
} from "@/types/study-studio-v5";

export class ObjectiveValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ObjectiveValidationError";
  }
}

export class ObjectiveNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ObjectiveNotFoundError";
  }
}

const VALID_OBJECTIVE_STATUSES = new Set<ObjectiveStatus>([
  "planned",
  "in_progress",
  "mastered",
  "needs_revisit",
]);

const VALID_ITEM_TYPES = new Set<ObjectiveItemType>([
  "chunk",
  "material",
  "video_segment",
]);

export function isValidObjectiveStatus(
  value: unknown
): value is ObjectiveStatus {
  return (
    typeof value === "string" &&
    VALID_OBJECTIVE_STATUSES.has(value as ObjectiveStatus)
  );
}

export function isValidObjectiveItemType(
  value: unknown
): value is ObjectiveItemType {
  return (
    typeof value === "string" &&
    VALID_ITEM_TYPES.has(value as ObjectiveItemType)
  );
}

interface ObjectiveRow {
  id: string;
  subject_id: string;
  parent_id: string | null;
  title: string;
  description: string;
  target_bloom_level: BloomLevel;
  order_index: number;
  status: ObjectiveStatus;
  target_date: string | null;
  weight_marks?: number | null;
  question_format?: SyllabusQuestionFormat | null;
  created_at: string;
  updated_at: string;
}

interface ObjectiveItemQueryRow {
  id: string;
  objective_id: string;
  item_type: ObjectiveItemType;
  chunk_id: string | null;
  material_id: string | null;
  start_sec: number | null;
  end_sec: number | null;
  order_index: number;
  created_at: string;
  chunk_topic_title: string | null;
  chunk_chapter_title: string | null;
  chunk_status: ChunkStatus | null;
  material_title: string | null;
  material_source_type: string | null;
}

interface VideoWatchRow {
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

export interface CreateObjectiveItemInput {
  item_type: ObjectiveItemType;
  chunk_id?: string | null;
  material_id?: string | null;
  start_sec?: number | null;
  end_sec?: number | null;
}

export interface CreateObjectiveInput {
  subject_id: string;
  title: string;
  description?: string;
  target_bloom_level?: BloomLevel;
  status?: ObjectiveStatus;
  parent_id?: string | null;
  target_date?: string | null;
  weight_marks?: number | null;
  question_format?: SyllabusQuestionFormat | null;
  order_index?: number;
  items?: CreateObjectiveItemInput[];
}

export interface UpdateObjectiveInput {
  title?: string;
  description?: string;
  target_bloom_level?: BloomLevel;
  status?: ObjectiveStatus;
  parent_id?: string | null;
  target_date?: string | null;
  weight_marks?: number | null;
  question_format?: SyllabusQuestionFormat | null;
  order_index?: number;
}

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

function mapObjectiveItemRow(row: ObjectiveItemQueryRow): ObjectiveItem {
  return {
    id: row.id,
    objective_id: row.objective_id,
    item_type: row.item_type,
    chunk_id: row.chunk_id ?? null,
    material_id: row.material_id ?? null,
    start_sec: row.start_sec ?? null,
    end_sec: row.end_sec ?? null,
    order_index: row.order_index,
    created_at: row.created_at,
    ...(row.chunk_topic_title
      ? { chunk_topic_title: row.chunk_topic_title }
      : {}),
    ...(row.chunk_chapter_title
      ? { chunk_chapter_title: row.chunk_chapter_title }
      : {}),
    ...(row.chunk_status ? { chunk_status: row.chunk_status } : {}),
    ...(row.material_title ? { material_title: row.material_title } : {}),
    ...(row.material_source_type
      ? { material_source_type: row.material_source_type }
      : {}),
  };
}

function parseWatchedRanges(rawJson: string): VideoWatchRange[] {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!Array.isArray(parsed)) return [];
    const ranges: VideoWatchRange[] = [];
    for (const entry of parsed) {
      if (
        Array.isArray(entry) &&
        entry.length >= 2 &&
        typeof entry[0] === "number" &&
        typeof entry[1] === "number" &&
        Number.isFinite(entry[0]) &&
        Number.isFinite(entry[1])
      ) {
        const start = Math.max(0, entry[0]);
        const end = Math.max(start, entry[1]);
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

function mapVideoWatchRow(row: VideoWatchRow): VideoWatchState {
  return {
    material_id: row.material_id,
    subject_id: row.subject_id,
    video_id: row.video_id,
    video_url: row.video_url,
    duration_sec: Number(row.duration_sec) || 0,
    last_position_sec: Number(row.last_position_sec) || 0,
    max_position_sec: Number(row.max_position_sec) || 0,
    watched_ranges: parseWatchedRanges(row.watched_ranges_json),
    watched_seconds: Number(row.watched_seconds) || 0,
    watch_percent: Number(row.watch_percent) || 0,
    completed: Boolean(row.completed),
    playback_rate: Number(row.playback_rate) || 1,
    last_watched_at: row.last_watched_at ?? null,
    updated_at: row.updated_at,
  };
}

function mergeRanges(ranges: VideoWatchRange[]): VideoWatchRange[] {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: VideoWatchRange[] = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const [curStart, curEnd] = sorted[i];
    if (curStart <= prev[1]) {
      prev[1] = Math.max(prev[1], curEnd);
    } else {
      merged.push([curStart, curEnd]);
    }
  }
  return merged;
}

function intervalsOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number
): boolean {
  if (aEnd > aStart && bEnd > bStart) {
    return aStart < bEnd && aEnd > bStart;
  }
  return aStart <= bEnd && aEnd >= bStart;
}

function chunkReadingFraction(chunk: Chunk): number {
  switch (chunk.status) {
    case "verified":
    case "supposedly_consumed":
      return 1;
    case "needs_review":
      return Math.max(0.5, Math.min(0.95, clamp01(chunk.scroll_progress)));
    case "in_progress":
      return Math.max(0.1, Math.min(0.95, clamp01(chunk.scroll_progress)));
    default:
      return clamp01(chunk.scroll_progress);
  }
}

function computeSegmentWatchFraction(
  watchState: VideoWatchState | undefined,
  startSec: number | null,
  endSec: number | null
): number | null {
  if (!watchState) return null;
  if (watchState.completed) return 1;

  const segStart = Math.max(0, startSec ?? 0);
  const segEnd =
    endSec !== null && endSec > segStart
      ? endSec
      : watchState.duration_sec > segStart
        ? watchState.duration_sec
        : null;

  if (segEnd === null || segEnd <= segStart) {
    return clamp01(watchState.watch_percent / 100);
  }

  const segDuration = segEnd - segStart;
  const merged = mergeRanges(watchState.watched_ranges);
  if (merged.length > 0) {
    let covered = 0;
    for (const [rStart, rEnd] of merged) {
      const lo = Math.max(segStart, rStart);
      const hi = Math.min(segEnd, rEnd);
      if (hi > lo) covered += hi - lo;
    }
    return clamp01(covered / segDuration);
  }

  if (watchState.max_position_sec > segStart) {
    return clamp01((watchState.max_position_sec - segStart) / segDuration);
  }
  return 0;
}

async function getItemQueryRowsForSubject(
  db: DbClient,
  subjectId: string
): Promise<ObjectiveItemQueryRow[]> {
  return db.query<ObjectiveItemQueryRow>(
    `SELECT oi.*,
      c.topic_title AS chunk_topic_title,
      c.chapter_title AS chunk_chapter_title,
      c.status AS chunk_status,
      sm.title AS material_title,
      sm.source_type AS material_source_type
     FROM objective_items oi
     JOIN subject_objectives so ON so.id = oi.objective_id
     LEFT JOIN chunks c ON c.id = oi.chunk_id
     LEFT JOIN study_materials sm ON sm.id = COALESCE(oi.material_id, c.material_id, c.source_id)
     WHERE so.subject_id = ?
     ORDER BY oi.order_index ASC, oi.created_at ASC`,
    [subjectId]
  );
}

async function getSingleItemQueryRow(
  db: DbClient,
  itemId: string
): Promise<ObjectiveItemQueryRow | undefined> {
  return (
    (await db.queryOne<ObjectiveItemQueryRow>(
      `SELECT oi.*,
        c.topic_title AS chunk_topic_title,
        c.chapter_title AS chunk_chapter_title,
        c.status AS chunk_status,
        sm.title AS material_title,
        sm.source_type AS material_source_type
       FROM objective_items oi
       LEFT JOIN chunks c ON c.id = oi.chunk_id
       LEFT JOIN study_materials sm ON sm.id = COALESCE(oi.material_id, c.material_id, c.source_id)
       WHERE oi.id = ?`,
      [itemId]
    )) ?? undefined
  );
}

export async function listObjectivesWithMetrics(
  subjectId: string
): Promise<ObjectiveWithMetrics[]> {
  const db = await getDbClient();

  const objectiveRows = await db.query<ObjectiveRow>(
    `SELECT * FROM subject_objectives
     WHERE subject_id = ?
     ORDER BY order_index ASC, created_at ASC`,
    [subjectId]
  );

  if (objectiveRows.length === 0) {
    return [];
  }

  const itemRows = await getItemQueryRowsForSubject(db, subjectId);
  const itemsByObjective = new Map<string, ObjectiveItem[]>();
  for (const row of itemRows) {
    const list = itemsByObjective.get(row.objective_id) ?? [];
    list.push(mapObjectiveItemRow(row));
    itemsByObjective.set(row.objective_id, list);
  }

  const chunkRows = await db.query<Chunk>(
    `SELECT c.*, s.title AS source_title, s.source_type AS source_type
     FROM chunks c
     LEFT JOIN sources s ON s.id = c.source_id
     WHERE c.subject_id = ?
     ORDER BY c.order_index ASC`,
    [subjectId]
  );

  const chunksById = new Map<string, Chunk>();
  const chunksByMaterial = new Map<string, Chunk[]>();
  for (const chunk of chunkRows) {
    chunksById.set(chunk.id, chunk);
    const matId = chunk.material_id || chunk.source_id;
    if (matId) {
      const list = chunksByMaterial.get(matId) ?? [];
      list.push(chunk);
      chunksByMaterial.set(matId, list);
    }
  }

  const watchRows = await db.query<VideoWatchRow>(
    "SELECT * FROM video_watch_states WHERE subject_id = ?",
    [subjectId]
  );
  const watchByMaterial = new Map<string, VideoWatchState>();
  for (const wr of watchRows) {
    watchByMaterial.set(wr.material_id, mapVideoWatchRow(wr));
  }

  const evalRows = await db.query<{
    chunk_id: string;
    avg_score: number | null;
  }>(
    `SELECT eq.chunk_id, AVG(eq.ai_score) AS avg_score
     FROM evaluation_questions eq
     JOIN evaluations e ON e.id = eq.evaluation_id
     WHERE e.subject_id = ? AND eq.ai_score IS NOT NULL
     GROUP BY eq.chunk_id`,
    [subjectId]
  );
  const evalAvgByChunk = new Map<string, number>();
  for (const er of evalRows) {
    if (er.avg_score !== null && Number.isFinite(er.avg_score)) {
      evalAvgByChunk.set(er.chunk_id, er.avg_score);
    }
  }

  const baseObjectives = objectiveRows.map((obj) => {
    const items = itemsByObjective.get(obj.id) ?? [];
    const linkedChunkMap = new Map<string, Chunk>();

    let weightedProgressSum = 0;
    let totalWeight = 0;

    for (const item of items) {
      if (item.item_type === "chunk" && item.chunk_id) {
        const chunk = chunksById.get(item.chunk_id);
        if (chunk) {
          linkedChunkMap.set(chunk.id, chunk);
          const readScore = chunkReadingFraction(chunk);
          const matId = chunk.material_id || chunk.source_id;
          const watchState = matId ? watchByMaterial.get(matId) : undefined;
          let itemScore = readScore;
          if (
            watchState &&
            (chunk.media_start_sec != null || chunk.media_end_sec != null)
          ) {
            const watchFrac = computeSegmentWatchFraction(
              watchState,
              chunk.media_start_sec ?? 0,
              chunk.media_end_sec ?? null
            );
            if (watchFrac !== null && readScore < 1) {
              itemScore = Math.max(readScore, 0.45 * readScore + 0.55 * watchFrac);
            }
          }
          weightedProgressSum += itemScore;
          totalWeight += 1;
        }
      } else if (item.item_type === "material" && item.material_id) {
        const matChunks = chunksByMaterial.get(item.material_id) ?? [];
        for (const chunk of matChunks) {
          linkedChunkMap.set(chunk.id, chunk);
        }
        const watchState = watchByMaterial.get(item.material_id);
        const readAvg =
          matChunks.length > 0
            ? matChunks.reduce((s, c) => s + chunkReadingFraction(c), 0) /
              matChunks.length
            : null;
        const watchScore = watchState
          ? watchState.completed
            ? 1
            : clamp01(watchState.watch_percent / 100)
          : null;

        let itemScore = 0;
        if (readAvg !== null && watchScore !== null) {
          itemScore =
            readAvg >= 1 ? 1 : 0.45 * readAvg + 0.55 * watchScore;
        } else if (watchScore !== null) {
          itemScore = watchScore;
        } else if (readAvg !== null) {
          itemScore = readAvg;
        }

        const weight = Math.max(1, matChunks.length);
        weightedProgressSum += itemScore * weight;
        totalWeight += weight;
      } else if (item.item_type === "video_segment" && item.material_id) {
        const matChunks = chunksByMaterial.get(item.material_id) ?? [];
        const segStart = Math.max(0, item.start_sec ?? 0);
        const segEnd =
          item.end_sec !== null && item.end_sec > segStart
            ? item.end_sec
            : Number.POSITIVE_INFINITY;

        const overlapping = matChunks.filter((c) => {
          if (c.media_start_sec == null && c.media_end_sec == null) {
            return false;
          }
          const cStart = c.media_start_sec ?? 0;
          const cEnd = c.media_end_sec ?? cStart;
          return intervalsOverlap(cStart, cEnd, segStart, segEnd);
        });

        const resolvedSegChunks =
          overlapping.length > 0 ? overlapping : matChunks;
        for (const chunk of resolvedSegChunks) {
          linkedChunkMap.set(chunk.id, chunk);
        }

        const watchState = watchByMaterial.get(item.material_id);
        const readAvg =
          resolvedSegChunks.length > 0
            ? resolvedSegChunks.reduce(
                (s, c) => s + chunkReadingFraction(c),
                0
              ) / resolvedSegChunks.length
            : null;
        const watchScore = computeSegmentWatchFraction(
          watchState,
          item.start_sec,
          item.end_sec
        );

        let itemScore = 0;
        if (readAvg !== null && watchScore !== null) {
          itemScore =
            readAvg >= 1 ? 1 : 0.35 * readAvg + 0.65 * watchScore;
        } else if (watchScore !== null) {
          itemScore = watchScore;
        } else if (readAvg !== null) {
          itemScore = readAvg;
        }

        const weight = Math.max(1, resolvedSegChunks.length);
        weightedProgressSum += itemScore * weight;
        totalWeight += weight;
      }
    }

    const linkedChunks = Array.from(linkedChunkMap.values());
    const linkedChunkCount = linkedChunks.length;
    const verifiedChunkCount = linkedChunks.filter(
      (c) => c.status === "verified"
    ).length;
    const needsReviewChunkCount = linkedChunks.filter(
      (c) => c.status === "needs_review"
    ).length;

    let studyPercent =
      totalWeight > 0
        ? Math.min(100, Math.max(0, Math.round((weightedProgressSum / totalWeight) * 100)))
        : 0;
    let verifiedPercent =
      linkedChunkCount > 0
        ? Math.min(100, Math.max(0, Math.round((verifiedChunkCount / linkedChunkCount) * 100)))
        : 0;

    if (items.length === 0 && obj.status === "mastered") {
      studyPercent = 100;
      verifiedPercent = 100;
    }

    const evalScores = linkedChunks
      .map((c) => evalAvgByChunk.get(c.id))
      .filter((v): v is number => typeof v === "number");
    const avgEvaluationScore =
      evalScores.length > 0
        ? Math.round(
            evalScores.reduce((sum, score) => sum + score, 0) / evalScores.length
          )
        : null;

    // Resolve next unfinished chunk: prefer needs_review, then in_progress, then unopened
    const unfinishedChunks = linkedChunks.filter(
      (c) => c.status !== "verified" && c.status !== "supposedly_consumed"
    );
    const nextChunk =
      unfinishedChunks.find((c) => c.status === "needs_review") ??
      unfinishedChunks.find((c) => c.status === "in_progress") ??
      unfinishedChunks[0] ??
      null;

    const nextChunkId: string | null = nextChunk ? nextChunk.id : null;
    let nextMaterialId: string | null = null;
    let nextVideoTimestampSec: number | null = null;

    if (nextChunk) {
      nextMaterialId = nextChunk.material_id || nextChunk.source_id || null;
      const watchState = nextMaterialId
        ? watchByMaterial.get(nextMaterialId)
        : undefined;
      const matchingSegment = items.find((it) => {
        if (it.item_type !== "video_segment") return false;
        if (it.material_id !== nextMaterialId) return false;
        if (nextChunk.media_start_sec == null && nextChunk.media_end_sec == null) {
          return true;
        }
        const sStart = Math.max(0, it.start_sec ?? 0);
        const sEnd =
          it.end_sec !== null && it.end_sec > sStart
            ? it.end_sec
            : Number.POSITIVE_INFINITY;
        const cStart = nextChunk.media_start_sec ?? 0;
        const cEnd = nextChunk.media_end_sec ?? cStart;
        return intervalsOverlap(cStart, cEnd, sStart, sEnd);
      });

      if (nextChunk.media_start_sec != null) {
        const cStart = Math.max(0, nextChunk.media_start_sec);
        const cEnd = nextChunk.media_end_sec ?? Number.POSITIVE_INFINITY;
        if (
          watchState &&
          watchState.last_position_sec >= cStart &&
          watchState.last_position_sec < cEnd
        ) {
          nextVideoTimestampSec = Math.floor(watchState.last_position_sec);
        } else {
          nextVideoTimestampSec = Math.floor(cStart);
        }
      } else if (matchingSegment) {
        const sStart = Math.max(0, matchingSegment.start_sec ?? 0);
        const sEnd =
          matchingSegment.end_sec !== null && matchingSegment.end_sec > sStart
            ? matchingSegment.end_sec
            : Number.POSITIVE_INFINITY;
        if (
          watchState &&
          watchState.last_position_sec >= sStart &&
          watchState.last_position_sec < sEnd
        ) {
          nextVideoTimestampSec = Math.floor(watchState.last_position_sec);
        } else {
          nextVideoTimestampSec = Math.floor(sStart);
        }
      } else if (watchState) {
        nextVideoTimestampSec =
          watchState.last_position_sec > 0
            ? Math.floor(watchState.last_position_sec)
            : 0;
      }
    } else {
      const segItem = items.find((it) => {
        if (it.item_type !== "video_segment" || !it.material_id) return false;
        const ws = watchByMaterial.get(it.material_id);
        const cov = computeSegmentWatchFraction(ws, it.start_sec, it.end_sec);
        return cov === null || cov < 1;
      }) ?? items.find((it) => it.item_type === "video_segment" && it.material_id);

      if (segItem && segItem.material_id) {
        nextMaterialId = segItem.material_id;
        const ws = watchByMaterial.get(segItem.material_id);
        const sStart = Math.max(0, segItem.start_sec ?? 0);
        const sEnd =
          segItem.end_sec !== null && segItem.end_sec > sStart
            ? segItem.end_sec
            : Number.POSITIVE_INFINITY;
        if (
          ws &&
          ws.last_position_sec >= sStart &&
          ws.last_position_sec < sEnd
        ) {
          nextVideoTimestampSec = Math.floor(ws.last_position_sec);
        } else {
          nextVideoTimestampSec = Math.floor(sStart);
        }
      } else {
        const matItem = items.find(
          (it) => it.item_type === "material" && it.material_id
        );
        if (matItem && matItem.material_id) {
          nextMaterialId = matItem.material_id;
          const ws = watchByMaterial.get(matItem.material_id);
          if (ws) {
            nextVideoTimestampSec =
              ws.last_position_sec > 0 ? Math.floor(ws.last_position_sec) : 0;
          }
        }
      }
    }

    return {
      ...obj,
      weight_marks: obj.weight_marks ?? null,
      question_format: obj.question_format ?? null,
      items,
      totalItems: items.length,
      linkedChunkCount,
      verifiedChunkCount,
      needsReviewChunkCount,
      studyPercent,
      verifiedPercent,
      avgEvaluationScore,
      nextChunkId,
      nextMaterialId,
      nextVideoTimestampSec,
      childObjectiveCount: 0,
      completedChildCount: 0,
      isGroupParent: false,
    };
  });

  return applyParentRollups(baseObjectives, chunksById, evalAvgByChunk);
}

// Compute hierarchical rollups on top of base metrics cleanly
function applyParentRollups(
  baseList: ObjectiveWithMetrics[],
  chunksById: Map<string, Chunk>,
  evalAvgByChunk: Map<string, number>
): ObjectiveWithMetrics[] {
  const byId = new Map(baseList.map((o) => [o.id, o]));
  const directChildrenMap = new Map<string, ObjectiveWithMetrics[]>();
  for (const obj of baseList) {
    if (obj.parent_id && byId.has(obj.parent_id)) {
      const list = directChildrenMap.get(obj.parent_id) ?? [];
      list.push(obj);
      directChildrenMap.set(obj.parent_id, list);
    }
  }

  if (directChildrenMap.size === 0) return baseList;

  const collectDescendants = (rootId: string): ObjectiveWithMetrics[] => {
    const out: ObjectiveWithMetrics[] = [];
    const seen = new Set<string>([rootId]);
    const stack = [...(directChildrenMap.get(rootId) ?? [])];
    while (stack.length > 0) {
      const curr = stack.shift()!;
      if (seen.has(curr.id)) continue;
      seen.add(curr.id);
      out.push(curr);
      for (const ch of directChildrenMap.get(curr.id) ?? []) {
        stack.push(ch);
      }
    }
    return out;
  };

  return baseList.map((obj) => {
    const directChildren = directChildrenMap.get(obj.id) ?? [];
    if (directChildren.length === 0) return obj;

    const descendants = collectDescendants(obj.id);
    const leafDescendants = descendants.filter(
      (d) => (directChildrenMap.get(d.id) ?? []).length === 0
    );
    const rollupTargets =
      leafDescendants.length > 0 ? leafDescendants : descendants;

    // Weighted rollup of studyPercent & verifiedPercent across child topics
    let weightedStudySum = 0;
    let weightedVerifiedSum = 0;
    let totalTopicWeight = 0;

    for (const topic of rollupTargets) {
      const w =
        typeof topic.weight_marks === "number" && topic.weight_marks > 0
          ? topic.weight_marks
          : Math.max(1, topic.linkedChunkCount);
      weightedStudySum += topic.studyPercent * w;
      weightedVerifiedSum += topic.verifiedPercent * w;
      totalTopicWeight += w;
    }

    const rolledStudyPercent =
      obj.totalItems > 0 && rollupTargets.every((t) => t.totalItems === 0 && t.status !== "mastered")
        ? obj.studyPercent
        : totalTopicWeight > 0
          ? Math.round(weightedStudySum / totalTopicWeight)
          : obj.studyPercent;
    const rolledVerifiedPercent =
      obj.totalItems > 0 && rollupTargets.every((t) => t.totalItems === 0 && t.status !== "mastered")
        ? obj.verifiedPercent
        : totalTopicWeight > 0
          ? Math.round(weightedVerifiedSum / totalTopicWeight)
          : obj.verifiedPercent;

    // Unique linked chunks across direct + descendant objectives
    const seenChunkIds = new Set<string>();
    const combinedChunks: Chunk[] = [];
    for (const sourceObj of [obj, ...descendants]) {
      for (const it of sourceObj.items) {
        if (it.chunk_id && !seenChunkIds.has(it.chunk_id)) {
          seenChunkIds.add(it.chunk_id);
          const ch = chunksById.get(it.chunk_id);
          if (ch) combinedChunks.push(ch);
        }
      }
    }

    const verifiedChunkCount = combinedChunks.filter(
      (c) => c.status === "verified"
    ).length;
    const needsReviewChunkCount = combinedChunks.filter(
      (c) => c.status === "needs_review"
    ).length;

    const evalScores = combinedChunks
      .map((c) => evalAvgByChunk.get(c.id))
      .filter((v): v is number => typeof v === "number");
    const avgEvaluationScore =
      evalScores.length > 0
        ? Math.round(
            evalScores.reduce((sum, score) => sum + score, 0) / evalScores.length
          )
        : obj.avgEvaluationScore;

    const firstChildActionable =
      descendants.find((d) => d.nextChunkId || d.nextMaterialId) ??
      descendants[0];

    const completedChildCount = directChildren.filter(
      (ch) =>
        ch.status === "mastered" ||
        (ch.linkedChunkCount > 0 && ch.verifiedPercent === 100)
    ).length;

    return {
      ...obj,
      linkedChunkCount:
        combinedChunks.length > 0 ? combinedChunks.length : obj.linkedChunkCount,
      verifiedChunkCount:
        combinedChunks.length > 0 ? verifiedChunkCount : obj.verifiedChunkCount,
      needsReviewChunkCount:
        combinedChunks.length > 0
          ? needsReviewChunkCount
          : obj.needsReviewChunkCount,
      studyPercent: Math.min(100, Math.max(0, rolledStudyPercent)),
      verifiedPercent: Math.min(100, Math.max(0, rolledVerifiedPercent)),
      avgEvaluationScore,
      nextChunkId: obj.nextChunkId ?? firstChildActionable?.nextChunkId ?? null,
      nextMaterialId:
        obj.nextMaterialId ?? firstChildActionable?.nextMaterialId ?? null,
      nextVideoTimestampSec:
        obj.nextVideoTimestampSec ??
        firstChildActionable?.nextVideoTimestampSec ??
        null,
      childObjectiveCount: directChildren.length,
      completedChildCount,
      isGroupParent: true,
    };
  });
}

export async function getObjectiveWithMetrics(
  id: string
): Promise<ObjectiveWithMetrics | null> {
  const db = await getDbClient();
  const row =
    (await db.queryOne<{ subject_id: string }>(
      "SELECT subject_id FROM subject_objectives WHERE id = ?",
      [id]
    )) ?? undefined;
  if (!row) return null;
  const list = await listObjectivesWithMetrics(row.subject_id);
  return list.find((o) => o.id === id) ?? null;
}

async function validateAndNormalizeItem(
  db: DbClient,
  subjectId: string,
  input: CreateObjectiveItemInput
): Promise<{
  item_type: ObjectiveItemType;
  chunk_id: string | null;
  material_id: string | null;
  start_sec: number | null;
  end_sec: number | null;
}> {
  if (!isValidObjectiveItemType(input.item_type)) {
    throw new ObjectiveValidationError(
      `Invalid item_type "${String(input.item_type)}". Expected 'chunk', 'material', or 'video_segment'.`
    );
  }

  if (input.item_type === "chunk") {
    const chunkId = typeof input.chunk_id === "string" ? input.chunk_id.trim() : "";
    if (!chunkId) {
      throw new ObjectiveValidationError("chunk_id is required for item_type 'chunk'.");
    }
    const chunkRow =
      (await db.queryOne<{
        id: string;
        subject_id: string;
        material_id: string | null;
        source_id: string;
      }>("SELECT id, subject_id, material_id, source_id FROM chunks WHERE id = ?", [
        chunkId,
      ])) ?? undefined;
    if (!chunkRow) {
      throw new ObjectiveNotFoundError("Chunk not found.");
    }
    if (chunkRow.subject_id !== subjectId) {
      throw new ObjectiveValidationError(
        "Chunk does not belong to this objective's subject."
      );
    }
    return {
      item_type: "chunk",
      chunk_id: chunkId,
      material_id: chunkRow.material_id || chunkRow.source_id || null,
      start_sec: null,
      end_sec: null,
    };
  }

  const materialId =
    typeof input.material_id === "string" ? input.material_id.trim() : "";
  if (!materialId) {
    throw new ObjectiveValidationError(
      `material_id is required for item_type '${input.item_type}'.`
    );
  }
  const matRow =
    (await db.queryOne<{ id: string; subject_id: string }>(
      "SELECT id, subject_id FROM study_materials WHERE id = ?",
      [materialId]
    )) ?? undefined;
  const sourceRow = !matRow
    ? ((await db.queryOne<{ id: string; subject_id: string }>(
        "SELECT id, subject_id FROM sources WHERE id = ?",
        [materialId]
      )) ?? undefined)
    : undefined;
  const resolvedMat = matRow ?? sourceRow;
  if (!resolvedMat) {
    throw new ObjectiveNotFoundError("Study material not found.");
  }
  if (resolvedMat.subject_id !== subjectId) {
    throw new ObjectiveValidationError(
      "Study material does not belong to this objective's subject."
    );
  }

  if (input.item_type === "material") {
    return {
      item_type: "material",
      chunk_id: null,
      material_id: materialId,
      start_sec: null,
      end_sec: null,
    };
  }

  const startSec =
    input.start_sec === undefined || input.start_sec === null
      ? 0
      : Number(input.start_sec);
  if (!Number.isFinite(startSec) || startSec < 0) {
    throw new ObjectiveValidationError(
      "start_sec must be a finite non-negative number for 'video_segment'."
    );
  }

  let endSec: number | null = null;
  if (input.end_sec !== undefined && input.end_sec !== null) {
    const parsedEnd = Number(input.end_sec);
    if (!Number.isFinite(parsedEnd) || parsedEnd <= startSec) {
      throw new ObjectiveValidationError(
        "end_sec must be a finite number strictly greater than start_sec."
      );
    }
    endSec = Math.round(parsedEnd * 100) / 100;
  }

  return {
    item_type: "video_segment",
    chunk_id: null,
    material_id: materialId,
    start_sec: Math.round(startSec * 100) / 100,
    end_sec: endSec,
  };
}

async function assertValidParentId(
  db: DbClient,
  subjectId: string,
  parentId: string,
  selfId?: string
): Promise<void> {
  if (selfId && parentId === selfId) {
    throw new ObjectiveValidationError("An objective cannot be its own parent.");
  }
  const rows = await db.query<{ id: string; parent_id: string | null }>(
    "SELECT id, parent_id FROM subject_objectives WHERE subject_id = ?",
    [subjectId]
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (!byId.has(parentId)) {
    throw new ObjectiveValidationError(
      "parent_id must reference an existing objective in the same subject."
    );
  }
  if (selfId) {
    let cursor: string | null = parentId;
    const seen = new Set<string>();
    while (cursor) {
      if (cursor === selfId) {
        throw new ObjectiveValidationError(
          "parent_id would create a circular objective hierarchy."
        );
      }
      if (seen.has(cursor)) break;
      seen.add(cursor);
      cursor = byId.get(cursor)?.parent_id ?? null;
    }
  }
}

function normalizeTargetDate(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new ObjectiveValidationError("target_date must be a string or null.");
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function createObjective(
  input: CreateObjectiveInput
): Promise<ObjectiveWithMetrics> {
  const db = await getDbClient();
  const subjectId =
    typeof input.subject_id === "string" ? input.subject_id.trim() : "";
  if (!subjectId) {
    throw new ObjectiveValidationError("subject_id is required.");
  }
  const subj =
    (await db.queryOne<{ id: string }>("SELECT id FROM subjects WHERE id = ?", [
      subjectId,
    ])) ?? undefined;
  if (!subj) {
    throw new ObjectiveNotFoundError("Subject not found.");
  }

  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) {
    throw new ObjectiveValidationError("Objective title is required.");
  }

  const description =
    input.description !== undefined
      ? typeof input.description === "string"
        ? input.description.trim()
        : (() => {
            throw new ObjectiveValidationError("description must be a string.");
          })()
      : "";

  const targetBloom: BloomLevel =
    input.target_bloom_level !== undefined
      ? isValidBloomLevel(input.target_bloom_level)
        ? input.target_bloom_level
        : (() => {
            throw new ObjectiveValidationError("Invalid target_bloom_level.");
          })()
      : "apply";

  const status: ObjectiveStatus =
    input.status !== undefined
      ? isValidObjectiveStatus(input.status)
        ? input.status
        : (() => {
            throw new ObjectiveValidationError("Invalid objective status.");
          })()
      : "planned";

  let parentId: string | null = null;
  if (input.parent_id !== undefined && input.parent_id !== null) {
    if (typeof input.parent_id !== "string") {
      throw new ObjectiveValidationError("parent_id must be a string or null.");
    }
    const trimmedParent = input.parent_id.trim();
    if (trimmedParent) {
      await assertValidParentId(db, subjectId, trimmedParent);
      parentId = trimmedParent;
    }
  }

  const weightMarks =
    typeof input.weight_marks === "number" &&
    Number.isFinite(input.weight_marks) &&
    input.weight_marks >= 0
      ? input.weight_marks
      : null;
  const questionFormat =
    typeof input.question_format === "string" &&
    input.question_format.trim().length > 0
      ? input.question_format.trim()
      : null;

  const targetDate = normalizeTargetDate(input.target_date);

  const normalizedItems: Array<
    Awaited<ReturnType<typeof validateAndNormalizeItem>>
  > = [];
  for (const it of input.items ?? []) {
    normalizedItems.push(await validateAndNormalizeItem(db, subjectId, it));
  }

  const id = newId();
  const ts = nowIso();

  await db.transaction(async (tx) => {
    let orderIndex: number;
    if (
      typeof input.order_index === "number" &&
      Number.isInteger(input.order_index) &&
      input.order_index >= 0
    ) {
      orderIndex = input.order_index;
    } else {
      const maxRow = await tx.queryOne<{ max_idx: number }>(
        "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM subject_objectives WHERE subject_id = ?",
        [subjectId]
      );
      orderIndex = Number(maxRow?.max_idx ?? -1) + 1;
    }

    await tx.execute(
      `INSERT INTO subject_objectives (
         id, subject_id, parent_id, title, description,
         target_bloom_level, order_index, status, target_date,
         weight_marks, question_format, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        subjectId,
        parentId,
        title,
        description,
        targetBloom,
        orderIndex,
        status,
        targetDate,
        weightMarks,
        questionFormat,
        ts,
        ts,
      ]
    );

    if (normalizedItems.length > 0) {
      const insertItemSql = `INSERT INTO objective_items (
           id, objective_id, item_type, chunk_id, material_id,
           start_sec, end_sec, order_index, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      for (let idx = 0; idx < normalizedItems.length; idx++) {
        const item = normalizedItems[idx];
        await tx.execute(insertItemSql, [
          newId(),
          id,
          item.item_type,
          item.chunk_id,
          item.material_id,
          item.start_sec,
          item.end_sec,
          idx,
          ts,
        ]);
      }
    }

    await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
      ts,
      subjectId,
    ]);
  });

  return (await getObjectiveWithMetrics(id))!;
}

export async function updateObjective(
  id: string,
  patch: UpdateObjectiveInput
): Promise<ObjectiveWithMetrics | null> {
  const db = await getDbClient();
  const existing =
    (await db.queryOne<ObjectiveRow>(
      "SELECT * FROM subject_objectives WHERE id = ?",
      [id]
    )) ?? undefined;
  if (!existing) return null;

  let nextTitle = existing.title;
  if (patch.title !== undefined) {
    if (typeof patch.title !== "string" || !patch.title.trim()) {
      throw new ObjectiveValidationError("Objective title cannot be empty.");
    }
    nextTitle = patch.title.trim();
  }

  let nextDescription = existing.description;
  if (patch.description !== undefined) {
    if (typeof patch.description !== "string") {
      throw new ObjectiveValidationError("description must be a string.");
    }
    nextDescription = patch.description.trim();
  }

  let nextBloom = existing.target_bloom_level;
  if (patch.target_bloom_level !== undefined) {
    if (!isValidBloomLevel(patch.target_bloom_level)) {
      throw new ObjectiveValidationError("Invalid target_bloom_level.");
    }
    nextBloom = patch.target_bloom_level;
  }

  let nextStatus = existing.status;
  if (patch.status !== undefined) {
    if (!isValidObjectiveStatus(patch.status)) {
      throw new ObjectiveValidationError("Invalid objective status.");
    }
    nextStatus = patch.status;
  }

  let nextParentId = existing.parent_id;
  if (patch.parent_id !== undefined) {
    if (patch.parent_id === null || patch.parent_id === "") {
      nextParentId = null;
    } else if (typeof patch.parent_id === "string") {
      const trimmed = patch.parent_id.trim();
      if (!trimmed) {
        nextParentId = null;
      } else {
        await assertValidParentId(db, existing.subject_id, trimmed, id);
        nextParentId = trimmed;
      }
    } else {
      throw new ObjectiveValidationError("parent_id must be a string or null.");
    }
  }

  const nextTargetDate =
    patch.target_date !== undefined
      ? normalizeTargetDate(patch.target_date)
      : existing.target_date;

  const nextWeightMarks =
    patch.weight_marks !== undefined
      ? typeof patch.weight_marks === "number" &&
        Number.isFinite(patch.weight_marks) &&
        patch.weight_marks >= 0
        ? patch.weight_marks
        : null
      : (existing.weight_marks ?? null);

  const nextQuestionFormat =
    patch.question_format !== undefined
      ? typeof patch.question_format === "string" &&
        patch.question_format.trim().length > 0
        ? (patch.question_format.trim() as SyllabusQuestionFormat)
        : null
      : (existing.question_format ?? null);

  let nextOrderIndex = existing.order_index;
  if (patch.order_index !== undefined) {
    if (
      typeof patch.order_index !== "number" ||
      !Number.isInteger(patch.order_index) ||
      patch.order_index < 0
    ) {
      throw new ObjectiveValidationError(
        "order_index must be a non-negative integer."
      );
    }
    nextOrderIndex = patch.order_index;
  }

  const ts = nowIso();
  await db.transaction(async (tx) => {
    await tx.execute(
      `UPDATE subject_objectives
       SET title = ?, description = ?, target_bloom_level = ?, status = ?,
           parent_id = ?, target_date = ?, weight_marks = ?, question_format = ?, order_index = ?, updated_at = ?
       WHERE id = ?`,
      [
        nextTitle,
        nextDescription,
        nextBloom,
        nextStatus,
        nextParentId,
        nextTargetDate,
        nextWeightMarks,
        nextQuestionFormat,
        nextOrderIndex,
        ts,
        id,
      ]
    );

    await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
      ts,
      existing.subject_id,
    ]);
  });

  return getObjectiveWithMetrics(id);
}

export async function reorderObjectives(
  subjectId: string,
  orderedIds: string[]
): Promise<ObjectiveWithMetrics[]> {
  const db = await getDbClient();
  const subj =
    (await db.queryOne<{ id: string }>("SELECT id FROM subjects WHERE id = ?", [
      subjectId,
    ])) ?? undefined;
  if (!subj) {
    throw new ObjectiveNotFoundError("Subject not found.");
  }

  if (!Array.isArray(orderedIds)) {
    throw new ObjectiveValidationError("orderedIds must be an array of strings.");
  }

  const existingRows = await db.query<{ id: string }>(
    `SELECT id FROM subject_objectives
     WHERE subject_id = ?
     ORDER BY order_index ASC, created_at ASC`,
    [subjectId]
  );

  const existingSet = new Set(existingRows.map((r) => r.id));
  const seen = new Set<string>();
  const finalOrder: string[] = [];

  for (const rawId of orderedIds) {
    if (typeof rawId !== "string" || !existingSet.has(rawId)) {
      throw new ObjectiveValidationError(
        `Objective "${String(rawId)}" does not belong to this subject.`
      );
    }
    if (!seen.has(rawId)) {
      seen.add(rawId);
      finalOrder.push(rawId);
    }
  }

  for (const row of existingRows) {
    if (!seen.has(row.id)) {
      seen.add(row.id);
      finalOrder.push(row.id);
    }
  }

  const ts = nowIso();
  await db.transaction(async (tx) => {
    const updateSql =
      "UPDATE subject_objectives SET order_index = ?, updated_at = ? WHERE id = ? AND subject_id = ?";
    for (let idx = 0; idx < finalOrder.length; idx++) {
      await tx.execute(updateSql, [idx, ts, finalOrder[idx], subjectId]);
    }
    await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
      ts,
      subjectId,
    ]);
  });

  return listObjectivesWithMetrics(subjectId);
}

export async function deleteObjective(id: string): Promise<boolean> {
  const db = await getDbClient();
  const existing =
    (await db.queryOne<{ id: string; subject_id: string }>(
      "SELECT id, subject_id FROM subject_objectives WHERE id = ?",
      [id]
    )) ?? undefined;
  if (!existing) return false;

  const ts = nowIso();
  return db.transaction(async (tx) => {
    const allRows = await tx.query<{ id: string; parent_id: string | null }>(
      "SELECT id, parent_id FROM subject_objectives WHERE subject_id = ?",
      [existing.subject_id]
    );

    // Collect id and all cascading descendants so active_objective_id never dangles
    const toDelete = new Set<string>([id]);
    let added = true;
    while (added) {
      added = false;
      for (const r of allRows) {
        if (r.parent_id && toDelete.has(r.parent_id) && !toDelete.has(r.id)) {
          toDelete.add(r.id);
          added = true;
        }
      }
    }

    const subj =
      (await tx.queryOne<{ active_objective_id: string | null }>(
        "SELECT active_objective_id FROM subjects WHERE id = ?",
        [existing.subject_id]
      )) ?? undefined;
    if (subj?.active_objective_id && toDelete.has(subj.active_objective_id)) {
      await tx.execute(
        "UPDATE subjects SET active_objective_id = NULL, updated_at = ? WHERE id = ?",
        [ts, existing.subject_id]
      );
    } else {
      await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
        ts,
        existing.subject_id,
      ]);
    }

    const res = await tx.execute(
      "DELETE FROM subject_objectives WHERE id = ?",
      [id]
    );
    return res.changes > 0;
  });
}

export async function addObjectiveItem(
  objectiveId: string,
  input: CreateObjectiveItemInput
): Promise<ObjectiveItem> {
  const db = await getDbClient();
  const obj =
    (await db.queryOne<{ id: string; subject_id: string }>(
      "SELECT id, subject_id FROM subject_objectives WHERE id = ?",
      [objectiveId]
    )) ?? undefined;
  if (!obj) {
    throw new ObjectiveNotFoundError("Objective not found.");
  }

  const normalized = await validateAndNormalizeItem(db, obj.subject_id, input);
  const id = newId();
  const ts = nowIso();

  await db.transaction(async (tx) => {
    const maxRow = await tx.queryOne<{ max_idx: number }>(
      "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM objective_items WHERE objective_id = ?",
      [objectiveId]
    );
    const nextOrder = Number(maxRow?.max_idx ?? -1) + 1;

    await tx.execute(
      `INSERT INTO objective_items (
         id, objective_id, item_type, chunk_id, material_id,
         start_sec, end_sec, order_index, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        objectiveId,
        normalized.item_type,
        normalized.chunk_id,
        normalized.material_id,
        normalized.start_sec,
        normalized.end_sec,
        nextOrder,
        ts,
      ]
    );

    await tx.execute(
      "UPDATE subject_objectives SET updated_at = ? WHERE id = ?",
      [ts, objectiveId]
    );
    await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
      ts,
      obj.subject_id,
    ]);
  });

  const row = (await getSingleItemQueryRow(db, id))!;
  return mapObjectiveItemRow(row);
}

export async function deleteObjectiveItem(itemId: string): Promise<boolean> {
  const db = await getDbClient();
  const existing =
    (await db.queryOne<{
      id: string;
      objective_id: string;
      subject_id: string;
    }>(
      `SELECT oi.id, oi.objective_id, so.subject_id
       FROM objective_items oi
       JOIN subject_objectives so ON so.id = oi.objective_id
       WHERE oi.id = ?`,
      [itemId]
    )) ?? undefined;
  if (!existing) return false;

  const ts = nowIso();
  return db.transaction(async (tx) => {
    const res = await tx.execute("DELETE FROM objective_items WHERE id = ?", [
      itemId,
    ]);
    if (res.changes > 0) {
      await tx.execute(
        "UPDATE subject_objectives SET updated_at = ? WHERE id = ?",
        [ts, existing.objective_id]
      );
      await tx.execute("UPDATE subjects SET updated_at = ? WHERE id = ?", [
        ts,
        existing.subject_id,
      ]);
    }
    return res.changes > 0;
  });
}

export async function replaceOrSeedDraftedObjectives(
  subjectId: string,
  drafts: DraftObjectiveMilestone[],
  options?: { replaceExisting?: boolean }
): Promise<ObjectiveWithMetrics[]> {
  const db = await getDbClient();
  const subj =
    (await db.queryOne<{ id: string; active_objective_id: string | null }>(
      "SELECT id, active_objective_id FROM subjects WHERE id = ?",
      [subjectId]
    )) ?? undefined;
  if (!subj) {
    throw new ObjectiveNotFoundError("Subject not found.");
  }

  const validChunks = await db.query<{
    id: string;
    material_id: string | null;
    source_id: string;
  }>("SELECT id, material_id, source_id FROM chunks WHERE subject_id = ?", [
    subjectId,
  ]);
  const chunkToMaterial = new Map<string, string>();
  for (const c of validChunks) {
    chunkToMaterial.set(c.id, c.material_id || c.source_id);
  }

  const materialRows = await db.query<{ id: string }>(
    "SELECT id FROM study_materials WHERE subject_id = ?",
    [subjectId]
  );
  const validMaterialIds = new Set(materialRows.map((m) => m.id));
  const sourceRows = await db.query<{ id: string }>(
    "SELECT id FROM sources WHERE subject_id = ?",
    [subjectId]
  );
  for (const s of sourceRows) {
    validMaterialIds.add(s.id);
  }

  const ts = nowIso();

  await db.transaction(async (tx) => {
    const existingCountRow = await tx.queryOne<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM subject_objectives WHERE subject_id = ?",
      [subjectId]
    );
    const existingCount = Number(existingCountRow?.cnt ?? 0);

    const shouldReplace =
      Boolean(options?.replaceExisting) || existingCount === 0;

    let nextOrder = 0;
    let currentActiveObjectiveId = subj.active_objective_id;

    if (shouldReplace) {
      if (existingCount > 0) {
        await tx.execute(
          "DELETE FROM subject_objectives WHERE subject_id = ?",
          [subjectId]
        );
        currentActiveObjectiveId = null;
      }
      nextOrder = 0;
    } else {
      const maxRow = await tx.queryOne<{ max_idx: number }>(
        "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM subject_objectives WHERE subject_id = ?",
        [subjectId]
      );
      nextOrder = Number(maxRow?.max_idx ?? -1) + 1;
    }

    const insertObjSql = `INSERT INTO subject_objectives (
         id, subject_id, parent_id, title, description,
         target_bloom_level, order_index, status, target_date,
         created_at, updated_at
       ) VALUES (?, ?, NULL, ?, ?, ?, ?, 'planned', NULL, ?, ?)`;
    const insertItemSql = `INSERT INTO objective_items (
         id, objective_id, item_type, chunk_id, material_id,
         start_sec, end_sec, order_index, created_at
       ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)`;

    let firstCreatedId: string | null = null;

    for (const draft of drafts) {
      const title = (draft.title || "").trim();
      if (!title) continue;

      const objId = newId();
      if (!firstCreatedId) firstCreatedId = objId;

      const bloom: BloomLevel = isValidBloomLevel(draft.target_bloom_level)
        ? draft.target_bloom_level
        : "apply";

      await tx.execute(insertObjSql, [
        objId,
        subjectId,
        title,
        (draft.description || "").trim(),
        bloom,
        nextOrder++,
        ts,
        ts,
      ]);

      let itemOrder = 0;
      const seenChunks = new Set<string>();
      const coveredMaterials = new Set<string>();

      for (const cid of draft.chunk_ids || []) {
        if (typeof cid !== "string" || seenChunks.has(cid)) continue;
        const matId = chunkToMaterial.get(cid);
        if (!matId) continue;
        seenChunks.add(cid);
        coveredMaterials.add(matId);
        await tx.execute(insertItemSql, [
          newId(),
          objId,
          "chunk",
          cid,
          matId,
          itemOrder++,
          ts,
        ]);
      }

      const seenMaterials = new Set<string>();
      for (const mid of draft.material_ids || []) {
        if (typeof mid !== "string" || seenMaterials.has(mid)) continue;
        if (!validMaterialIds.has(mid)) continue;
        seenMaterials.add(mid);
        // Only link whole material when no specific chunks from that material were already linked
        if (!coveredMaterials.has(mid) || seenChunks.size === 0) {
          await tx.execute(insertItemSql, [
            newId(),
            objId,
            "material",
            null,
            mid,
            itemOrder++,
            ts,
          ]);
        }
      }
    }

    const nextActiveId = currentActiveObjectiveId ?? firstCreatedId ?? null;
    await tx.execute(
      "UPDATE subjects SET active_objective_id = ?, updated_at = ? WHERE id = ?",
      [nextActiveId, ts, subjectId]
    );
  });

  return listObjectivesWithMetrics(subjectId);
}

export function buildDeterministicObjectiveDrafts(params: {
  subjectTitle: string;
  subjectObjective: string;
  materials: { id: string; title: string; source_type: string }[];
  chunks: Pick<
    Chunk,
    | "id"
    | "material_id"
    | "source_id"
    | "chapter_title"
    | "topic_title"
    | "media_start_sec"
    | "media_end_sec"
  >[];
}): DraftObjectiveMilestone[] {
  const materialTitleMap = new Map(
    params.materials.map((m) => [m.id, m.title])
  );

  interface ChunkGroup {
    key: string;
    label: string;
    materialId: string | null;
    chunkIds: string[];
    topicSamples: string[];
  }

  const groupMap = new Map<string, ChunkGroup>();
  const orderedGroups: ChunkGroup[] = [];

  for (const chunk of params.chunks) {
    const matId = chunk.material_id || chunk.source_id || "";
    const chapter = (chunk.chapter_title || "Core Concepts").trim();
    const key = `${matId}::${chapter}`;
    let group = groupMap.get(key);
    if (!group) {
      const matTitle = matId ? materialTitleMap.get(matId) : undefined;
      const label =
        matTitle && chapter && matTitle.toLowerCase() !== chapter.toLowerCase()
          ? `${matTitle} — ${chapter}`
          : chapter || matTitle || params.subjectTitle;
      group = {
        key,
        label,
        materialId: matId || null,
        chunkIds: [],
        topicSamples: [],
      };
      groupMap.set(key, group);
      orderedGroups.push(group);
    }
    group.chunkIds.push(chunk.id);
    if (chunk.topic_title && group.topicSamples.length < 4) {
      group.topicSamples.push(chunk.topic_title.trim());
    }
  }

  // Add active materials that have zero chunks as standalone milestones
  const materialsWithChunks = new Set(
    orderedGroups.map((g) => g.materialId).filter(Boolean) as string[]
  );
  for (const mat of params.materials) {
    if (!materialsWithChunks.has(mat.id)) {
      orderedGroups.push({
        key: `mat::${mat.id}`,
        label: mat.title,
        materialId: mat.id,
        chunkIds: [],
        topicSamples: [],
      });
    }
  }

  if (orderedGroups.length === 0) {
    return [];
  }

  // If there is only 1 large group (>= 4 chunks), split it into 3 sequential stages
  let milestonesRaw: {
    label: string;
    chunkIds: string[];
    materialIds: string[];
    topics: string[];
  }[] = [];

  if (orderedGroups.length === 1 && orderedGroups[0].chunkIds.length >= 4) {
    const single = orderedGroups[0];
    const total = single.chunkIds.length;
    const split1 = Math.max(1, Math.ceil(total / 3));
    const split2 = Math.max(split1 + 1, Math.ceil((2 * total) / 3));
    const slices = [
      single.chunkIds.slice(0, split1),
      single.chunkIds.slice(split1, split2),
      single.chunkIds.slice(split2),
    ].filter((s) => s.length > 0);
    const stageLabels = ["Foundations", "Core Application", "Synthesis & Analysis"];
    milestonesRaw = slices.map((cids, idx) => ({
      label: `${stageLabels[idx] || `Stage ${idx + 1}`}: ${single.label}`,
      chunkIds: cids,
      materialIds: single.materialId ? [single.materialId] : [],
      topics: idx === 0 ? single.topicSamples : [],
    }));
  } else if (orderedGroups.length > 6) {
    // Merge adjacent groups into 5 balanced milestones
    const targetCount = 5;
    const perBucket = Math.ceil(orderedGroups.length / targetCount);
    for (let i = 0; i < orderedGroups.length; i += perBucket) {
      const slice = orderedGroups.slice(i, i + perBucket);
      const firstLabel = slice[0].label;
      const label =
        slice.length > 1
          ? `${firstLabel} (+${slice.length - 1} more)`
          : firstLabel;
      const chunkIds = slice.flatMap((g) => g.chunkIds);
      const materialIds = Array.from(
        new Set(slice.map((g) => g.materialId).filter(Boolean) as string[])
      );
      const topics = slice.flatMap((g) => g.topicSamples).slice(0, 4);
      milestonesRaw.push({ label, chunkIds, materialIds, topics });
    }
  } else {
    milestonesRaw = orderedGroups.map((g) => ({
      label: g.label,
      chunkIds: g.chunkIds,
      materialIds: g.materialId ? [g.materialId] : [],
      topics: g.topicSamples,
    }));
  }

  const totalMilestones = milestonesRaw.length;
  const bloomForIndex = (idx: number): BloomLevel => {
    if (totalMilestones === 1) return "understand";
    if (totalMilestones === 2) return idx === 0 ? "understand" : "apply";
    const ratio = idx / (totalMilestones - 1);
    if (ratio < 0.34) return "understand";
    if (ratio < 0.72) return "apply";
    return "analyze";
  };

  return milestonesRaw.map((m, idx) => {
    const bloom = bloomForIndex(idx);
    const topicSummary =
      m.topics.length > 0
        ? `Covers: ${m.topics.join(", ")}.`
        : `Complete linked study items for ${m.label}.`;
    const objectiveNote = params.subjectObjective
      ? ` Aligns with subject goal: ${params.subjectObjective}`
      : "";
    return {
      title: m.label,
      description: `${topicSummary}${objectiveNote}`.trim(),
      target_bloom_level: bloom,
      chunk_ids: m.chunkIds,
      material_ids: m.materialIds,
    };
  });
}

export async function seedObjectivesFromSyllabus(
  subjectId: string,
  blueprint: SyllabusBlueprint,
  options?: { replaceExisting?: boolean }
): Promise<ObjectiveWithMetrics[]> {
  const db = await getDbClient();
  const subj =
    (await db.queryOne<{ id: string; active_objective_id: string | null }>(
      "SELECT id, active_objective_id FROM subjects WHERE id = ?",
      [subjectId]
    )) ?? undefined;
  if (!subj) {
    throw new ObjectiveNotFoundError("Subject not found.");
  }

  if (!blueprint.parts || blueprint.parts.length === 0) {
    return listObjectivesWithMetrics(subjectId);
  }

  const ts = nowIso();

  await db.transaction(async (tx) => {
    const existingCountRow = await tx.queryOne<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM subject_objectives WHERE subject_id = ?",
      [subjectId]
    );
    const existingCount = Number(existingCountRow?.cnt ?? 0);

    const shouldReplace =
      Boolean(options?.replaceExisting) || existingCount === 0;

    let nextOrder = 0;
    let currentActiveId = subj.active_objective_id;

    if (shouldReplace) {
      if (existingCount > 0) {
        await tx.execute(
          "DELETE FROM subject_objectives WHERE subject_id = ?",
          [subjectId]
        );
        currentActiveId = null;
      }
    } else {
      const maxRow = await tx.queryOne<{ max_idx: number }>(
        "SELECT COALESCE(MAX(order_index), -1) AS max_idx FROM subject_objectives WHERE subject_id = ?",
        [subjectId]
      );
      nextOrder = Number(maxRow?.max_idx ?? -1) + 1;
    }

    const insertSql = `INSERT INTO subject_objectives (
         id, subject_id, parent_id, title, description,
         target_bloom_level, order_index, status, target_date,
         weight_marks, question_format, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'planned', NULL, ?, ?, ?, ?)`;

    let firstFocusId: string | null = null;

    for (const part of blueprint.parts) {
      const partTitle = part.title.trim();
      if (!partTitle) continue;

      const partId = newId();
      const partBloom: BloomLevel =
        part.topics.length > 0 ? part.topics[0].targetBloomLevel : "apply";

      await tx.execute(insertSql, [
        partId,
        subjectId,
        null,
        partTitle,
        (part.description || "").trim(),
        partBloom,
        nextOrder++,
        typeof part.marks === "number" ? part.marks : null,
        part.format || null,
        ts,
        ts,
      ]);

      if (part.topics.length === 0 && !firstFocusId) {
        firstFocusId = partId;
      }

      for (const topic of part.topics) {
        const topicTitle = topic.title.trim();
        if (!topicTitle) continue;
        const topicId = newId();
        if (!firstFocusId) firstFocusId = topicId;
        const topicBloom: BloomLevel = isValidBloomLevel(topic.targetBloomLevel)
          ? topic.targetBloomLevel
          : "apply";

        await tx.execute(insertSql, [
          topicId,
          subjectId,
          partId,
          topicTitle,
          (topic.description || "").trim(),
          topicBloom,
          nextOrder++,
          typeof topic.marks === "number" ? topic.marks : null,
          topic.format || part.format || null,
          ts,
          ts,
        ]);
      }
    }

    const nextActiveId = currentActiveId || firstFocusId;
    await tx.execute(
      "UPDATE subjects SET syllabus_meta_json = ?, active_objective_id = ?, updated_at = ? WHERE id = ?",
      [JSON.stringify(blueprint), nextActiveId, ts, subjectId]
    );
  });

  return listObjectivesWithMetrics(subjectId);
}
