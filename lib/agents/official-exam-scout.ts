import crypto from "node:crypto";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { hasConfiguredApiKey } from "@/lib/ai/provider";
import { resolveGeminiApiKey } from "@/lib/ai/quota";
import { EntityNotFoundError } from "@/lib/auth/guards";
import {
  getSetting,
  LOCAL_GUEST_USER_ID,
  newId,
  nowIso,
} from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { getExamCatalogEntryBySlug } from "@/lib/exam/catalog";
import {
  extractCleanUrlDocument,
  formatCleanGeminiWarning,
  isGeminiQuotaError,
  stripHtmlToCleanText,
  type ExtractedUrlDocument,
  type PdfOcrExtractionResult,
  type UrlDocumentLink,
} from "@/lib/exam/url-extractor";
import type {
  ExamStage,
  GoalTrack,
  QuestionModality,
  StageKind,
  TimerMode,
} from "@/types/study-studio-v6";
import type {
  ExamCatalogEntry,
  ExamScoutBundle,
  NoticeDiffStatus,
  OfficialNoticeDiff,
  ScoutedDateEntry,
  ScoutedPaperLink,
  ScoutedStagePattern,
  ScoutExtractionDiagnostic,
} from "@/types/study-studio-v6-5";

export type ScoutPortalStatus =
  | "ok"
  | "portal_unreachable"
  | "offline_brochure_only";

export interface RunOfficialExamScoutParams {
  trackId: string;
  officialUrls?: string[];
  brochureText?: string;
  useAi?: boolean;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
}

export interface RunOfficialExamScoutResult {
  portalStatus: ScoutPortalStatus;
  checkedUrls: string[];
  warnings: string[];
  detectedDiffs: OfficialNoticeDiff[];
  skippedIdenticalCount: number;
}

export interface CandidateNoticeUpdate {
  detected_field: string;
  new_value: string;
  confidence: number;
  source_url: string;
}

interface RawNoticeDiffRow {
  id: string;
  track_id: string;
  source_url: string;
  detected_field: string;
  old_value: string | null;
  new_value: string;
  confidence: number;
  status: string;
  detected_at: string;
  resolved_at: string | null;
}

interface RawSectionRow {
  id: string;
  track_id: string;
  stage_id: string;
  title: string;
  modalities_json: string;
  scoring_rules_json: string;
  is_exempt: number;
  order_index: number;
}

const MAX_URLS_PER_RUN = 5;
const FAST_GEMINI_MODEL = "gemini-helium";
const FALLBACK_GEMINI_MODEL = "gemini-3.5-flash-lite";
const SCOUT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const SUBJECTIVE_PENALTY_EXEMPT_MODALITIES = new Set<QuestionModality>([
  "written_short",
  "written_essay",
  "oral_interview_viva",
  "speaking_recorded",
]);

const NUMERIC_DIFF_FIELDS = new Set([
  "daily_minutes",
  "correct_marks",
  "wrong_penalty",
  "blank_penalty",
  "unanswered_penalty",
]);

const OBJECTIVE_MODALITIES = new Set([
  "mcq_single",
  "mcq_multi_partial",
  "numerical_tolerance",
  "passage_case_set",
  "matrix_match",
]);

const MONTH_NAME_TO_NUM: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function mapNoticeDiffRow(row: RawNoticeDiffRow): OfficialNoticeDiff {
  const status: NoticeDiffStatus =
    row.status === "applied" || row.status === "dismissed"
      ? row.status
      : "pending";
  return {
    id: row.id,
    track_id: row.track_id,
    source_url: row.source_url,
    detected_field: row.detected_field,
    old_value: row.old_value ?? null,
    new_value: row.new_value,
    confidence: Number.isFinite(Number(row.confidence))
      ? Number(row.confidence)
      : 0.85,
    status,
    detected_at: row.detected_at,
    resolved_at: row.resolved_at ?? null,
  };
}

function safeParseObject(
  raw: string | null | undefined
): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number(val.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function formatNormalizedNumber(val: number): string {
  const rounded = Math.round(val * 10000) / 10000;
  return String(rounded);
}

export function toValidatedIsoDate(
  year: number,
  month: number,
  day: number
): string | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 2000 ||
    year > 2099 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export interface ExtractedDateSpan {
  iso: string;
  start: number;
  end: number;
  raw: string;
}

/**
 * Extracts all validated YYYY-MM-DD dates along with character spans in order of appearance.
 */
export function extractDateSpans(text: string): ExtractedDateSpan[] {
  const candidates: ExtractedDateSpan[] = [];

  const pushSpan = (start: number, raw: string, iso: string | null) => {
    if (!iso) return;
    const end = start + raw.length;
    if (
      candidates.some(
        (existing) =>
          (start >= existing.start && start < existing.end) ||
          (end > existing.start && end <= existing.end)
      )
    ) {
      return;
    }
    candidates.push({ iso, start, end, raw });
  };

  for (const m of text.matchAll(
    /\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g
  )) {
    pushSpan(
      m.index ?? 0,
      m[0],
      toValidatedIsoDate(Number(m[1]), Number(m[2]), Number(m[3]))
    );
  }

  for (const m of text.matchAll(
    /\b(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?[\s,/-]+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:[\s,]+)(20\d{2})\b/gi
  )) {
    const mon = MONTH_NAME_TO_NUM[m[2].toLowerCase()];
    if (mon) {
      pushSpan(
        m.index ?? 0,
        m[0],
        toValidatedIsoDate(Number(m[3]), mon, Number(m[1]))
      );
    }
  }

  for (const m of text.matchAll(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?(?:[\s,]+)(20\d{2})\b/gi
  )) {
    const mon = MONTH_NAME_TO_NUM[m[1].toLowerCase()];
    if (mon) {
      pushSpan(
        m.index ?? 0,
        m[0],
        toValidatedIsoDate(Number(m[3]), mon, Number(m[2]))
      );
    }
  }

  for (const m of text.matchAll(
    /\b(0?[1-9]|[12]\d|3[01])([\/.\-])(0?[1-9]|[12]\d|3[01])\2(20\d{2})\b/g
  )) {
    const first = Number(m[1]);
    const second = Number(m[3]);
    const year = Number(m[4]);
    let iso: string | null = null;
    if (first <= 12 && second > 12) {
      iso = toValidatedIsoDate(year, first, second);
    } else {
      iso = toValidatedIsoDate(year, second, first);
    }
    pushSpan(m.index ?? 0, m[0], iso);
  }

  return candidates.sort((a, b) => a.start - b.start);
}

/**
 * Converts HTML into clean readable plain text while stripping boilerplate and preserving table rows.
 */
export function stripHtmlToText(html: string): string {
  return stripHtmlToCleanText(html, { preferMainContent: false });
}

function lookupCatalogUrlsForSlug(slug: string): string[] {
  const entry = getExamCatalogEntryBySlug(slug);
  if (!entry || !Array.isArray(entry.official_urls)) return [];
  return entry.official_urls.filter(
    (u): u is string => typeof u === "string" && u.trim().length > 0
  );
}

function resolveConfiguredOfficialUrls(
  track: GoalTrack,
  explicitUrls?: string[]
): string[] {
  const rawList: string[] = [];

  if (explicitUrls !== undefined) {
    for (const item of explicitUrls) {
      if (typeof item === "string" && item.trim()) {
        rawList.push(item.trim());
      }
    }
  } else {
    const cfg = safeParseObject(track.config_json);
    const arrayCandidates = [cfg.official_urls, cfg.officialUrls];
    for (const arr of arrayCandidates) {
      if (Array.isArray(arr)) {
        for (const u of arr) {
          if (typeof u === "string" && u.trim()) rawList.push(u.trim());
        }
      }
    }

    const stringCandidates = [
      cfg.official_url,
      cfg.officialUrl,
      cfg.source_url,
      cfg.sourceUrl,
    ];
    for (const str of stringCandidates) {
      if (typeof str === "string" && str.trim()) {
        for (const part of str.split(/[\s,]+/)) {
          if (part.trim()) rawList.push(part.trim());
        }
      }
    }

    if (rawList.length === 0) {
      const slugCandidate =
        (typeof cfg.exam_catalog_slug === "string" && cfg.exam_catalog_slug) ||
        (typeof cfg.catalogSlug === "string" && cfg.catalogSlug) ||
        (typeof cfg.catalog_slug === "string" && cfg.catalog_slug) ||
        "";
      if (slugCandidate) {
        rawList.push(...lookupCatalogUrlsForSlug(slugCandidate));
      }
    }
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const url of rawList) {
    const clean = url.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    deduped.push(clean);
    if (deduped.length >= MAX_URLS_PER_RUN) break;
  }
  return deduped;
}

async function fetchSafeOfficialUrlText(
  rawUrl: string,
  fetchFn: typeof fetch
): Promise<{ text: string; finalUrl: string }> {
  const doc = await extractCleanUrlDocument(rawUrl, { fetchImpl: fetchFn });
  return { text: doc.text, finalUrl: doc.finalUrl };
}

function parseRomanOrIntStageIndex(token: string): number | null {
  const lower = token.trim().toLowerCase();
  if (/^\d+$/.test(lower)) {
    const n = Number(lower);
    return n === 0 ? 0 : n - 1;
  }
  const romanMap: Record<string, number> = {
    i: 0,
    ii: 1,
    iii: 2,
    iv: 3,
    v: 4,
    vi: 5,
  };
  return romanMap[lower] ?? null;
}

const GENERIC_STAGE_WORDS = new Set([
  "stage",
  "tier",
  "phase",
  "round",
  "exam",
  "examination",
  "test",
  "paper",
  "core",
  "assessment",
  "part",
  "level",
]);

function matchStageIndexFromClause(
  clause: string,
  stages: ExamStage[]
): number | null {
  const explicitKeyMatch = clause.match(/\bstage_(\d+)_date\b/i);
  if (explicitKeyMatch) {
    return Number(explicitKeyMatch[1]);
  }

  const numberedMatch = clause.match(
    /\b(?:stage|tier|phase|round)\s*(\d+|i{1,3}|iv|v|vi)\b/i
  );
  if (numberedMatch) {
    const idx = parseRomanOrIntStageIndex(numberedMatch[1]);
    if (idx !== null && idx >= 0 && (stages.length === 0 || idx < stages.length)) {
      return idx;
    }
  }

  if (stages.length === 0) return null;
  const lower = clause.toLowerCase();

  for (let i = 0; i < stages.length; i++) {
    const titleLower = stages[i].title.toLowerCase();
    if (titleLower.includes("prelim") && /\bprelim(?:s|inary)?\b/i.test(lower)) {
      return i;
    }
    if (titleLower.includes("main") && /\bmains?\b/i.test(lower)) {
      return i;
    }
    if (
      (titleLower.includes("interview") ||
        titleLower.includes("viva") ||
        titleLower.includes("personality")) &&
      /\b(?:interview|viva|personality\s+test|oral\s+board)\b/i.test(lower)
    ) {
      return i;
    }

    const words = titleLower
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !GENERIC_STAGE_WORDS.has(w));
    if (words.some((w) => new RegExp(`\\b${w}\\b`, "i").test(lower))) {
      return i;
    }
  }

  return null;
}

export function splitClauseSegments(text: string): string[] {
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  const segments: string[] = [];

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Split on semicolon or sentence-ending period (never inside 0.25 or 11.05.2027)
    const parts = trimmed.split(/(?:;+|(?<!\b(?:Rs|No|Dr|Mr|Ms|St|p))\.(?=\s|$))/i);
    for (const part of parts) {
      const p = part.trim();
      if (!p) continue;

      // If pipe-delimited table row contains multiple distinct dates across columns, split into label+date pairs
      if (p.includes("|") && extractDateSpans(p).length > 1) {
        const cols = p
          .split("|")
          .map((c) => c.trim())
          .filter(Boolean);
        let buffer = "";
        for (const col of cols) {
          const combined = buffer ? `${buffer} | ${col}` : col;
          if (extractDateSpans(col).length > 0) {
            segments.push(combined);
            buffer = "";
          } else {
            buffer = combined;
          }
        }
        if (buffer) segments.push(buffer);
      } else {
        segments.push(p);
      }
    }
  }

  return segments;
}

