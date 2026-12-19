import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { getSetting, newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { completeStructuredJson, hasConfiguredApiKey } from "@/lib/ai/provider";
import { resolveGeminiApiKey } from "@/lib/ai/quota";
import { detectMojibake } from "@/lib/pdf/mojibake";
import type {
  LearningNode,
  NodeChunkLink,
  ProvenanceBlock,
  ProvenanceLayer,
} from "@/lib/exam/types";

const FAST_GEMINI_MODEL = "gemini-helium";
const DEDUPE_SHINGLE_THRESHOLD = 0.85;

export type ChunkProvenanceSourceType =
  | "pdf_page"
  | "web_url"
  | "youtube"
  | "current_affairs"
  | "ai_generated"
  | "verbatim";

export type ConflictResolutionAction =
  | "keep_this"
  | "dismiss_other"
  | "keep_both"
  | "mark_resolved";

export interface ProvenanceDiffHunk {
  line_number: number;
  raw_line: string;
  cleaned_line: string;
}

export interface ProvenanceDiffMetadata {
  has_changes: boolean;
  raw_char_count: number;
  cleaned_char_count: number;
  changed_line_count: number;
  summary: string;
  hunks: ProvenanceDiffHunk[];
}

export interface ProvenanceBlockWithMeta extends ProvenanceBlock {
  diff_meta: ProvenanceDiffMetadata;
  ca_event_date?: string | null;
  ca_publication?: string | null;
  ca_headline?: string | null;
  ca_theme?: string | null;
  source_title?: string | null;
  source_original_ref?: string | null;
}

export interface BuildProvenanceResult {
  processedCount: number;
  rawBackfilledCount: number;
  cleanedCount: number;
  mediaLinkedCount: number;
  chunks: Array<{
    id: string;
    provenance_type: string;
    source_page_ref: string | null;
    diagram_paths: string[];
  }>;
}

export interface MapChunksInput {
  examProfileId: string;
  chunkIds?: string[];
  subjectId?: string;
  useAi?: boolean;
}

export interface MapChunksResult {
  examProfileId: string;
  mappedCount: number;
  skippedDuplicates: number;
  flaggedConflicts: number;
  blocksCreated: number;
  links: NodeChunkLink[];
}

export interface ConflictItem {
  link_id: string;
  node_id: string;
  node_title: string;
  section_key: string;
  exam_profile_id: string;
  chunk_id: string;
  subject_id: string;
  chapter_title: string;
  topic_title: string;
  source_type: string;
  source_page_ref: string | null;
  provenance_type: string;
  relevance_score: number;
  chunk_snippet: string;
  conflict_flag: 1;
  conflict_note: string | null;
  conflicting_link_id: string | null;
  conflicting_chunk_id: string | null;
  conflicting_topic_title: string | null;
  conflicting_source_page_ref: string | null;
  conflicting_snippet: string | null;
  created_at: string;
}

export interface ResolveConflictInput {
  linkId: string;
  action: ConflictResolutionAction;
  conflictingLinkId?: string | null;
  resolutionNote?: string | null;
}

export interface ResolveConflictResult {
  linkId: string;
  action: ConflictResolutionAction;
  removedLinkId: string | null;
  resolved: boolean;
}

interface ChunkQueryRow {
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
  media_start_sec: number | null;
  media_end_sec: number | null;
  source_type: string | null;
  source_title: string | null;
  source_original_ref: string | null;
  subject_mode: string | null;
}

interface CaEntryRow {
  id: string;
  subject_id: string;
  chunk_id: string | null;
  event_date: string;
  publication_name: string;
  headline: string;
  theme: string;
  summary_markdown: string;
  key_facts_json: string;
}

interface MediaAssetRow {
  id: string;
  subject_id: string;
  material_id: string | null;
  chunk_id: string | null;
  page_number: number | null;
  file_path: string;
}

interface ExistingLinkWithChunk {
  link_id: string;
  node_id: string;
  chunk_id: string;
  provenance_layer: ProvenanceLayer;
  relevance_score: number;
  conflict_flag: number;
  conflict_note: string | null;
  created_at: string;
  topic_title: string;
  chapter_title: string;
  content_markdown: string;
  raw_text: string | null;
  cleaned_text: string | null;
  source_page_ref: string | null;
  source_title: string | null;
  source_type: string | null;
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "these", "those",
  "into", "over", "under", "after", "before", "between", "against", "about",
  "above", "below", "through", "during", "within", "without", "across",
  "been", "being", "have", "has", "had", "will", "would", "could", "should",
  "shall", "may", "might", "can", "are", "was", "were", "not", "its", "their",
  "our", "your", "such", "more", "most", "some", "many", "only", "also",
  "than", "then", "when", "where", "which", "who", "whom", "whose", "while",
  "each", "every", "both", "either", "neither", "other", "another",
  "का", "के", "की", "को", "में", "से", "पर", "ने", "और", "एवं", "तथा",
  "या", "एक", "यह", "वह", "इस", "उस", "है", "हैं", "था", "थी", "थे",
  "हो", "किया", "गया", "गई", "लिए", "द्वारा", "साथ", "भी", "ही", "तो", "कि", "जो",
]);

const LEGAL_POLICY_KEYWORDS = [
  "constitution", "constitutional", "article", "section", "statute", "statutory",
  "act", "bill", "amendment", "ordinance", "supreme court", "high court",
  "tribunal", "judicial", "jurisdiction", "precedent", "ratio", "principle",
  "rule", "exception", "irac", "tort", "contract", "criminal", "penal", "bns",
  "bnss", "ipc", "crpc", "evidence", "fundamental rights", "parliament",
  "governor", "election commission", "federal", "policy", "regulation", "rbi",
  "monetary", "fiscal", "treaty", "international law", "sovereignty",
  "संविधान", "अनुच्छेद", "धारा", "सर्वोच्च न्यायालय", "उच्च न्यायालय",
  "विधेयक", "अध्यादेश", "संसद", "अधिनियम", "न्यायपालिका", "नीति",
];

const REPEALED_OR_NEGATIVE_RULES = [
  /\b(?:repealed|struck\s+down|unconstitutional|omitted|abolished|overruled|invalidated|rescinded|quashed|void|null\s+and\s+void|no\s+longer\s+(?:in\s+force|valid|applicable)|not\s+applicable|does\s+not\s+apply|do\s+not\s+apply|ceased\s+to\s+exist|prohibited|forbidden|barred|exempt(?:ed)?)\b/i,
  /निरस्त|असंवैधानिक|समाप्त|खारिज|अमान्य|वर्जित|प्रतिबंधित|लागू\s+नहीं/,
];

const IN_FORCE_OR_POSITIVE_RULES = [
  /\b(?:in\s+force|remains\s+(?:valid|in\s+force|applicable)|(?:is|are|remains)\s+applicable|applies\s+to|governing|upheld|(?:held|declared|is|are|remains)\s+constitutional|enforceable|validly\s+enacted|continues\s+to\s+apply|mandatory|compulsory|permitted|allowed|shall\s+apply)\b/i,
  /लागू\s+है|प्रभावी\s+है|वैध\s+है|अनिवार्य/,
];

const METRIC_ANCHORS: Array<{ label: string; pattern: RegExp }> = [
  { label: "unanswered penalty", pattern: /\bunanswered(?:\s+penalty|\s+marks)?\b/i },
  { label: "wrong penalty", pattern: /\b(?:wrong|negative)\s+(?:marking|penalty)\b/i },
  { label: "correct marks", pattern: /\bcorrect\s+marks?\b/i },
  { label: "duration", pattern: /\b(?:duration|time\s+limit|minutes|hours)\b/i },
  { label: "shortlist ratio", pattern: /\b(?:shortlist\s+ratio|ratio)\b/i },
  { label: "word limit", pattern: /\bword\s+limit\b/i },
  { label: "repo rate", pattern: /\brepo\s+rate\b/i },
  { label: "inflation / CPI / GDP", pattern: /\b(?:inflation|cpi|wpi|gdp|growth\s+rate)\b/i },
  { label: "imprisonment / sentence", pattern: /\b(?:imprisonment|jail|sentence|punishment)\b/i },
  { label: "fine / penalty amount", pattern: /\b(?:fine|penalty|compensation|crore|lakh)\b/i },
  { label: "age limit", pattern: /\bage\s*(?:limit|minimum|maximum)?\b/i },
  { label: "quorum / majority", pattern: /\b(?:quorum|majority|threshold|percent|%)\b/i },
  { label: "seats / strength", pattern: /\b(?:seats?|judges?|members?|strength)\b/i },
];

const DATED_EVENT_ANCHORS =
  /\b(?:commenced|effective\s+from|enacted|came\s+into\s+force|passed\s+on|notified\s+on|deadline|last\s+date|exam\s+date|judgment\s+date|amended\s+in|established\s+in)\b/i;

function normalizeDevanagariDigits(text: string): string {
  return text.replace(/[\u0966-\u096F]/g, (ch) =>
    String(ch.charCodeAt(0) - 0x0966)
  );
}

