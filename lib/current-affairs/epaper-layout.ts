import { GoogleGenAI, Type } from "@google/genai";
import {
  consumeAiQuotaOrThrow,
  getManagedGeminiApiKey,
  isByokUser,
  QuotaExceededError,
} from "@/lib/ai/quota";
import {
  listCaClippings,
  upsertCaClippings,
  type UpsertCaClippingInput,
} from "@/lib/current-affairs/epaper-store";
import {
  CA_BLOCK_TYPES,
  type CaBlockType,
  type CaBoundingBox,
  type CaClipping,
  type CaIngestionJob,
  type CaPageExtract,
  type CaTextItem,
} from "@/lib/current-affairs/epaper-types";
import { EPAPER_WORD_SET } from "@/lib/current-affairs/epaper-words";
import {
  getSetting,
  LOCAL_GUEST_USER_ID,
  nowIso,
} from "@/lib/db";
import { getDbClient } from "@/lib/db/client";

const DEFAULT_TRACK_NAME = "NLSAT-LLB 2027";
const DEFAULT_VISION_MODEL = "gemini-helium";
const MAX_BATCH_PAGES = 3;
const BBOX_MARGIN_RATIO = 0.005; // 0.5% margin around predicted bbox
const LIGATURES = ["ffi", "ffl", "fi", "fl", "ff"] as const;

const VALID_BLOCK_TYPES = new Set<string>(CA_BLOCK_TYPES);

export const IMPORTANCE_ELIGIBLE_BLOCK_TYPES = new Set<CaBlockType>([
  "article",
  "editorial",
  "column",
  "explainer",
  "interview",
  "feature",
]);

export interface LigatureRepairEntry {
  from: string;
  to: string;
  rule: string;
}

export interface StageBBlockOutput {
  order_on_page: number;
  block_type: CaBlockType;
  headline: string | null;
  bbox: CaBoundingBox;
  importance_tier?: string | null;
  importance_score?: number | null;
  importance_reason?: string | null;
  continuation_markers?: string[];
}

export interface StageBPageLayout {
  pdf_page: number;
  blocks: StageBBlockOutput[];
}

export type StageBVisionCallFn = (input: {
  pages: CaPageExtract[];
  thumbnails: Record<number, string>;
  trackName: string;
  systemInstruction: string;
  prompt: string;
}) => Promise<StageBPageLayout[] | string>;

export interface RunStageBBatchInput {
  jobId: string;
  userId?: string | null;
  pages: CaPageExtract[];
  thumbnails?: Record<number, string>;
  trackName?: string;
  isByok?: boolean;
  model?: string;
  apiKey?: string;
  visionCallFn?: StageBVisionCallFn;
}

export interface RunStageBBatchResult {
  status: "ok" | "paused_rate_limit";
  paused: boolean;
  pauseReason: string | null;
  job: CaIngestionJob | null;
  clippings: CaClipping[];
  continuationMarkersByKey: Record<string, string[]>;
}

function normalizeUserId(userId?: string | null): string {
  const trimmed = typeof userId === "string" ? userId.trim() : "";
  return trimmed || LOCAL_GUEST_USER_ID;
}

function applyTokenCasing(original: string, repairedLower: string): string {
  if (original === original.toUpperCase()) {
    return repairedLower.toUpperCase();
  }
  if (
    original[0] === original[0].toUpperCase() &&
    original.slice(1) === original.slice(1).toLowerCase()
  ) {
    return repairedLower[0].toUpperCase() + repairedLower.slice(1);
  }
  return repairedLower;
}

function findUniqueLigatureCandidate(
  lower: string,
  wordSet: ReadonlySet<string>,
  positions: number[]
): { word: string; ligature: string } | null {
  const matches = new Map<string, string>();
  for (const lig of LIGATURES) {
    for (const pos of positions) {
      const candidate = lower.slice(0, pos) + lig + lower.slice(pos);
      if (wordSet.has(candidate) && !matches.has(candidate)) {
        matches.set(candidate, lig);
      }
    }
  }
  if (matches.size !== 1) return null;
  const entry = matches.entries().next().value as [string, string];
  return { word: entry[0], ligature: entry[1] };
}