function pickTargetDateFromSpans(
  clause: string,
  spans: ExtractedDateSpan[]
): string | null {
  if (spans.length === 0) return null;
  if (spans.length === 1) return spans[0].iso;

  // Prefer the date NOT preceded by "from" / "earlier" / "previously" / "old"
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = spans[i];
    const before = clause
      .slice(Math.max(0, s.start - 24), s.start)
      .toLowerCase();
    if (!/\b(?:from|earlier|previous(?:ly)?|old)\s*$/.test(before)) {
      return s.iso;
    }
  }
  return spans[spans.length - 1].iso;
}

function extractCandidatesFromText(params: {
  text: string;
  sourceUrl: string;
  stages: ExamStage[];
  existingConfig: Record<string, unknown>;
  fallbackCorrectMarks: number;
}): CandidateNoticeUpdate[] {
  const { text, sourceUrl, stages, existingConfig, fallbackCorrectMarks } =
    params;
  if (!text.trim()) return [];

  const candidateMap = new Map<string, CandidateNoticeUpdate>();
  const setCandidate = (
    field: string,
    value: string,
    confidence: number
  ) => {
    const existing = candidateMap.get(field);
    if (!existing || confidence > existing.confidence) {
      candidateMap.set(field, {
        detected_field: field,
        new_value: value,
        confidence,
        source_url: sourceUrl,
      });
    }
  };

  const segments = splitClauseSegments(text);

  // 1) Date & Stage Date Extraction
  for (const seg of segments) {
    const spans = extractDateSpans(seg);
    if (spans.length === 0) continue;
    const lower = seg.toLowerCase();

    // Skip non-target informational dates
    if (
      /\b(?:published\s+on|posted\s+on|last\s+updated|updated\s+on|copyright|admit\s*card|hall\s*ticket|call\s*letter|answer\s*key|scorecard|result\s*date|merit\s*list)\b/.test(
        lower
      ) &&
      !/\b(?:exam|application|registration|deadline|stage|tier|phase)\b/.test(
        lower
      )
    ) {
      continue;
    }

    const pickedDate = pickTargetDateFromSpans(seg, spans);
    if (!pickedDate) continue;

    // Application deadline cues
    if (
      /\b(?:application_deadline|last\s*date\s*(?:to|for)?\s*(?:apply|submission|registr\w*|online\s+application)|application\s*(?:deadline|closes?|closing\s*date|end\s*date)|registration\s*(?:deadline|closes?|closing\s*date|end\s*date)|closing\s*date\s*(?:for|of)\s*(?:application|registration)|apply\s*(?:by|before|till|until))\b/.test(
        lower
      ) &&
      !/\b(?:opens?|starts?|begins?|commenc(?:e|es|ing))\b/.test(lower)
    ) {
      setCandidate("application_deadline", pickedDate, 0.93);
      continue;
    }

    if (
      /\b(?:admit\s*card|hall\s*ticket|call\s*letter|answer\s*key|result|merit\s*list|scorecard|application\s+opens|registration\s+opens)\b/.test(
        lower
      )
    ) {
      continue;
    }

    // Stage-specific date cues
    const matchedStageIdx = matchStageIndexFromClause(seg, stages);
    if (matchedStageIdx !== null) {
      setCandidate(`stage_${matchedStageIdx}_date`, pickedDate, 0.91);
      continue;
    }

    // General Exam Target Date cues
    if (
      /\b(?:target_date|exam(?:ination)?\s*date|date\s+of\s+exam(?:ination)?|test\s*date|official\s+exam\s+date|revised\s+(?:exam|test)\s+date|will\s+be\s+(?:held|conducted)\s+on|scheduled\s+(?:to\s+be\s+held\s+)?on|rescheduled\s+(?:to|for|on)|postponed\s+(?:to|until))\b/.test(
        lower
      )
    ) {
      setCandidate("target_date", pickedDate, 0.94);
    }
  }

  // 2) Marking Rules & Daily Study Budget Extraction
  let detectedCorrectMarks: number | null = null;
  let detectedWrongPenalty: number | null = null;
  let detectedBlankPenalty: number | null = null;
  let explicitBlankKey: "blank_penalty" | "unanswered_penalty" | null = null;

  if (/\bblank_penalty\b/i.test(text)) {
    explicitBlankKey = "blank_penalty";
  } else if (/\bunanswered_penalty\b/i.test(text)) {
    explicitBlankKey = "unanswered_penalty";
  } else if (existingConfig.unanswered_penalty !== undefined) {
    explicitBlankKey = "unanswered_penalty";
  } else if (existingConfig.blank_penalty !== undefined) {
    explicitBlankKey = "blank_penalty";
  } else if (/\bunanswered|unattempted\b/i.test(text)) {
    explicitBlankKey = "unanswered_penalty";
  } else {
    explicitBlankKey = "blank_penalty";
  }

  for (const seg of segments) {
    // correct_marks
    const correctMatch =
      seg.match(/\bcorrect_marks\s*[:=]\s*(\d+(?:\.\d+)?)\b/i) ||
      seg.match(
        /\bcorrect(?:\s+(?:answer|response|option))?\s*[:=]\s*\+?(\d+(?:\.\d+)?)\b/i
      ) ||
      seg.match(
        /(?:\+|plus\s+)?(\d+(?:\.\d+)?)\s*(?:marks?\s*)?(?:will\s+be\s+|shall\s+be\s+)?(?:awarded\s+)?(?:for\s+(?:each|every)\s+correct|per\s+correct|for\s+correct\s+(?:answer|response))/i
      ) ||
      seg.match(
        /(?:each\s+)?correct\s+(?:answer|response|question)\s*(?:carries|awards|=|:|-)?\s*\+?(\d+(?:\.\d+)?)\s*marks?/i
      ) ||
      seg.match(
        /marking\s+scheme\s*[:\-]?\s*\+(\d+(?:\.\d+)?)\s*\/\s*-/i
      );
    if (correctMatch) {
      const val = toFiniteNumber(correctMatch[1]);
      if (val !== null && val > 0 && val <= 100) {
        detectedCorrectMarks = val;
      }
    }

    // wrong_penalty
    if (
      /\bno\s+negative\s+marking\b|\bzero\s+(?:wrong|negative)\s+(?:marking|penalty)\b/i.test(
        seg
      ) ||
      /\b(?:0(?:\.0+)?|zero|no)\s*(?:marks?\s*)?(?:penalty\s*|deduction\s*)?(?:for|on)\s*(?:each\s+|every\s+)?(?:wrong|incorrect)\b/i.test(
        seg
      )
    ) {
      detectedWrongPenalty = 0;
    } else {
      const baseCorrect = detectedCorrectMarks ?? fallbackCorrectMarks;
      const fracMatch = seg.match(
        /(?:negative\s+marking|deduct(?:ed|ion)?|penalty)[^.\n]{0,50}?(1\s*\/\s*[2345]|one[- ](?:third|fourth|fifth|half))(?![\d/])/i
      );
      if (fracMatch) {
        const tok = fracMatch[1].toLowerCase().replace(/\s+/g, "");
        const ratio =
          tok === "1/2" || tok.includes("half")
            ? 0.5
            : tok === "1/3" || tok.includes("third")
              ? 1 / 3
              : tok === "1/4" || tok.includes("fourth")
                ? 0.25
                : tok === "1/5" || tok.includes("fifth")
                  ? 0.2
                  : 0;
        if (ratio > 0) {
          detectedWrongPenalty = Math.round(baseCorrect * ratio * 1000) / 1000;
        }
      } else {
        const wrongMatch =
          seg.match(/\bwrong_penalty\s*[:=]\s*-?(\d+(?:\.\d+)?)\b/i) ||
          seg.match(
            /\b(?:wrong|incorrect)(?:\s+(?:answer|response|option))?\s*[:=]\s*-\s*(\d+(?:\.\d+)?)\b/i
          ) ||
          seg.match(
            /(?:^|[\s,(;/])-\s*(\d+(?:\.\d+)?)\s*(?:marks?\s*)?(?:for\s+(?:each\s+|every\s+)?(?:wrong|incorrect)|(?:wrong|incorrect)\s+(?:answer|response))/i
          ) ||
          seg.match(
            /(\d+(?:\.\d+)?)\s*marks?\s*(?:shall\s+be\s+|will\s+be\s+)?deducted\s*(?:for\s+)?(?:each\s+|every\s+)?(?:wrong|incorrect)/i
          ) ||
          seg.match(
            /negative\s+marking\s*(?:of|:|is|=)?\s*-?\s*(\d+(?:\.\d+)?)(?!\s*%)/i
          ) ||
          seg.match(
            /(?:wrong|incorrect)\s+(?:answer|response)?\s*(?:penalty|deduction)\s*[:=\-]?\s*-?(\d+(?:\.\d+)?)/i
          ) ||
          seg.match(
            /marking\s+scheme\s*[:\-]?\s*\+\d+(?:\.\d+)?\s*\/\s*-(\d+(?:\.\d+)?)/i
          );
        if (wrongMatch) {
          const val = toFiniteNumber(wrongMatch[1]);
          if (val !== null && val >= 0 && val <= 100) {
            detectedWrongPenalty = val;
          }
        }
      }
    }

    // blank_penalty / unanswered_penalty
    if (
      /\bno\s+(?:penalty|deduction|negative\s+marking)\s+(?:for|on)\s+(?:unanswered|unattempted|blank|skipped)/i.test(
        seg
      ) ||
      /\b(?:0(?:\.0+)?|zero|no)\s*(?:marks?\s*)?(?:penalty\s*|deduction\s*)?(?:for|on)\s*(?:each\s+|every\s+)?(?:unanswered|unattempted|blank|skipped)\b/i.test(
        seg
      )
    ) {
      detectedBlankPenalty = 0;
    } else {
      const blankMatch =
        seg.match(
          /\b(?:unanswered_penalty|blank_penalty)\s*[:=]\s*-?(\d+(?:\.\d+)?)\b/i
        ) ||
        seg.match(
          /\b(?:unanswered|unattempted|blank|skipped)(?:\s+(?:question|answer|response)s?)?\s*[:=]\s*-?\s*(\d+(?:\.\d+)?)\b/i
        ) ||
        seg.match(
          /(?:^|[\s,(;/])-\s*(\d+(?:\.\d+)?)\s*(?:marks?\s*)?(?:for\s+(?:each\s+|every\s+)?(?:unanswered|unattempted|blank|skipped)|(?:unanswered|unattempted|blank|skipped)\s+(?:question|answer|response))/i
        ) ||
        seg.match(
          /(\d+(?:\.\d+)?)\s*marks?\s*(?:shall\s+be\s+|will\s+be\s+)?deducted\s*(?:for\s+)?(?:each\s+|every\s+)?(?:unanswered|unattempted|blank|skipped)/i
        ) ||
        seg.match(
          /(?:unanswered|unattempted|blank|skipped)\s+(?:question|response|answer)?s?\s*(?:penalty|deduction|carries|incurs?)\s*[:=\-]?\s*-?(\d+(?:\.\d+)?)\s*(?:marks?)?/i
        );
      if (blankMatch) {
        const val = toFiniteNumber(blankMatch[1]);
        if (val !== null && val >= 0 && val <= 100) {
          detectedBlankPenalty = val;
        }
      } else if (
        detectedWrongPenalty !== null &&
        detectedWrongPenalty > 0 &&
        /(?:wrong\s+(?:and|or)\s+(?:unanswered|unattempted|blank)|(?:unanswered|unattempted|blank)\s+(?:and|or)\s+wrong)/i.test(
          seg
        )
      ) {
        detectedBlankPenalty = detectedWrongPenalty;
      }
    }

    // daily_minutes (explicit daily target only — never exam paper duration)
    const dailyMatch =
      seg.match(/\bdaily_minutes\s*[:=]\s*(\d{2,4})\b/i) ||
      seg.match(
        /\bdaily\s+(?:study\s+)?(?:target|budget|goal|minutes|mins)\s*[:=\-]?\s*(\d{2,4})\s*(?:min(?:ute)?s?|m)?\b/i
      ) ||
      seg.match(
        /\b(\d{2,4})\s*(?:minutes|mins)\s*(?:per\s+day|\/\s*day|daily)\b/i
      );
    if (dailyMatch) {
      const mins = Math.round(Number(dailyMatch[1]));
      if (Number.isFinite(mins) && mins >= 15 && mins <= 720) {
        setCandidate("daily_minutes", String(mins), 0.86);
      }
    }
  }

  if (detectedCorrectMarks !== null) {
    setCandidate(
      "correct_marks",
      formatNormalizedNumber(detectedCorrectMarks),
      0.9
    );
  }
  if (detectedWrongPenalty !== null) {
    setCandidate(
      "wrong_penalty",
      formatNormalizedNumber(detectedWrongPenalty),
      0.9
    );
  }
  if (detectedBlankPenalty !== null && explicitBlankKey) {
    setCandidate(
      explicitBlankKey,
      formatNormalizedNumber(detectedBlankPenalty),
      0.9
    );
  }

  return Array.from(candidateMap.values());
}

async function extractAiCandidateUpdates(params: {
  combinedText: string;
  sourceUrl: string;
  track: GoalTrack;
  stages: ExamStage[];
}): Promise<CandidateNoticeUpdate[]> {
  if (!(await hasConfiguredApiKey())) return [];
  const [resolvedGemini, rawActiveProvider] = await Promise.all([
    resolveGeminiApiKey(),
    getSetting("ai_provider"),
  ]);
  const geminiKey = resolvedGemini?.apiKey || "";
  const activeProvider = (rawActiveProvider || "gemini").trim();
  if (!geminiKey || activeProvider !== "gemini") return [];

  const truncated = params.combinedText.trim().slice(0, 12_000);
  if (truncated.length < 25) return [];

  try {
    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: { retryOptions: { attempts: 1 } },
    });

    const stageListText = params.stages
      .map((s, idx) => `stage_${idx}_date: "${s.title}" (current=${s.stage_date ?? "null"})`)
      .join("\n");

    const prompt = [
      `Exam Track: ${params.track.title}`,
      `Current target_date: ${params.track.target_date ?? "null"}`,
      stageListText ? `Stages:\n${stageListText}` : "",
      `Official Notice / Brochure Text:\n"""\n${truncated}\n"""`,
    ]
      .filter(Boolean)
      .join("\n\n");

    const res = await ai.models.generateContent({
      model: FAST_GEMINI_MODEL,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: {
        systemInstruction:
          "Extract ONLY explicitly stated official exam updates from the notice text. Valid fields: target_date (YYYY-MM-DD), application_deadline (YYYY-MM-DD), stage_0_date..stage_5_date (YYYY-MM-DD), daily_minutes (integer), correct_marks (number), wrong_penalty (non-negative number), unanswered_penalty (non-negative number), blank_penalty (non-negative number). Omit uncertain or unstated fields.",
        temperature: 0.1,
        maxOutputTokens: 1200,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            candidates: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  detected_field: { type: Type.STRING },
                  new_value: { type: Type.STRING },
                  confidence: { type: Type.NUMBER },
                },
                required: ["detected_field", "new_value", "confidence"],
              },
            },
          },
          required: ["candidates"],
        },
      },
    });

    const raw = (res.text || "").trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw) as {
      candidates?: Array<{
        detected_field?: unknown;
        new_value?: unknown;
        confidence?: unknown;
      }>;
    };
    if (!Array.isArray(parsed?.candidates)) return [];

    const validOut: CandidateNoticeUpdate[] = [];
    for (const item of parsed.candidates) {
      const field =
        typeof item.detected_field === "string"
          ? item.detected_field.trim()
          : "";
      const val =
        typeof item.new_value === "string" ? item.new_value.trim() : "";
      const conf = toFiniteNumber(item.confidence) ?? 0;
      if (!field || !val || conf < 0.7) continue;

      if (
        field === "target_date" ||
        field === "application_deadline" ||
        /^stage_\d+_date$/.test(field)
      ) {
        const spans = extractDateSpans(val);
        if (spans.length === 1 && spans[0].iso === val) {
          validOut.push({
            detected_field: field,
            new_value: spans[0].iso,
            confidence: Math.min(0.98, Math.max(0.7, conf)),
            source_url: params.sourceUrl,
          });
        }
      } else if (NUMERIC_DIFF_FIELDS.has(field)) {
        const n = toFiniteNumber(val);
        if (n !== null && n >= 0 && (field !== "correct_marks" || n > 0)) {
          validOut.push({
            detected_field: field,
            new_value:
              field === "daily_minutes"
                ? String(Math.round(n))
                : formatNormalizedNumber(n),
            confidence: Math.min(0.98, Math.max(0.7, conf)),
            source_url: params.sourceUrl,
          });
        }
      }
    }
    return validOut;
  } catch {
    return [];
  }
}