function normalizeProvenanceLayer(val: unknown): ProvenanceLayer {
  if (val === "ai_cleaned" || val === "ai_generated") return val;
  return "verbatim";
}

function sanitizeJsonResponse(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1].trim();
  const firstBrace = trimmed.indexOf("{");
  const firstBracket = trimmed.indexOf("[");
  let start = -1;
  if (firstBrace >= 0 && firstBracket >= 0) {
    start = Math.min(firstBrace, firstBracket);
  } else {
    start = Math.max(firstBrace, firstBracket);
  }
  if (start > 0) {
    return trimmed.slice(start);
  }
  return trimmed;
}

function extractGeminiText(res: unknown): string {
  const r = res as {
    text?: string;
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
  };
  const parts = r?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts) && parts.length > 0) {
    const joined = parts
      .filter((p) => p && p.thought !== true && typeof p.text === "string")
      .map((p) => p.text!)
      .join("")
      .trim();
    if (joined) return joined;
  }
  try {
    return (r?.text || "").trim();
  } catch {
    return "";
  }
}

async function callFastStructuredJson<T>(opts: {
  systemInstruction: string;
  prompt: string;
  jsonDescription: string;
  temperature?: number;
  maxTokens?: number;
}): Promise<T | null> {
  const [resolvedGemini, rawConfiguredProvider] = await Promise.all([
    resolveGeminiApiKey(),
    getSetting("ai_provider"),
  ]);
  const geminiKey = resolvedGemini?.apiKey || "";
  const configuredProvider = (rawConfiguredProvider || "gemini").trim();

  if (geminiKey && configuredProvider === "gemini") {
    try {
      const ai = new GoogleGenAI({ apiKey: geminiKey });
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
      const text = extractGeminiText(res);
      if (text) {
        return JSON.parse(sanitizeJsonResponse(text)) as T;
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
        return JSON.parse(sanitizeJsonResponse(raw)) as T;
      }
    } catch {
      // Graceful deterministic fallback
    }
  }

  return null;
}

/**
 * Deterministic Layer 2 text normalizer: repairs OCR line wraps, stray spaces,
 * PDF form-feeds/page markers, and detached Unicode Devanagari combining marks
 * without altering factual or legal substance.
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

    // Strip pure PDF pagination artifacts such as "-- 14 of 50 --"
    if (/^--\s*\d+\s+of\s+\d+\s*--$/i.test(trimmed)) {
      continue;
    }

    // Preserve markdown list/blockquote indentation while normalizing internal spacing
    const indentMatch = rawLine.match(/^(\s*(?:[-*+>]|\d+\.)\s+|\s*#{1,6}\s+)/);
    const prefix = indentMatch ? indentMatch[1] : "";
    let body = indentMatch ? rawLine.slice(prefix.length) : rawLine;

    if (!/\|.*\|/.test(rawLine)) {
      body = body.replace(/[ \t]{2,}/g, " ");
    }

    // Rejoin detached Devanagari vowel/matra/anusvara marks caused by PDF extraction
    body = body.replace(
      / +([\u0900-\u0903\u093A-\u094F\u0951-\u0957\u0962-\u0963])/g,
      "$1"
    );
    // Clean stray space before punctuation in running prose
    body = body.replace(/([A-Za-z0-9\u0900-\u097F)\]]) +([,.;:!?])/g, "$1$2");

    outLines.push(`${prefix}${body}`.replace(/[ \t]+$/g, ""));
  }

  let joined = outLines.join("\n");
  // Heal hyphenated line breaks across lowercase English words outside markdown fences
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

function shouldAttemptAiCleanup(text: string): boolean {
  if (text.length < 40 || text.length > 8000) return false;
  if (detectMojibake(text).isMojibake) return true;
  if (/[\u0900-\u097F]/.test(text)) return true;
  if (/[a-z]-\n[a-z]|[a-z]\n[a-z]/.test(text)) return true;
  return /[^\S\n]{2,}/.test(text);
}

async function proofreadLayer2Text(
  rawText: string,
  meta: { topicTitle: string; chapterTitle: string; useAi: boolean }
): Promise<string> {
  const deterministic = cleanTextDeterministically(rawText);
  if (!meta.useAi || !shouldAttemptAiCleanup(deterministic)) {
    return deterministic;
  }

  const aiResult = await callFastStructuredJson<{ cleaned_text?: string }>({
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

/**
 * Computes line-level diff metadata between Layer 1 raw_text and Layer 2 cleaned_text.
 */
export function computeRawCleanedDiffMeta(
  rawText: string,
  cleanedText: string | null
): ProvenanceDiffMetadata {
  const raw = rawText || "";
  const cleaned = cleanedText ?? raw;
  const rawLines = raw.replace(/\r\n/g, "\n").split("\n");
  const cleanedLines = cleaned.replace(/\r\n/g, "\n").split("\n");
  const maxLines = Math.max(rawLines.length, cleanedLines.length);

  const hunks: ProvenanceDiffHunk[] = [];
  let changedLineCount = 0;

  for (let i = 0; i < maxLines; i++) {
    const rLine = rawLines[i] ?? "";
    const cLine = cleanedLines[i] ?? "";
    if (rLine !== cLine) {
      changedLineCount += 1;
      if (hunks.length < 12) {
        hunks.push({
          line_number: i + 1,
          raw_line: rLine.slice(0, 220),
          cleaned_line: cLine.slice(0, 220),
        });
      }
    }
  }

  const hasChanges = raw !== cleaned;
  const summary = hasChanges
    ? `Layer 2 cleaned ${changedLineCount} line${changedLineCount === 1 ? "" : "s"} (${raw.length} → ${cleaned.length} chars) without altering facts.`
    : "Layer 2 matches Layer 1 verbatim.";

  return {
    has_changes: hasChanges,
    raw_char_count: raw.length,
    cleaned_char_count: cleaned.length,
    changed_line_count: changedLineCount,
    summary,
    hunks,
  };
}

