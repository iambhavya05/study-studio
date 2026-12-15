import type { Chunk } from "@/lib/types";
import type { StudyMaterial } from "@/types/study-studio-v4";
import type {
  MaterialProgressSummary,
  SubjectProgressSummary,
  VideoWatchState,
} from "@/types/study-studio-v5";

export type MaterialProgressTarget = Pick<
  StudyMaterial,
  "id" | "title" | "source_type"
> & {
  video_progress?: VideoWatchState | null;
};

/** Clamp a finite number to [0, 1]; non-finite inputs become 0. */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function toPercent(ratio: number): number {
  return Math.round(clamp01(ratio) * 100);
}

function sanitizeNonNegative(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return value;
}

/** Return the [0, 1] study contribution of a single chunk based on status and scroll progress. */
export function getChunkStudyWeight(
  chunk: Pick<Chunk, "status" | "scroll_progress">
): number {
  switch (chunk.status) {
    case "verified":
    case "supposedly_consumed":
    case "needs_review":
      return 1;
    case "in_progress": {
      const progress = Number.isFinite(chunk.scroll_progress)
        ? chunk.scroll_progress
        : 0;
      return Math.min(0.95, Math.max(0.05, progress));
    }
    case "unopened":
    default:
      return 0;
  }
}

interface ChunkBucketCounts {
  totalChunks: number;
  verifiedChunks: number;
  consumedChunks: number;
  inProgressChunks: number;
  needsReviewChunks: number;
  unopenedChunks: number;
  studyWeightSum: number;
}

function countChunkBucket(chunks: Chunk[]): ChunkBucketCounts {
  let verifiedChunks = 0;
  let consumedChunks = 0;
  let inProgressChunks = 0;
  let needsReviewChunks = 0;
  let unopenedChunks = 0;
  let studyWeightSum = 0;

  for (const chunk of chunks) {
    switch (chunk.status) {
      case "verified":
        verifiedChunks += 1;
        break;
      case "supposedly_consumed":
        consumedChunks += 1;
        break;
      case "in_progress":
        inProgressChunks += 1;
        break;
      case "needs_review":
        needsReviewChunks += 1;
        break;
      case "unopened":
      default:
        unopenedChunks += 1;
        break;
    }
    studyWeightSum += getChunkStudyWeight(chunk);
  }

  return {
    totalChunks: chunks.length,
    verifiedChunks,
    consumedChunks,
    inProgressChunks,
    needsReviewChunks,
    unopenedChunks,
    studyWeightSum,
  };
}

interface MaterialProgressInternal {
  summary: MaterialProgressSummary;
  studyRatio: number;
  subjectWeight: number;
}

function computeMaterialProgressInternal(
  material: MaterialProgressTarget,
  chunks: Chunk[],
  videoState?: VideoWatchState | null
): MaterialProgressInternal {
  const counts = countChunkBucket(chunks);
  const {
    totalChunks,
    verifiedChunks,
    consumedChunks,
    inProgressChunks,
    needsReviewChunks,
    unopenedChunks,
    studyWeightSum,
  } = counts;

  const chunkStudyRatio =
    totalChunks > 0 ? clamp01(studyWeightSum / totalChunks) : 0;
  const verifiedRatio =
    totalChunks > 0 ? clamp01(verifiedChunks / totalChunks) : 0;

  const isVideo = material.source_type === "youtube";
  const resolvedVideo = isVideo
    ? (videoState ?? material.video_progress ?? null)
    : null;

  const videoDurationSec = resolvedVideo
    ? sanitizeNonNegative(resolvedVideo.duration_sec)
    : 0;
  const rawWatchedSec = resolvedVideo
    ? sanitizeNonNegative(resolvedVideo.watched_seconds)
    : 0;
  const videoWatchedSec =
    videoDurationSec > 0
      ? Math.min(videoDurationSec, rawWatchedSec)
      : rawWatchedSec;
  const rawLastPosSec = resolvedVideo
    ? sanitizeNonNegative(resolvedVideo.last_position_sec)
    : 0;
  const lastPositionSec =
    videoDurationSec > 0
      ? Math.min(videoDurationSec, rawLastPosSec)
      : rawLastPosSec;

  const videoWatchRatio =
    videoDurationSec > 0 ? clamp01(videoWatchedSec / videoDurationSec) : 0;

  let studyRatio = chunkStudyRatio;
  if (isVideo && videoDurationSec > 0) {
    if (totalChunks === 0) {
      studyRatio = videoWatchRatio;
    } else if (totalChunks === 1 && unopenedChunks === 1) {
      // Captionless placeholder chunk stays unopened until reviewed; let watch progress count directly.
      studyRatio = Math.max(chunkStudyRatio, videoWatchRatio);
    } else {
      studyRatio = clamp01(0.5 * chunkStudyRatio + 0.5 * videoWatchRatio);
    }
  }

  const subjectWeight =
    totalChunks > 0 ? totalChunks : isVideo && videoDurationSec > 0 ? 1 : 0;

  return {
    summary: {
      materialId: material.id,
      title: material.title,
      sourceType: material.source_type,
      isVideo,
      totalChunks,
      verifiedChunks,
      consumedChunks,
      inProgressChunks,
      needsReviewChunks,
      unopenedChunks,
      studyPercent: toPercent(studyRatio),
      verifiedPercent: toPercent(verifiedRatio),
      videoWatchedSec,
      videoDurationSec,
      videoWatchPercent: toPercent(videoWatchRatio),
      lastPositionSec,
    },
    studyRatio,
    subjectWeight,
  };
}