function getCurrentFieldValue(params: {
  track: GoalTrack;
  stages: ExamStage[];
  sections: RawSectionRow[];
  detectedField: string;
}): string | null {
  const { track, stages, sections, detectedField } = params;
  const cfg = safeParseObject(track.config_json);
  const scoringObj = safeParseObject(
    typeof cfg.scoring_rules === "string"
      ? cfg.scoring_rules
      : JSON.stringify(cfg.scoring_rules ?? {})
  );

  const firstObjectiveScoring = (() => {
    for (const sec of sections) {
      if (sec.is_exempt) continue;
      try {
        const mods = JSON.parse(sec.modalities_json || "[]") as string[];
        if (
          mods.length === 0 ||
          mods.some((m) => OBJECTIVE_MODALITIES.has(m))
        ) {
          return safeParseObject(sec.scoring_rules_json);
        }
      } catch {
        return safeParseObject(sec.scoring_rules_json);
      }
    }
    return null;
  })();

  if (detectedField === "target_date") {
    return track.target_date?.trim() || null;
  }
  if (detectedField === "daily_minutes") {
    return String(track.daily_minutes);
  }
  if (detectedField === "application_deadline") {
    const raw = cfg.application_deadline ?? cfg.applicationDeadline;
    return typeof raw === "string" && raw.trim() ? raw.trim() : null;
  }

  const stageMatch = detectedField.match(/^stage_(\d+)_date$/);
  if (stageMatch) {
    const idx = Number(stageMatch[1]);
    const st =
      stages.find((s) => s.order_index === idx) ?? stages[idx] ?? null;
    if (st) {
      return st.stage_date?.trim() || null;
    }
    const cfgVal = cfg[detectedField];
    return typeof cfgVal === "string" && cfgVal.trim() ? cfgVal.trim() : null;
  }

  if (detectedField === "correct_marks") {
    const n =
      toFiniteNumber(cfg.correct_marks) ??
      toFiniteNumber(scoringObj.correct_marks) ??
      toFiniteNumber(firstObjectiveScoring?.correct_marks);
    return n !== null ? formatNormalizedNumber(n) : null;
  }

  if (detectedField === "wrong_penalty") {
    const n =
      toFiniteNumber(cfg.wrong_penalty) ??
      toFiniteNumber(scoringObj.wrong_penalty) ??
      toFiniteNumber(firstObjectiveScoring?.wrong_penalty);
    return n !== null ? formatNormalizedNumber(n) : null;
  }

  if (
    detectedField === "unanswered_penalty" ||
    detectedField === "blank_penalty"
  ) {
    const n =
      toFiniteNumber(cfg[detectedField]) ??
      toFiniteNumber(
        detectedField === "unanswered_penalty"
          ? cfg.blank_penalty
          : cfg.unanswered_penalty
      ) ??
      toFiniteNumber(scoringObj[detectedField]) ??
      toFiniteNumber(scoringObj.blank_penalty) ??
      toFiniteNumber(scoringObj.unanswered_penalty) ??
      toFiniteNumber(firstObjectiveScoring?.blank_penalty);
    return n !== null ? formatNormalizedNumber(n) : null;
  }

  const fallback = cfg[detectedField];
  if (fallback === undefined || fallback === null) return null;
  return String(fallback);
}

function areFieldValuesEquivalent(
  detectedField: string,
  oldValue: string | null,
  newValue: string
): boolean {
  if (oldValue === null) return false;
  if (NUMERIC_DIFF_FIELDS.has(detectedField)) {
    const oNum = toFiniteNumber(oldValue);
    const nNum = toFiniteNumber(newValue);
    if (oNum !== null && nNum !== null) {
      return Math.abs(oNum - nNum) < 1e-6;
    }
  }
  return oldValue.trim() === newValue.trim();
}

function normalizeDedupValueKey(detectedField: string, value: string): string {
  if (NUMERIC_DIFF_FIELDS.has(detectedField)) {
    const n = toFiniteNumber(value);
    if (n !== null) return formatNormalizedNumber(n);
  }
  return value.trim();
}

/**
 * Inspects official exam portals and/or brochure text for schedule, deadline, and marking updates.
 * Inserts only genuine deltas into `official_notice_diffs` as `'pending'` without auto-mutating tracks.
 */
export async function runOfficialExamScout(
  params: RunOfficialExamScoutParams
): Promise<RunOfficialExamScoutResult> {
  const db = await getDbClient();
  const track = await db.queryOne<GoalTrack>(
    "SELECT * FROM goal_tracks WHERE id = ?",
    [params.trackId]
  );

  if (!track) {
    throw new EntityNotFoundError("Goal track not found.");
  }

  const stages = await db.query<ExamStage>(
    "SELECT * FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC, id ASC",
    [track.id]
  );

  const sections = await db.query<RawSectionRow>(
    "SELECT id, track_id, stage_id, title, modalities_json, scoring_rules_json, is_exempt, order_index FROM exam_sections WHERE track_id = ? ORDER BY order_index ASC",
    [track.id]
  );

  const existingConfig = safeParseObject(track.config_json);
  const fallbackCorrectMarks =
    toFiniteNumber(existingConfig.correct_marks) ??
    (() => {
      for (const sec of sections) {
        const sObj = safeParseObject(sec.scoring_rules_json);
        const cm = toFiniteNumber(sObj.correct_marks);
        if (cm !== null && cm > 0) return cm;
      }
      return 1;
    })();

  const urlsToCheck = resolveConfiguredOfficialUrls(track, params.officialUrls);
  const fetchFn = params.fetchImpl ?? fetch;

  const checkedUrls: string[] = [];
  const warnings: string[] = [];
  const extractedTexts: Array<{ text: string; sourceUrl: string }> = [];
  let succeededUrlCount = 0;

  for (const url of urlsToCheck) {
    checkedUrls.push(url);
    try {
      const fetched = await fetchSafeOfficialUrlText(url, fetchFn);
      succeededUrlCount += 1;
      if (fetched.text) {
        extractedTexts.push({
          text: fetched.text,
          sourceUrl: fetched.finalUrl || url,
        });
      } else {
        warnings.push(`Official portal (${url}) returned empty readable text.`);
      }
    } catch (err) {
      const isTimeout =
        (err instanceof Error ||
          (typeof err === "object" && err !== null && "name" in err)) &&
        ((err as { name?: string }).name === "TimeoutError" ||
          (err as { name?: string }).name === "AbortError");
      const msg = isTimeout
        ? "Request timed out after 12s"
        : err instanceof Error
          ? err.message
          : "Portal request failed";
      warnings.push(`Could not reach ${url}: ${msg}`);
    }
  }

  const brochureText = (params.brochureText || "").trim();
  if (brochureText) {
    extractedTexts.push({
      text: brochureText,
      sourceUrl:
        urlsToCheck[0] && succeededUrlCount > 0
          ? urlsToCheck[0]
          : urlsToCheck[0] || "offline://brochure-text",
    });
  }

  let portalStatus: ScoutPortalStatus;
  if (urlsToCheck.length === 0) {
    portalStatus = "offline_brochure_only";
    if (!brochureText) {
      warnings.push(
        "No official portal URLs or brochure text configured for this track."
      );
    }
  } else if (succeededUrlCount === 0) {
    portalStatus = "portal_unreachable";
  } else {
    portalStatus = "ok";
  }

  const mergedCandidates = new Map<string, CandidateNoticeUpdate>();
  const recordCandidate = (c: CandidateNoticeUpdate) => {
    const existing = mergedCandidates.get(c.detected_field);
    if (!existing || c.confidence > existing.confidence) {
      mergedCandidates.set(c.detected_field, c);
    }
  };

  for (const chunk of extractedTexts) {
    const det = extractCandidatesFromText({
      text: chunk.text,
      sourceUrl: chunk.sourceUrl,
      stages,
      existingConfig,
      fallbackCorrectMarks,
    });
    for (const c of det) {
      recordCandidate(c);
    }
  }

  if (params.useAi !== false && extractedTexts.length > 0) {
    const combinedText = extractedTexts.map((e) => e.text).join("\n\n");
    const primarySourceUrl = extractedTexts[0].sourceUrl;
    const aiCandidates = await extractAiCandidateUpdates({
      combinedText,
      sourceUrl: primarySourceUrl,
      track,
      stages,
    });
    for (const c of aiCandidates) {
      if (!mergedCandidates.has(c.detected_field)) {
        recordCandidate(c);
      }
    }
  }

  // Load existing pending or applied diffs to deduplicate idempotently
  const existingRows = await db.query<{
    detected_field: string;
    new_value: string;
    status: string;
  }>(
    `SELECT detected_field, new_value, status
       FROM official_notice_diffs
       WHERE track_id = ? AND status IN ('pending', 'applied')`,
    [track.id]
  );

  const existingKeys = new Set(
    existingRows.map(
      (r) =>
        `${r.detected_field}::${normalizeDedupValueKey(r.detected_field, r.new_value)}`
    )
  );

  const detectedDiffs: OfficialNoticeDiff[] = [];
  let skippedIdenticalCount = 0;
  const ts = nowIso();

  const insertSql = `INSERT INTO official_notice_diffs (
      id, track_id, source_url, detected_field, old_value, new_value,
      confidence, status, detected_at, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`;

  await db.transaction(async (tx) => {
    for (const candidate of mergedCandidates.values()) {
      const oldValue = getCurrentFieldValue({
        track,
        stages,
        sections,
        detectedField: candidate.detected_field,
      });

      if (
        areFieldValuesEquivalent(
          candidate.detected_field,
          oldValue,
          candidate.new_value
        )
      ) {
        skippedIdenticalCount += 1;
        continue;
      }

      const dedupKey = `${candidate.detected_field}::${normalizeDedupValueKey(
        candidate.detected_field,
        candidate.new_value
      )}`;
      if (existingKeys.has(dedupKey)) {
        skippedIdenticalCount += 1;
        continue;
      }
      existingKeys.add(dedupKey);

      const diff: OfficialNoticeDiff = {
        id: newId(),
        track_id: track.id,
        source_url: candidate.source_url,
        detected_field: candidate.detected_field,
        old_value: oldValue,
        new_value: candidate.new_value,
        confidence: candidate.confidence,
        status: "pending",
        detected_at: ts,
        resolved_at: null,
      };

      if (!params.dryRun) {
        await tx.execute(insertSql, [
          diff.id,
          diff.track_id,
          diff.source_url,
          diff.detected_field,
          diff.old_value,
          diff.new_value,
          diff.confidence,
          diff.detected_at,
        ]);
      }

      detectedDiffs.push(diff);
    }
  });

  return {
    portalStatus,
    checkedUrls,
    warnings,
    detectedDiffs,
    skippedIdenticalCount,
  };
}

