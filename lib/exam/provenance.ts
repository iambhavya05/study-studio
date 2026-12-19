import crypto from "node:crypto";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { getDbClient } from "@/lib/db/client";
import { getSetting } from "@/lib/db";
import { completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { resolveGeminiApiKey } from "@/lib/ai/quota";
import { detectMojibake } from "@/lib/pdf/mojibake";
import type {
  ProvenanceBlock,
  ProvenanceLayer,
  SyllabusLinkType,
} from "@/types/study-studio-v6-5";

const FAST_GEMINI_MODEL = "gemini-helium";

export type ChunkProvenanceType =
  | "pdf_page"
  | "web_url"
  | "youtube"
  | "current_affairs"
  | "ai_generated"
  | "verbatim";

export interface EnsureProvenanceParams {
  chunkIds?: string[];
  subjectId?: string;
  useAi?: boolean;
  forceReclean?: boolean;
}

export interface EnsureProvenanceResult {
  processedCount: number;
  rawBackfilledCount: number;
  cleanedCount: number;
  mediaLinkedCount: number;
  chunks: Array<{
    id: string;
    provenance_type: string;
    source_page_ref: string | null;
    is_verified: boolean;
    diagram_paths: string[];
  }>;
}

export interface ChunkRawCleanedDiff {
  chunkId: string;
  rawText: string;
  cleanedText: string;
  sourcePageRef: string | null;
  provenanceType: string;
  hasDiff: boolean;
  changedLines: Array<{ line: number; raw: string; cleaned: string }>;
}

interface ChunkProvenanceRow {
  id: string;
  subject_id: string;
  source_id: string;
  material_id: string | null;
  chapter_title: string;
  topic_title: string;
  order_index: number;
  content_markdown: string;
  raw_text: string | null;
  cleaned_text: string | null;
  provenance_type: string | null;
  source_page_ref: string | null;
  is_verified: number;
  status: string;
  media_start_sec: number | null;
  media_end_sec: number | null;
  source_type: string | null;
  source_title: string | null;
  source_original_ref: string | null;
  subject_mode: string | null;
}

interface CaEntryMetaRow {
  id: string;
  subject_id: string;
  ca_source_id: string;
  chunk_id: string | null;
  event_date: string;
  publication_name: string;
  headline: string;
  theme: string;
  summary_markdown: string;
  key_facts_json: string;
  status: string;
  material_id: string | null;
}

interface MediaAssetMetaRow {
  id: string;
  subject_id: string;
  material_id: string | null;
  chunk_id: string | null;
  page_number: number | null;
  file_path: string;
}

export function normalizeDevanagariDigits(text: string): string {
  return (text || "").replace(/[\u0966-\u096F]/g, (ch) =>
    String(ch.charCodeAt(0) - 0x0966)
  );
}

export function normalizeForDedup(text: string): string {
  return normalizeDevanagariDigits(text || "")
    .normalize("NFC")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_#>\[\]()]/g, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Computes a normalized lowercase whitespace- and punctuation-folded SHA-256
 * fingerprint so re-uploaded identical chunks are reliably deduplicated.
 */
export function computeContentDedupHash(text: string): string {
  const normalized = normalizeForDedup(text);
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

/**
 * Computes Jaccard similarity over 4-word shingles (falling back to token
 * unigrams for inputs shorter than 4 words).
 */
export function computeJaccardShingleSimilarity(a: string, b: string): number {
  const normA = normalizeForDedup(a);
  const normB = normalizeForDedup(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const wordsA = normA.split(" ").filter(Boolean);
  const wordsB = normB.split(" ").filter(Boolean);
  const shingleSize = wordsA.length >= 4 && wordsB.length >= 4 ? 4 : 1;

  const buildShingles = (words: string[]): Set<string> => {
    const out = new Set<string>();
    if (words.length < shingleSize) {
      for (const w of words) out.add(w);
      return out;
    }
    for (let i = 0; i <= words.length - shingleSize; i++) {
      out.add(words.slice(i, i + shingleSize).join(" "));
    }
    return out;
  };

  const setA = buildShingles(wordsA);
  const setB = buildShingles(wordsB);
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const s of setA) {
    if (setB.has(s)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function sanitizeJsonText(raw: string): string {
  const trimmed = (raw || "").trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1].trim();
  const brace = trimmed.indexOf("{");
  const bracket = trimmed.indexOf("[");
  let start = -1;
  if (brace >= 0 && bracket >= 0) start = Math.min(brace, bracket);
  else start = Math.max(brace, bracket);
  if (start > 0) return trimmed.slice(start);
  return trimmed;
}

function extractGeminiResponseText(res: unknown): string {
  const r = res as {
    text?: string;
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
  };
  const parts = r?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts) && parts.length > 0) {
    const visible = parts
      .filter((p) => p && p.thought !== true && typeof p.text === "string")
      .map((p) => p.text!)
      .join("")
      .trim();
    if (visible) return visible;
  }
  try {
    return (r?.text || "").trim();
  } catch {
    return "";
  }
}

/**
 * Shared BYOK Gemini Helium / configured provider structured JSON helper.
 * Always disables retries (`attempts: 1`) and uses `ThinkingLevel.LOW` (never MINIMAL).
 */
export async function callTieredGeminiJson<T>(opts: {
  systemInstruction: string;
  prompt: string;
  jsonDescription: string;
  temperature?: number;
  maxTokens?: number;
}): Promise<T | null> {
  const geminiKey = (await resolveGeminiApiKey())?.apiKey || "";
  const configuredProvider = ((await getSetting("ai_provider")) || "gemini").trim();

  if (geminiKey && configuredProvider === "gemini") {
    try {
      const ai = new GoogleGenAI({
        apiKey: geminiKey,
        httpOptions: { retryOptions: { attempts: 1 } },
      });
      const res = await ai.models.generateContent({
        model: FAST_GEMINI_MODEL,
        contents: [{ role: "user", parts: [{ text: opts.prompt }] }],
        config: {
          systemInstruction: `${opts.systemInstruction}\n\nReturn ONLY valid JSON matching:\n${opts.jsonDescription}`,
          temperature: opts.temperature ?? 0.1,
          maxOutputTokens: opts.maxTokens ?? 4096,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
        },
      });
      const text = extractGeminiResponseText(res);
      if (text) {
        return JSON.parse(sanitizeJsonText(text)) as T;
      }
    } catch {
      return null;
    }
    return null;
  }

  if (await hasConfiguredApiKey()) {
    try {
      const raw = await completeStructuredJson({
        systemInstruction: opts.systemInstruction,
        prompt: opts.prompt,
        jsonDescription: opts.jsonDescription,
        temperature: opts.temperature ?? 0.1,
      });
      if (raw) {
        return JSON.parse(sanitizeJsonText(raw)) as T;
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Deterministic Layer 2 text normalizer: repairs stray horizontal whitespace,
 * PDF form-feeds/pagination markers, hyphenated line wraps, and detached
 * Devanagari combining marks without altering legal/factual substance.
 */
export function cleanTextDeterministically(rawText: string): string {
  const normalized = (rawText || "")
    .replace(/\r\n/g, "\n")
    .replace(/[\uFEFF\u200B]/g, "")
    .replace(/\f/g, "\n\n")
    .normalize("NFC");

  const lines = normalized.split("\n");
  const outLines: string[] = [];
  let inCodeFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      outLines.push(rawLine.replace(/[ \t]+$/g, ""));
      continue;
    }
    if (inCodeFence) {
      outLines.push(rawLine);
      continue;
    }

    if (
      /^--\s*\d+\s+of\s+\d+\s*--$/i.test(trimmed) ||
      /^page\s+\d+\s+of\s+\d+$/i.test(trimmed)
    ) {
      continue;
    }

    const indentMatch = rawLine.match(/^(\s*(?:[-*+>]|\d+\.)\s+|\s*#{1,6}\s+)/);
    const prefix = indentMatch ? indentMatch[1] : "";
    let body = indentMatch ? rawLine.slice(prefix.length) : rawLine;

    if (!/\|.*\|/.test(rawLine)) {
      body = body.replace(/[^\S\n]{2,}/g, " ");
    }

    body = body.replace(
      / +([\u0900-\u0903\u093A-\u094F\u0951-\u0957\u0962-\u0963])/g,
      "$1"
    );
    body = body.replace(/([A-Za-z0-9\u0900-\u097F)\]]) +([,.;:!?])/g, "$1$2");

    outLines.push(`${prefix}${body}`.replace(/[ \t]+$/g, ""));
  }

  let joined = outLines.join("\n");
  joined = joined.replace(/([a-z]{2,})-\n([a-z]{2,})/g, "$1$2");
  joined = joined.replace(/\n{3,}/g, "\n\n").trim();
  return joined;
}

function extractNumericTokens(text: string): string[] {
  const norm = normalizeDevanagariDigits(text);
  const matches = norm.match(/\b\d+(?:\.\d+)?%?\b/g) || [];
  return Array.from(new Set(matches));
}

function isSubstantivelyFaithfulCleanup(
  baseText: string,
  candidateText: string
): boolean {
  const trimmed = candidateText.trim();
  if (!trimmed) return false;
  if (trimmed.length < Math.floor(baseText.length * 0.65)) return false;
  if (trimmed.length > Math.ceil(baseText.length * 1.35) + 40) return false;

  const baseNums = extractNumericTokens(baseText);
  if (baseNums.length > 0 && baseNums.length <= 25) {
    const candSet = new Set(extractNumericTokens(trimmed));
    let preserved = 0;
    for (const num of baseNums) {
      if (candSet.has(num)) preserved += 1;
    }
    if (preserved / baseNums.length < 0.85) return false;
  }

  return true;
}

/**
 * Checks whether OCR / wrap / mojibake cleanup warrants an AI proofreading pass.
 * Intentionally checks `/[^\S\n]{2,}/` rather than `/\s{2,}/` so normal `\n\n`
 * markdown paragraphs never trigger spurious AI OCR calls.
 */
export function shouldAttemptAiCleanup(text: string): boolean {
  if (!text || text.length < 40 || text.length > 8000) return false;
  if (detectMojibake(text).isMojibake) return true;
  if (/[\u0900-\u097F]\s+[\u0900-\u0903\u093A-\u094F]/.test(text)) return true;
  if (/[a-z]-\n[a-z]|[a-z]\n[a-z]/.test(text)) return true;
  return /[^\S\n]{2,}/.test(text);
}

async function proofreadLayer2Text(
  rawText: string,
  meta: { topicTitle: string; chapterTitle: string; useAi: boolean }
): Promise<string> {
  const deterministic = cleanTextDeterministically(rawText);
  if (!meta.useAi || !(await hasConfiguredApiKey())) {
    return deterministic;
  }
  if (!shouldAttemptAiCleanup(rawText) && !shouldAttemptAiCleanup(deterministic)) {
    return deterministic;
  }

  const aiResult = await callTieredGeminiJson<{ cleaned_text?: string }>({
    systemInstruction:
      "You are a meticulous Layer 2 copy-editor for exam study material. Fix ONLY OCR typos, broken line wraps, stray whitespace, and broken Devanagari spacing/matra glitches. NEVER summarize, omit, paraphrase, or alter any numbers, dates, statutory sections, case names, or substantive legal/factual meaning.",
    prompt: [
      `Chapter: ${meta.chapterTitle}`,
      `Topic: ${meta.topicTitle}`,
      `Text to proofread:\n"""\n${deterministic}\n"""`,
    ].join("\n\n"),
    jsonDescription: `{ "cleaned_text": "string (full proofread Markdown text preserving all facts)" }`,
    temperature: 0.05,
    maxTokens: 4096,
  });

  const aiCleaned = aiResult?.cleaned_text?.trim();
  if (aiCleaned && isSubstantivelyFaithfulCleanup(deterministic, aiCleaned)) {
    return cleanTextDeterministically(aiCleaned);
  }
  return deterministic;
}

export function formatMediaTimestamp(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const rem = total % 60;
  if (hrs > 0) {
    return `@${hrs}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }
  return `@${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function inferPageRefFromText(rawText: string): string | null {
  const match =
    rawText.match(/--\s*(\d+)\s+of\s+\d+\s*--/i) ||
    rawText.match(/\[(?:Page|p\.?)\s*(\d+)\]/i) ||
    rawText.match(/\((?:Page|p\.?)\s*(\d+)\)/i);
  return match ? `p.${match[1]}` : null;
}

function resolveChunkProvenanceMeta(
  chunk: Pick<
    ChunkProvenanceRow,
    | "raw_text"
    | "content_markdown"
    | "provenance_type"
    | "source_page_ref"
    | "is_verified"
    | "status"
    | "media_start_sec"
    | "media_end_sec"
    | "source_type"
    | "source_original_ref"
    | "subject_mode"
  >,
  caEntry: CaEntryMetaRow | undefined,
  mediaPages: number[]
): {
  provenanceType: ChunkProvenanceType;
  sourcePageRef: string | null;
  isVerified: 0 | 1;
} {
  const existingType = (chunk.provenance_type || "").trim();
  const validExplicit = new Set<ChunkProvenanceType>([
    "pdf_page",
    "web_url",
    "youtube",
    "current_affairs",
    "ai_generated",
  ]);

  let provenanceType: ChunkProvenanceType = "verbatim";
  if (caEntry || chunk.subject_mode === "current_affairs") {
    provenanceType = "current_affairs";
  } else if (validExplicit.has(existingType as ChunkProvenanceType)) {
    provenanceType = existingType as ChunkProvenanceType;
  } else {
    const srcType = (chunk.source_type || "").toLowerCase();
    const origRef = (chunk.source_original_ref || "").trim();
    if (srcType === "pdf") provenanceType = "pdf_page";
    else if (srcType === "youtube") provenanceType = "youtube";
    else if (srcType === "website") provenanceType = "web_url";
    else if (srcType === "web_import") {
      provenanceType = origRef.startsWith("topic:") ? "ai_generated" : "web_url";
    } else {
      provenanceType = "verbatim";
    }
  }

  let sourcePageRef = chunk.source_page_ref?.trim() || null;

  if (caEntry) {
    const datePrefix = `CA ${caEntry.event_date}`;
    if (!sourcePageRef) {
      if (mediaPages.length > 0) {
        const minP = Math.min(...mediaPages);
        const maxP = Math.max(...mediaPages);
        const pageStr = minP === maxP ? `p.${minP}` : `p.${minP}-${maxP}`;
        sourcePageRef = `${datePrefix} (${pageStr})`;
      } else {
        sourcePageRef = datePrefix;
      }
    } else if (!sourcePageRef.includes(caEntry.event_date)) {
      sourcePageRef = `${datePrefix} (${sourcePageRef})`;
    }
  } else if (!sourcePageRef) {
    if (mediaPages.length > 0) {
      const minP = Math.min(...mediaPages);
      const maxP = Math.max(...mediaPages);
      sourcePageRef = minP === maxP ? `p.${minP}` : `p.${minP}-${maxP}`;
    } else if (provenanceType === "pdf_page") {
      sourcePageRef = inferPageRefFromText(chunk.raw_text || chunk.content_markdown);
    } else if (provenanceType === "youtube" && chunk.media_start_sec != null) {
      const startTs = formatMediaTimestamp(chunk.media_start_sec);
      if (
        chunk.media_end_sec != null &&
        chunk.media_end_sec > chunk.media_start_sec
      ) {
        sourcePageRef = `${startTs}-${formatMediaTimestamp(chunk.media_end_sec)}`;
      } else {
        sourcePageRef = startTs;
      }
    } else if (
      provenanceType === "web_url" &&
      chunk.source_original_ref &&
      /^https?:\/\//i.test(chunk.source_original_ref)
    ) {
      sourcePageRef = chunk.source_original_ref;
    }
  }

  const isVerified: 0 | 1 =
    chunk.is_verified === 1 ||
    chunk.status === "verified" ||
    caEntry?.status === "verified"
      ? 1
      : 0;

  return { provenanceType, sourcePageRef, isVerified };
}

function sqlIn(values: string[]): string {
  return values.map(() => "?").join(",");
}

async function fetchTargetChunks(opts: {
  chunkIds?: string[];
  subjectId?: string;
  limit?: number;
}): Promise<ChunkProvenanceRow[]> {
  const db = await getDbClient();
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (opts.chunkIds !== undefined) {
    const cleanIds = Array.from(
      new Set(opts.chunkIds.map((id) => id.trim()).filter(Boolean))
    );
    if (cleanIds.length === 0) return [];
    clauses.push(`c.id IN (${sqlIn(cleanIds)})`);
    params.push(...cleanIds);
  }

  if (opts.subjectId?.trim()) {
    clauses.push("c.subject_id = ?");
    params.push(opts.subjectId.trim());
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const limitSql =
    typeof opts.limit === "number" && opts.limit > 0
      ? `LIMIT ${Math.min(500, Math.round(opts.limit))}`
      : "";
  const tieBreaker = db.dialect === "sqlite" ? "c.rowid" : "c.id";

  return db.query<ChunkProvenanceRow>(
    `SELECT c.id, c.subject_id, c.source_id, c.material_id, c.chapter_title,
            c.topic_title, c.order_index, c.content_markdown, c.raw_text,
            c.cleaned_text, c.provenance_type, c.source_page_ref, c.is_verified,
            c.status, c.media_start_sec, c.media_end_sec,
            COALESCE(s.source_type, sm.source_type, 'manual') AS source_type,
            s.title AS source_title,
            s.original_ref AS source_original_ref,
            subj.subject_mode AS subject_mode
     FROM chunks c
     LEFT JOIN sources s ON s.id = c.source_id
     LEFT JOIN study_materials sm ON sm.id = COALESCE(c.material_id, c.source_id)
     LEFT JOIN subjects subj ON subj.id = c.subject_id
     ${where}
     ORDER BY c.order_index ASC, ${tieBreaker} ASC
     ${limitSql}`,
    params
  );
}

async function loadCaEntriesByChunkIds(
  chunkIds: string[]
): Promise<Map<string, CaEntryMetaRow>> {
  const map = new Map<string, CaEntryMetaRow>();
  if (chunkIds.length === 0) return map;

  const db = await getDbClient();
  const rows = await db.query<CaEntryMetaRow>(
    `SELECT ce.id, ce.subject_id, ce.ca_source_id, ce.chunk_id, ce.event_date,
            ce.publication_name, ce.headline, ce.theme, ce.summary_markdown,
            ce.key_facts_json, ce.status, cs.material_id
     FROM ca_entries ce
     LEFT JOIN ca_sources cs ON cs.id = ce.ca_source_id
     WHERE ce.chunk_id IN (${sqlIn(chunkIds)})
     ORDER BY ce.event_date DESC, ce.created_at DESC`,
    chunkIds
  );

  for (const row of rows) {
    if (row.chunk_id && !map.has(row.chunk_id)) {
      map.set(row.chunk_id, row);
    }
  }
  return map;
}

async function loadMediaForChunks(
  chunks: Array<{ id: string; material_id: string | null; source_id?: string | null }>
): Promise<{
  pathsByChunk: Map<string, string[]>;
  pagesByChunk: Map<string, number[]>;
}> {
  const pathsByChunk = new Map<string, string[]>();
  const pagesByChunk = new Map<string, number[]>();
  if (chunks.length === 0) return { pathsByChunk, pagesByChunk };

  const db = await getDbClient();
  const chunkIds = Array.from(new Set(chunks.map((c) => c.id)));
  const directAssets = await db.query<MediaAssetMetaRow>(
    `SELECT id, subject_id, material_id, chunk_id, page_number, file_path
     FROM media_assets
     WHERE chunk_id IN (${sqlIn(chunkIds)})
     ORDER BY COALESCE(page_number, 0) ASC, created_at ASC`,
    chunkIds
  );

  const pushAsset = (chunkId: string, asset: MediaAssetMetaRow) => {
    const normalizedPath = asset.file_path.replace(/\\/g, "/");
    const paths = pathsByChunk.get(chunkId) ?? [];
    if (!paths.includes(normalizedPath)) {
      paths.push(normalizedPath);
    }
    pathsByChunk.set(chunkId, paths);

    if (typeof asset.page_number === "number" && asset.page_number > 0) {
      const pages = pagesByChunk.get(chunkId) ?? [];
      if (!pages.includes(asset.page_number)) {
        pages.push(asset.page_number);
      }
      pagesByChunk.set(chunkId, pages);
    }
  };

  for (const asset of directAssets) {
    if (asset.chunk_id) {
      pushAsset(asset.chunk_id, asset);
    }
  }

  const chunksWithoutAssets = chunks.filter((c) => !pathsByChunk.has(c.id));
  const matIds = Array.from(
    new Set(
      chunksWithoutAssets
        .map((c) => c.material_id || c.source_id || "")
        .filter(Boolean)
    )
  );
  if (matIds.length > 0) {
    const countRows = await db.query<{ mat_id: string; cnt: number }>(
      `SELECT COALESCE(material_id, source_id) AS mat_id, COUNT(*) AS cnt
       FROM chunks
       WHERE COALESCE(material_id, source_id) IN (${sqlIn(matIds)})
       GROUP BY COALESCE(material_id, source_id)`,
      matIds
    );

    const singleChunkMatIds = countRows
      .filter((r) => Number(r.cnt ?? 0) === 1)
      .map((r) => r.mat_id);

    if (singleChunkMatIds.length > 0) {
      const matAssets = await db.query<MediaAssetMetaRow>(
        `SELECT id, subject_id, material_id, chunk_id, page_number, file_path
         FROM media_assets
         WHERE chunk_id IS NULL AND material_id IN (${sqlIn(singleChunkMatIds)})
         ORDER BY COALESCE(page_number, 0) ASC, created_at ASC`,
        singleChunkMatIds
      );

      const chunkByMat = new Map<string, string>();
      for (const c of chunksWithoutAssets) {
        const mid = c.material_id || c.source_id;
        if (mid) chunkByMat.set(mid, c.id);
      }

      for (const asset of matAssets) {
        if (asset.material_id) {
          const cid = chunkByMat.get(asset.material_id);
          if (cid) pushAsset(cid, asset);
        }
      }
    }
  }

  return { pathsByChunk, pagesByChunk };
}

/**
 * Ensures immutable Layer 1 (`chunks.raw_text` — NEVER overwrites non-empty
 * `raw_text`), writes Layer 2 (`cleaned_text`) deterministically or via optional
 * Gemini Helium proofreading, and preserves `provenance_type`, `source_page_ref`,
 * and `is_verified`.
 */
export async function ensureChunkThreeLayerProvenance(
  params: EnsureProvenanceParams = {}
): Promise<EnsureProvenanceResult> {
  const chunks = await fetchTargetChunks({
    chunkIds: params.chunkIds,
    subjectId: params.subjectId,
    limit: params.chunkIds || params.subjectId ? undefined : 250,
  });

  if (chunks.length === 0) {
    return {
      processedCount: 0,
      rawBackfilledCount: 0,
      cleanedCount: 0,
      mediaLinkedCount: 0,
      chunks: [],
    };
  }

  const ids = chunks.map((c) => c.id);
  const caMap = await loadCaEntriesByChunkIds(ids);
  const { pathsByChunk, pagesByChunk } = await loadMediaForChunks(chunks);

  const useAi = params.useAi !== false;
  const forceReclean = Boolean(params.forceReclean);

  let rawBackfilledCount = 0;
  let cleanedCount = 0;
  let mediaLinkedCount = 0;

  const prepared: Array<{
    id: string;
    needsRawBackfill: boolean;
    rawToBackfill: string;
    cleanedText: string | null;
    updateCleaned: boolean;
    provenanceType: ChunkProvenanceType;
    sourcePageRef: string | null;
    isVerified: 0 | 1;
    diagramPaths: string[];
  }> = [];

  for (const chunk of chunks) {
    const caEntry = caMap.get(chunk.id);
    const mediaPages = pagesByChunk.get(chunk.id) ?? [];
    const diagramPaths = pathsByChunk.get(chunk.id) ?? [];
    if (diagramPaths.length > 0) {
      mediaLinkedCount += diagramPaths.length;
    }

    const hasImmutableRaw =
      typeof chunk.raw_text === "string" && chunk.raw_text.trim().length > 0;
    const rawBase = hasImmutableRaw ? chunk.raw_text! : chunk.content_markdown;

    let nextCleaned = chunk.cleaned_text;
    let updateCleaned = false;
    if (
      nextCleaned === null ||
      nextCleaned === undefined ||
      nextCleaned.trim().length === 0 ||
      forceReclean
    ) {
      nextCleaned = await proofreadLayer2Text(rawBase, {
        topicTitle: chunk.topic_title,
        chapterTitle: chunk.chapter_title,
        useAi,
      });
      updateCleaned = true;
    }

    const meta = resolveChunkProvenanceMeta(chunk, caEntry, mediaPages);

    prepared.push({
      id: chunk.id,
      needsRawBackfill: !hasImmutableRaw,
      rawToBackfill: chunk.content_markdown,
      cleanedText: nextCleaned,
      updateCleaned,
      provenanceType: meta.provenanceType,
      sourcePageRef: meta.sourcePageRef,
      isVerified: meta.isVerified,
      diagramPaths,
    });
  }

  const db = await getDbClient();
  const summaries: EnsureProvenanceResult["chunks"] = [];

  await db.transaction(async (tx) => {
    for (const item of prepared) {
      if (item.needsRawBackfill) {
        const res = await tx.execute(
          "UPDATE chunks SET raw_text = ? WHERE id = ? AND (raw_text IS NULL OR TRIM(raw_text) = '')",
          [item.rawToBackfill, item.id]
        );
        if (res.changes > 0) rawBackfilledCount += 1;
      }

      if (item.updateCleaned) {
        cleanedCount += 1;
        await tx.execute(
          `UPDATE chunks
           SET cleaned_text = ?,
               provenance_type = ?,
               source_page_ref = COALESCE(?, source_page_ref),
               is_verified = ?
           WHERE id = ?`,
          [
            item.cleanedText,
            item.provenanceType,
            item.sourcePageRef,
            item.isVerified,
            item.id,
          ]
        );
      } else {
        await tx.execute(
          `UPDATE chunks
           SET provenance_type = ?,
               source_page_ref = COALESCE(?, source_page_ref),
               is_verified = ?
           WHERE id = ?`,
          [
            item.provenanceType,
            item.sourcePageRef,
            item.isVerified,
            item.id,
          ]
        );
      }

      summaries.push({
        id: item.id,
        provenance_type: item.provenanceType,
        source_page_ref: item.sourcePageRef,
        is_verified: Boolean(item.isVerified),
        diagram_paths: item.diagramPaths,
      });
    }
  });

  return {
    processedCount: chunks.length,
    rawBackfilledCount,
    cleanedCount,
    mediaLinkedCount,
    chunks: summaries,
  };
}

function normalizeProvenanceLayer(val: unknown): ProvenanceLayer {
  if (val === "verbatim" || val === "ai_generated") return val;
  return "ai_cleaned";
}

function normalizeLinkType(val: unknown): SyllabusLinkType {
  if (
    val === "material" ||
    val === "chunk" ||
    val === "ca_entry" ||
    val === "video_segment"
  ) {
    return val;
  }
  return "chunk";
}

async function loadMediaPathsByMaterialIds(
  materialIds: string[]
): Promise<Map<string, { paths: string[]; pages: number[] }>> {
  const out = new Map<string, { paths: string[]; pages: number[] }>();
  if (materialIds.length === 0) return out;
  const db = await getDbClient();
  const rows = await db.query<MediaAssetMetaRow>(
    `SELECT id, subject_id, material_id, chunk_id, page_number, file_path
     FROM media_assets
     WHERE material_id IN (${sqlIn(materialIds)})
     ORDER BY COALESCE(page_number, 0) ASC, created_at ASC`,
    materialIds
  );

  for (const r of rows) {
    if (!r.material_id) continue;
    const entry = out.get(r.material_id) ?? { paths: [], pages: [] };
    const normalizedPath = r.file_path.replace(/\\/g, "/");
    if (!entry.paths.includes(normalizedPath)) {
      entry.paths.push(normalizedPath);
    }
    if (typeof r.page_number === "number" && r.page_number > 0) {
      if (!entry.pages.includes(r.page_number)) {
        entry.pages.push(r.page_number);
      }
    }
    out.set(r.material_id, entry);
  }
  return out;
}

/**
 * Assembles Layer 3 student-facing ProvenanceBlocks for a `syllabus_node_id`,
 * unifying chunks, video segments, study_materials, ca_entries, and media_assets
 * diagram paths with provenance pills and diff readiness.
 */
export async function assembleProvenanceBlocksForSyllabusNode(
  syllabusNodeId: string
): Promise<ProvenanceBlock[]> {
  const cleanId = (syllabusNodeId || "").trim();
  if (!cleanId) return [];

  const db = await getDbClient();
  const links = await db.query<{
    id: string;
    syllabus_node_id: string;
    link_type: string;
    target_id: string;
    provenance_layer: string;
    relevance_score: number;
    dedup_hash: string | null;
    conflict_flag: number;
    conflict_note: string | null;
    conflict_resolved_at: string | null;
    created_at: string;
  }>(
    `SELECT id, syllabus_node_id, link_type, target_id, provenance_layer,
            relevance_score, dedup_hash, conflict_flag, conflict_note,
            conflict_resolved_at, created_at
     FROM syllabus_node_links
     WHERE syllabus_node_id = ?
     ORDER BY relevance_score DESC, created_at DESC`,
    [cleanId]
  );

  if (links.length === 0) return [];

  const chunkTargetIds: string[] = [];
  const caTargetIds: string[] = [];
  const materialTargetIds: string[] = [];

  for (const l of links) {
    const lt = normalizeLinkType(l.link_type);
    if (lt === "chunk" || lt === "video_segment") {
      chunkTargetIds.push(l.target_id);
    } else if (lt === "ca_entry") {
      caTargetIds.push(l.target_id);
    } else if (lt === "material") {
      materialTargetIds.push(l.target_id);
    }
  }

  const chunkMap = new Map<string, ChunkProvenanceRow>();
  if (chunkTargetIds.length > 0) {
    const chunkRows = await fetchTargetChunks({ chunkIds: chunkTargetIds });
    for (const c of chunkRows) chunkMap.set(c.id, c);
  }

  const caMap = new Map<string, CaEntryMetaRow>();
  if (caTargetIds.length > 0) {
    const caRows = await db.query<CaEntryMetaRow>(
      `SELECT ce.id, ce.subject_id, ce.ca_source_id, ce.chunk_id, ce.event_date,
              ce.publication_name, ce.headline, ce.theme, ce.summary_markdown,
              ce.key_facts_json, ce.status, cs.material_id
       FROM ca_entries ce
       LEFT JOIN ca_sources cs ON cs.id = ce.ca_source_id
       WHERE ce.id IN (${sqlIn(caTargetIds)})`,
      caTargetIds
    );

    const extraChunkIds: string[] = [];
    for (const ce of caRows) {
      caMap.set(ce.id, ce);
      if (ce.chunk_id && !chunkMap.has(ce.chunk_id)) {
        extraChunkIds.push(ce.chunk_id);
      }
    }
    if (extraChunkIds.length > 0) {
      for (const c of await fetchTargetChunks({ chunkIds: extraChunkIds })) {
        chunkMap.set(c.id, c);
      }
    }
  }

  const materialMap = new Map<
    string,
    {
      id: string;
      subject_id: string;
      title: string;
      source_type: string;
      file_name: string | null;
      source_raw_text: string | null;
      original_ref: string | null;
    }
  >();
  if (materialTargetIds.length > 0) {
    const matRows = await db.query<{
      id: string;
      subject_id: string;
      title: string;
      source_type: string;
      file_name: string | null;
      source_raw_text: string | null;
      original_ref: string | null;
    }>(
      `SELECT sm.id, sm.subject_id, sm.title, sm.source_type, sm.file_name,
              s.raw_text AS source_raw_text, s.original_ref
       FROM study_materials sm
       LEFT JOIN sources s ON s.id = sm.id
       WHERE sm.id IN (${sqlIn(materialTargetIds)})`,
      materialTargetIds
    );
    for (const m of matRows) {
      materialMap.set(m.id, m);
    }
  }

  const allChunksList = Array.from(chunkMap.values());
  const chunkCaMap = await loadCaEntriesByChunkIds(allChunksList.map((c) => c.id));
  const { pathsByChunk, pagesByChunk } = await loadMediaForChunks(allChunksList);

  const allMatIdsForMedia = Array.from(
    new Set([
      ...materialTargetIds,
      ...Array.from(caMap.values())
        .map((c) => c.material_id || "")
        .filter(Boolean),
    ])
  );
  const mediaByMat = await loadMediaPathsByMaterialIds(allMatIdsForMedia);

  const blocks: ProvenanceBlock[] = [];

  for (const link of links) {
    const linkType = normalizeLinkType(link.link_type);
    const provenanceLayer = normalizeProvenanceLayer(link.provenance_layer);

    if (linkType === "chunk" || linkType === "video_segment") {
      const chunk = chunkMap.get(link.target_id);
      if (!chunk) continue;
      const caEntry = chunkCaMap.get(chunk.id);
      const mediaPages = pagesByChunk.get(chunk.id) ?? [];
      const diagramPaths = pathsByChunk.get(chunk.id) ?? [];
      const meta = resolveChunkProvenanceMeta(chunk, caEntry, mediaPages);

      const rawText = chunk.raw_text ?? chunk.content_markdown;
      const cleanedText = chunk.cleaned_text ?? null;
      const assembledMarkdown = (
        cleanedText ||
        chunk.content_markdown ||
        rawText
      ).trim();

      blocks.push({
        link_id: link.id,
        syllabus_node_id: link.syllabus_node_id,
        target_id: link.target_id,
        link_type: linkType,
        chunk_id: chunk.id,
        subject_id: chunk.subject_id,
        chapter_title: chunk.chapter_title,
        topic_title: caEntry?.headline || chunk.topic_title,
        source_type: chunk.source_type || "manual",
        source_page_ref: chunk.source_page_ref || meta.sourcePageRef,
        provenance_layer: provenanceLayer,
        provenance_type:
          linkType === "video_segment"
            ? "youtube"
            : chunk.provenance_type || meta.provenanceType,
        is_verified: Boolean(meta.isVerified),
        relevance_score: Number(link.relevance_score ?? 1),
        dedup_hash: link.dedup_hash ?? null,
        conflict_flag: Boolean(link.conflict_flag),
        conflict_note: link.conflict_note ?? null,
        raw_text: rawText,
        cleaned_text: cleanedText,
        assembled_markdown: assembledMarkdown,
        diagram_paths: diagramPaths,
        created_at: link.created_at,
      });
      continue;
    }

    if (linkType === "ca_entry") {
      const ce = caMap.get(link.target_id);
      if (!ce) continue;
      const linkedChunk = ce.chunk_id ? chunkMap.get(ce.chunk_id) : undefined;
      const matMedia = ce.material_id ? mediaByMat.get(ce.material_id) : undefined;
      const chunkDiagrams = linkedChunk ? pathsByChunk.get(linkedChunk.id) ?? [] : [];
      const diagramPaths =
        chunkDiagrams.length > 0 ? chunkDiagrams : matMedia?.paths ?? [];

      const rawText = linkedChunk?.raw_text ?? ce.summary_markdown;
      const cleanedText =
        linkedChunk?.cleaned_text ?? cleanTextDeterministically(ce.summary_markdown);
      let keyFactsSuffix = "";
      try {
        const parsedFacts = JSON.parse(ce.key_facts_json || "[]");
        if (Array.isArray(parsedFacts) && parsedFacts.length > 0) {
          const factLines = parsedFacts
            .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
            .map((f) => `- ${f.trim()}`);
          if (factLines.length > 0) {
            keyFactsSuffix = `\n\n**Key Facts (${ce.publication_name} · ${ce.event_date})**\n${factLines.join("\n")}`;
          }
        }
      } catch {
        keyFactsSuffix = "";
      }

      const baseMd = (cleanedText || ce.summary_markdown || rawText).trim();
      const assembledMarkdown =
        keyFactsSuffix && !baseMd.includes("Key Facts")
          ? `${baseMd}${keyFactsSuffix}`
          : baseMd;

      const sourcePageRef =
        linkedChunk?.source_page_ref ||
        `CA ${ce.event_date} · ${ce.publication_name}`;

      blocks.push({
        link_id: link.id,
        syllabus_node_id: link.syllabus_node_id,
        target_id: link.target_id,
        link_type: "ca_entry",
        chunk_id: ce.chunk_id,
        subject_id: ce.subject_id,
        chapter_title: `${ce.publication_name} · ${ce.theme}`,
        topic_title: ce.headline,
        source_type: "current_affairs",
        source_page_ref: sourcePageRef,
        provenance_layer: provenanceLayer,
        provenance_type: "current_affairs",
        is_verified: Boolean(linkedChunk?.is_verified) || ce.status === "verified",
        relevance_score: Number(link.relevance_score ?? 1),
        dedup_hash: link.dedup_hash ?? null,
        conflict_flag: Boolean(link.conflict_flag),
        conflict_note: link.conflict_note ?? null,
        raw_text: rawText,
        cleaned_text: cleanedText,
        assembled_markdown: assembledMarkdown,
        diagram_paths: diagramPaths,
        created_at: link.created_at,
      });
      continue;
    }

    if (linkType === "material") {
      const mat = materialMap.get(link.target_id);
      if (!mat) continue;
      const matChunks = (
        await fetchTargetChunks({ subjectId: mat.subject_id })
      ).filter((c) => c.material_id === mat.id || c.source_id === mat.id);
      const matMedia = mediaByMat.get(mat.id);
      const diagramPaths = matMedia?.paths ?? [];
      const pages = matMedia?.pages ?? [];
      const rawText =
        mat.source_raw_text ||
        matChunks.map((c) => c.raw_text ?? c.content_markdown).join("\n\n") ||
        mat.title;
      const cleanedParts = matChunks
        .map((c) => c.cleaned_text || cleanTextDeterministically(c.content_markdown))
        .filter(Boolean);
      const cleanedText =
        cleanedParts.length > 0
          ? cleanedParts.join("\n\n")
          : cleanTextDeterministically(rawText);

      const pageRef =
        pages.length > 0
          ? pages.length === 1
            ? `p.${pages[0]}`
            : `p.${Math.min(...pages)}-${Math.max(...pages)}`
          : mat.original_ref || null;

      blocks.push({
        link_id: link.id,
        syllabus_node_id: link.syllabus_node_id,
        target_id: link.target_id,
        link_type: "material",
        chunk_id: matChunks[0]?.id ?? null,
        subject_id: mat.subject_id,
        chapter_title: mat.file_name || mat.title,
        topic_title: mat.title,
        source_type: mat.source_type,
        source_page_ref: pageRef,
        provenance_layer: provenanceLayer,
        provenance_type:
          mat.source_type === "pdf"
            ? "pdf_page"
            : mat.source_type === "youtube"
              ? "youtube"
              : mat.source_type === "website" || mat.source_type === "web_import"
                ? "web_url"
                : "verbatim",
        is_verified:
          matChunks.length > 0 &&
          matChunks.every((c) => c.is_verified === 1 || c.status === "verified"),
        relevance_score: Number(link.relevance_score ?? 1),
        dedup_hash: link.dedup_hash ?? null,
        conflict_flag: Boolean(link.conflict_flag),
        conflict_note: link.conflict_note ?? null,
        raw_text: rawText,
        cleaned_text: cleanedText,
        assembled_markdown: (cleanedText || rawText).trim(),
        diagram_paths: diagramPaths,
        created_at: link.created_at,
      });
    }
  }

  return blocks;
}

/**
 * Returns Layer 1 immutable `raw_text` vs Layer 2 `cleaned_text` line-by-line
 * diff details for a chunk, ready for the ProvenanceDiffDrawer UI.
 */
export async function getChunkRawCleanedDiff(
  chunkId: string
): Promise<ChunkRawCleanedDiff> {
  const cleanId = (chunkId || "").trim();
  const db = await getDbClient();
  const row = await db.queryOne<{
    id: string;
    content_markdown: string;
    raw_text: string | null;
    cleaned_text: string | null;
    source_page_ref: string | null;
    provenance_type: string | null;
    source_type: string;
  }>(
    `SELECT c.id, c.content_markdown, c.raw_text, c.cleaned_text,
            c.source_page_ref, c.provenance_type,
            COALESCE(s.source_type, 'manual') AS source_type
     FROM chunks c
     LEFT JOIN sources s ON s.id = c.source_id
     WHERE c.id = ?`,
    [cleanId]
  );

  if (!row) {
    throw new Error(`Chunk not found: ${chunkId}`);
  }

  const rawText = row.raw_text ?? row.content_markdown ?? "";
  const cleanedText = row.cleaned_text ?? rawText;
  const rawLines = rawText.replace(/\r\n/g, "\n").split("\n");
  const cleanedLines = cleanedText.replace(/\r\n/g, "\n").split("\n");
  const maxLines = Math.max(rawLines.length, cleanedLines.length);

  const changedLines: Array<{ line: number; raw: string; cleaned: string }> = [];
  for (let i = 0; i < maxLines; i++) {
    const rawLine = rawLines[i] ?? "";
    const cleanedLine = cleanedLines[i] ?? "";
    if (rawLine !== cleanedLine) {
      changedLines.push({
        line: i + 1,
        raw: rawLine,
        cleaned: cleanedLine,
      });
    }
  }

  return {
    chunkId: row.id,
    rawText,
    cleanedText,
    sourcePageRef: row.source_page_ref ?? null,
    provenanceType: row.provenance_type || row.source_type || "verbatim",
    hasDiff: changedLines.length > 0 || rawText !== cleanedText,
    changedLines,
  };
}