/** Compute deterministic study & mastery progress metrics for a single material. */
export function computeMaterialProgress(
  material: MaterialProgressTarget,
  chunks: Chunk[],
  videoState?: VideoWatchState | null
): MaterialProgressSummary {
  return computeMaterialProgressInternal(material, chunks, videoState).summary;
}

/**
 * Compute deterministic subject-wide Study Progress (read/watched) separately
 * from Verified Mastery, including per-material and YouTube watch breakdowns.
 */
export function computeSubjectProgress(
  chunks: Chunk[],
  materials: StudyMaterial[],
  videoStates?: VideoWatchState[]
): SubjectProgressSummary {
  const videoStateByMaterialId = new Map<string, VideoWatchState>();
  if (videoStates) {
    for (const state of videoStates) {
      videoStateByMaterialId.set(state.material_id, state);
    }
  }

  const materialIds = new Set(materials.map((m) => m.id));
  const chunksByMaterial = new Map<string, Chunk[]>();
  const orphanChunks: Chunk[] = [];

  for (const chunk of chunks) {
    const matId = chunk.material_id || chunk.source_id;
    if (matId && materialIds.has(matId)) {
      const list = chunksByMaterial.get(matId);
      if (list) {
        list.push(chunk);
      } else {
        chunksByMaterial.set(matId, [chunk]);
      }
    } else {
      orphanChunks.push(chunk);
    }
  }

  const totals = countChunkBucket(chunks);
  const perMaterial: Record<string, MaterialProgressSummary> = {};

  let weightedStudySum = 0;
  let totalSubjectWeight = 0;
  let videoCount = 0;
  let videoWatchedSec = 0;
  let videoTotalSec = 0;

  for (const material of materials) {
    if (perMaterial[material.id]) continue;
    const matChunks = chunksByMaterial.get(material.id) ?? [];
    const videoState = videoStateByMaterialId.get(material.id) ?? null;
    const result = computeMaterialProgressInternal(
      material,
      matChunks,
      videoState
    );

    perMaterial[material.id] = result.summary;
    weightedStudySum += result.studyRatio * result.subjectWeight;
    totalSubjectWeight += result.subjectWeight;

    if (result.summary.isVideo) {
      videoCount += 1;
      videoWatchedSec += result.summary.videoWatchedSec;
      videoTotalSec += result.summary.videoDurationSec;
    }
  }

  if (orphanChunks.length > 0) {
    const orphanResult = computeMaterialProgressInternal(
      {
        id: "__other__",
        title: "Other Materials",
        source_type: "manual",
      },
      orphanChunks,
      null
    );
    perMaterial["__other__"] = orphanResult.summary;
    weightedStudySum += orphanResult.studyRatio * orphanResult.subjectWeight;
    totalSubjectWeight += orphanResult.subjectWeight;
  }

  const {
    totalChunks,
    verifiedChunks,
    consumedChunks,
    inProgressChunks,
    needsReviewChunks,
    unopenedChunks,
  } = totals;

  const studyPercent =
    totalSubjectWeight > 0
      ? toPercent(weightedStudySum / totalSubjectWeight)
      : 0;
  const verifiedPercent =
    totalChunks > 0 ? toPercent(verifiedChunks / totalChunks) : 0;
  const supposedlyConsumedPercent =
    totalChunks > 0 ? toPercent(consumedChunks / totalChunks) : 0;
  const readingInProgressPercent =
    totalChunks > 0 ? toPercent(inProgressChunks / totalChunks) : 0;
  const needsReviewPercent =
    totalChunks > 0 ? toPercent(needsReviewChunks / totalChunks) : 0;
  const unopenedPercent =
    totalChunks > 0 ? toPercent(unopenedChunks / totalChunks) : 0;
  const videoWatchPercent =
    videoTotalSec > 0 ? toPercent(videoWatchedSec / videoTotalSec) : 0;

  return {
    totalChunks,
    verifiedChunks,
    consumedChunks,
    inProgressChunks,
    needsReviewChunks,
    unopenedChunks,
    studyPercent,
    verifiedPercent,
    supposedlyConsumedPercent,
    readingInProgressPercent,
    needsReviewPercent,
    unopenedPercent,
    videoCount,
    videoWatchedSec,
    videoTotalSec,
    videoWatchPercent,
    perMaterial,
  };
}