/**
 * Lists notice diffs for a goal track, optionally filtered by status.
 */
export async function listTrackNoticeDiffs(
  trackId: string,
  status?: NoticeDiffStatus
): Promise<OfficialNoticeDiff[]> {
  const db = await getDbClient();
  const rows = status
    ? await db.query<RawNoticeDiffRow>(
        `SELECT * FROM official_notice_diffs
             WHERE track_id = ? AND status = ?
             ORDER BY detected_at DESC, id DESC`,
        [trackId, status]
      )
    : await db.query<RawNoticeDiffRow>(
        `SELECT * FROM official_notice_diffs
             WHERE track_id = ?
             ORDER BY detected_at DESC, id DESC`,
        [trackId]
      );

  return rows.map(mapNoticeDiffRow);
}

/**
 * Retrieves a single official notice diff by ID.
 */
export async function getOfficialNoticeDiffById(
  diffId: string
): Promise<OfficialNoticeDiff | null> {
  const db = await getDbClient();
  const row = await db.queryOne<RawNoticeDiffRow>(
    "SELECT * FROM official_notice_diffs WHERE id = ?",
    [diffId]
  );
  return row ? mapNoticeDiffRow(row) : null;
}

/**
 * Applies or dismisses an official notice diff inside an atomic database transaction.
 */
export async function resolveNoticeDiff(params: {
  diffId: string;
  action: "apply" | "dismiss";
  userId: string;
}): Promise<{ diff: OfficialNoticeDiff; updatedTrack: GoalTrack | null }> {
  const db = await getDbClient();
  const existingRow = await db.queryOne<RawNoticeDiffRow>(
    "SELECT * FROM official_notice_diffs WHERE id = ?",
    [params.diffId]
  );

  if (!existingRow) {
    throw new EntityNotFoundError("Official notice diff not found.");
  }

  const isGuestScope =
    !params.userId || params.userId === LOCAL_GUEST_USER_ID;

  const track = isGuestScope
    ? await db.queryOne<GoalTrack>(
        "SELECT * FROM goal_tracks WHERE id = ?",
        [existingRow.track_id]
      )
    : await db.queryOne<GoalTrack>(
        "SELECT * FROM goal_tracks WHERE id = ? AND user_id = ?",
        [existingRow.track_id, params.userId]
      );

  if (!track) {
    throw new EntityNotFoundError("Goal track not found.");
  }

  const ts = nowIso();

  if (params.action === "dismiss") {
    await db.execute(
      `UPDATE official_notice_diffs
       SET status = 'dismissed', resolved_at = ?
       WHERE id = ?`,
      [ts, existingRow.id]
    );

    const updatedRow = await db.queryOne<RawNoticeDiffRow>(
      "SELECT * FROM official_notice_diffs WHERE id = ?",
      [existingRow.id]
    );
    return {
      diff: mapNoticeDiffRow(updatedRow!),
      updatedTrack: null,
    };
  }

  await db.transaction(async (tx) => {
    const field = existingRow.detected_field;
    const newValue = existingRow.new_value;

    if (field === "target_date") {
      await tx.execute(
        "UPDATE goal_tracks SET target_date = ?, updated_at = ? WHERE id = ?",
        [newValue, ts, track.id]
      );

      if (existingRow.old_value) {
        await tx.execute(
          `UPDATE track_milestones
           SET event_date = ?
           WHERE track_id = ? AND badge_type = 'official' AND title = 'Official Exam Date' AND event_date = ?`,
          [newValue, track.id, existingRow.old_value]
        );
      }
    } else if (field === "daily_minutes") {
      const parsed = toFiniteNumber(newValue);
      if (parsed === null) {
        throw new Error(`Invalid daily_minutes value: ${newValue}`);
      }
      const clamped = Math.min(1440, Math.max(5, Math.round(parsed)));
      await tx.execute(
        "UPDATE goal_tracks SET daily_minutes = ?, updated_at = ? WHERE id = ?",
        [clamped, ts, track.id]
      );
    } else if (/^stage_(\d+)_date$/.test(field)) {
      const idx = Number(field.match(/^stage_(\d+)_date$/)![1]);
      const stages = await tx.query<ExamStage>(
        "SELECT * FROM exam_stages WHERE track_id = ? ORDER BY order_index ASC, id ASC",
        [track.id]
      );
      const targetStage =
        stages.find((s) => s.order_index === idx) ?? stages[idx] ?? null;
      if (targetStage) {
        await tx.execute(
          "UPDATE exam_stages SET stage_date = ? WHERE id = ? AND track_id = ?",
          [newValue, targetStage.id, track.id]
        );
        await tx.execute(
          "UPDATE goal_tracks SET updated_at = ? WHERE id = ?",
          [ts, track.id]
        );
      } else {
        const cfg = safeParseObject(track.config_json);
        cfg[field] = newValue;
        await tx.execute(
          "UPDATE goal_tracks SET config_json = ?, updated_at = ? WHERE id = ?",
          [JSON.stringify(cfg), ts, track.id]
        );
      }
    } else if (
      field === "correct_marks" ||
      field === "wrong_penalty" ||
      field === "blank_penalty" ||
      field === "unanswered_penalty"
    ) {
      const numVal = toFiniteNumber(newValue);
      if (numVal === null || numVal < 0 || (field === "correct_marks" && numVal <= 0)) {
        throw new Error(`Invalid numeric value for ${field}: ${newValue}`);
      }
      const cfg = safeParseObject(track.config_json);
      cfg[field] = numVal;
      if (field === "unanswered_penalty" && cfg.blank_penalty !== undefined) {
        cfg.blank_penalty = numVal;
      }
      if (field === "blank_penalty" && cfg.unanswered_penalty !== undefined) {
        cfg.unanswered_penalty = numVal;
      }
      if (
        cfg.scoring_rules &&
        typeof cfg.scoring_rules === "object" &&
        !Array.isArray(cfg.scoring_rules)
      ) {
        (cfg.scoring_rules as Record<string, unknown>)[field] = numVal;
        if (field === "unanswered_penalty") {
          (cfg.scoring_rules as Record<string, unknown>).blank_penalty = numVal;
        }
      }

      await tx.execute(
        "UPDATE goal_tracks SET config_json = ?, updated_at = ? WHERE id = ?",
        [JSON.stringify(cfg), ts, track.id]
      );

      const sectionKey =
        field === "unanswered_penalty" ? "blank_penalty" : field;
      const sections = await tx.query<RawSectionRow>(
        "SELECT id, modalities_json, scoring_rules_json, is_exempt FROM exam_sections WHERE track_id = ?",
        [track.id]
      );

      const updateSecSql =
        "UPDATE exam_sections SET scoring_rules_json = ? WHERE id = ? AND track_id = ?";
      for (const sec of sections) {
        if (sec.is_exempt) continue;
        let isObjective = false;
        try {
          const mods = JSON.parse(sec.modalities_json || "[]") as string[];
          isObjective =
            mods.length === 0 || mods.some((m) => OBJECTIVE_MODALITIES.has(m));
        } catch {
          isObjective = true;
        }
        if (!isObjective) continue;
        const secScoring = safeParseObject(sec.scoring_rules_json);
        secScoring[sectionKey] = numVal;
        await tx.execute(updateSecSql, [
          JSON.stringify(secScoring),
          sec.id,
          track.id,
        ]);
      }
    } else {
      // application_deadline or additional config fields
      const cfg = safeParseObject(track.config_json);
      cfg[field] = newValue;
      await tx.execute(
        "UPDATE goal_tracks SET config_json = ?, updated_at = ? WHERE id = ?",
        [JSON.stringify(cfg), ts, track.id]
      );

      if (field === "application_deadline" && existingRow.old_value) {
        await tx.execute(
          `UPDATE track_milestones
           SET event_date = ?
           WHERE track_id = ? AND title = 'Application Window Closes' AND event_date = ?`,
          [newValue, track.id, existingRow.old_value]
        );
      }
    }

    await tx.execute(
      `UPDATE official_notice_diffs
       SET status = 'applied', resolved_at = ?
       WHERE id = ?`,
      [ts, existingRow.id]
    );
  });

  const updatedDiffRow = await db.queryOne<RawNoticeDiffRow>(
    "SELECT * FROM official_notice_diffs WHERE id = ?",
    [existingRow.id]
  );
  const updatedTrack = await db.queryOne<GoalTrack>(
    "SELECT * FROM goal_tracks WHERE id = ?",
    [track.id]
  );

  return {
    diff: mapNoticeDiffRow(updatedDiffRow!),
    updatedTrack: updatedTrack!,
  };
}

// Phase 6.5.1: 2-Pass Grounded Official Exam Scout + 7-Day Cache

export interface ScoutExamBlueprintBundleParams {
  examName: string;
  catalogSlug?: string | null;
  officialUrls?: string[];
  brochureText?: string;
  forceRefresh?: boolean;
  useAi?: boolean;
  nowDate?: string;
  fetchImpl?: typeof fetch;
  pdfExtractor?: (buf: Buffer) => Promise<string>;
  pdfOcrExtractor?: (buf: Buffer) => Promise<PdfOcrExtractionResult>;
  aiClientFactory?: (apiKey: string) => GoogleGenAI;
}