/**
 * Dictionary-verified missing-ligature repair (`fi`, `fl`, `ff`, `ffi`, `ffl`).
 * Strictly skips any token already present in `wordSet` and only applies a
 * repair when there is a single unambiguous candidate present in `wordSet`.
 */
export function repairLigatures(
  text: string,
  wordSet: ReadonlySet<string> = EPAPER_WORD_SET
): { text: string; repairs: LigatureRepairEntry[] } {
  const repairs: LigatureRepairEntry[] = [];
  if (!text) return { text: "", repairs };

  const repairedText = text.replace(/[A-Za-z]+/g, (token) => {
    if (token.length < 3) return token;
    // Do not mutate short ALL-CAPS acronyms (e.g., RBI, CJI, GDP, OIC)
    if (token.length <= 5 && token === token.toUpperCase()) return token;

    const lower = token.toLowerCase();
    if (wordSet.has(lower)) return token;

    const interiorPositions: number[] = [];
    for (let i = 1; i < lower.length; i += 1) {
      interiorPositions.push(i);
    }

    let match = findUniqueLigatureCandidate(lower, wordSet, interiorPositions);
    if (!match) {
      match = findUniqueLigatureCandidate(lower, wordSet, [0, lower.length]);
    }
    if (!match) return token;

    const repaired = applyTokenCasing(token, match.word);
    repairs.push({
      from: token,
      to: repaired,
      rule: `ligature_insert:${match.ligature}`,
    });
    return repaired;
  });

  return { text: repairedText, repairs };
}