function formatSecTimestamp(sec: number): string {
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

function resolveChunkProvenanceFields(
  chunk: ChunkQueryRow,
  caEntry: CaEntryRow | undefined,
  mediaPages: number[]
): { provenanceType: ChunkProvenanceSourceType; sourcePageRef: string | null } {
  const existingType = (chunk.provenance_type || "").trim();
  const validExplicit = new Set<ChunkProvenanceSourceType>([
    "pdf_page",
    "web_url",
    "youtube",
    "current_affairs",
    "ai_generated",
  ]);

  let provenanceType: ChunkProvenanceSourceType = "verbatim";
  if (caEntry || chunk.subject_mode === "current_affairs") {
    provenanceType = "current_affairs";
  } else if (validExplicit.has(existingType as ChunkProvenanceSourceType)) {
    provenanceType = existingType as ChunkProvenanceSourceType;
  } else {
    const srcType = (chunk.source_type || "").toLowerCase();
    const origRef = (chunk.source_original_ref || "").trim();
    if (srcType === "pdf") {
      provenanceType = "pdf_page";
    } else if (srcType === "youtube") {
      provenanceType = "youtube";
    } else if (srcType === "website") {
      provenanceType = "web_url";
    } else if (srcType === "web_import") {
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
      sourcePageRef = inferPageRefFromText(chunk.raw_text ?? chunk.content_markdown);
    } else if (provenanceType === "youtube" && chunk.media_start_sec != null) {
      sourcePageRef = formatSecTimestamp(chunk.media_start_sec);
    } else if (
      provenanceType === "web_url" &&
      chunk.source_original_ref &&
      /^https?:\/\//i.test(chunk.source_original_ref)
    ) {
      sourcePageRef = chunk.source_original_ref;
    }
  }

  return { provenanceType, sourcePageRef };
}

function buildSqlInClause(items: string[]): string {
  return items.map(() => "?").join(",");
}

async function fetchTargetChunks(opts: {
  chunkIds?: string[];
  subjectId?: string;
  limit?: number;
}): Promise<ChunkQueryRow[]> {
  const db = await getDbClient();
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (opts.chunkIds !== undefined) {
    const cleanIds = Array.from(
      new Set(opts.chunkIds.map((id) => id.trim()).filter(Boolean))
    );
    if (cleanIds.length === 0) return [];
    clauses.push(`c.id IN (${buildSqlInClause(cleanIds)})`);
    params.push(...cleanIds);
  }

  if (opts.subjectId?.trim()) {
    clauses.push("c.subject_id = ?");
    params.push(opts.subjectId.trim());
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const limitClause =
    typeof opts.limit === "number" && opts.limit > 0
      ? `LIMIT ${Math.min(500, Math.round(opts.limit))}`
      : "";

  return db.query<ChunkQueryRow>(
    `SELECT c.id, c.subject_id, c.source_id, c.material_id, c.chapter_title,
              c.topic_title, c.order_index, c.content_markdown, c.raw_text,
              c.cleaned_text, c.provenance_type, c.source_page_ref, c.is_verified,
              c.media_start_sec, c.media_end_sec,
              COALESCE(s.source_type, sm.source_type, 'manual') AS source_type,
              s.title AS source_title,
              s.original_ref AS source_original_ref,
              subj.subject_mode AS subject_mode
       FROM chunks c
       LEFT JOIN sources s ON s.id = c.source_id
       LEFT JOIN study_materials sm ON sm.id = COALESCE(c.material_id, c.source_id)
       LEFT JOIN subjects subj ON subj.id = c.subject_id
       ${where}
       ORDER BY c.order_index ASC, c.rowid ASC
       ${limitClause}`,
    params
  );
}

async function loadCaEntriesByChunkIds(
  chunkIds: string[]
): Promise<Map<string, CaEntryRow>> {
  const map = new Map<string, CaEntryRow>();
  if (chunkIds.length === 0) return map;

  const db = await getDbClient();
  const rows = await db.query<CaEntryRow>(
    `SELECT id, subject_id, chunk_id, event_date, publication_name, headline,
              theme, summary_markdown, key_facts_json
       FROM ca_entries
       WHERE chunk_id IN (${buildSqlInClause(chunkIds)})
       ORDER BY event_date DESC, created_at DESC`,
    chunkIds
  );

  for (const row of rows) {
    if (row.chunk_id && !map.has(row.chunk_id)) {
      map.set(row.chunk_id, row);
    }
  }
  return map;
}

async function loadMediaByChunks(
  chunks: Array<{
    id: string;
    material_id: string | null;
    source_id?: string | null;
  }>
): Promise<{
  pathsByChunk: Map<string, string[]>;
  pagesByChunk: Map<string, number[]>;
}> {
  const pathsByChunk = new Map<string, string[]>();
  const pagesByChunk = new Map<string, number[]>();
  if (chunks.length === 0) return { pathsByChunk, pagesByChunk };

  const db = await getDbClient();
  const chunkIds = Array.from(new Set(chunks.map((c) => c.id)));
  const directAssets = await db.query<MediaAssetRow>(
    `SELECT id, subject_id, material_id, chunk_id, page_number, file_path
       FROM media_assets
       WHERE chunk_id IN (${buildSqlInClause(chunkIds)})
       ORDER BY COALESCE(page_number, 0) ASC, created_at ASC`,
    chunkIds
  );

  const pushAsset = (chunkId: string, asset: MediaAssetRow) => {
    const pathList = pathsByChunk.get(chunkId) ?? [];
    const normalizedPath = asset.file_path.replace(/\\/g, "/");
    if (!pathList.includes(normalizedPath)) {
      pathList.push(normalizedPath);
    }
    pathsByChunk.set(chunkId, pathList);

    if (typeof asset.page_number === "number" && asset.page_number > 0) {
      const pageList = pagesByChunk.get(chunkId) ?? [];
      if (!pageList.includes(asset.page_number)) {
        pageList.push(asset.page_number);
      }
      pagesByChunk.set(chunkId, pageList);
    }
  };

  for (const asset of directAssets) {
    if (asset.chunk_id) {
      pushAsset(asset.chunk_id, asset);
    }
  }

  // Fallback for material-level media assets where chunk_id was left null
  const chunksWithoutAssets = chunks.filter((c) => !pathsByChunk.has(c.id));
  const matIds = Array.from(
    new Set(
      chunksWithoutAssets
        .map((c) => c.material_id || c.source_id || "")
        .filter(Boolean)
    )
  );
  if (matIds.length > 0) {
    const matCounts = new Map<string, number>();
    const countRows = await db.query<{ mat_id: string; cnt: number }>(
      `SELECT COALESCE(material_id, source_id) AS mat_id, COUNT(*) AS cnt
         FROM chunks
         WHERE COALESCE(material_id, source_id) IN (${buildSqlInClause(matIds)})
         GROUP BY COALESCE(material_id, source_id)`,
      matIds
    );
    for (const r of countRows) {
      matCounts.set(r.mat_id, Number(r.cnt ?? 0));
    }

    const singleChunkMatIds = matIds.filter((id) => matCounts.get(id) === 1);
    if (singleChunkMatIds.length > 0) {
      const matAssets = await db.query<MediaAssetRow>(
        `SELECT id, subject_id, material_id, chunk_id, page_number, file_path
           FROM media_assets
           WHERE chunk_id IS NULL AND material_id IN (${buildSqlInClause(singleChunkMatIds)})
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
 * Ensures Layer 1 (`raw_text`) is immutable and populated, builds Layer 2
 * (`cleaned_text`) with fast AI or deterministic cleanup, preserves
 * `source_page_ref` / `provenance_type`, and collects diagram paths from `media_assets`.
 */
export async function buildChunkProvenanceLayers(
  chunkIds?: string[],
  subjectId?: string,
  opts?: { useAi?: boolean; forceReclean?: boolean }
): Promise<BuildProvenanceResult> {
  const chunks = await fetchTargetChunks({
    chunkIds,
    subjectId,
    limit: chunkIds || subjectId ? undefined : 250,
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

  const db = await getDbClient();
  const ids = chunks.map((c) => c.id);
  const [caMap, { pathsByChunk, pagesByChunk }] = await Promise.all([
    loadCaEntriesByChunkIds(ids),
    loadMediaByChunks(chunks),
  ]);

  const useAi = opts?.useAi !== false;
  const forceReclean = Boolean(opts?.forceReclean);

  let mediaLinkedCount = 0;

  const preparedUpdates: Array<{
    id: string;
    needsRawBackfill: boolean;
    rawToBackfill: string;
    cleanedText: string | null;
    updateCleaned: boolean;
    provenanceType: ChunkProvenanceSourceType;
    sourcePageRef: string | null;
    diagramPaths: string[];
  }> = [];

  for (const chunk of chunks) {
    const caEntry = caMap.get(chunk.id);
    const mediaPages = pagesByChunk.get(chunk.id) ?? [];
    const diagramPaths = pathsByChunk.get(chunk.id) ?? [];
    if (diagramPaths.length > 0) {
      mediaLinkedCount += diagramPaths.length;
    }

    const needsRawBackfill = chunk.raw_text === null || chunk.raw_text === undefined;
    const rawBase = needsRawBackfill ? chunk.content_markdown : chunk.raw_text!;

    let nextCleaned = chunk.cleaned_text;
    let updateCleaned = false;
    if (nextCleaned === null || nextCleaned === undefined || forceReclean) {
      nextCleaned = await proofreadLayer2Text(rawBase, {
        topicTitle: chunk.topic_title,
        chapterTitle: chunk.chapter_title,
        useAi,
      });
      updateCleaned = true;
    }

    const { provenanceType, sourcePageRef } = resolveChunkProvenanceFields(
      chunk,
      caEntry,
      mediaPages
    );

    preparedUpdates.push({
      id: chunk.id,
      needsRawBackfill,
      rawToBackfill: chunk.content_markdown,
      cleanedText: nextCleaned,
      updateCleaned,
      provenanceType,
      sourcePageRef,
      diagramPaths,
    });
  }

  const { rawBackfilledCount, cleanedCount, processedSummaries } =
    await db.transaction(async (tx) => {
      const backfillRawSql =
        "UPDATE chunks SET raw_text = ? WHERE id = ? AND raw_text IS NULL";
      const updateLayerSql = `UPDATE chunks
       SET cleaned_text = COALESCE(?, cleaned_text),
           provenance_type = ?,
           source_page_ref = COALESCE(?, source_page_ref)
       WHERE id = ?`;
      const forceLayerSql = `UPDATE chunks
       SET cleaned_text = ?,
           provenance_type = ?,
           source_page_ref = ?
       WHERE id = ?`;

      let rawCnt = 0;
      let cleanedCnt = 0;
      const summaries: BuildProvenanceResult["chunks"] = [];

      for (const item of preparedUpdates) {
        if (item.needsRawBackfill) {
          const res = await tx.execute(backfillRawSql, [
            item.rawToBackfill,
            item.id,
          ]);
          if (res.changes > 0) rawCnt += 1;
        }

        if (item.updateCleaned) {
          cleanedCnt += 1;
          await tx.execute(forceLayerSql, [
            item.cleanedText,
            item.provenanceType,
            item.sourcePageRef,
            item.id,
          ]);
        } else {
          await tx.execute(updateLayerSql, [
            null,
            item.provenanceType,
            item.sourcePageRef,
            item.id,
          ]);
        }

        summaries.push({
          id: item.id,
          provenance_type: item.provenanceType,
          source_page_ref: item.sourcePageRef,
          diagram_paths: item.diagramPaths,
        });
      }

      return {
        rawBackfilledCount: rawCnt,
        cleanedCount: cleanedCnt,
        processedSummaries: summaries,
      };
    });

  return {
    processedCount: chunks.length,
    rawBackfilledCount,
    cleanedCount,
    mediaLinkedCount,
    chunks: processedSummaries,
  };
}

/**
 * Assembles Layer 3 student-facing ProvenanceBlocks for a learning node,
 * ordered by relevance_score DESC, with Layer 1/2 text, diagrams, and diff metadata.
 */
export async function getProvenanceBlocksForNode(
  nodeId: string
): Promise<ProvenanceBlockWithMeta[]> {
  const cleanNodeId = (nodeId || "").trim();
  if (!cleanNodeId) return [];

  const db = await getDbClient();
  const rows = await db.query<{
    link_id: string;
    node_id: string;
    chunk_id: string;
    provenance_layer: string;
    relevance_score: number;
    conflict_flag: number;
    conflict_note: string | null;
    created_at: string;
    subject_id: string;
    source_id: string;
    material_id: string | null;
    chapter_title: string;
    topic_title: string;
    content_markdown: string;
    raw_text: string | null;
    cleaned_text: string | null;
    provenance_type: string | null;
    source_page_ref: string | null;
    is_verified: number;
    media_start_sec: number | null;
    source_type: string;
    source_title: string | null;
    source_original_ref: string | null;
  }>(
    `SELECT ncl.id AS link_id,
              ncl.node_id,
              ncl.chunk_id,
              ncl.provenance_layer,
              ncl.relevance_score,
              ncl.conflict_flag,
              ncl.conflict_note,
              ncl.created_at,
              c.subject_id,
              c.source_id,
              c.material_id,
              c.chapter_title,
              c.topic_title,
              c.content_markdown,
              c.raw_text,
              c.cleaned_text,
              c.provenance_type,
              c.source_page_ref,
              c.is_verified,
              c.media_start_sec,
              COALESCE(s.source_type, sm.source_type, 'manual') AS source_type,
              s.title AS source_title,
              s.original_ref AS source_original_ref
       FROM node_chunk_links ncl
       JOIN chunks c ON c.id = ncl.chunk_id
       LEFT JOIN sources s ON s.id = c.source_id
       LEFT JOIN study_materials sm ON sm.id = COALESCE(c.material_id, c.source_id)
       WHERE ncl.node_id = ?
       ORDER BY ncl.relevance_score DESC, ncl.created_at DESC`,
    [cleanNodeId]
  );

  if (rows.length === 0) return [];

  const chunkIds = rows.map((r) => r.chunk_id);
  const [caMap, { pathsByChunk, pagesByChunk }] = await Promise.all([
    loadCaEntriesByChunkIds(chunkIds),
    loadMediaByChunks(
      rows.map((r) => ({
        id: r.chunk_id,
        material_id: r.material_id,
        source_id: r.source_id,
      }))
    ),
  ]);

  return rows.map((row) => {
    const caEntry = caMap.get(row.chunk_id);
    const mediaPages = pagesByChunk.get(row.chunk_id) ?? [];
    const diagramPaths = pathsByChunk.get(row.chunk_id) ?? [];

    const rawText = row.raw_text ?? row.content_markdown;
    const cleanedText = row.cleaned_text ?? null;
    const assembledMarkdown = (cleanedText || row.content_markdown || rawText).trim();

    const inferred = resolveChunkProvenanceFields(
      {
        id: row.chunk_id,
        subject_id: row.subject_id,
        source_id: row.source_id,
        material_id: row.material_id,
        chapter_title: row.chapter_title,
        topic_title: row.topic_title,
        order_index: 0,
        content_markdown: row.content_markdown,
        raw_text: row.raw_text,
        cleaned_text: row.cleaned_text,
        provenance_type: row.provenance_type,
        source_page_ref: row.source_page_ref,
        is_verified: row.is_verified,
        media_start_sec: row.media_start_sec,
        media_end_sec: null,
        source_type: row.source_type,
        source_title: row.source_title,
        source_original_ref: row.source_original_ref,
        subject_mode: null,
      },
      caEntry,
      mediaPages
    );

    return {
      link_id: row.link_id,
      node_id: row.node_id,
      chunk_id: row.chunk_id,
      subject_id: row.subject_id,
      chapter_title: row.chapter_title,
      topic_title: row.topic_title,
      source_type: row.source_type,
      source_page_ref: row.source_page_ref || inferred.sourcePageRef,
      provenance_layer: normalizeProvenanceLayer(row.provenance_layer),
      provenance_type: row.provenance_type || inferred.provenanceType,
      is_verified: Boolean(row.is_verified),
      relevance_score: Number(row.relevance_score ?? 1),
      conflict_flag: Boolean(row.conflict_flag),
      conflict_note: row.conflict_note ?? null,
      raw_text: rawText,
      cleaned_text: cleanedText,
      assembled_markdown: assembledMarkdown,
      diagram_paths: diagramPaths,
      created_at: row.created_at,
      diff_meta: computeRawCleanedDiffMeta(rawText, cleanedText),
      ca_event_date: caEntry?.event_date ?? null,
      ca_publication: caEntry?.publication_name ?? null,
      ca_headline: caEntry?.headline ?? null,
      ca_theme: caEntry?.theme ?? null,
      source_title: row.source_title ?? null,
      source_original_ref: row.source_original_ref ?? null,
    };
  });
}

// ---------------- DEDUPLICATION & CONTRADICTION DETECTION ----------------

function normalizeForSimilarity(text: string): string {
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

function tokenizeNormalizedWords(normalizedText: string): string[] {
  if (!normalizedText) return [];
  return normalizedText.split(" ").filter(Boolean);
}

function extractMeaningfulTokens(text: string): string[] {
  const words = tokenizeNormalizedWords(normalizeForSimilarity(text));
  const out = new Set<string>();
  for (const w of words) {
    if (w.length < 3 || STOPWORDS.has(w)) continue;
    if (/^\d+$/.test(w)) continue;
    out.add(w);
  }
  return Array.from(out);
}

/**
 * Computes normalized 3-word shingle Jaccard similarity (falling back to token
 * Jaccard for short strings). Identical normalized text returns 1.0.
 */
export function computeShingleSimilarity(textA: string, textB: string): number {
  const normA = normalizeForSimilarity(textA);
  const normB = normalizeForSimilarity(textB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const wordsA = tokenizeNormalizedWords(normA);
  const wordsB = tokenizeNormalizedWords(normB);
  const shingleSize = wordsA.length >= 4 && wordsB.length >= 4 ? 3 : 1;

  const buildShingles = (words: string[]): Set<string> => {
    const set = new Set<string>();
    if (words.length < shingleSize) {
      for (const w of words) set.add(w);
      return set;
    }
    for (let i = 0; i <= words.length - shingleSize; i++) {
      set.add(words.slice(i, i + shingleSize).join(" "));
    }
    return set;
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

function extractLegalProvisions(text: string): string[] {
  const norm = normalizeDevanagariDigits(text || "").toLowerCase();
  const matches =
    norm.match(
      /\b(?:article|art\.|section|sec\.|rule|clause|schedule|amendment)\s+\d+[a-z0-9()-]*/gi
    ) || [];
  const hindiMatches =
    norm.match(/(?:अनुच्छेद|धारा|नियम)\s+\d+[a-z\u0900-\u097f()\-]*/gi) || [];
  const set = new Set<string>();
  for (const m of [...matches, ...hindiMatches]) {
    set.add(
      m
        .replace(/\bart\.\s*/i, "article ")
        .replace(/\bsec\.\s*/i, "section ")
        .replace(/\s+/g, " ")
        .trim()
    );
  }
  return Array.from(set);
}

function splitSentences(text: string): string[] {
  return (text || "")
    .replace(/\r\n/g, "\n")
    .split(/(?<=[.!?।॥])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);
}

function matchesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((p) => p.test(text));
}

function extractDatesAndYears(text: string): { isoDates: string[]; years: string[] } {
  const norm = normalizeDevanagariDigits(text || "");
  const isoDates = Array.from(
    new Set(norm.match(/\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g) || [])
  );
  const years = Array.from(
    new Set(norm.match(/\b(?:19|20)\d{2}\b/g) || [])
  );
  return { isoDates, years };
}

function extractNumbersInSentence(sentence: string): number[] {
  const norm = normalizeDevanagariDigits(sentence)
    // Exclude statutory identifiers and 4-digit calendar years when comparing metric values
    .replace(
      /\b(?:article|art\.|section|sec\.|rule|clause|schedule|amendment|part|chapter)\s+\d+[a-z0-9()-]*/gi,
      " "
    )
    .replace(/(?:अनुच्छेद|धारा|नियम)\s+\d+[a-z\u0900-\u097f()\-]*/gi, " ")
    .replace(/\b(?:19|20)\d{2}\b/g, " ");
  const matches = norm.match(/(?<![a-z0-9-])\d+(?:\.\d+)?(?![a-z0-9-])/gi) || [];
  return matches
    .map((m) => Number(m))
    .filter((n) => Number.isFinite(n));
}

/**
 * Deterministic contradiction heuristic checking opposite statutory status
 * ("repealed vs in force"), conflicting numeric figures on shared metrics,
 * and conflicting dates/years on shared dated events.
 */
export function detectDeterministicContradiction(
  textA: string,
  textB: string
): { contradicts: boolean; reason: string } {
  const tokensA = new Set(extractMeaningfulTokens(textA));
  const tokensB = new Set(extractMeaningfulTokens(textB));
  const sharedTokens = Array.from(tokensA).filter((t) => tokensB.has(t));

  const provsA = extractLegalProvisions(textA);
  const provsB = new Set(extractLegalProvisions(textB));
  const sharedProvs = provsA.filter((p) => provsB.has(p));

  // Require meaningful topic grounding so unrelated facts on a broad node never false-flag
  if (sharedTokens.length < 2 && sharedProvs.length === 0) {
    return { contradicts: false, reason: "" };
  }

  const sentsA = splitSentences(textA);
  const sentsB = splitSentences(textB);

  // 1. Opposite legal status ("repealed / struck down" vs "in force / valid")
  for (const sa of sentsA) {
    const saNeg = matchesAny(sa, REPEALED_OR_NEGATIVE_RULES);
    const saPos = matchesAny(sa, IN_FORCE_OR_POSITIVE_RULES);
    if (!saNeg && !saPos) continue;
    const saTokens = new Set(extractMeaningfulTokens(sa));
    const saProvs = new Set(extractLegalProvisions(sa));

    for (const sb of sentsB) {
      const sbNeg = matchesAny(sb, REPEALED_OR_NEGATIVE_RULES);
      const sbPos = matchesAny(sb, IN_FORCE_OR_POSITIVE_RULES);
      if (!sbNeg && !sbPos) continue;

      const opposite = (saNeg && sbPos && !saPos) || (saPos && sbNeg && !saNeg);
      if (!opposite) continue;

      const sbTokens = new Set(extractMeaningfulTokens(sb));
      const sbProvs = extractLegalProvisions(sb);
      const sentSharedProv = sbProvs.find((p) => saProvs.has(p));
      const sentTokenOverlap = Array.from(saTokens).filter((t) => sbTokens.has(t)).length;

      if (sentSharedProv || sentTokenOverlap >= 2) {
        const anchor = sentSharedProv || sharedProvs[0] || sharedTokens.slice(0, 2).join(" / ");
        return {
          contradicts: true,
          reason: `Conflicting validity/status rule for ${anchor} (repealed/invalid vs in force/valid).`,
        };
      }
    }
  }

  // 2. Conflicting numeric figures on the same metric anchor
  for (const metric of METRIC_ANCHORS) {
    const metricSentsA = sentsA.filter((s) => metric.pattern.test(s));
    const metricSentsB = sentsB.filter((s) => metric.pattern.test(s));
    if (metricSentsA.length === 0 || metricSentsB.length === 0) continue;

    for (const sa of metricSentsA) {
      const numsA = extractNumbersInSentence(sa);
      if (numsA.length === 0) continue;
      const saToks = new Set(extractMeaningfulTokens(sa));

      for (const sb of metricSentsB) {
        const numsB = extractNumbersInSentence(sb);
        if (numsB.length === 0) continue;
        const sbToks = new Set(extractMeaningfulTokens(sb));
        const overlap = Array.from(saToks).filter((t) => sbToks.has(t)).length;
        if (overlap < 2 && sharedProvs.length === 0) continue;

        const hasSameNumber = numsA.some((a) => numsB.some((b) => Math.abs(a - b) < 1e-6));
        if (!hasSameNumber) {
          return {
            contradicts: true,
            reason: `Conflicting numeric values for ${metric.label} (${numsA.join(", ")} vs ${numsB.join(", ")}).`,
          };
        }
      }
    }
  }

  // 3. Conflicting ISO dates or years on the same dated event anchor
  for (const sa of sentsA) {
    if (!DATED_EVENT_ANCHORS.test(sa)) continue;
    const dA = extractDatesAndYears(sa);
    if (dA.isoDates.length === 0 && dA.years.length === 0) continue;
    const saToks = new Set(extractMeaningfulTokens(sa));

    for (const sb of sentsB) {
      if (!DATED_EVENT_ANCHORS.test(sb)) continue;
      const dB = extractDatesAndYears(sb);
      if (dB.isoDates.length === 0 && dB.years.length === 0) continue;
      const sbToks = new Set(extractMeaningfulTokens(sb));
      const overlap = Array.from(saToks).filter((t) => sbToks.has(t)).length;
      if (overlap < 2 && sharedProvs.length === 0) continue;

      if (dA.isoDates.length > 0 && dB.isoDates.length > 0) {
        const matchIso = dA.isoDates.some((x) => dB.isoDates.includes(x));
        if (!matchIso) {
          return {
            contradicts: true,
            reason: `Conflicting dates (${dA.isoDates.join(", ")} vs ${dB.isoDates.join(", ")}).`,
          };
        }
      } else if (dA.years.length > 0 && dB.years.length > 0) {
        const matchYear = dA.years.some((x) => dB.years.includes(x));
        if (!matchYear) {
          return {
            contradicts: true,
            reason: `Conflicting years (${dA.years.join(", ")} vs ${dB.years.join(", ")}).`,
          };
        }
      }
    }
  }

  return { contradicts: false, reason: "" };
}

function hasOverlapAndSpecificClaims(textA: string, textB: string): boolean {
  const tokensA = new Set(extractMeaningfulTokens(textA));
  const tokensB = new Set(extractMeaningfulTokens(textB));
  const shared = Array.from(tokensA).filter((t) => tokensB.has(t));
  if (shared.length < 3) return false;

  const hasNumsOrStatutes = (t: string) =>
    /\d/.test(normalizeDevanagariDigits(t)) ||
    extractLegalProvisions(t).length > 0 ||
    matchesAny(t, REPEALED_OR_NEGATIVE_RULES) ||
    matchesAny(t, IN_FORCE_OR_POSITIVE_RULES);

  return hasNumsOrStatutes(textA) && hasNumsOrStatutes(textB);
}

async function detectContradiction(params: {
  newLabel: string;
  newText: string;
  existingLabel: string;
  existingText: string;
  useAi: boolean;
}): Promise<{ contradicts: boolean; reason: string }> {
  const det = detectDeterministicContradiction(params.newText, params.existingText);
  if (det.contradicts) {
    return det;
  }

  if (
    !params.useAi ||
    !hasOverlapAndSpecificClaims(params.newText, params.existingText)
  ) {
    return { contradicts: false, reason: "" };
  }

  const aiCheck = await callFastStructuredJson<{
    contradicts?: boolean;
    reason?: string;
  }>({
    systemInstruction:
      "You check two study source excerpts mapped to the same exam competency node for genuine factual, numeric, chronological, or statutory contradictions. Set contradicts=true ONLY when both excerpts make incompatible claims about the SAME entity, rule, date, or figure. Supplementary or distinct subtopic facts are NOT contradictions.",
    prompt: [
      `Source A (${params.newLabel}):\n${params.newText.slice(0, 1800)}`,
      `Source B (${params.existingLabel}):\n${params.existingText.slice(0, 1800)}`,
    ].join("\n\n"),
    jsonDescription: `{ "contradicts": boolean, "reason": "string (brief explanation naming the conflicting point, or empty)" }`,
    temperature: 0.05,
    maxTokens: 512,
  });

  if (aiCheck?.contradicts) {
    return {
      contradicts: true,
      reason:
        aiCheck.reason?.trim() ||
        "Incompatible factual or statutory claims detected between sources.",
    };
  }

  return { contradicts: false, reason: "" };
}

// ---------------- AUTO-MAPPING TO LEARNING NODES ----------------

interface CandidateNodeScore {
  nodeId: string;
  score: number;
}

function isCurrentAffairsNode(node: LearningNode): boolean {
  const hay = `${node.section_key} ${node.title} ${node.description}`.toLowerCase();
  return /\b(?:ca|gk|current\s+affairs|general\s+knowledge|contemporary)\b/.test(
    hay
  );
}

function isSubstantiveLegalPolicyNode(node: LearningNode): boolean {
  const hay = `${node.section_key} ${node.title} ${node.description}`.toLowerCase();
  return /\b(?:legal|constitutional|polity|policy|statutory|rule|principle|irac|governance|economy|economics|international|contract|tort|criminal|jurisprudence)\b/.test(
    hay
  );
}

const NODE_CONCEPT_CUES: Array<{ nodePattern: RegExp; chunkPattern: RegExp; boost: number }> = [
  {
    nodePattern: /\b(?:constitution|constitutional|polity|fundamental\s+rights)\b/i,
    chunkPattern: /\b(?:article\s+\d+|fundamental\s+right|supreme\s+court|writ|judicial\s+review|basic\s+structure|parliament|amendment|constituent|directive\s+principles)\b/i,
    boost: 0.35,
  },
  {
    nodePattern: /\b(?:legal\s+aptitude|legal\s+reasoning|rule\s+extraction|fact-to-principle|irac|statutory)\b/i,
    chunkPattern: /\b(?:principle|statute|statutory|section\s+\d+|irac|holding|ratio|precedent|exception|counter-?principle|liable|liability)\b/i,
    boost: 0.32,
  },
  {
    nodePattern: /\b(?:contract)\b/i,
    chunkPattern: /\b(?:offer|acceptance|consideration|breach|voidable|void\s+agreement|indemnity|guarantee|bailment|contract\s+act)\b/i,
    boost: 0.35,
  },
  {
    nodePattern: /\b(?:tort)\b/i,
    chunkPattern: /\b(?:negligence|nuisance|defamation|strict\s+liability|vicarious|trespass|duty\s+of\s+care|damages)\b/i,
    boost: 0.35,
  },
  {
    nodePattern: /\b(?:criminal|penal|bns|ipc)\b/i,
    chunkPattern: /\b(?:mens\s+rea|actus\s+reus|offence|bail|cognizable|ipc|bns|bnss|crpc|culpable|sedition|punishment)\b/i,
    boost: 0.35,
  },
  {
    nodePattern: /\b(?:economy|economic|finance|monetary|fiscal)\b/i,
    chunkPattern: /\b(?:rbi|repo\s+rate|inflation|cpi|gdp|fiscal|budget|sebi|gst|cbdc|tariff|monetary\s+policy)\b/i,
    boost: 0.32,
  },
];

function scoreChunkToNodesDeterministic(params: {
  chunk: ChunkQueryRow;
  caEntry: CaEntryRow | undefined;
  nodes: LearningNode[];
}): CandidateNodeScore[] {
  const { chunk, caEntry, nodes } = params;
  const isCa = Boolean(caEntry) || chunk.provenance_type === "current_affairs" || chunk.subject_mode === "current_affairs";

  const caFacts = (() => {
    if (!caEntry?.key_facts_json) return "";
    try {
      const arr = JSON.parse(caEntry.key_facts_json);
      return Array.isArray(arr) ? arr.join(" ") : "";
    } catch {
      return "";
    }
  })();

  const chunkText = [
    chunk.chapter_title,
    chunk.topic_title,
    caEntry?.headline || "",
    caEntry?.theme || "",
    caFacts,
    (chunk.cleaned_text || chunk.content_markdown).slice(0, 3200),
  ].join("\n");

  const chunkTokens = new Set(extractMeaningfulTokens(chunkText));
  const chunkLower = chunkText.toLowerCase();
  const hasLegalPolicySignal =
    LEGAL_POLICY_KEYWORDS.some((kw) => chunkLower.includes(kw)) ||
    extractLegalProvisions(chunkText).length > 0;

  const scored: CandidateNodeScore[] = [];

  for (const node of nodes) {
    const nodeText = `${node.title} ${node.description} ${node.section_key}`;
    const nodeTokens = extractMeaningfulTokens(nodeText);

    let shared = 0;
    for (const nt of nodeTokens) {
      if (chunkTokens.has(nt)) shared += 1;
    }

    const tokenRecall = nodeTokens.length > 0 ? shared / nodeTokens.length : 0;
    let score = Math.min(0.65, tokenRecall * 0.65 + (shared >= 2 ? 0.15 : 0));

    // Exact phrase match against node title
    const titleWords = extractMeaningfulTokens(node.title);
    const titleShared = titleWords.filter((w) => chunkTokens.has(w)).length;
    if (titleWords.length > 0 && titleShared / titleWords.length >= 0.45) {
      score += 0.25;
    }

    const nodeIsCa = isCurrentAffairsNode(node);
    const nodeIsLegalPolicy = isSubstantiveLegalPolicyNode(node);

    if (isCa && nodeIsCa) {
      score = Math.max(score + 0.35, 0.78);
      if (
        caEntry?.theme &&
        nodeText.toLowerCase().includes(caEntry.theme.toLowerCase().split(" ")[0])
      ) {
        score += 0.12;
      }
    }

    if (isCa && hasLegalPolicySignal && nodeIsLegalPolicy) {
      score = Math.max(score + 0.28, 0.58);
    }

    if (!isCa && hasLegalPolicySignal && nodeIsLegalPolicy) {
      score += 0.2;
    }

    for (const cue of NODE_CONCEPT_CUES) {
      if (cue.nodePattern.test(nodeText) && cue.chunkPattern.test(chunkLower)) {
        score += cue.boost;
      }
    }

    // Reasoning / Writing / RC cues
    const nodeLower = nodeText.toLowerCase();
    if (
      /\b(?:premise|conclusion|assumption|strengthen|weaken|inference|paradox|reasoning|logic)\b/.test(
        nodeLower
      ) &&
      /\b(?:premise|conclusion|assumption|argument|strengthen|weaken|inference|paradox|fallacy|causal)\b/.test(
        chunkLower
      )
    ) {
      score += 0.28;
    }
    if (
      /\b(?:thesis|essay|counter-argument|counterargument|precision|writing|analytical)\b/.test(
        nodeLower
      ) &&
      /\b(?:thesis|essay|counterargument|counter-argument|argumentative|structure|word\s+limit)\b/.test(
        chunkLower
      )
    ) {
      score += 0.28;
    }
    if (
      /\b(?:reading|comprehension|main\s+idea|tone|passage)\b/.test(nodeLower) &&
      /\b(?:passage|comprehension|author|tone|central\s+idea|inference)\b/.test(
        chunkLower
      )
    ) {
      score += 0.24;
    }

    const clamped = Math.min(0.99, Math.round(score * 1000) / 1000);
    if (clamped >= 0.32) {
      scored.push({ nodeId: node.id, score: clamped });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  if (isCa) {
    const selected: CandidateNodeScore[] = [];
    const bestCa = scored.find((s) => {
      const n = nodes.find((nd) => nd.id === s.nodeId);
      return n ? isCurrentAffairsNode(n) : false;
    });
    if (bestCa) selected.push(bestCa);

    const bestLegal = scored.find((s) => {
      if (selected.some((x) => x.nodeId === s.nodeId)) return false;
      const n = nodes.find((nd) => nd.id === s.nodeId);
      return n ? isSubstantiveLegalPolicyNode(n) : false;
    });
    if (bestLegal && hasLegalPolicySignal) selected.push(bestLegal);

    for (const item of scored) {
      if (selected.length >= 3) break;
      if (!selected.some((x) => x.nodeId === item.nodeId) && item.score >= 0.45) {
        selected.push(item);
      }
    }
    if (selected.length > 0) return selected;
  }

  return scored.slice(0, 3);
}

async function mapChunksWithAiBatch(params: {
  chunks: Array<{ chunk: ChunkQueryRow; caEntry: CaEntryRow | undefined }>;
  nodes: LearningNode[];
}): Promise<Map<string, CandidateNodeScore[]>> {
  const result = new Map<string, CandidateNodeScore[]>();
  const validNodeIds = new Set(params.nodes.map((n) => n.id));
  const nodeCatalog = params.nodes.map((n) => ({
    id: n.id,
    section_key: n.section_key,
    kind: n.kind,
    title: n.title,
    description: n.description.slice(0, 160),
  }));

  const BATCH_SIZE = 8;
  for (let i = 0; i < params.chunks.length; i += BATCH_SIZE) {
    const batch = params.chunks.slice(i, i + BATCH_SIZE);
    const chunkPayload = batch.map(({ chunk, caEntry }) => ({
      chunk_id: chunk.id,
      chapter_title: chunk.chapter_title,
      topic_title: chunk.topic_title,
      is_current_affairs:
        Boolean(caEntry) || chunk.provenance_type === "current_affairs",
      ca_event_date: caEntry?.event_date ?? null,
      ca_theme: caEntry?.theme ?? null,
      excerpt: (chunk.cleaned_text || chunk.content_markdown).slice(0, 900),
    }));

    const aiRes = await callFastStructuredJson<{
      mappings?: Array<{
        chunk_id?: string;
        nodes?: Array<{ node_id?: string; relevance_score?: number }>;
      }>;
    }>({
      systemInstruction: [
        "Map each study chunk to 1-3 most relevant exam learning_nodes.",
        "CRITICAL: For Current Affairs chunks (is_current_affairs=true), cross-link to BOTH a Current Affairs node AND any relevant Constitutional/Legal/Policy/Governance node when applicable.",
        "Only emit node_ids from the provided node catalog with relevance_score >= 0.4.",
      ].join(" "),
      prompt: JSON.stringify({
        nodes: nodeCatalog,
        chunks: chunkPayload,
      }),
      jsonDescription: `{ "mappings": [{ "chunk_id": "string", "nodes": [{ "node_id": "string", "relevance_score": 0.85 }] }] }`,
      temperature: 0.1,
      maxTokens: 2048,
    });

    if (!aiRes?.mappings || !Array.isArray(aiRes.mappings)) continue;
    for (const m of aiRes.mappings) {
      if (!m.chunk_id || !Array.isArray(m.nodes)) continue;
      const valid = m.nodes
        .filter(
          (item): item is { node_id: string; relevance_score: number } =>
            typeof item.node_id === "string" &&
            validNodeIds.has(item.node_id) &&
            typeof item.relevance_score === "number" &&
            Number.isFinite(item.relevance_score) &&
            item.relevance_score >= 0.4
        )
        .map((item) => ({
          nodeId: item.node_id,
          score: Math.min(1, Math.max(0.4, item.relevance_score)),
        }))
        .slice(0, 3);
      if (valid.length > 0) {
        result.set(m.chunk_id, valid);
      }
    }
  }

  return result;
}

function mergeCandidateScores(
  aiScores: CandidateNodeScore[] | undefined,
  detScores: CandidateNodeScore[],
  nodes: LearningNode[],
  isCa: boolean
): CandidateNodeScore[] {
  if (!aiScores || aiScores.length === 0) return detScores;

  const byNode = new Map<string, number>();
  for (const s of aiScores) {
    byNode.set(s.nodeId, s.score);
  }

  // Ensure Current Affairs cross-linking requirement holds even if AI only returned 1 side
  if (isCa) {
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const hasCaNode = Array.from(byNode.keys()).some((id) => {
      const n = nodeMap.get(id);
      return n ? isCurrentAffairsNode(n) : false;
    });
    const hasLegalNode = Array.from(byNode.keys()).some((id) => {
      const n = nodeMap.get(id);
      return n ? isSubstantiveLegalPolicyNode(n) : false;
    });

    for (const ds of detScores) {
      const n = nodeMap.get(ds.nodeId);
      if (!n) continue;
      if (!hasCaNode && isCurrentAffairsNode(n)) {
        byNode.set(ds.nodeId, ds.score);
      } else if (!hasLegalNode && isSubstantiveLegalPolicyNode(n) && ds.score >= 0.55) {
        byNode.set(ds.nodeId, ds.score);
      }
    }
  }

  return Array.from(byNode.entries())
    .map(([nodeId, score]) => ({ nodeId, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}

function formatSourceLabel(
  topicTitle: string,
  sourcePageRef: string | null,
  sourceTitle: string | null
): string {
  const refPart = sourcePageRef || sourceTitle || "";
  return refPart ? `${topicTitle} (${refPart})` : topicTitle;
}

/**
 * Runs 3-layer provenance prep, maps chunks & date-indexed Current Affairs to
 * learning_nodes (cross-linking CA entries to both CA and Legal/Policy nodes),
 * skips near-duplicates (>= 0.85 shingle similarity), and flags contradictions.
 */
export async function mapChunksToLearningNodes(
  input: MapChunksInput
): Promise<MapChunksResult> {
  const examProfileId = (input.examProfileId || "").trim();
  if (!examProfileId) {
    throw new Error("examProfileId is required to map chunks to learning nodes.");
  }

  const useAi = input.useAi !== false;
  const db = await getDbClient();

  const nodes = await db.query<LearningNode>(
    `SELECT id, exam_profile_id, parent_id, kind, section_key, title,
              description, exam_weightage, required_bloom_level,
              estimated_minutes, sort_order
       FROM learning_nodes
       WHERE exam_profile_id = ?
       ORDER BY sort_order ASC`,
    [examProfileId]
  );

  await buildChunkProvenanceLayers(input.chunkIds, input.subjectId, { useAi });

  if (nodes.length === 0) {
    return {
      examProfileId,
      mappedCount: 0,
      skippedDuplicates: 0,
      flaggedConflicts: 0,
      blocksCreated: 0,
      links: [],
    };
  }

  const chunks = await fetchTargetChunks({
    chunkIds: input.chunkIds,
    subjectId: input.subjectId,
    limit: input.chunkIds || input.subjectId ? undefined : 250,
  });

  if (chunks.length === 0) {
    return {
      examProfileId,
      mappedCount: 0,
      skippedDuplicates: 0,
      flaggedConflicts: 0,
      blocksCreated: 0,
      links: [],
    };
  }

  const caMap = await loadCaEntriesByChunkIds(chunks.map((c) => c.id));
  const chunkEntries = chunks.map((chunk) => ({
    chunk,
    caEntry: caMap.get(chunk.id),
  }));

  const aiMap = useAi
    ? await mapChunksWithAiBatch({ chunks: chunkEntries, nodes })
    : new Map<string, CandidateNodeScore[]>();

  const existingByNodeSql = `SELECT ncl.id AS link_id,
            ncl.node_id,
            ncl.chunk_id,
            ncl.provenance_layer,
            ncl.relevance_score,
            ncl.conflict_flag,
            ncl.conflict_note,
            ncl.created_at,
            c.topic_title,
            c.chapter_title,
            c.content_markdown,
            c.raw_text,
            c.cleaned_text,
            c.source_page_ref,
            s.title AS source_title,
            COALESCE(s.source_type, 'manual') AS source_type
     FROM node_chunk_links ncl
     JOIN chunks c ON c.id = ncl.chunk_id
     LEFT JOIN sources s ON s.id = c.source_id
     WHERE ncl.node_id = ?
     ORDER BY ncl.created_at DESC`;

  const insertLinkSql = `INSERT INTO node_chunk_links (
      id, node_id, chunk_id, provenance_layer, relevance_score,
      conflict_flag, conflict_note, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

  const existingCache = new Map<string, ExistingLinkWithChunk[]>();
  const getExistingForNode = async (
    nodeId: string
  ): Promise<ExistingLinkWithChunk[]> => {
    let list = existingCache.get(nodeId);
    if (!list) {
      list = await db.query<ExistingLinkWithChunk>(existingByNodeSql, [nodeId]);
      existingCache.set(nodeId, list);
    }
    return list;
  };

  let skippedDuplicates = 0;
  let flaggedConflicts = 0;
  let blocksCreated = 0;
  const mappedChunkIds = new Set<string>();
  const createdLinks: NodeChunkLink[] = [];

  for (const { chunk, caEntry } of chunkEntries) {
    const isCa =
      Boolean(caEntry) ||
      chunk.provenance_type === "current_affairs" ||
      chunk.subject_mode === "current_affairs";

    const detScores = scoreChunkToNodesDeterministic({
      chunk,
      caEntry,
      nodes,
    });
    const candidates = mergeCandidateScores(
      aiMap.get(chunk.id),
      detScores,
      nodes,
      isCa
    );

    if (candidates.length === 0) continue;

    const newText = (
      chunk.cleaned_text ||
      chunk.raw_text ||
      chunk.content_markdown
    ).trim();
    const newLabel = formatSourceLabel(
      chunk.topic_title,
      chunk.source_page_ref || (caEntry ? `CA ${caEntry.event_date}` : null),
      chunk.source_title
    );

    const provenanceLayer: ProvenanceLayer =
      chunk.provenance_type === "ai_generated"
        ? "ai_generated"
        : chunk.cleaned_text
          ? "ai_cleaned"
          : "verbatim";

    for (const candidate of candidates) {
      const existingList = await getExistingForNode(candidate.nodeId);

      // Exact chunk already linked to this node
      if (existingList.some((e) => e.chunk_id === chunk.id)) {
        skippedDuplicates += 1;
        continue;
      }

      // Contradiction check runs BEFORE duplicate skipping so revised/conflicting facts are never hidden
      let conflictFound: {
        peer: ExistingLinkWithChunk;
        reason: string;
      } | null = null;
      let duplicateFound = false;

      for (const existing of existingList) {
        const existingText = (
          existing.cleaned_text ||
          existing.raw_text ||
          existing.content_markdown
        ).trim();
        const existingLabel = formatSourceLabel(
          existing.topic_title,
          existing.source_page_ref,
          existing.source_title
        );

        const contradiction = await detectContradiction({
          newLabel,
          newText,
          existingLabel,
          existingText,
          useAi,
        });

        if (contradiction.contradicts) {
          conflictFound = { peer: existing, reason: contradiction.reason };
          break;
        }

        const sim = computeShingleSimilarity(newText, existingText);
        if (sim >= DEDUPE_SHINGLE_THRESHOLD) {
          duplicateFound = true;
          break;
        }
      }

      if (!conflictFound && duplicateFound) {
        skippedDuplicates += 1;
        continue;
      }

      const linkId = newId();
      const ts = nowIso();
      const conflictFlag: 0 | 1 = conflictFound ? 1 : 0;
      const conflictNote = conflictFound
        ? `Conflict between "${newLabel}" and "${formatSourceLabel(
            conflictFound.peer.topic_title,
            conflictFound.peer.source_page_ref,
            conflictFound.peer.source_title
          )}": ${conflictFound.reason}`
        : null;

      await db.execute(insertLinkSql, [
        linkId,
        candidate.nodeId,
        chunk.id,
        provenanceLayer,
        candidate.score,
        conflictFlag,
        conflictNote,
        ts,
      ]);

      if (conflictFlag === 1) {
        flaggedConflicts += 1;
      }
      blocksCreated += 1;
      mappedChunkIds.add(chunk.id);

      const createdLink: NodeChunkLink = {
        id: linkId,
        node_id: candidate.nodeId,
        chunk_id: chunk.id,
        provenance_layer: provenanceLayer,
        relevance_score: candidate.score,
        conflict_flag: conflictFlag,
        conflict_note: conflictNote,
        created_at: ts,
      };
      createdLinks.push(createdLink);

      // Update in-memory cache so subsequent chunks in the same batch check against this link
      existingList.unshift({
        link_id: linkId,
        node_id: candidate.nodeId,
        chunk_id: chunk.id,
        provenance_layer: provenanceLayer,
        relevance_score: candidate.score,
        conflict_flag: conflictFlag,
        conflict_note: conflictNote,
        created_at: ts,
        topic_title: chunk.topic_title,
        chapter_title: chunk.chapter_title,
        content_markdown: chunk.content_markdown,
        raw_text: chunk.raw_text,
        cleaned_text: chunk.cleaned_text,
        source_page_ref: chunk.source_page_ref,
        source_title: chunk.source_title,
        source_type: chunk.source_type,
      });
    }
  }

  return {
    examProfileId,
    mappedCount: mappedChunkIds.size,
    skippedDuplicates,
    flaggedConflicts,
    blocksCreated,
    links: createdLinks,
  };
}

// ---------------- CONFLICT LISTING & RESOLUTION ----------------

function buildSnippet(text: string, maxLen = 220): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

async function findMatchingPeerLink(
  nodeId: string,
  excludeLinkId: string,
  conflictNote: string | null
): Promise<{
  link_id: string;
  chunk_id: string;
  topic_title: string;
  source_page_ref: string | null;
  snippet: string;
} | null> {
  const db = await getDbClient();
  const peers = await db.query<{
    link_id: string;
    chunk_id: string;
    topic_title: string;
    source_page_ref: string | null;
    body: string;
    source_title: string | null;
  }>(
    `SELECT ncl.id AS link_id,
              ncl.chunk_id,
              c.topic_title,
              c.source_page_ref,
              COALESCE(c.cleaned_text, c.content_markdown) AS body,
              s.title AS source_title
       FROM node_chunk_links ncl
       JOIN chunks c ON c.id = ncl.chunk_id
       LEFT JOIN sources s ON s.id = c.source_id
       WHERE ncl.node_id = ? AND ncl.id != ?
       ORDER BY ncl.created_at DESC`,
    [nodeId, excludeLinkId]
  );

  if (peers.length === 0) return null;

  const noteLower = (conflictNote || "").toLowerCase();
  if (noteLower) {
    let bestPeer = peers[0];
    let bestScore = -1;
    for (const p of peers) {
      let score = 0;
      if (p.topic_title && noteLower.includes(p.topic_title.toLowerCase())) {
        score += 3;
      }
      if (p.source_page_ref && noteLower.includes(p.source_page_ref.toLowerCase())) {
        score += 2;
      }
      if (p.source_title && noteLower.includes(p.source_title.toLowerCase())) {
        score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestPeer = p;
      }
    }
    if (bestScore > 0) {
      return {
        link_id: bestPeer.link_id,
        chunk_id: bestPeer.chunk_id,
        topic_title: bestPeer.topic_title,
        source_page_ref: bestPeer.source_page_ref,
        snippet: buildSnippet(bestPeer.body),
      };
    }
  }

  if (peers.length === 1) {
    const only = peers[0];
    return {
      link_id: only.link_id,
      chunk_id: only.chunk_id,
      topic_title: only.topic_title,
      source_page_ref: only.source_page_ref,
      snippet: buildSnippet(only.body),
    };
  }

  return null;
}

/**
 * Lists unresolved conflict links (`conflict_flag = 1`) joined with learning node
 * metadata, chunk snippets, and matched conflicting peer information.
 */
export async function listConflicts(
  examProfileId?: string
): Promise<ConflictItem[]> {
  const db = await getDbClient();
  const cleanProfileId = examProfileId?.trim() || "";
  const whereProfile = cleanProfileId ? "AND ln.exam_profile_id = ?" : "";
  const params = cleanProfileId ? [cleanProfileId] : [];

  const rows = await db.query<{
    link_id: string;
    node_id: string;
    node_title: string;
    section_key: string;
    exam_profile_id: string;
    chunk_id: string;
    subject_id: string;
    chapter_title: string;
    topic_title: string;
    source_type: string;
    source_page_ref: string | null;
    provenance_type: string;
    relevance_score: number;
    body: string;
    conflict_flag: number;
    conflict_note: string | null;
    created_at: string;
  }>(
    `SELECT ncl.id AS link_id,
              ncl.node_id,
              ln.title AS node_title,
              ln.section_key,
              ln.exam_profile_id,
              ncl.chunk_id,
              c.subject_id,
              c.chapter_title,
              c.topic_title,
              COALESCE(s.source_type, sm.source_type, 'manual') AS source_type,
              c.source_page_ref,
              COALESCE(c.provenance_type, 'verbatim') AS provenance_type,
              ncl.relevance_score,
              COALESCE(c.cleaned_text, c.content_markdown) AS body,
              ncl.conflict_flag,
              ncl.conflict_note,
              ncl.created_at
       FROM node_chunk_links ncl
       JOIN learning_nodes ln ON ln.id = ncl.node_id
       JOIN chunks c ON c.id = ncl.chunk_id
       LEFT JOIN sources s ON s.id = c.source_id
       LEFT JOIN study_materials sm ON sm.id = COALESCE(c.material_id, c.source_id)
       WHERE ncl.conflict_flag = 1 ${whereProfile}
       ORDER BY ncl.created_at DESC`,
    params
  );

  return Promise.all(
    rows.map(async (row) => {
      const peer = await findMatchingPeerLink(
        row.node_id,
        row.link_id,
        row.conflict_note
      );
      return {
        link_id: row.link_id,
        node_id: row.node_id,
        node_title: row.node_title,
        section_key: row.section_key,
        exam_profile_id: row.exam_profile_id,
        chunk_id: row.chunk_id,
        subject_id: row.subject_id,
        chapter_title: row.chapter_title,
        topic_title: row.topic_title,
        source_type: row.source_type,
        source_page_ref: row.source_page_ref,
        provenance_type: row.provenance_type,
        relevance_score: Number(row.relevance_score ?? 1),
        chunk_snippet: buildSnippet(row.body),
        conflict_flag: 1,
        conflict_note: row.conflict_note,
        conflicting_link_id: peer?.link_id ?? null,
        conflicting_chunk_id: peer?.chunk_id ?? null,
        conflicting_topic_title: peer?.topic_title ?? null,
        conflicting_source_page_ref: peer?.source_page_ref ?? null,
        conflicting_snippet: peer?.snippet ?? null,
        created_at: row.created_at,
      };
    })
  );
}

/**
 * Resolves a flagged link conflict (`keep_this`, `dismiss_other`, `keep_both`, or
 * `mark_resolved`), updating or removing the superseded `node_chunk_links` row.
 */
export async function resolveConflict(
  input: ResolveConflictInput
): Promise<ResolveConflictResult | null> {
  const db = await getDbClient();
  const linkRow = await db.queryOne<{
    id: string;
    node_id: string;
    chunk_id: string;
    conflict_note: string | null;
  }>("SELECT id, node_id, chunk_id, conflict_note FROM node_chunk_links WHERE id = ?", [
    input.linkId,
  ]);

  if (!linkRow) return null;

  let peerId = input.conflictingLinkId?.trim() || null;
  if (!peerId) {
    const inferred = await findMatchingPeerLink(
      linkRow.node_id,
      linkRow.id,
      linkRow.conflict_note
    );
    peerId = inferred?.link_id ?? null;
  }

  const nextNote = input.resolutionNote?.trim() || null;

  const removedLinkId = await db.transaction(async (tx) => {
    let removed: string | null = null;

    await tx.execute(
      `UPDATE node_chunk_links
       SET conflict_flag = 0, conflict_note = ?
       WHERE id = ?`,
      [nextNote, linkRow.id]
    );

    if (
      (input.action === "keep_this" || input.action === "dismiss_other") &&
      peerId &&
      peerId !== linkRow.id
    ) {
      const delRes = await tx.execute(
        "DELETE FROM node_chunk_links WHERE id = ? AND node_id = ?",
        [peerId, linkRow.node_id]
      );
      if (delRes.changes > 0) {
        removed = peerId;
      }
    } else if (
      (input.action === "keep_both" || input.action === "mark_resolved") &&
      peerId &&
      peerId !== linkRow.id
    ) {
      await tx.execute(
        `UPDATE node_chunk_links
         SET conflict_flag = 0, conflict_note = COALESCE(?, conflict_note)
         WHERE id = ? AND node_id = ? AND conflict_flag = 1`,
        [nextNote, peerId, linkRow.node_id]
      );
    }

    return removed;
  });

  return {
    linkId: linkRow.id,
    action: input.action,
    removedLinkId,
    resolved: true,
  };
}