const VALID_SCOUT_STAGE_KINDS = new Set<StageKind>([
  "objective",
  "subjective",
  "hybrid",
  "adaptive",
  "language_multimodal",
  "oral_viva",
  "practical_training",
]);

const VALID_SCOUT_TIMER_MODES = new Set<TimerMode>([
  "combined",
  "strict_sectional_lock",
  "per_module_adaptive",
  "multi_day_periods",
  "untimed_log",
]);

const VALID_SCOUT_MODALITIES = new Set<QuestionModality>([
  "mcq_single",
  "mcq_multi_partial",
  "numerical_tolerance",
  "passage_case_set",
  "matrix_match",
  "written_short",
  "written_essay",
  "listening_audio",
  "speaking_recorded",
  "oral_interview_viva",
]);

const VALID_PAPER_LINK_KINDS = new Set<ScoutedPaperLink["kind"]>([
  "notification",
  "brochure",
  "syllabus",
  "past_paper",
  "sample_paper",
  "official_portal",
]);

const VALID_ACCESS_STATUSES = new Set<ScoutedPaperLink["accessStatus"]>([
  "public",
  "login_required",
  "unverified",
]);

function normalizeNowIsoDate(raw?: string | null): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const m = trimmed.match(/^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
    if (m) {
      const validated = toValidatedIsoDate(
        Number(m[1]),
        Number(m[2]),
        Number(m[3])
      );
      if (validated) return validated;
    }
  }
  return new Date().toISOString().slice(0, 10);
}

function normalizeFutureIsoDate(
  raw: unknown,
  todayIso: string
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const spans = extractDateSpans(trimmed);
  if (spans.length === 0) return null;
  const candidate =
    spans.find((s) => s.raw === trimmed)?.iso ?? spans[0].iso;
  return candidate >= todayIso ? candidate : null;
}

function isValidHttpUrlString(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function buildScoutCacheKey(
  identity: string,
  urls: string[]
): string {
  const normIdentity = identity
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  const sortedUrls = [...urls]
    .map((u) => u.trim().replace(/\/+$/, "").toLowerCase())
    .filter(Boolean)
    .sort();
  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify({ id: normIdentity, urls: sortedUrls }))
    .digest("hex")
    .slice(0, 16);
  const slugSafe = normIdentity
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return `scout_v2_${slugSafe || "exam"}_${hash}`;
}

function inferPaperLinkKind(
  title: string,
  url: string
): ScoutedPaperLink["kind"] {
  const combined = `${title} ${url}`.toLowerCase();
  if (
    /\b(?:past\s*(?:question\s*)?papers?|previous\s*years?|pyqs?|old\s*papers?|question\s*papers?\s*20\d{2})\b/.test(
      combined
    )
  ) {
    return "past_paper";
  }
  if (
    /\b(?:sample\s*papers?|model\s*papers?|specimens?|practice\s*papers?|mock\s*papers?)\b/.test(
      combined
    )
  ) {
    return "sample_paper";
  }
  if (/\b(?:syllabus(?:es)?|curricul\w*)\b/.test(combined)) {
    return "syllabus";
  }
  if (/\b(?:brochur\w*|prospectus|bulletins?|handbooks?)\b/.test(combined)) {
    return "brochure";
  }
  if (
    /\b(?:notif\w*|notices?|circulars?|corrigend\w*|schedules?|date\s*sheets?|datesheets?|admit\s*cards?)\b/.test(
      combined
    ) ||
    /\.pdf(?:$|\?)/i.test(url)
  ) {
    return "notification";
  }
  return "official_portal";
}

function inferPaperLinkAccessStatus(
  title: string,
  url: string
): ScoutedPaperLink["accessStatus"] {
  const combined = `${title} ${url}`.toLowerCase();
  if (
    /\b(?:login|sign[\s-]*in|sso|candidate\s+portal|registered\s+candidates?|student\s+portal|applicant\s+login|dashboard|auth)\b/.test(
      combined
    )
  ) {
    return "login_required";
  }
  if (
    /\.pdf(?:$|\?)/i.test(url) ||
    /\b(?:public|open|free|download|sample|official)\b/.test(combined)
  ) {
    return "public";
  }
  return "unverified";
}

function extractYearFromText(text: string): number | null {
  const matches = Array.from(text.matchAll(/\b(20[12]\d)\b/g));
  if (matches.length === 0) return null;
  const year = Number(matches[matches.length - 1][1]);
  return Number.isFinite(year) ? year : null;
}

function toPaperLinkFromUrlLink(link: UrlDocumentLink): ScoutedPaperLink | null {
  if (!isValidHttpUrlString(link.url)) return null;
  const title = link.text.trim() || link.url;
  return {
    title: title.slice(0, 180),
    url: link.url.trim(),
    kind: inferPaperLinkKind(title, link.url),
    year: extractYearFromText(`${title} ${link.url}`),
    accessStatus: inferPaperLinkAccessStatus(title, link.url),
  };
}

function mergePaperLinks(
  ...groups: Array<ScoutedPaperLink[]>
): ScoutedPaperLink[] {
  const byUrl = new Map<string, ScoutedPaperLink>();
  for (const list of groups) {
    for (const item of list) {
      if (!isValidHttpUrlString(item.url)) continue;
      const key = item.url.trim();
      const normalized: ScoutedPaperLink = {
        title: (item.title || key).trim().slice(0, 180),
        url: key,
        kind: VALID_PAPER_LINK_KINDS.has(item.kind)
          ? item.kind
          : inferPaperLinkKind(item.title, key),
        year:
          typeof item.year === "number" && Number.isFinite(item.year)
            ? item.year
            : extractYearFromText(`${item.title} ${key}`),
        accessStatus: VALID_ACCESS_STATUSES.has(item.accessStatus)
          ? item.accessStatus
          : inferPaperLinkAccessStatus(item.title, key),
      };
      const existing = byUrl.get(key);
      if (!existing) {
        byUrl.set(key, normalized);
      } else {
        byUrl.set(key, {
          ...existing,
          title:
            normalized.title.length > existing.title.length
              ? normalized.title
              : existing.title,
          kind:
            existing.kind === "official_portal" &&
            normalized.kind !== "official_portal"
              ? normalized.kind
              : existing.kind,
          year: existing.year ?? normalized.year,
          accessStatus:
            existing.accessStatus === "unverified"
              ? normalized.accessStatus
              : existing.accessStatus,
        });
      }
    }
  }
  return Array.from(byUrl.values()).slice(0, 30);
}

function catalogEntryToScoutStages(
  entry: ExamCatalogEntry | null,
  todayIso: string
): ScoutedStagePattern[] {
  if (!entry) return [];
  return entry.stages.map((st) => ({
    stageKey: st.stage_key,
    title: st.title,
    stageKind: st.stage_kind,
    timerMode: st.timer_mode,
    durationMinutes: st.duration_minutes ?? null,
    stageDate: normalizeFutureIsoDate(st.stage_date, todayIso),
    shortlistRatio: st.gate_rules?.shortlist_ratio ?? null,
    qualifyingMinPercent: st.gate_rules?.qualifying_min_percent ?? null,
    sections: st.sections.map((sec) => ({
      sectionKey: sec.section_key,
      title: sec.title,
      modalities: sec.modalities,
      questionCount: sec.question_count ?? null,
      marksWeight: sec.marks_weight ?? null,
      sectionDurationMinutes: sec.section_duration_minutes ?? null,
      correctMarks: sec.scoring_rules.correct_marks,
      wrongPenalty: sec.scoring_rules.wrong_penalty,
      blankPenalty: sec.scoring_rules.blank_penalty,
      isQualifyingOnly: Boolean(sec.scoring_rules.is_qualifying_only),
      sectionalCutoff: sec.scoring_rules.sectional_cutoff ?? null,
      syllabusExcerpt: sec.syllabus_excerpt,
    })),
  }));
}

