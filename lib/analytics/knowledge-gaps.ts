import { newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import type {
  ChunkDwellSegment,
  DiagnosedMistake,
  KnowledgeGap,
  KnowledgeGapSignals,
  KnowledgeGapStatus,
} from "@/types/study-studio-v5";

export const MAX_DWELL_DELTA_MS = 60_000;
export const DEFAULT_MS_PER_WORD = 260;
export const KNOWLEDGE_GAP_SCORE_THRESHOLD = 15;
export const RESOLVED_REOPEN_SCORE_DELTA = 15;

export interface DwellSegmentDeltaInput {
  block_index: number;
  block_hash: string;
  block_excerpt: string;
  dwell_ms_delta: number;
  revisit_delta: number;
}

export interface BlockFrictionInput {
  dwellMs: number;
  wordCount: number;
  avgMsPerWord: number;
  revisitCount: number;
  doubtCount: number;
  redOrangeHighlightCount: number;
  evalMissCount: number;
  tutorMistakeCount: number;
  blockLabel?: string;
}

export interface BlockFrictionResult {
  score: number;
  dwellRatio: number;
  zScore: number;
  signals: KnowledgeGapSignals;
}

interface RawKnowledgeGapRow {
  id: string;
  user_id: string;
  subject_id: string;
  chunk_id: string | null;
  chunk_title: string | null;
  block_index: number | null;
  concept_label: string;
  gap_score: number;
  signals_json: string;
  status: KnowledgeGapStatus;
  updated_at: string;
}

interface SubjectChunkRow {
  id: string;
  subject_id: string;
  chapter_title: string;
  topic_title: string;
  order_index: number;
  content_markdown: string;
}

interface MarkdownBlock {
  index: number;
  text: string;
  wordCount: number;
  excerpt: string;
}

interface GapCandidate {
  key: string;
  chunkId: string | null;
  blockIndex: number | null;
  conceptLabel: string;
  dwellMs: number;
  wordCount: number;
  revisitCount: number;
  doubtCount: number;
  redOrangeHighlightCount: number;
  evalMissCount: number;
  tutorMistakeCount: number;
  blockLabel?: string;
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function countWords(text: string): number {
  const cleaned = normalizeWhitespace(
    text
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#>*`|_-]{1,3}/g, " ")
  );
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function truncateExcerpt(text: string, maxLen = 220): string {
  const normalized = normalizeWhitespace(text);
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

function splitMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const normalized = markdown.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const blocks: string[] = [];
  const lines = normalized.split("\n");
  let current: string[] = [];
  let inFence = false;

  const flush = () => {
    const joined = current.join("\n").trim();
    if (joined) blocks.push(joined);
    current = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      if (inFence) {
        current.push(line);
        flush();
        inFence = false;
      } else {
        flush();
        inFence = true;
        current.push(line);
      }
      continue;
    }

    if (inFence) {
      current.push(line);
      continue;
    }

    if (!trimmed) {
      flush();
      continue;
    }

    if (/^#{1,4}\s+/.test(trimmed)) {
      flush();
      blocks.push(trimmed);
      continue;
    }

    current.push(line);
  }
  flush();

  return blocks.map((raw, idx) => ({
    index: idx,
    text: raw,
    wordCount: Math.max(1, countWords(raw)),
    excerpt: truncateExcerpt(raw, 220),
  }));
}

function parseSignalsJson(raw: string): KnowledgeGapSignals {
  try {
    const parsed = JSON.parse(raw) as Partial<KnowledgeGapSignals>;
    return {
      dwell_ms: Number(parsed.dwell_ms ?? 0) || 0,
      word_count: Number(parsed.word_count ?? 0) || 0,
      dwell_z_score: Number(parsed.dwell_z_score ?? 0) || 0,
      revisit_count: Number(parsed.revisit_count ?? 0) || 0,
      doubt_count: Number(parsed.doubt_count ?? 0) || 0,
      red_orange_highlight_count:
        Number(parsed.red_orange_highlight_count ?? 0) || 0,
      evaluation_miss_count: Number(parsed.evaluation_miss_count ?? 0) || 0,
      tutor_mistake_count: Number(parsed.tutor_mistake_count ?? 0) || 0,
      reasons: Array.isArray(parsed.reasons)
        ? parsed.reasons.filter((r): r is string => typeof r === "string")
        : [],
    };
  } catch {
    return {
      dwell_ms: 0,
      word_count: 0,
      dwell_z_score: 0,
      revisit_count: 0,
      doubt_count: 0,
      red_orange_highlight_count: 0,
      evaluation_miss_count: 0,
      tutor_mistake_count: 0,
      reasons: [],
    };
  }
}

function hydrateGapRow(row: RawKnowledgeGapRow): KnowledgeGap {
  return {
    id: row.id,
    user_id: row.user_id,
    subject_id: row.subject_id,
    chunk_id: row.chunk_id,
    chunk_title: row.chunk_title ?? null,
    block_index: row.block_index,
    concept_label: row.concept_label,
    gap_score: row.gap_score,
    signals_json: row.signals_json,
    signals: parseSignalsJson(row.signals_json),
    status: row.status,
    updated_at: row.updated_at,
  };
}

function buildGapKey(
  chunkId: string | null,
  blockIndex: number | null,
  conceptLabel: string
): string {
  if (chunkId !== null && blockIndex !== null) {
    return `${chunkId}::block::${blockIndex}`;
  }
  if (chunkId !== null) {
    return `${chunkId}::chunk`;
  }
  return `concept::${normalizeWhitespace(conceptLabel).toLowerCase()}`;
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function extractKeywords(text: string): string[] {
  return normalizeWhitespace(text)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 4);
}

function textOverlapScore(a: string, b: string): number {
  const normA = normalizeWhitespace(a).toLowerCase();
  const normB = normalizeWhitespace(b).toLowerCase();
  if (!normA || !normB) return 0;
  if (normB.includes(normA) || normA.includes(normB)) return 10;
  const wordsA = new Set(extractKeywords(normA));
  if (wordsA.size === 0) return 0;
  let matches = 0;
  for (const token of extractKeywords(normB)) {
    if (wordsA.has(token)) matches += 1;
  }
  return matches;
}

function buildConceptLabel(
  chunk: SubjectChunkRow | undefined,
  excerpt: string | undefined,
  mistakeLabel?: string
): string {
  const topic = chunk?.topic_title?.trim() || "Study Concept";
  if (mistakeLabel && mistakeLabel.trim()) {
    return chunk
      ? truncateExcerpt(`${topic}: ${mistakeLabel.trim()}`, 96)
      : truncateExcerpt(mistakeLabel.trim(), 96);
  }
  const cleanExcerpt = excerpt ? normalizeWhitespace(excerpt) : "";
  if (cleanExcerpt && cleanExcerpt.toLowerCase() !== topic.toLowerCase()) {
    const snippet = truncateExcerpt(cleanExcerpt, 58);
    return truncateExcerpt(`${topic} — ${snippet}`, 96);
  }
  return truncateExcerpt(topic, 96);
}

// ---------------- PUBLIC DWELL STORAGE ----------------

/**
 * Accumulates block-level reading dwell time (capped at 60s per flush) and revisits
 * for a single user and chunk inside a database transaction.
 */
export async function upsertChunkDwellSegments(input: {
  userId: string;
  subjectId: string;
  chunkId: string;
  segments: DwellSegmentDeltaInput[];
}): Promise<ChunkDwellSegment[]> {
  const { userId, subjectId, chunkId, segments } = input;
  if (!Array.isArray(segments) || segments.length === 0) {
    return listChunkDwellSegments(chunkId, userId);
  }

  const db = await getDbClient();
  const ts = nowIso();

  const upsertSql = `
    INSERT INTO chunk_dwell_segments (
      id, user_id, subject_id, chunk_id, block_index, block_hash, block_excerpt,
      dwell_ms, revisit_count, last_seen_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, chunk_id, block_index) DO UPDATE SET
      block_hash = CASE
        WHEN excluded.block_hash <> '' THEN excluded.block_hash
        ELSE chunk_dwell_segments.block_hash
      END,
      block_excerpt = CASE
        WHEN excluded.block_excerpt <> '' THEN excluded.block_excerpt
        ELSE chunk_dwell_segments.block_excerpt
      END,
      dwell_ms = chunk_dwell_segments.dwell_ms + excluded.dwell_ms,
      revisit_count = chunk_dwell_segments.revisit_count + excluded.revisit_count,
      last_seen_at = excluded.last_seen_at
  `;

  await db.transaction(async (tx) => {
    for (const seg of segments) {
      if (
        typeof seg.block_index !== "number" ||
        !Number.isInteger(seg.block_index) ||
        seg.block_index < 0
      ) {
        continue;
      }

      const dwellDelta = Math.round(
        clampNumber(Number(seg.dwell_ms_delta ?? 0), 0, MAX_DWELL_DELTA_MS)
      );
      const revisitDelta = Math.round(
        clampNumber(Number(seg.revisit_delta ?? 0), 0, 100)
      );
      const rawHash =
        typeof seg.block_hash === "string"
          ? seg.block_hash.trim().slice(0, 128)
          : "";
      const blockHash = rawHash || `block-${seg.block_index}`;
      const blockExcerpt =
        typeof seg.block_excerpt === "string"
          ? truncateExcerpt(seg.block_excerpt, 280)
          : "";

      await tx.execute(upsertSql, [
        newId(),
        userId,
        subjectId,
        chunkId,
        seg.block_index,
        blockHash,
        blockExcerpt,
        dwellDelta,
        revisitDelta,
        ts,
      ]);
    }
  });

  return listChunkDwellSegments(chunkId, userId);
}

/**
 * Lists stored dwell segments for a chunk and user ordered by block_index.
 */
export async function listChunkDwellSegments(
  chunkId: string,
  userId: string
): Promise<ChunkDwellSegment[]> {
  const db = await getDbClient();
  const rows = await db.query<ChunkDwellSegment>(
    `SELECT id, user_id, subject_id, chunk_id, block_index, block_hash, block_excerpt,
              dwell_ms, revisit_count, last_seen_at
       FROM chunk_dwell_segments
       WHERE chunk_id = ? AND user_id = ?
       ORDER BY block_index ASC`,
    [chunkId, userId]
  );
  return rows.map((r) => ({
    ...r,
    block_index: Number(r.block_index) || 0,
    dwell_ms: Number(r.dwell_ms) || 0,
    revisit_count: Number(r.revisit_count) || 0,
  }));
}

// ---------------- PURE FRICTION SCORING ENGINE ----------------

/**
 * Computes a deterministic 0–100 friction score, dwell ratio, dwell z-score,
 * and human-readable struggle reasons from multi-signal block metrics.
 */
export function computeBlockFrictionScore(
  input: BlockFrictionInput
): BlockFrictionResult {
  const dwellMs = Math.max(
    0,
    Number.isFinite(input.dwellMs) ? Math.round(input.dwellMs) : 0
  );
  const rawWordCount = Math.max(
    0,
    Number.isFinite(input.wordCount) ? Math.round(input.wordCount) : 0
  );
  const effectiveWords = Math.max(8, rawWordCount);
  const safeAvgMsPerWord =
    Number.isFinite(input.avgMsPerWord) && input.avgMsPerWord > 0
      ? clampNumber(input.avgMsPerWord, 80, 2000)
      : DEFAULT_MS_PER_WORD;

  const revisitCount = Math.max(
    0,
    Number.isFinite(input.revisitCount) ? Math.round(input.revisitCount) : 0
  );
  const doubtCount = Math.max(
    0,
    Number.isFinite(input.doubtCount) ? Math.round(input.doubtCount) : 0
  );
  const redOrangeHighlightCount = Math.max(
    0,
    Number.isFinite(input.redOrangeHighlightCount)
      ? Math.round(input.redOrangeHighlightCount)
      : 0
  );
  const evalMissCount = Math.max(
    0,
    Number.isFinite(input.evalMissCount) ? Math.round(input.evalMissCount) : 0
  );
  const tutorMistakeCount = Math.max(
    0,
    Number.isFinite(input.tutorMistakeCount)
      ? Math.round(input.tutorMistakeCount)
      : 0
  );

  const expectedMs = Math.max(1500, effectiveWords * safeAvgMsPerWord);
  const dwellRatio = dwellMs > 0 ? round2(dwellMs / expectedMs) : 0;
  const stdDevMs = Math.max(2500, expectedMs * 0.65);
  const zScore = dwellMs > 0 ? round2((dwellMs - expectedMs) / stdDevMs) : 0;

  const dwellScore =
    dwellRatio > 1.35 && dwellMs >= 2000
      ? Math.min(32, (dwellRatio - 1.25) * 10 + Math.max(0, zScore) * 2)
      : 0;
  const revisitScore =
    revisitCount > 0 ? Math.min(18, 6 + (revisitCount - 1) * 6) : 0;
  const doubtScore = doubtCount > 0 ? Math.min(22, doubtCount * 11) : 0;
  const highlightScore =
    redOrangeHighlightCount > 0
      ? Math.min(22, redOrangeHighlightCount * 12)
      : 0;
  const evalScore = evalMissCount > 0 ? Math.min(32, evalMissCount * 24) : 0;
  const tutorScore =
    tutorMistakeCount > 0 ? Math.min(32, tutorMistakeCount * 24) : 0;

  const totalRaw =
    dwellScore +
    revisitScore +
    doubtScore +
    highlightScore +
    evalScore +
    tutorScore;
  const score = Math.round(clampNumber(totalRaw, 0, 100));

  const reasons: string[] = [];
  if (dwellRatio >= 1.5 && dwellMs >= 2000) {
    const targetSuffix = input.blockLabel ? ` on ${input.blockLabel}` : "";
    reasons.push(
      `Spent ${dwellRatio.toFixed(1)}x expected reading time${targetSuffix}`
    );
  }
  if (revisitCount >= 1) {
    reasons.push(`Revisited ${revisitCount}x`);
  }
  if (doubtCount >= 1) {
    reasons.push(
      `${doubtCount} ${doubtCount === 1 ? "doubt" : "doubts"} asked`
    );
  }
  if (redOrangeHighlightCount >= 1) {
    reasons.push(
      `${redOrangeHighlightCount} red/orange struggle ${
        redOrangeHighlightCount === 1 ? "highlight" : "highlights"
      }`
    );
  }
  if (evalMissCount >= 1) {
    reasons.push(
      evalMissCount === 1
        ? "Missed evaluation question"
        : `Missed ${evalMissCount} evaluation questions`
    );
  }
  if (tutorMistakeCount >= 1) {
    reasons.push(
      tutorMistakeCount === 1
        ? "Diagnosed Socratic tutor mistake"
        : `${tutorMistakeCount} diagnosed Socratic tutor mistakes`
    );
  }

  return {
    score,
    dwellRatio,
    zScore,
    signals: {
      dwell_ms: dwellMs,
      word_count: rawWordCount,
      dwell_z_score: zScore,
      revisit_count: revisitCount,
      doubt_count: doubtCount,
      red_orange_highlight_count: redOrangeHighlightCount,
      evaluation_miss_count: evalMissCount,
      tutor_mistake_count: tutorMistakeCount,
      reasons,
    },
  };
}

// ---------------- SUBJECT KNOWLEDGE GAP RECOMPUTATION ----------------

/**
 * Recomputes ranked knowledge gaps for a subject & user by fusing dwell segments,
 * doubts, red/orange highlights, missed evaluation questions, and Socratic tutor mistakes.
 */
export async function recomputeSubjectKnowledgeGaps(
  subjectId: string,
  userId: string
): Promise<KnowledgeGap[]> {
  const db = await getDbClient();

  const chunks = await db.query<SubjectChunkRow>(
    `SELECT id, subject_id, chapter_title, topic_title, order_index, content_markdown
       FROM chunks
       WHERE subject_id = ?
       ORDER BY order_index ASC`,
    [subjectId]
  );
  const chunkMap = new Map<string, SubjectChunkRow>(
    chunks.map((c) => [c.id, c])
  );
  const mdBlocksByChunk = new Map<string, MarkdownBlock[]>(
    chunks.map((c) => [c.id, splitMarkdownBlocks(c.content_markdown)])
  );

  const rawDwellRows = await db.query<ChunkDwellSegment>(
    `SELECT id, user_id, subject_id, chunk_id, block_index, block_hash, block_excerpt,
              dwell_ms, revisit_count, last_seen_at
       FROM chunk_dwell_segments
       WHERE subject_id = ? AND user_id = ?
       ORDER BY chunk_id ASC, block_index ASC`,
    [subjectId, userId]
  );
  const dwellRows = rawDwellRows.map((r) => ({
    ...r,
    block_index: Number(r.block_index) || 0,
    dwell_ms: Number(r.dwell_ms) || 0,
    revisit_count: Number(r.revisit_count) || 0,
  }));

  const dwellByChunk = new Map<string, ChunkDwellSegment[]>();
  for (const row of dwellRows) {
    const arr = dwellByChunk.get(row.chunk_id) ?? [];
    arr.push(row);
    dwellByChunk.set(row.chunk_id, arr);
  }

  // Estimate block word count using excerpt or corresponding markdown block, and compute user's baseline pace
  const resolveSegmentWordCount = (seg: ChunkDwellSegment): number => {
    const excerptWords = countWords(seg.block_excerpt);
    const mdBlocks = mdBlocksByChunk.get(seg.chunk_id) ?? [];
    const byIndex = mdBlocks[seg.block_index];
    if (byIndex) {
      if (
        !seg.block_excerpt ||
        textOverlapScore(seg.block_excerpt.slice(0, 60), byIndex.text) > 0
      ) {
        return Math.max(excerptWords, byIndex.wordCount);
      }
    }
    const matched = mdBlocks.find(
      (b) => textOverlapScore(seg.block_excerpt.slice(0, 60), b.text) >= 3
    );
    if (matched) return Math.max(excerptWords, matched.wordCount);
    return Math.max(12, excerptWords);
  };

  const paceSamples: number[] = [];
  for (const seg of dwellRows) {
    const wc = resolveSegmentWordCount(seg);
    if (wc >= 8 && seg.dwell_ms >= 1500) {
      paceSamples.push(seg.dwell_ms / wc);
    }
  }
  const medianPace = paceSamples.length >= 3 ? computeMedian(paceSamples) : null;
  const baselineMsPerWord =
    medianPace !== null
      ? clampNumber(medianPace, 150, 600)
      : DEFAULT_MS_PER_WORD;

  // Doubts (user role only)
  const doubtRows = await db.query<{
    chunk_id: string;
    message_markdown: string;
  }>(
    `SELECT d.chunk_id, d.message_markdown
       FROM doubts d
       JOIN chunks c ON c.id = d.chunk_id
       WHERE c.subject_id = ? AND d.role = 'user'`,
    [subjectId]
  );
  const doubtsByChunk = new Map<string, string[]>();
  for (const row of doubtRows) {
    const list = doubtsByChunk.get(row.chunk_id) ?? [];
    list.push(row.message_markdown);
    doubtsByChunk.set(row.chunk_id, list);
  }

  // Red & Orange highlights
  const highlightRows = await db.query<{
    chunk_id: string;
    exact_text: string;
  }>(
    `SELECT chunk_id, exact_text
       FROM highlights
       WHERE subject_id = ? AND color IN ('red', 'orange')`,
    [subjectId]
  );
  const highlightsByChunk = new Map<string, string[]>();
  for (const row of highlightRows) {
    const list = highlightsByChunk.get(row.chunk_id) ?? [];
    list.push(row.exact_text);
    highlightsByChunk.set(row.chunk_id, list);
  }

  // Evaluation misses (ai_score < 60)
  const evalMissRows = await db.query<{
    chunk_id: string;
    miss_count: number | string;
  }>(
    `SELECT eq.chunk_id, COUNT(*) AS miss_count
       FROM evaluation_questions eq
       JOIN evaluations e ON e.id = eq.evaluation_id
       WHERE e.subject_id = ?
         AND eq.ai_score IS NOT NULL
         AND eq.ai_score < 60
       GROUP BY eq.chunk_id`,
    [subjectId]
  );
  const evalMissesByChunk = new Map<string, number>(
    evalMissRows.map((r) => [r.chunk_id, Number(r.miss_count) || 0])
  );

  // Tutor session diagnosed mistakes
  const tutorRows = await db.query<{
    chunk_id: string | null;
    diagnosed_mistakes_json: string;
  }>(
    `SELECT chunk_id, diagnosed_mistakes_json
       FROM tutor_sessions
       WHERE subject_id = ? AND user_id = ?`,
    [subjectId, userId]
  );

  const tutorMistakesByChunk = new Map<string, DiagnosedMistake[]>();
  const unlinkedTutorMistakes = new Map<string, DiagnosedMistake[]>();

  for (const row of tutorRows) {
    let parsed: DiagnosedMistake[] = [];
    try {
      const raw = JSON.parse(row.diagnosed_mistakes_json);
      if (Array.isArray(raw)) {
        parsed = raw.filter(
          (m): m is DiagnosedMistake =>
            Boolean(m && typeof m === "object" && typeof m.concept_label === "string")
        );
      }
    } catch {
      parsed = [];
    }
    if (parsed.length === 0) continue;

    if (row.chunk_id && chunkMap.has(row.chunk_id)) {
      const list = tutorMistakesByChunk.get(row.chunk_id) ?? [];
      list.push(...parsed);
      tutorMistakesByChunk.set(row.chunk_id, list);
    } else {
      for (const mistake of parsed) {
        const key = normalizeWhitespace(mistake.concept_label).toLowerCase();
        if (!key) continue;
        const list = unlinkedTutorMistakes.get(key) ?? [];
        list.push(mistake);
        unlinkedTutorMistakes.set(key, list);
      }
    }
  }

  // Build candidates per chunk
  const candidates: GapCandidate[] = [];

  for (const chunk of chunks) {
    const segments = dwellByChunk.get(chunk.id) ?? [];
    const doubts = doubtsByChunk.get(chunk.id) ?? [];
    const redOranges = highlightsByChunk.get(chunk.id) ?? [];
    const evalMissCount = evalMissesByChunk.get(chunk.id) ?? 0;
    const tutorMistakes = tutorMistakesByChunk.get(chunk.id) ?? [];

    if (
      segments.length === 0 &&
      doubts.length === 0 &&
      redOranges.length === 0 &&
      evalMissCount === 0 &&
      tutorMistakes.length === 0
    ) {
      continue;
    }

    if (segments.length > 0) {
      const segCandidates = segments.map((seg) => ({
        seg,
        wordCount: resolveSegmentWordCount(seg),
        matchedDoubts: 0,
        matchedHighlights: 0,
      }));

      let residualDoubts = 0;
      for (const msg of doubts) {
        let bestIdx = -1;
        let bestScore = 0;
        for (let i = 0; i < segCandidates.length; i++) {
          const overlap = textOverlapScore(msg, segCandidates[i].seg.block_excerpt);
          if (overlap > bestScore) {
            bestScore = overlap;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0 && bestScore >= 2) {
          segCandidates[bestIdx].matchedDoubts += 1;
        } else {
          residualDoubts += 1;
        }
      }

      let residualHighlights = 0;
      for (const exact of redOranges) {
        let bestIdx = -1;
        let bestScore = 0;
        for (let i = 0; i < segCandidates.length; i++) {
          const overlap = textOverlapScore(
            exact,
            segCandidates[i].seg.block_excerpt
          );
          if (overlap > bestScore) {
            bestScore = overlap;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0 && bestScore >= 1) {
          segCandidates[bestIdx].matchedHighlights += 1;
        } else {
          residualHighlights += 1;
        }
      }

      // Attribute chunk-level signals (eval misses, tutor mistakes, residual doubts/highlights)
      // to the segment with the highest baseline friction in this chunk.
      let primaryIdx = 0;
      let primaryPreScore = -1;
      for (let i = 0; i < segCandidates.length; i++) {
        const sc = segCandidates[i];
        const pre = computeBlockFrictionScore({
          dwellMs: sc.seg.dwell_ms,
          wordCount: sc.wordCount,
          avgMsPerWord: baselineMsPerWord,
          revisitCount: sc.seg.revisit_count,
          doubtCount: sc.matchedDoubts,
          redOrangeHighlightCount: sc.matchedHighlights,
          evalMissCount: 0,
          tutorMistakeCount: 0,
        });
        const tieBreak = pre.score * 1_000_000 + sc.seg.dwell_ms;
        if (tieBreak > primaryPreScore) {
          primaryPreScore = tieBreak;
          primaryIdx = i;
        }
      }

      const primarySeg = segCandidates[primaryIdx];
      const hasEngagedSegment =
        primarySeg.seg.dwell_ms >= 1500 ||
        primarySeg.seg.revisit_count > 0 ||
        primarySeg.matchedDoubts > 0 ||
        primarySeg.matchedHighlights > 0;

      for (let i = 0; i < segCandidates.length; i++) {
        const sc = segCandidates[i];
        const isPrimary = i === primaryIdx && hasEngagedSegment;
        const mistakeLabel =
          isPrimary && tutorMistakes.length > 0
            ? tutorMistakes[0].concept_label
            : undefined;
        const conceptLabel = buildConceptLabel(
          chunk,
          sc.seg.block_excerpt,
          mistakeLabel
        );

        candidates.push({
          key: buildGapKey(chunk.id, sc.seg.block_index, conceptLabel),
          chunkId: chunk.id,
          blockIndex: sc.seg.block_index,
          conceptLabel,
          dwellMs: sc.seg.dwell_ms,
          wordCount: sc.wordCount,
          revisitCount: sc.seg.revisit_count,
          doubtCount: sc.matchedDoubts + (isPrimary ? residualDoubts : 0),
          redOrangeHighlightCount:
            sc.matchedHighlights + (isPrimary ? residualHighlights : 0),
          evalMissCount: isPrimary ? evalMissCount : 0,
          tutorMistakeCount: isPrimary ? tutorMistakes.length : 0,
          blockLabel: `Para ${sc.seg.block_index + 1}`,
        });
      }

      if (
        !hasEngagedSegment &&
        (residualDoubts > 0 ||
          residualHighlights > 0 ||
          evalMissCount > 0 ||
          tutorMistakes.length > 0)
      ) {
        const chunkWordCount = Math.max(12, countWords(chunk.content_markdown));
        const conceptLabel = buildConceptLabel(
          chunk,
          undefined,
          tutorMistakes[0]?.concept_label
        );
        candidates.push({
          key: buildGapKey(chunk.id, null, conceptLabel),
          chunkId: chunk.id,
          blockIndex: null,
          conceptLabel,
          dwellMs: 0,
          wordCount: chunkWordCount,
          revisitCount: 0,
          doubtCount: residualDoubts,
          redOrangeHighlightCount: residualHighlights,
          evalMissCount,
          tutorMistakeCount: tutorMistakes.length,
        });
      }
    } else {
      const chunkWordCount = Math.max(12, countWords(chunk.content_markdown));
      const conceptLabel = buildConceptLabel(
        chunk,
        undefined,
        tutorMistakes[0]?.concept_label
      );
      candidates.push({
        key: buildGapKey(chunk.id, null, conceptLabel),
        chunkId: chunk.id,
        blockIndex: null,
        conceptLabel,
        dwellMs: 0,
        wordCount: chunkWordCount,
        revisitCount: 0,
        doubtCount: doubts.length,
        redOrangeHighlightCount: redOranges.length,
        evalMissCount,
        tutorMistakeCount: tutorMistakes.length,
      });
    }
  }

  for (const [, mistakes] of unlinkedTutorMistakes) {
    const label = truncateExcerpt(mistakes[0].concept_label, 96);
    candidates.push({
      key: buildGapKey(null, null, label),
      chunkId: null,
      blockIndex: null,
      conceptLabel: label,
      dwellMs: 0,
      wordCount: 40,
      revisitCount: 0,
      doubtCount: 0,
      redOrangeHighlightCount: 0,
      evalMissCount: 0,
      tutorMistakeCount: mistakes.length,
    });
  }

  // Score and filter qualified gaps
  const qualified = candidates
    .map((cand) => {
      const friction = computeBlockFrictionScore({
        dwellMs: cand.dwellMs,
        wordCount: cand.wordCount,
        avgMsPerWord: baselineMsPerWord,
        revisitCount: cand.revisitCount,
        doubtCount: cand.doubtCount,
        redOrangeHighlightCount: cand.redOrangeHighlightCount,
        evalMissCount: cand.evalMissCount,
        tutorMistakeCount: cand.tutorMistakeCount,
        blockLabel: cand.blockLabel,
      });
      return { cand, friction };
    })
    .filter(
      ({ cand, friction }) =>
        friction.score >= KNOWLEDGE_GAP_SCORE_THRESHOLD ||
        cand.evalMissCount > 0 ||
        cand.tutorMistakeCount > 0
    );

  // Reconcile against existing persisted gaps (preserving 'resolved' unless score jumps > +15)
  const existingRows = await db.query<
    Omit<RawKnowledgeGapRow, "chunk_title">
  >(
    `SELECT id, user_id, subject_id, chunk_id, block_index, concept_label,
              gap_score, signals_json, status, updated_at
       FROM knowledge_gaps
       WHERE subject_id = ? AND user_id = ?`,
    [subjectId, userId]
  );

  const existingByKey = new Map<string, Omit<RawKnowledgeGapRow, "chunk_title">>();
  for (const row of existingRows) {
    const k = buildGapKey(row.chunk_id, row.block_index, row.concept_label);
    existingByKey.set(k, row);
  }

  const ts = nowIso();
  const retainedIds = new Set<string>();

  const insertSql = `
    INSERT INTO knowledge_gaps (
      id, user_id, subject_id, chunk_id, block_index, concept_label,
      gap_score, signals_json, status, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const updateSql = `
    UPDATE knowledge_gaps
    SET chunk_id = ?, block_index = ?, concept_label = ?, gap_score = ?,
        signals_json = ?, status = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `;

  const deleteSql = `DELETE FROM knowledge_gaps WHERE id = ? AND user_id = ?`;

  await db.transaction(async (tx) => {
    for (const { cand, friction } of qualified) {
      const existing = existingByKey.get(cand.key);
      const signalsJson = JSON.stringify(friction.signals);

      if (existing) {
        retainedIds.add(existing.id);
        let nextStatus: KnowledgeGapStatus = existing.status;
        if (existing.status === "resolved") {
          const scoreDelta = friction.score - Number(existing.gap_score ?? 0);
          if (scoreDelta > RESOLVED_REOPEN_SCORE_DELTA) {
            nextStatus = "open";
          }
        }
        await tx.execute(updateSql, [
          cand.chunkId,
          cand.blockIndex,
          cand.conceptLabel,
          friction.score,
          signalsJson,
          nextStatus,
          ts,
          existing.id,
          userId,
        ]);
      } else {
        const id = newId();
        retainedIds.add(id);
        await tx.execute(insertSql, [
          id,
          userId,
          subjectId,
          cand.chunkId,
          cand.blockIndex,
          cand.conceptLabel,
          friction.score,
          signalsJson,
          "open",
          ts,
        ]);
      }
    }

    for (const existing of existingRows) {
      if (!retainedIds.has(existing.id)) {
        await tx.execute(deleteSql, [existing.id, userId]);
      }
    }
  });

  return listSubjectKnowledgeGaps(subjectId, userId);
}

/**
 * Lists all knowledge gaps for a subject & user ordered by gap_score DESC.
 */
export async function listSubjectKnowledgeGaps(
  subjectId: string,
  userId: string
): Promise<KnowledgeGap[]> {
  const db = await getDbClient();
  const rows = await db.query<RawKnowledgeGapRow>(
    `SELECT kg.id, kg.user_id, kg.subject_id, kg.chunk_id,
              c.topic_title AS chunk_title,
              kg.block_index, kg.concept_label, kg.gap_score,
              kg.signals_json, kg.status, kg.updated_at
       FROM knowledge_gaps kg
       LEFT JOIN chunks c ON c.id = kg.chunk_id
       WHERE kg.subject_id = ? AND kg.user_id = ?
       ORDER BY kg.gap_score DESC, kg.updated_at DESC`,
    [subjectId, userId]
  );

  return rows.map(hydrateGapRow);
}

/**
 * Updates the status ('open' | 'practicing' | 'resolved') of a knowledge gap
 * owned by the specified user (and optionally scoped to a subject).
 */
export async function updateKnowledgeGapStatus(input: {
  gapId: string;
  userId: string;
  status: KnowledgeGapStatus;
  subjectId?: string;
}): Promise<KnowledgeGap | null> {
  const { gapId, userId, status, subjectId } = input;
  if (status !== "open" && status !== "practicing" && status !== "resolved") {
    return null;
  }

  const db = await getDbClient();
  const ts = nowIso();
  const res = subjectId
    ? await db.execute(
        `UPDATE knowledge_gaps
           SET status = ?, updated_at = ?
           WHERE id = ? AND user_id = ? AND subject_id = ?`,
        [status, ts, gapId, userId, subjectId]
      )
    : await db.execute(
        `UPDATE knowledge_gaps
           SET status = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`,
        [status, ts, gapId, userId]
      );

  if (res.changes === 0) return null;

  const row =
    (await db.queryOne<RawKnowledgeGapRow>(
      `SELECT kg.id, kg.user_id, kg.subject_id, kg.chunk_id,
              c.topic_title AS chunk_title,
              kg.block_index, kg.concept_label, kg.gap_score,
              kg.signals_json, kg.status, kg.updated_at
       FROM knowledge_gaps kg
       LEFT JOIN chunks c ON c.id = kg.chunk_id
       WHERE kg.id = ? AND kg.user_id = ?`,
      [gapId, userId]
    )) ?? undefined;

  return row ? hydrateGapRow(row) : null;
}