function joinLineTokens(tokens: CaTextItem[]): string {
  let out = "";
  for (const item of tokens) {
    const t = item.text.trim();
    if (!t) continue;
    if (!out) {
      out = t;
      continue;
    }
    const noSpaceBefore = /^[,.;:!?%)\]]/.test(t);
    const noSpaceAfter = /[(\[“"']$/.test(out);
    out += noSpaceBefore || noSpaceAfter ? t : ` ${t}`;
  }
  return out;
}

function sortColumnItemsIntoText(items: CaTextItem[]): string {
  if (items.length === 0) return "";
  const sortedByY = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: Array<{ y: number; h: number; items: CaTextItem[] }> = [];

  for (const item of sortedByY) {
    const lineTol = Math.max(2, (item.h || 10) * 0.6);
    const target = lines.find(
      (line) => Math.abs(line.y - item.y) <= Math.max(lineTol, line.h * 0.6)
    );
    if (target) {
      target.items.push(item);
      target.y = Math.min(target.y, item.y);
      target.h = Math.max(target.h, item.h || 10);
    } else {
      lines.push({ y: item.y, h: item.h || 10, items: [item] });
    }
  }

  lines.sort((a, b) => a.y - b.y);
  return lines
    .map((line) => {
      line.items.sort((a, b) => a.x - b.x);
      return joinLineTokens(line.items);
    })
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function clusterItemsIntoColumns(
  items: CaTextItem[],
  pageWidth: number
): CaTextItem[][] {
  if (items.length <= 1) return items.length === 1 ? [items] : [];

  const mergeGap = Math.max(8, Math.min(24, pageWidth * 0.012));
  const sorted = [...items].sort((a, b) => a.x - b.x || a.y - b.y);
  const columns: Array<{ minX: number; maxX: number; items: CaTextItem[] }> = [];

  for (const item of sorted) {
    const startX = item.x;
    const endX = item.x + Math.max(item.w, 1);

    let matchedCol: { minX: number; maxX: number; items: CaTextItem[] } | null =
      null;
    for (const col of columns) {
      const overlapsOrClose =
        startX <= col.maxX + mergeGap && endX >= col.minX - mergeGap;
      if (overlapsOrClose) {
        matchedCol = col;
        break;
      }
    }

    if (matchedCol) {
      matchedCol.items.push(item);
      matchedCol.minX = Math.min(matchedCol.minX, startX);
      matchedCol.maxX = Math.max(matchedCol.maxX, endX);
    } else {
      columns.push({ minX: startX, maxX: endX, items: [item] });
    }
  }

  // Merge any columns that became overlapping after expansion
  let merged = true;
  while (merged) {
    merged = false;
    columns.sort((a, b) => a.minX - b.minX);
    for (let i = 0; i < columns.length - 1; i += 1) {
      const a = columns[i];
      const b = columns[i + 1];
      if (b.minX <= a.maxX + mergeGap) {
        a.minX = Math.min(a.minX, b.minX);
        a.maxX = Math.max(a.maxX, b.maxX);
        a.items.push(...b.items);
        columns.splice(i + 1, 1);
        merged = true;
        break;
      }
    }
  }

  columns.sort((a, b) => a.minX - b.minX);
  return columns.map((c) => c.items);
}

/**
 * Selects native PDF text items whose centers lie inside the 0–1000 bbox
 * (expanded by 0.5% of page width/height) and orders them in reading column order.
 */
export function bindNativeTextToBbox(
  textItems: CaTextItem[],
  bbox: CaBoundingBox,
  pageWidth: number,
  pageHeight: number
): { text: string; items: CaTextItem[] } {
  const safeW = Math.max(1, pageWidth);
  const safeH = Math.max(1, pageHeight);
  const marginX = safeW * BBOX_MARGIN_RATIO;
  const marginY = safeH * BBOX_MARGIN_RATIO;

  const ymin = Math.min(bbox.ymin, bbox.ymax);
  const ymax = Math.max(bbox.ymin, bbox.ymax);
  const xmin = Math.min(bbox.xmin, bbox.xmax);
  const xmax = Math.max(bbox.xmin, bbox.xmax);

  const xMin = (xmin / 1000) * safeW - marginX;
  const xMax = (xmax / 1000) * safeW + marginX;
  const yMin = (ymin / 1000) * safeH - marginY;
  const yMax = (ymax / 1000) * safeH + marginY;

  const inside = textItems.filter((item) => {
    const cx = item.x + item.w / 2;
    const cy = item.y + item.h / 2;
    return cx >= xMin && cx <= xMax && cy >= yMin && cy <= yMax;
  });

  if (inside.length === 0) {
    return { text: "", items: [] };
  }

  const bboxWidth = Math.max(1, xMax - xMin);
  // Keep wide top headlines (spanning >55% of a wide bbox) ahead of column flow
  const spanningThreshold = bboxWidth * 0.55;
  const minXInside = Math.min(...inside.map((i) => i.x));
  const maxXInside = Math.max(...inside.map((i) => i.x + Math.max(i.w, 1)));
  const spanWide = maxXInside - minXInside > bboxWidth * 0.45;

  const spanningHeaders: CaTextItem[] = [];
  const columnCandidates: CaTextItem[] = [];

  if (spanWide) {
    const nonSpanning = inside.filter((i) => i.w < spanningThreshold);
    const bodyTopY =
      nonSpanning.length > 0
        ? Math.min(...nonSpanning.map((i) => i.y))
        : Number.POSITIVE_INFINITY;
    for (const item of inside) {
      if (item.w >= spanningThreshold && item.y <= bodyTopY + Math.max(4, item.h)) {
        spanningHeaders.push(item);
      } else {
        columnCandidates.push(item);
      }
    }
  } else {
    columnCandidates.push(...inside);
  }

  const headerText = sortColumnItemsIntoText(spanningHeaders);
  const columns = clusterItemsIntoColumns(columnCandidates, safeW);
  const columnTexts = columns.map((col) => sortColumnItemsIntoText(col));

  const combinedText = [headerText, ...columnTexts]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  const orderedItems = [
    ...spanningHeaders.sort((a, b) => a.y - b.y || a.x - b.x),
    ...columns.flatMap((col) =>
      [...col].sort((a, b) => a.y - b.y || a.x - b.x)
    ),
  ];

  return { text: combinedText, items: orderedItems };
}

function normalizeForChecksum(input: string): string {
  return input
    .toLowerCase()
    .replace(/[\u2018\u2019\u201C\u201D'"`]/g, "")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Verifies that bound native text begins with the first 6 normalized words of
 * the predicted headline (or all words if the headline has fewer than 6 words).
 */
export function checkHeadlineChecksum(
  headline: string | null | undefined,
  boundText: string
): boolean {
  if (!headline || !headline.trim()) return true;
  const headlineWords = normalizeForChecksum(headline).split(" ").filter(Boolean);
  if (headlineWords.length === 0) return true;

  const prefixWords = headlineWords.slice(0, 6);
  const prefix = prefixWords.join(" ");
  const boundNorm = normalizeForChecksum(boundText);
  if (!boundNorm) return false;
  return boundNorm === prefix || boundNorm.startsWith(`${prefix} `);
}

export function isRateLimitError(err: unknown): boolean {
  if (err instanceof QuotaExceededError) return true;
  if (typeof err === "object" && err !== null) {
    const status = (err as { status?: unknown }).status;
    if (status === 429) return true;
    const code = (err as { code?: unknown }).code;
    if (
      code === 429 ||
      code === "AI_GLOBAL_QUOTA_EXCEEDED" ||
      code === "AI_USER_QUOTA_EXCEEDED" ||
      code === "RESOURCE_EXHAUSTED"
    ) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /\b429\b|RESOURCE_EXHAUSTED|rate[\s_-]*limit|AI_GLOBAL_QUOTA_EXCEEDED|AI_USER_QUOTA_EXCEEDED/i.test(
    msg
  );
}

/**
 * Pauses the ingestion job immediately with an explicit error message and
 * cleared lease (`lease_expires_at = NULL`). Never modifies clipping importance.
 */
export async function pauseJobForRateLimit(
  jobId: string,
  userId: string,
  reason: string
): Promise<CaIngestionJob | null> {
  const db = await getDbClient();
  const normalizedUserId = normalizeUserId(userId);
  const ts = nowIso();

  const row =
    (await db.queryOne<{ id: string; stage_timings_json: string }>(
      `SELECT id, stage_timings_json FROM ca_ingestion_jobs
       WHERE id = ? AND user_id = ? LIMIT 1`,
      [jobId, normalizedUserId]
    )) ?? undefined;
  if (!row) return null;

  let timings: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.stage_timings_json || "{}");
    if (parsed && typeof parsed === "object") {
      timings = parsed as Record<string, unknown>;
    }
  } catch {
    timings = {};
  }
  timings._lease_token = null;

  await db.execute(
    `UPDATE ca_ingestion_jobs
     SET status = 'paused',
         lease_expires_at = NULL,
         error_message = ?,
         stage_timings_json = ?,
         updated_at = ?
     WHERE id = ? AND user_id = ?`,
    [reason, JSON.stringify(timings), ts, jobId, normalizedUserId]
  );

  const updated =
    (await db.queryOne<{
      id: string;
      user_id: string;
      subject_id: string | null;
      file_name: string | null;
      source_file_path: string | null;
      status: CaIngestionJob["status"];
      current_stage: string;
      lease_expires_at: string | null;
      heartbeat_at: string | null;
      page_map_json: string;
      options_json: string;
      stage_timings_json: string;
      error_message: string | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT * FROM ca_ingestion_jobs WHERE id = ? AND user_id = ? LIMIT 1`,
      [jobId, normalizedUserId]
    )) ?? undefined;

  if (!updated) return null;
  const pageMap = JSON.parse(updated.page_map_json || "[]");
  const options = JSON.parse(updated.options_json || "{}");
  const publicTimings = JSON.parse(updated.stage_timings_json || "{}");
  delete publicTimings._lease_token;
  delete publicTimings._processed_pages;

  return {
    id: updated.id,
    user_id: updated.user_id,
    subject_id: updated.subject_id ?? null,
    file_name: updated.file_name ?? null,
    source_file_path: updated.source_file_path ?? null,
    status: updated.status,
    current_stage: updated.current_stage,
    lease_expires_at: updated.lease_expires_at ?? null,
    heartbeat_at: updated.heartbeat_at ?? null,
    page_map: Array.isArray(pageMap) ? pageMap : [],
    options: options && typeof options === "object" ? options : {},
    stage_timings: publicTimings,
    error_message: updated.error_message ?? null,
    created_at: updated.created_at,
    updated_at: updated.updated_at,
  };
}

function buildStageBPrompts(
  pages: CaPageExtract[],
  trackName: string
): { systemInstruction: string; prompt: string } {
  const systemInstruction = [
    "You are a newspaper layout segmenter for Indian e-papers.",
    "Identify every visual block on each page and return strict JSON ONLY.",
    "CRITICAL: NEVER transcribe, copy, or OCR article body text.",
    `Target exam track for importance scoring: ${trackName}.`,
    `Allowed block_type values: ${CA_BLOCK_TYPES.join(", ")}.`,
    "Output bounding boxes normalized to 0..1000 as { ymin, xmin, ymax, xmax }.",
    "Provide importance_tier, importance_score (0..100), and importance_reason ONLY for block_type in [article, editorial, column, explainer, interview, feature]. For every other block_type, set importance_tier, importance_score, and importance_reason to null.",
  ].join("\n");

  const pageSummaries = pages.map((page) => ({
    pdf_page: page.pdf_page,
    printed_label: page.printed_label,
    section_header: page.section_header,
    width: Math.round(page.width),
    height: Math.round(page.height),
    top_headlines: page.top_headlines.slice(0, 12),
  }));

  const prompt = [
    `Segment the following ${pages.length} e-paper page(s) for track "${trackName}".`,
    "Page metadata and gate-extracted top headlines:",
    JSON.stringify(pageSummaries, null, 2),
    "Return a JSON array of objects shaped as:",
    `[{ "pdf_page": number, "blocks": [{ "order_on_page": number, "block_type": string, "headline": string | null, "bbox": { "ymin": number, "xmin": number, "ymax": number, "xmax": number }, "importance_tier": string | null, "importance_score": number | null, "importance_reason": string | null, "continuation_markers": string[] }] }]`,
  ].join("\n\n");

  return { systemInstruction, prompt };
}

function clampCoord(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1000, n));
}

function normalizeBbox(raw: unknown): CaBoundingBox {
  const obj =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    ymin: clampCoord(obj.ymin),
    xmin: clampCoord(obj.xmin),
    ymax: clampCoord(obj.ymax),
    xmax: clampCoord(obj.xmax),
  };
}

function parseStageBResponse(raw: StageBPageLayout[] | string): StageBPageLayout[] {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const cleaned = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "");
    parsed = JSON.parse(cleaned);
  }
  if (!Array.isArray(parsed)) {
    throw new Error("Stage B vision output must be a JSON array per page.");
  }
  return parsed.map((entry) => {
    const rec = (entry && typeof entry === "object"
      ? entry
      : {}) as Record<string, unknown>;
    const rawBlocks = Array.isArray(rec.blocks) ? rec.blocks : [];
    const blocks: StageBBlockOutput[] = rawBlocks.map((b, idx) => {
      const br = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
      const rawType = typeof br.block_type === "string" ? br.block_type.trim() : "unknown";
      const validType: CaBlockType = VALID_BLOCK_TYPES.has(rawType)
        ? (rawType as CaBlockType)
        : "unknown";
      const isEligible = IMPORTANCE_ELIGIBLE_BLOCK_TYPES.has(validType);
      const rawMarkers = Array.isArray(br.continuation_markers)
        ? br.continuation_markers
            .filter((m): m is string => typeof m === "string" && m.trim().length > 0)
            .map((m) => m.trim())
        : [];
      const tier =
        isEligible && typeof br.importance_tier === "string" && br.importance_tier.trim()
          ? br.importance_tier.trim()
          : null;
      const score =
        isEligible &&
        typeof br.importance_score === "number" &&
        Number.isFinite(br.importance_score)
          ? br.importance_score
          : null;
      const reason =
        isEligible &&
        typeof br.importance_reason === "string" &&
        br.importance_reason.trim()
          ? br.importance_reason.trim()
          : null;

      return {
        order_on_page:
          typeof br.order_on_page === "number" && Number.isInteger(br.order_on_page) && br.order_on_page >= 0
            ? br.order_on_page
            : idx,
        block_type: validType,
        headline:
          typeof br.headline === "string" && br.headline.trim()
            ? br.headline.trim()
            : null,
        bbox: normalizeBbox(br.bbox),
        importance_tier: tier,
        importance_score: score,
        importance_reason: reason,
        continuation_markers: rawMarkers,
      };
    });

    return {
      pdf_page: Number(rec.pdf_page ?? 0),
      blocks,
    };
  });
}

async function callLiveGeminiStageB(params: {
  userId: string;
  isByok: boolean;
  apiKey: string;
  model: string;
  pages: CaPageExtract[];
  thumbnails: Record<number, string>;
  systemInstruction: string;
  prompt: string;
}): Promise<string> {
  // Enforce Managed AI quota (and global ceiling for BYOK) before every live call
  await consumeAiQuotaOrThrow({
    userId: params.userId,
    isByok: params.isByok,
    calls: 1,
  });

  const ai = new GoogleGenAI({ apiKey: params.apiKey });
  const parts: Array<
    { text: string } | { inlineData: { data: string; mimeType: string } }
  > = [];

  for (const page of params.pages) {
    const thumb = params.thumbnails[page.pdf_page];
    if (thumb && thumb.trim()) {
      const cleanBase64 = thumb.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
      parts.push({ text: `Page thumbnail for pdf_page=${page.pdf_page}:` });
      parts.push({
        inlineData: { data: cleanBase64, mimeType: "image/jpeg" },
      });
    }
  }
  parts.push({ text: params.prompt });

  const responseSchema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        pdf_page: { type: Type.INTEGER },
        blocks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              order_on_page: { type: Type.INTEGER },
              block_type: { type: Type.STRING, enum: [...CA_BLOCK_TYPES] },
              headline: { type: Type.STRING, nullable: true },
              bbox: {
                type: Type.OBJECT,
                properties: {
                  ymin: { type: Type.NUMBER },
                  xmin: { type: Type.NUMBER },
                  ymax: { type: Type.NUMBER },
                  xmax: { type: Type.NUMBER },
                },
                required: ["ymin", "xmin", "ymax", "xmax"],
              },
              importance_tier: { type: Type.STRING, nullable: true },
              importance_score: { type: Type.NUMBER, nullable: true },
              importance_reason: { type: Type.STRING, nullable: true },
              continuation_markers: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ["order_on_page", "block_type", "bbox"],
          },
        },
      },
      required: ["pdf_page", "blocks"],
    },
  };

  const res = await ai.models.generateContent({
    model: params.model,
    contents: [{ role: "user", parts }],
    config: {
      systemInstruction: params.systemInstruction,
      temperature: 0.1,
      responseMimeType: "application/json",
      responseSchema,
    },
  });

  return (res.text || "").trim();
}

/**
 * Runs a single Phase 6.10 Stage B batch (up to 3 pages):
 * 1. Calls Gemini Flash Vision (or injected `visionCallFn`) for block bboxes & importance
 * 2. On 429 / QuotaExceededError / RESOURCE_EXHAUSTED, pauses the job and writes ZERO importance values
 * 3. Binds native PDF text items inside each bbox in column order
 * 4. Runs dictionary-verified ligature repair (`repair_log` records every repair)
 * 5. Verifies the 6-word headline checksum (`needs_review = true` on mismatch)
 * 6. Upserts valid clippings via `upsertCaClippings`
 */
export async function runStageBBatch(
  input: RunStageBBatchInput
): Promise<RunStageBBatchResult> {
  const batchPages = input.pages.slice(0, MAX_BATCH_PAGES);
  const userId = normalizeUserId(input.userId);
  const trackName = (input.trackName || "").trim() || DEFAULT_TRACK_NAME;
  const thumbnails = input.thumbnails ?? {};

  if (batchPages.length === 0) {
    return {
      status: "ok",
      paused: false,
      pauseReason: null,
      job: null,
      clippings: await listCaClippings(input.jobId, userId),
      continuationMarkersByKey: {},
    };
  }

  const { systemInstruction, prompt } = buildStageBPrompts(batchPages, trackName);
  let rawLayout: StageBPageLayout[] | string;

  try {
    if (input.visionCallFn) {
      rawLayout = await input.visionCallFn({
        pages: batchPages,
        thumbnails,
        trackName,
        systemInstruction,
        prompt,
      });
    } else {
      const userGeminiKey = (
        input.apiKey?.trim() ||
        (await getSetting(
          "gemini_api_key",
          userId === LOCAL_GUEST_USER_ID ? null : userId
        )) ||
        ""
      ).trim();
      const managedGeminiKey = getManagedGeminiApiKey();
      const apiKey = userGeminiKey || managedGeminiKey;
      if (!apiKey) {
        throw new Error(
          "No Gemini API key configured for Stage B layout segmentation."
        );
      }
      const isByok =
        input.isByok !== undefined
          ? Boolean(input.isByok)
          : Boolean(userGeminiKey) || (await isByokUser(userId, "gemini"));
      const model = (input.model || "").trim() || DEFAULT_VISION_MODEL;

      rawLayout = await callLiveGeminiStageB({
        userId,
        isByok,
        apiKey,
        model,
        pages: batchPages,
        thumbnails,
        systemInstruction,
        prompt,
      });
    }
  } catch (err) {
    if (isRateLimitError(err)) {
      const reason =
        err instanceof Error
          ? err.message
          : "AI rate limit or quota exceeded (429).";
      const pausedJob = await pauseJobForRateLimit(input.jobId, userId, reason);
      return {
        status: "paused_rate_limit",
        paused: true,
        pauseReason: reason,
        job: pausedJob,
        clippings: [],
        continuationMarkersByKey: {},
      };
    }
    throw err;
  }

  const layouts = parseStageBResponse(rawLayout);
  const pageByNum = new Map<number, CaPageExtract>(
    batchPages.map((p) => [p.pdf_page, p])
  );
  const clippingsToUpsert: UpsertCaClippingInput[] = [];
  const continuationMarkersByKey: Record<string, string[]> = {};

  for (const layout of layouts) {
    const page = pageByNum.get(layout.pdf_page);
    if (!page) continue;

    for (const block of layout.blocks) {
      const bound = bindNativeTextToBbox(
        page.text_items,
        block.bbox,
        page.width,
        page.height
      );
      const { text: repairedText, repairs } = repairLigatures(
        bound.text,
        EPAPER_WORD_SET
      );
      const checksumOk = checkHeadlineChecksum(block.headline, repairedText);

      const isEligible = IMPORTANCE_ELIGIBLE_BLOCK_TYPES.has(block.block_type);
      const hasAiImportance =
        isEligible &&
        (block.importance_tier !== null || block.importance_score !== null);

      const printedPage =
        page.printed_label ??
        (page.printed_page !== null && page.printed_page !== undefined
          ? String(page.printed_page)
          : null);

      clippingsToUpsert.push({
        pdf_page: page.pdf_page,
        printed_page: printedPage,
        order_on_page: block.order_on_page,
        block_type: block.block_type,
        bbox: block.bbox,
        headline: block.headline,
        raw_text: repairedText,
        text_source: "native_bound",
        repair_log: repairs,
        needs_review: !checksumOk || block.block_type === "unknown",
        importance_tier: hasAiImportance ? (block.importance_tier ?? null) : null,
        importance_score: hasAiImportance ? (block.importance_score ?? null) : null,
        importance_source: hasAiImportance ? "ai" : null,
        importance_reason: hasAiImportance ? (block.importance_reason ?? null) : null,
      });

      if (block.continuation_markers && block.continuation_markers.length > 0) {
        continuationMarkersByKey[`${page.pdf_page}:${block.order_on_page}`] =
          block.continuation_markers;
      }
    }
  }

  const clippings = await upsertCaClippings({
    jobId: input.jobId,
    userId,
    clippings: clippingsToUpsert,
  });

  return {
    status: "ok",
    paused: false,
    pauseReason: null,
    job: null,
    clippings,
    continuationMarkersByKey,
  };
}