function extractDurationMinutesFromText(text: string): number | null {
  const minMatch =
    text.match(
      /\b(?:exam(?:ination)?|paper|test)?\s*duration\s*(?:of|:|is|=)?\s*(\d{2,3})\s*(?:minutes|mins)\b/i
    ) ||
    text.match(/\b(\d{2,3})\s*(?:minutes|mins)\s*(?:duration|single\s*paper|exam)\b/i);
  if (minMatch) {
    const mins = Number(minMatch[1]);
    if (Number.isFinite(mins) && mins >= 15 && mins <= 600) {
      return Math.round(mins);
    }
  }
  const hrMatch = text.match(
    /\b(?:exam(?:ination)?|paper|test)?\s*duration\s*(?:of|:|is|=)?\s*(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i
  );
  if (hrMatch) {
    const mins = Math.round(Number(hrMatch[1]) * 60);
    if (Number.isFinite(mins) && mins >= 15 && mins <= 600) {
      return mins;
    }
  }
  return null;
}

function buildDeterministicScoutBundle(params: {
  cacheKey: string;
  examName: string;
  catalogSlug: string | null;
  catalogEntry: ExamCatalogEntry | null;
  urlsToCheck: string[];
  extractedDocs: ExtractedUrlDocument[];
  extractionDiagnostics: ScoutExtractionDiagnostic[];
  brochureText: string;
  succeededUrlCount: number;
  warnings: string[];
  todayIso: string;
  scoutedAt: string;
  expiresAt: string;
}): ExamScoutBundle {
  const {
    cacheKey,
    examName,
    catalogSlug,
    catalogEntry,
    urlsToCheck,
    extractedDocs,
    extractionDiagnostics,
    brochureText,
    succeededUrlCount,
    warnings,
    todayIso,
    scoutedAt,
    expiresAt,
  } = params;

  const stages = catalogEntryToScoutStages(catalogEntry, todayIso);
  const pseudoStages: ExamStage[] = stages.map((st, idx) => ({
    id: st.stageKey,
    track_id: "preview",
    title: st.title,
    stage_kind: st.stageKind,
    stage_date: st.stageDate ?? null,
    duration_minutes: st.durationMinutes,
    timer_mode: st.timerMode,
    gate_rules_json: "{}",
    order_index: idx,
  }));

  const textChunks: Array<{ text: string; sourceUrl: string; verified: boolean }> =
    extractedDocs
      .filter((d) => d.text.trim().length > 0)
      .map((d) => ({
        text: d.text,
        sourceUrl: d.finalUrl,
        verified: true,
      }));

  if (brochureText.trim()) {
    textChunks.push({
      text: brochureText.trim(),
      sourceUrl:
        extractedDocs[0]?.finalUrl ||
        urlsToCheck[0] ||
        "offline://brochure-text",
      verified: extractedDocs.length > 0,
    });
  }

  const futureDates: ScoutedDateEntry[] = [];
  let targetDate: string | null = null;
  let applicationDeadline: string | null = null;
  let detectedCorrectMarks: number | null = null;
  let detectedWrongPenalty: number | null = null;
  let detectedBlankPenalty: number | null = null;
  let detectedDurationMinutes: number | null = null;

  for (const chunk of textChunks) {
    const segments = splitClauseSegments(chunk.text);
    for (const seg of segments) {
      const lower = seg.toLowerCase();
      if (
        /\b(?:copyright|all\s+rights\s+reserved|last\s+updated|updated\s+on|posted\s+on|published\s+on|archived)\b/.test(
          lower
        ) &&
        !/\b(?:exam|application|registration|deadline|stage|prelim|mains|admit\s*card|result)\b/.test(
          lower
        )
      ) {
        continue;
      }

      const spans = extractDateSpans(seg).filter((s) => s.iso >= todayIso);
      if (spans.length === 0) continue;
      const picked = pickTargetDateFromSpans(seg, spans);
      if (!picked || picked < todayIso) continue;

      if (
        /\b(?:application_deadline|last\s*date\s*(?:to|for)?\s*(?:apply|submission|registr\w*|online\s+application)|application\s*(?:deadline|closes?|closing\s*date|end\s*date)|registration\s*(?:deadline|closes?|closing\s*date|end\s*date)|closing\s*date\s*(?:for|of)\s*(?:application|registration)|apply\s*(?:by|before|till|until))\b/.test(
          lower
        ) &&
        !/\b(?:opens?|starts?|begins?|commenc(?:e|es|ing))\b/.test(lower)
      ) {
        applicationDeadline = applicationDeadline ?? picked;
        futureDates.push({
          label: "Application Deadline",
          date: picked,
          stageKey: null,
          isApplicationDeadline: true,
          sourceUrl: chunk.sourceUrl,
          verified: chunk.verified,
        });
        continue;
      }

      const matchedStageIdx = matchStageIndexFromClause(seg, pseudoStages);
      if (matchedStageIdx !== null) {
        const st = stages[matchedStageIdx];
        if (st && !st.stageDate) {
          st.stageDate = picked;
        }
        futureDates.push({
          label: st ? `${st.title} Date` : `Stage ${matchedStageIdx + 1} Date`,
          date: picked,
          stageKey: st?.stageKey ?? `stage-${matchedStageIdx + 1}`,
          isApplicationDeadline: false,
          sourceUrl: chunk.sourceUrl,
          verified: chunk.verified,
        });
        if (!targetDate && matchedStageIdx === 0) {
          targetDate = picked;
        }
        continue;
      }

      if (
        /\b(?:target_date|exam(?:ination)?\s*date|date\s+of\s+exam(?:ination)?|test\s*date|official\s+exam\s+date|revised\s+(?:exam|test)\s+date|will\s+be\s+(?:held|conducted)\s+on|scheduled\s+(?:to\s+be\s+held\s+)?on|rescheduled\s+(?:to|for|on)|postponed\s+(?:to|until))\b/.test(
          lower
        )
      ) {
        targetDate = targetDate ?? picked;
        futureDates.push({
          label: "Exam Date",
          date: picked,
          stageKey: stages[0]?.stageKey ?? null,
          isApplicationDeadline: false,
          sourceUrl: chunk.sourceUrl,
          verified: chunk.verified,
        });
        continue;
      }

      let milestoneLabel = "Important Date";
      if (/\badmit\s*card|hall\s*ticket|call\s*letter\b/.test(lower)) {
        milestoneLabel = "Admit Card Release";
      } else if (/\b(?:application|registration)\s+(?:opens?|starts?|begins?)\b/.test(lower)) {
        milestoneLabel = "Registration Opens";
      } else if (/\bresult|scorecard|merit\s*list\b/.test(lower)) {
        milestoneLabel = "Result Announcement";
      } else if (/\banswer\s*key\b/.test(lower)) {
        milestoneLabel = "Answer Key";
      } else if (/\bcounselling|counseling|interview\b/.test(lower)) {
        milestoneLabel = "Counselling / Interview";
      }

      futureDates.push({
        label: milestoneLabel,
        date: picked,
        stageKey: null,
        isApplicationDeadline: false,
        sourceUrl: chunk.sourceUrl,
        verified: chunk.verified,
      });
    }

    const dur = extractDurationMinutesFromText(chunk.text);
    if (dur !== null && detectedDurationMinutes === null) {
      detectedDurationMinutes = dur;
    }

    const candidateFields = extractCandidatesFromText({
      text: chunk.text,
      sourceUrl: chunk.sourceUrl,
      stages: pseudoStages,
      existingConfig: {},
      fallbackCorrectMarks:
        stages[0]?.sections[0]?.correctMarks ?? 1,
    });
    for (const cand of candidateFields) {
      if (cand.detected_field === "correct_marks" && detectedCorrectMarks === null) {
        detectedCorrectMarks = toFiniteNumber(cand.new_value);
      } else if (cand.detected_field === "wrong_penalty" && detectedWrongPenalty === null) {
        detectedWrongPenalty = toFiniteNumber(cand.new_value);
      } else if (
        (cand.detected_field === "blank_penalty" ||
          cand.detected_field === "unanswered_penalty") &&
        detectedBlankPenalty === null
      ) {
        detectedBlankPenalty = toFiniteNumber(cand.new_value);
      }
    }
  }

  if (!targetDate) {
    const firstStageDate = stages.find((s) => s.stageDate && s.stageDate >= todayIso)?.stageDate;
    const firstNonDeadlineDate = futureDates.find((d) => !d.isApplicationDeadline)?.date;
    targetDate = firstStageDate ?? firstNonDeadlineDate ?? null;
  }

  if (stages.length > 0) {
    if (targetDate && !stages[0].stageDate) {
      stages[0].stageDate = targetDate;
    }
    if (
      catalogEntry === null &&
      (detectedCorrectMarks !== null ||
        detectedWrongPenalty !== null ||
        detectedBlankPenalty !== null)
    ) {
      for (const st of stages) {
        for (const sec of st.sections) {
          const isObj = sec.modalities.some((m) => OBJECTIVE_MODALITIES.has(m));
          if (!isObj) continue;
          const hasSubjective = sec.modalities.some((m) =>
            SUBJECTIVE_PENALTY_EXEMPT_MODALITIES.has(m)
          );
          if (detectedCorrectMarks !== null) {
            sec.correctMarks = detectedCorrectMarks;
          }
          if (!hasSubjective) {
            if (detectedWrongPenalty !== null) {
              sec.wrongPenalty = detectedWrongPenalty;
            }
            if (detectedBlankPenalty !== null) {
              sec.blankPenalty = detectedBlankPenalty;
            }
          }
        }
      }
    }
  } else if (
    detectedCorrectMarks !== null ||
    detectedWrongPenalty !== null ||
    detectedBlankPenalty !== null ||
    detectedDurationMinutes !== null ||
    targetDate !== null
  ) {
    stages.push({
      stageKey: "stage-1",
      title: `${examName} Exam Pattern`,
      stageKind: "objective",
      timerMode: "combined",
      durationMinutes: detectedDurationMinutes,
      stageDate: targetDate,
      shortlistRatio: null,
      qualifyingMinPercent: null,
      sections: [
        {
          sectionKey: "core",
          title: "Core Assessment",
          modalities: ["mcq_single"],
          questionCount: null,
          marksWeight: null,
          sectionDurationMinutes: null,
          correctMarks: detectedCorrectMarks ?? 1,
          wrongPenalty: detectedWrongPenalty ?? 0,
          blankPenalty: detectedBlankPenalty ?? 0,
        },
      ],
    });
  }

  const dedupedDates: ScoutedDateEntry[] = [];
  const seenDateKeys = new Set<string>();
  for (const d of futureDates) {
    if (d.date < todayIso) continue;
    const key = `${d.date}::${d.label.toLowerCase()}`;
    if (seenDateKeys.has(key)) continue;
    seenDateKeys.add(key);
    dedupedDates.push(d);
  }
  dedupedDates.sort((a, b) => a.date.localeCompare(b.date));

  const extractedLinks: ScoutedPaperLink[] = [];
  for (const doc of extractedDocs) {
    if (doc.contentType === "pdf" && isValidHttpUrlString(doc.finalUrl)) {
      extractedLinks.push({
        title: doc.title || "Official PDF Document",
        url: doc.finalUrl,
        kind: inferPaperLinkKind(doc.title, doc.finalUrl),
        year: extractYearFromText(`${doc.title} ${doc.finalUrl}`),
        accessStatus: "public",
      });
    }
    for (const link of doc.links) {
      const converted = toPaperLinkFromUrlLink(link);
      if (converted) extractedLinks.push(converted);
    }
  }

  const paperLinks = mergePaperLinks(extractedLinks);
  const officialUrls = Array.from(
    new Set(
      [
        ...extractedDocs.map((d) => d.finalUrl),
        ...urlsToCheck,
        ...(catalogEntry?.official_urls ?? []),
      ].filter((u) => isValidHttpUrlString(u))
    )
  );

  const groundingSources: Array<{ title?: string; url: string }> = [];
  const seenGrounding = new Set<string>();
  for (const doc of extractedDocs) {
    if (!isValidHttpUrlString(doc.finalUrl) || seenGrounding.has(doc.finalUrl)) {
      continue;
    }
    seenGrounding.add(doc.finalUrl);
    groundingSources.push({ title: doc.title, url: doc.finalUrl });
  }

  const detectedNotes: string[] = [];
  if (catalogEntry?.objective_statement) {
    detectedNotes.push(catalogEntry.objective_statement);
  }
  if (detectedBlankPenalty !== null && detectedBlankPenalty > 0) {
    detectedNotes.push(
      `Blank/unanswered penalty detected: -${detectedBlankPenalty} per skipped question.`
    );
  }
  if (detectedWrongPenalty !== null) {
    detectedNotes.push(
      detectedWrongPenalty === 0
        ? "No negative marking for incorrect responses."
        : `Negative marking detected: -${detectedWrongPenalty} per wrong answer.`
    );
  }

  let portalStatus: ExamScoutBundle["portalStatus"];
  if (urlsToCheck.length === 0) {
    portalStatus = "offline_brochure_only";
  } else if (succeededUrlCount === 0) {
    portalStatus = "portal_unreachable";
  } else {
    portalStatus = "ok";
  }

  return {
    cacheKey,
    examName,
    catalogSlug: catalogEntry?.slug ?? catalogSlug,
    conductingBody: catalogEntry?.conducting_body ?? null,
    targetDate,
    applicationDeadline,
    examCycleSummary: catalogEntry?.typical_cycle ?? null,
    dates: dedupedDates,
    officialUrls,
    paperLinks,
    stages,
    detectedNotes,
    groundingSources,
    extractionDiagnostics,
    portalStatus,
    fromCache: false,
    scoutedAt,
    expiresAt,
    warnings,
  };
}

function extractGeminiResponseTextSafe(
  res: Awaited<ReturnType<GoogleGenAI["models"]["generateContent"]>>
): string {
  const parts = res.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts) && parts.length > 0) {
    const visible = parts
      .filter(
        (p) =>
          p &&
          p.thought !== true &&
          typeof (p as { text?: unknown }).text === "string"
      )
      .map((p) => (p as { text: string }).text)
      .join("")
      .trim();
    if (visible) return visible;
  }
  try {
    return (res.text || "").trim();
  } catch {
    return "";
  }
}

function extractGroundingSourcesFromResponse(
  res: Awaited<ReturnType<GoogleGenAI["models"]["generateContent"]>>
): Array<{ title?: string; url: string }> {
  const out: Array<{ title?: string; url: string }> = [];
  const seen = new Set<string>();
  const cand = res.candidates?.[0];

  const chunks = cand?.groundingMetadata?.groundingChunks ?? [];
  for (const ch of chunks) {
    const uri = ch.web?.uri || ch.retrievedContext?.uri;
    if (!isValidHttpUrlString(uri) || seen.has(uri)) continue;
    seen.add(uri);
    const title = ch.web?.title || ch.retrievedContext?.title;
    out.push({
      ...(title ? { title: title.trim() } : {}),
      url: uri.trim(),
    });
  }

  const urlMeta = cand?.urlContextMetadata?.urlMetadata ?? [];
  for (const m of urlMeta) {
    const uri = m.retrievedUrl;
    if (!isValidHttpUrlString(uri) || seen.has(uri)) continue;
    seen.add(uri);
    out.push({ url: uri.trim() });
  }

  return out;
}

const SCOUT_BUNDLE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    conductingBody: { type: Type.STRING },
    targetDate: { type: Type.STRING },
    applicationDeadline: { type: Type.STRING },
    examCycleSummary: { type: Type.STRING },
    dates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          date: { type: Type.STRING },
          stageKey: { type: Type.STRING },
          isApplicationDeadline: { type: Type.BOOLEAN },
          sourceUrl: { type: Type.STRING },
          verified: { type: Type.BOOLEAN },
        },
        required: ["label", "date", "verified"],
      },
    },
    officialUrls: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    paperLinks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          url: { type: Type.STRING },
          kind: { type: Type.STRING },
          year: { type: Type.NUMBER },
          accessStatus: { type: Type.STRING },
        },
        required: ["title", "url", "kind", "accessStatus"],
      },
    },
    stages: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          stageKey: { type: Type.STRING },
          title: { type: Type.STRING },
          stageKind: { type: Type.STRING },
          timerMode: { type: Type.STRING },
          durationMinutes: { type: Type.NUMBER },
          stageDate: { type: Type.STRING },
          shortlistRatio: { type: Type.NUMBER },
          qualifyingMinPercent: { type: Type.NUMBER },
          sections: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                sectionKey: { type: Type.STRING },
                title: { type: Type.STRING },
                modalities: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                questionCount: { type: Type.NUMBER },
                marksWeight: { type: Type.NUMBER },
                sectionDurationMinutes: { type: Type.NUMBER },
                correctMarks: { type: Type.NUMBER },
                wrongPenalty: { type: Type.NUMBER },
                blankPenalty: { type: Type.NUMBER },
                isQualifyingOnly: { type: Type.BOOLEAN },
                sectionalCutoff: { type: Type.NUMBER },
                syllabusExcerpt: { type: Type.STRING },
              },
              required: ["sectionKey", "title", "correctMarks", "wrongPenalty", "blankPenalty"],
            },
          },
        },
        required: ["stageKey", "title", "stageKind", "timerMode", "sections"],
      },
    },
    detectedNotes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
  },
  required: ["dates", "officialUrls", "paperLinks", "stages", "detectedNotes"],
};

function sanitizeAiScoutBundle(params: {
  rawJson: Record<string, unknown>;
  baseline: ExamScoutBundle;
  aiGroundingSources: Array<{ title?: string; url: string }>;
  todayIso: string;
}): ExamScoutBundle {
  const { rawJson, baseline, aiGroundingSources, todayIso } = params;

  const conductingBody =
    typeof rawJson.conductingBody === "string" && rawJson.conductingBody.trim()
      ? rawJson.conductingBody.trim()
      : baseline.conductingBody ?? null;

  const examCycleSummary =
    typeof rawJson.examCycleSummary === "string" && rawJson.examCycleSummary.trim()
      ? rawJson.examCycleSummary.trim()
      : baseline.examCycleSummary ?? null;

  let targetDate =
    normalizeFutureIsoDate(rawJson.targetDate, todayIso) ?? baseline.targetDate;
  const applicationDeadline =
    normalizeFutureIsoDate(rawJson.applicationDeadline, todayIso) ??
    baseline.applicationDeadline;

  const rawDates = Array.isArray(rawJson.dates) ? rawJson.dates : [];
  const sanitizedDates: ScoutedDateEntry[] = [];
  const seenDateKeys = new Set<string>();

  for (const item of rawDates) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const iso = normalizeFutureIsoDate(rec.date, todayIso);
    if (!iso) continue;
    const label =
      typeof rec.label === "string" && rec.label.trim()
        ? rec.label.trim().slice(0, 120)
        : "Important Date";
    const key = `${iso}::${label.toLowerCase()}`;
    if (seenDateKeys.has(key)) continue;
    seenDateKeys.add(key);
    sanitizedDates.push({
      label,
      date: iso,
      stageKey:
        typeof rec.stageKey === "string" && rec.stageKey.trim()
          ? rec.stageKey.trim()
          : null,
      isApplicationDeadline: Boolean(rec.isApplicationDeadline),
      sourceUrl: isValidHttpUrlString(rec.sourceUrl) ? rec.sourceUrl.trim() : null,
      verified: Boolean(rec.verified),
    });
  }

  for (const baseDate of baseline.dates) {
    if (baseDate.date < todayIso) continue;
    const key = `${baseDate.date}::${baseDate.label.toLowerCase()}`;
    if (!seenDateKeys.has(key)) {
      seenDateKeys.add(key);
      sanitizedDates.push(baseDate);
    }
  }
  sanitizedDates.sort((a, b) => a.date.localeCompare(b.date));

  const rawStages = Array.isArray(rawJson.stages) ? rawJson.stages : [];
  const parsedStages: ScoutedStagePattern[] = [];

  for (let i = 0; i < rawStages.length; i++) {
    const item = rawStages[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title =
      typeof rec.title === "string" && rec.title.trim()
        ? rec.title.trim()
        : `Stage ${i + 1}`;
    const stageKey =
      typeof rec.stageKey === "string" && rec.stageKey.trim()
        ? rec.stageKey.trim()
        : `stage-${i + 1}`;
    const stageKind =
      typeof rec.stageKind === "string" &&
      VALID_SCOUT_STAGE_KINDS.has(rec.stageKind as StageKind)
        ? (rec.stageKind as StageKind)
        : "objective";
    const timerMode =
      typeof rec.timerMode === "string" &&
      VALID_SCOUT_TIMER_MODES.has(rec.timerMode as TimerMode)
        ? (rec.timerMode as TimerMode)
        : "combined";

    const rawSections = Array.isArray(rec.sections) ? rec.sections : [];
    const sections: ScoutedStagePattern["sections"] = [];
    for (let sIdx = 0; sIdx < rawSections.length; sIdx++) {
      const sec = rawSections[sIdx];
      if (!sec || typeof sec !== "object") continue;
      const sRec = sec as Record<string, unknown>;
      const rawMods = Array.isArray(sRec.modalities) ? sRec.modalities : [];
      const modalities = rawMods.filter(
        (m): m is QuestionModality =>
          typeof m === "string" &&
          VALID_SCOUT_MODALITIES.has(m as QuestionModality)
      );
      const resolvedModalities: QuestionModality[] =
        modalities.length > 0 ? modalities : ["mcq_single"];
      const hasSubjective = resolvedModalities.some((m) =>
        SUBJECTIVE_PENALTY_EXEMPT_MODALITIES.has(m)
      );
      sections.push({
        sectionKey:
          typeof sRec.sectionKey === "string" && sRec.sectionKey.trim()
            ? sRec.sectionKey.trim()
            : `section-${sIdx + 1}`,
        title:
          typeof sRec.title === "string" && sRec.title.trim()
            ? sRec.title.trim()
            : `Section ${sIdx + 1}`,
        modalities: resolvedModalities,
        questionCount: toFiniteNumber(sRec.questionCount),
        marksWeight: toFiniteNumber(sRec.marksWeight),
        sectionDurationMinutes: toFiniteNumber(sRec.sectionDurationMinutes),
        correctMarks: Math.max(0.1, toFiniteNumber(sRec.correctMarks) ?? 1),
        wrongPenalty: hasSubjective
          ? 0
          : Math.max(0, toFiniteNumber(sRec.wrongPenalty) ?? 0),
        blankPenalty: hasSubjective
          ? 0
          : Math.max(0, toFiniteNumber(sRec.blankPenalty) ?? 0),
        isQualifyingOnly: Boolean(sRec.isQualifyingOnly),
        sectionalCutoff: toFiniteNumber(sRec.sectionalCutoff),
        syllabusExcerpt:
          typeof sRec.syllabusExcerpt === "string" && sRec.syllabusExcerpt.trim()
            ? sRec.syllabusExcerpt.trim()
            : undefined,
      });
    }

    if (sections.length === 0) continue;

    parsedStages.push({
      stageKey,
      title,
      stageKind,
      timerMode,
      durationMinutes: toFiniteNumber(rec.durationMinutes),
      stageDate: normalizeFutureIsoDate(rec.stageDate, todayIso),
      shortlistRatio: toFiniteNumber(rec.shortlistRatio),
      qualifyingMinPercent: toFiniteNumber(rec.qualifyingMinPercent),
      sections,
    });
  }

  const finalStages =
    parsedStages.length > 0 ? parsedStages : baseline.stages;

  if (!targetDate) {
    targetDate =
      finalStages.find((s) => s.stageDate && s.stageDate >= todayIso)?.stageDate ??
      sanitizedDates.find((d) => !d.isApplicationDeadline)?.date ??
      null;
  }

  const aiPaperLinks: ScoutedPaperLink[] = [];
  if (Array.isArray(rawJson.paperLinks)) {
    for (const item of rawJson.paperLinks) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (!isValidHttpUrlString(rec.url)) continue;
      const title =
        typeof rec.title === "string" && rec.title.trim()
          ? rec.title.trim()
          : rec.url;
      aiPaperLinks.push({
        title,
        url: rec.url.trim(),
        kind:
          typeof rec.kind === "string" &&
          VALID_PAPER_LINK_KINDS.has(rec.kind as ScoutedPaperLink["kind"])
            ? (rec.kind as ScoutedPaperLink["kind"])
            : inferPaperLinkKind(title, rec.url),
        year: toFiniteNumber(rec.year),
        accessStatus:
          typeof rec.accessStatus === "string" &&
          VALID_ACCESS_STATUSES.has(
            rec.accessStatus as ScoutedPaperLink["accessStatus"]
          )
            ? (rec.accessStatus as ScoutedPaperLink["accessStatus"])
            : inferPaperLinkAccessStatus(title, rec.url),
      });
    }
  }

  const paperLinks = mergePaperLinks(aiPaperLinks, baseline.paperLinks);

  const aiOfficialUrls = Array.isArray(rawJson.officialUrls)
    ? rawJson.officialUrls.filter((u): u is string => isValidHttpUrlString(u))
    : [];
  const officialUrls = Array.from(
    new Set([...aiOfficialUrls, ...baseline.officialUrls])
  );

  const aiNotes = Array.isArray(rawJson.detectedNotes)
    ? rawJson.detectedNotes
        .filter((n): n is string => typeof n === "string" && n.trim().length > 0)
        .map((n) => n.trim())
    : [];
  const detectedNotes = Array.from(
    new Set([...aiNotes, ...baseline.detectedNotes])
  ).slice(0, 12);

  const groundingSources: Array<{ title?: string; url: string }> = [];
  const seenGrounding = new Set<string>();
  for (const src of [...aiGroundingSources, ...baseline.groundingSources]) {
    if (!isValidHttpUrlString(src.url) || seenGrounding.has(src.url)) continue;
    seenGrounding.add(src.url);
    groundingSources.push(src);
  }

  return {
    ...baseline,
    conductingBody,
    targetDate,
    applicationDeadline,
    examCycleSummary,
    dates: sanitizedDates,
    officialUrls,
    paperLinks,
    stages: finalStages,
    detectedNotes,
    groundingSources,
    portalStatus: "grounded",
    fromCache: false,
  };
}

/**
 * 2-Pass Grounded Official Exam Scout with 7-day SQLite caching and deterministic offline fallback.
 */
export async function scoutExamBlueprintBundle(
  params: ScoutExamBlueprintBundleParams
): Promise<ExamScoutBundle> {
  const cleanSlug = params.catalogSlug?.trim() || null;
  const catalogEntry = cleanSlug ? getExamCatalogEntryBySlug(cleanSlug) : null;
  const examName = (params.examName || catalogEntry?.name || "").trim();
  if (!examName) {
    throw new Error("examName is required for exam scouting.");
  }

  const todayIso = normalizeNowIsoDate(params.nowDate);
  const scoutedAt = nowIso();
  const expiresAt = new Date(Date.now() + SCOUT_CACHE_TTL_MS).toISOString();

  const rawUrls =
    params.officialUrls !== undefined
      ? params.officialUrls
      : catalogEntry?.official_urls ?? [];

  const urlsToCheck: string[] = [];
  const seenUrls = new Set<string>();
  for (const u of rawUrls) {
    if (typeof u !== "string") continue;
    const trimmed = u.trim();
    if (!trimmed || seenUrls.has(trimmed)) continue;
    seenUrls.add(trimmed);
    urlsToCheck.push(trimmed);
    if (urlsToCheck.length >= MAX_URLS_PER_RUN) break;
  }

  const cacheKey = buildScoutCacheKey(cleanSlug || examName, urlsToCheck);
  const db = await getDbClient();

  if (!params.forceRefresh) {
    const cachedRow = await db.queryOne<{
      payload_json: string;
      expires_at: string;
    }>(
      `SELECT payload_json, expires_at
         FROM exam_scout_cache
         WHERE cache_key = ?`,
      [cacheKey]
    );

    if (cachedRow && cachedRow.expires_at > scoutedAt) {
      try {
        const parsed = JSON.parse(cachedRow.payload_json) as ExamScoutBundle;
        const warningsText = Array.isArray(parsed?.warnings)
          ? parsed.warnings.join("\n")
          : "";
        const hasPoisonedLegacyWarning =
          /"error"\s*:|RESOURCE_EXHAUSTED|No selectable text was found/i.test(
            warningsText
          );
        if (
          parsed &&
          typeof parsed === "object" &&
          parsed.examName &&
          Array.isArray(parsed.extractionDiagnostics) &&
          !hasPoisonedLegacyWarning
        ) {
          return {
            ...parsed,
            cacheKey,
            portalStatus: "cached",
            fromCache: true,
          };
        }
      } catch {
        // Ignore corrupt cache payload and refresh cleanly
      }
    }
  }

  const warnings: string[] = [];
  const extractedDocs: ExtractedUrlDocument[] = [];
  const extractionDiagnostics: ScoutExtractionDiagnostic[] = [];
  let succeededUrlCount = 0;
  const scoutDeadlineMs = Date.now() + 45_000;

  for (const url of urlsToCheck) {
    const remainingMs = scoutDeadlineMs - Date.now();
    if (remainingMs < 3_000) {
      const budgetMsg =
        "Skipped remaining portal checks to stay within request timeout budget";
      if (!warnings.includes(budgetMsg)) warnings.push(budgetMsg);
      extractionDiagnostics.push({
        url,
        kind: /\.pdf(?:$|\?)/i.test(url) ? "pdf" : "html",
        charCount: 0,
        ocrUsed: false,
        ocrModel: null,
        warning: budgetMsg,
      });
      continue;
    }
    try {
      const doc = await extractCleanUrlDocument(url, {
        fetchImpl: params.fetchImpl,
        pdfExtractor: params.pdfExtractor,
        pdfOcrExtractor: params.pdfOcrExtractor,
        timeoutMs: Math.min(12_000, remainingMs),
        useOcr: params.pdfOcrExtractor ? true : params.useAi !== false,
        aiClientFactory:
          params.useAi !== false ? params.aiClientFactory : undefined,
      });
      succeededUrlCount += 1;
      extractedDocs.push(doc);
      extractionDiagnostics.push({
        url: doc.finalUrl || url,
        kind: doc.contentType,
        charCount: doc.text.length,
        ocrUsed: doc.ocrUsed ?? false,
        ocrModel: doc.ocrModel ?? null,
        warning: doc.warning ?? null,
      });
      if (doc.warning && !warnings.includes(doc.warning)) {
        warnings.push(doc.warning);
      }
    } catch (err) {
      const isTimeout =
        (err instanceof Error ||
          (typeof err === "object" && err !== null && "name" in err)) &&
        ((err as { name?: string }).name === "TimeoutError" ||
          (err as { name?: string }).name === "AbortError");
      const msg = isTimeout
        ? "Request timed out after 12s"
        : err instanceof Error
          ? err.message
          : "Portal request failed";
      warnings.push(`Could not reach ${url}: ${msg}`);
      extractionDiagnostics.push({
        url,
        kind: /\.pdf(?:$|\?)/i.test(url) ? "pdf" : "html",
        charCount: 0,
        ocrUsed: false,
        ocrModel: null,
        warning: msg,
      });
    }
  }

  const cleanBrochureText = (params.brochureText || "").trim();
  if (cleanBrochureText) {
    extractionDiagnostics.push({
      url: "offline://brochure-text",
      kind: "brochure",
      charCount: cleanBrochureText.length,
      ocrUsed: false,
      ocrModel: null,
      warning: null,
    });
  }

  const baseline = buildDeterministicScoutBundle({
    cacheKey,
    examName,
    catalogSlug: cleanSlug,
    catalogEntry,
    urlsToCheck,
    extractedDocs,
    extractionDiagnostics,
    brochureText: cleanBrochureText,
    succeededUrlCount,
    warnings,
    todayIso,
    scoutedAt,
    expiresAt,
  });
  let bundle: ExamScoutBundle = baseline;

  const [resolvedGemini, rawActiveProvider] = await Promise.all([
    resolveGeminiApiKey(),
    getSetting("ai_provider"),
  ]);
  const geminiKey = resolvedGemini?.apiKey || "";
  const activeProvider = (rawActiveProvider || "gemini").trim();
  const canRunAi =
    params.useAi !== false &&
    (Boolean(params.aiClientFactory) ||
      ((await hasConfiguredApiKey()) &&
        Boolean(geminiKey) &&
        activeProvider === "gemini"));

  let aiFailed = false;

  if (canRunAi) {
    const remainingForAiMs = scoutDeadlineMs - Date.now();
    if (remainingForAiMs < 4_000) {
      aiFailed = true;
      const budgetWarning =
        "AI grounding skipped due to portal latency — kept deterministic scout rules";
      if (!bundle.warnings.includes(budgetWarning)) {
        bundle.warnings.push(budgetWarning);
      }
    } else try {
      const withDeadline = async <T,>(
        promise: Promise<T>,
        label: string
      ): Promise<T> => {
        const ms = Math.max(2_000, Math.min(18_000, scoutDeadlineMs - Date.now()));
        let timerId: ReturnType<typeof setTimeout> | null = null;
        try {
          return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
              timerId = setTimeout(
                () =>
                  reject(
                    Object.assign(
                      new Error(`${label} timed out after ${Math.round(ms / 1000)}s`),
                      { name: "TimeoutError" }
                    )
                  ),
                ms
              );
            }),
          ]);
        } finally {
          if (timerId !== null) clearTimeout(timerId);
        }
      };

      const ai = params.aiClientFactory
        ? params.aiClientFactory(geminiKey || "test-gemini-key")
        : new GoogleGenAI({
            apiKey: geminiKey,
            httpOptions: { retryOptions: { attempts: 1 } },
          });

      const generateWithQuotaFallback = async (
        buildRequest: (
          model: string
        ) => Parameters<GoogleGenAI["models"]["generateContent"]>[0],
        label: string
      ) => {
        try {
          return await withDeadline(
            ai.models.generateContent(buildRequest(FAST_GEMINI_MODEL)),
            label
          );
        } catch (primaryErr) {
          if (!isGeminiQuotaError(primaryErr)) {
            throw primaryErr;
          }
          return await withDeadline(
            ai.models.generateContent(buildRequest(FALLBACK_GEMINI_MODEL)),
            label
          );
        }
      };

      const docContext = extractedDocs
        .map(
          (doc, idx) =>
            `[Extracted Source ${idx + 1}: ${doc.finalUrl} (${doc.contentType})]\nTitle: ${doc.title}\nLinks: ${JSON.stringify(doc.links.slice(0, 12))}\nContent:\n${doc.text.slice(0, 6000)}`
        )
        .join("\n\n---\n\n");

      const pass1Prompt = [
        `Today's Date (UTC): ${todayIso}`,
        `Exam Name: ${examName}`,
        catalogEntry
          ? `Catalog Baseline: conductingBody="${catalogEntry.conducting_body}", typicalCycle="${catalogEntry.typical_cycle ?? ""}", officialUrls=${JSON.stringify(catalogEntry.official_urls)}, stages=${JSON.stringify(catalogEntry.stages.map((s) => ({ key: s.stage_key, title: s.title, kind: s.stage_kind, timer: s.timer_mode, duration: s.duration_minutes })))}`
          : "",
        urlsToCheck.length > 0
          ? `Official URLs to verify: ${urlsToCheck.join(", ")}`
          : "",
        docContext ? `Pre-extracted portal documents:\n${docContext}` : "",
        cleanBrochureText
          ? `User-provided brochure/notice excerpt:\n${cleanBrochureText.slice(0, 6000)}`
          : "",
        `Instructions:
1. Search live official portals and verify ONLY upcoming future official dates strictly >= ${todayIso}. Discard outdated past-cycle dates.
2. Identify the primary target exam date and application/registration deadline (>= ${todayIso}).
3. Find official notification PDF, information brochure PDF, syllabus PDF, and past/sample paper links, labeling accessStatus as "public", "login_required", or "unverified".
4. Extract exact exam pattern: stages, timer modes, section counts/marks, durations, and marking rules INCLUDING blank/unanswered penalties alongside correct marks and wrong penalties.`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const pass1Res = await generateWithQuotaFallback((model) => ({
        model,
        contents: [{ role: "user", parts: [{ text: pass1Prompt }] }],
        config: {
          systemInstruction:
            "You are an Official Exam Grounding Scout. Use Google Search and URL Context to verify live upcoming official exam schedules (>= today's date), notification/brochure PDFs, pattern/timer/marking rules (including blank/unanswered penalties), and past/sample paper accessibility.",
          httpOptions: { retryOptions: { attempts: 1 } },
          tools: [{ googleSearch: {} }, { urlContext: {} }],
          temperature: 0.2,
          maxOutputTokens: 2500,
        },
      }), "AI grounding pass 1");

      const pass1Brief = extractGeminiResponseTextSafe(pass1Res);
      const aiGroundingSources = extractGroundingSourcesFromResponse(pass1Res);

      if (pass1Brief || aiGroundingSources.length > 0) {
        const pass2Prompt = [
          `Today's Date (strictly filter all dates >= ${todayIso}): ${todayIso}`,
          `Exam Name: ${examName}`,
          `Pass 1 Grounded Brief:\n${pass1Brief.slice(0, 10_000)}`,
          aiGroundingSources.length > 0
            ? `Grounded Citation URLs:\n${JSON.stringify(aiGroundingSources)}`
            : "",
          docContext
            ? `Pre-extracted Official PDF/HTML Context:\n${docContext.slice(0, 8000)}`
            : "",
          baseline.stages.length > 0
            ? `Baseline Stages:\n${JSON.stringify(baseline.stages)}`
            : "",
          `Return strictly valid JSON matching the schema. Every date in dates[], targetDate, applicationDeadline, and stages[].stageDate MUST be YYYY-MM-DD >= ${todayIso} (or omitted/null if no future date is verified). Include blankPenalty explicitly in every section.`,
        ]
          .filter(Boolean)
          .join("\n\n");

        const pass2Res = await generateWithQuotaFallback((model) => ({
          model,
          contents: [{ role: "user", parts: [{ text: pass2Prompt }] }],
          config: {
            systemInstruction:
              "Structure the grounded official exam brief and extracted documents into exact ExamScoutBundle JSON. Never invent past dates before today.",
            httpOptions: { retryOptions: { attempts: 1 } },
            ...(model === FAST_GEMINI_MODEL
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            temperature: 0.1,
            maxOutputTokens: 3500,
            responseMimeType: "application/json",
            responseSchema: SCOUT_BUNDLE_RESPONSE_SCHEMA,
          },
        }), "AI grounding pass 2");

        const pass2Raw = extractGeminiResponseTextSafe(pass2Res);
        if (pass2Raw) {
          const parsedJson = JSON.parse(pass2Raw) as Record<string, unknown>;
          bundle = sanitizeAiScoutBundle({
            rawJson: parsedJson,
            baseline,
            aiGroundingSources,
            todayIso,
          });
        }
      }
    } catch (err) {
      aiFailed = true;
      const cleanWarning = formatCleanGeminiWarning(
        err,
        catalogEntry
          ? "Gemini API quota reached — kept verified catalog rules intact"
          : "AI grounding unavailable — kept deterministic scout rules"
      );
      if (!bundle.warnings.includes(cleanWarning)) {
        bundle.warnings.push(cleanWarning);
      }
    }
  }

  const isUsefulResult =
    bundle.portalStatus === "grounded" ||
    bundle.portalStatus === "ok" ||
    (bundle.portalStatus === "offline_brochure_only" &&
      (Boolean(cleanBrochureText) ||
        bundle.dates.length > 0 ||
        bundle.paperLinks.length > 0 ||
        bundle.stages.length > 0));

  if (isUsefulResult && !aiFailed) {
    await db.execute(
      `INSERT INTO exam_scout_cache (
        cache_key, exam_name, payload_json, sources_json, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        exam_name = excluded.exam_name,
        payload_json = excluded.payload_json,
        sources_json = excluded.sources_json,
        created_at = excluded.created_at,
        expires_at = excluded.expires_at`,
      [
        cacheKey,
        examName,
        JSON.stringify(bundle),
        JSON.stringify(bundle.groundingSources),
        scoutedAt,
        expiresAt,
      ]
    );
  }

  return bundle;
}
