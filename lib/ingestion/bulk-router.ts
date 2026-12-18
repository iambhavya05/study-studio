import path from "node:path";
import fs from "node:fs";
import { GoogleGenAI } from "@google/genai";
import {
  createSourceWithChunks,
  createSubject,
  getProviderKeySettingName,
  getSetting,
  getSubject,
  listSubjects,
  LOCAL_GUEST_USER_ID,
  newId,
  nowIso,
} from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { getDbUserScope } from "@/lib/auth/session";
import {
  AI_PROVIDERS,
  isValidAIProvider,
  normalizeDeprecatedGeminiModel,
  type AIProviderId,
} from "@/lib/ai/models";
import { DOMAIN_MAP, isValidDomain } from "@/lib/domains";
import { chunkMarkdown } from "@/lib/ingestion/chunker";
import {
  assertSafeExternalUrl,
  attachChunkMediaTimestamps,
  extractWebsiteToMarkdown,
  extractYoutubeToMarkdown,
  MAX_DOC_UPLOAD_BYTES,
  saveUploadedFile,
} from "@/lib/ingestion/extractors";
import { extractPdfMediaAssets } from "@/lib/media/pdf-extractor";
import { deleteMediaAssetsByMaterial, updateMediaAsset } from "@/lib/media/store";
import { addObjectiveItem } from "@/lib/objectives-store";
import { processPdfBuffer } from "@/lib/pdf/devanagari-processor";
import { buildYoutubeWatchUrl, extractYoutubeVideoId } from "@/lib/youtube";
import { upsertVideoWatchProgress } from "@/lib/youtube-store";
import {
  classifyCaTheme,
  extractDateFromText,
  inferPublicationFromText,
  inferPublicationFromUrl,
} from "@/lib/current-affairs/extractor";
import {
  linkEntryToIssueThread,
  todayIsoDate,
} from "@/lib/current-affairs/calendar";
import type { Chunk, DomainCategory, Subject } from "@/lib/types";
import type { PdfProcessChunk } from "@/types/study-studio-v4";
import type {
  BulkLinkItem,
  BulkLinkSourceType,
  BulkLinkStatus,
  MediaAsset,
} from "@/types/study-studio-v5";

const MAX_REDIRECT_HOPS = 3;
const METADATA_FETCH_TIMEOUT_MS = 5_000;
const METADATA_HTML_MAX_BYTES = 128 * 1024; // 128 KB
const METADATA_CONCURRENCY = 4;
const PDF_DOWNLOAD_TIMEOUT_MS = 25_000;
const AI_CLASSIFY_TIMEOUT_MS = 15_000;
const MAX_URLS_PER_PASTE = 100;

const TRACKING_QUERY_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "ref_src",
  "ref_url",
  "_hsenc",
  "_hsmi",
  "si",
  "spm",
]);

const OTHER_FILE_EXTENSIONS = new Set([
  ".doc",
  ".docx",
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".json",
  ".xml",
  ".ppt",
  ".pptx",
  ".xls",
  ".xlsx",
  ".rtf",
  ".zip",
  ".tar",
  ".gz",
]);

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "can",
  "com",
  "course",
  "doc",
  "docs",
  "edu",
  "for",
  "from",
  "guide",
  "how",
  "html",
  "http",
  "https",
  "in",
  "index",
  "info",
  "into",
  "is",
  "it",
  "learn",
  "learning",
  "lecture",
  "link",
  "master",
  "net",
  "notes",
  "of",
  "on",
  "or",
  "org",
  "overview",
  "page",
  "part",
  "pdf",
  "php",
  "study",
  "that",
  "the",
  "this",
  "to",
  "tutorial",
  "understand",
  "understanding",
  "video",
  "watch",
  "web",
  "what",
  "with",
  "www",
  "youtube",
  "youtu",
]);

const DOMAIN_HINTS: Record<DomainCategory, string[]> = {
  medical: [
    "medical",
    "medicine",
    "anatomy",
    "physiology",
    "pathology",
    "pharmacology",
    "biochemistry",
    "clinical",
    "patient",
    "biology",
    "cardiac",
    "neurology",
    "immunology",
    "microbiology",
    "diagnosis",
    "symptom",
    "therapy",
    "surgery",
    "cell",
    "genetics",
  ],
  legal: [
    "legal",
    "law",
    "constitution",
    "constitutional",
    "statute",
    "contract",
    "tort",
    "court",
    "supreme",
    "judicial",
    "jurisprudence",
    "rights",
    "article",
    "amendment",
    "criminal",
    "civil",
    "evidence",
    "liability",
    "clause",
    "regulation",
  ],
  infra: [
    "infra",
    "infrastructure",
    "engineering",
    "system",
    "systems",
    "distributed",
    "database",
    "postgres",
    "postgresql",
    "sqlite",
    "sql",
    "network",
    "networking",
    "kubernetes",
    "docker",
    "linux",
    "kernel",
    "compiler",
    "architecture",
    "algorithm",
    "algorithms",
    "typescript",
    "javascript",
    "python",
    "rust",
    "react",
    "nextjs",
    "cloud",
    "api",
    "server",
    "cache",
    "concurrency",
  ],
  grooming_fashion: [
    "grooming",
    "fashion",
    "style",
    "styling",
    "wardrobe",
    "fabric",
    "tailoring",
    "skincare",
    "haircare",
    "hygiene",
    "proportion",
    "color",
    "fit",
  ],
  motor_skills_sports: [
    "sports",
    "motor",
    "biomechanics",
    "athletic",
    "workout",
    "exercise",
    "training",
    "posture",
    "mobility",
    "strength",
    "drill",
    "tennis",
    "running",
    "swimming",
    "golf",
    "boxing",
    "technique",
  ],
  philosophical_stories: [
    "philosophy",
    "philosophical",
    "ethics",
    "stoicism",
    "epistemology",
    "metaphysics",
    "logic",
    "narrative",
    "story",
    "stories",
    "literature",
    "novel",
    "mythology",
    "history",
    "parable",
    "thesis",
  ],
  other: [],
};

export interface ExtractedBulkUrl {
  url: string;
  normalizedUrl: string;
  sourceType: BulkLinkSourceType;
  hintTitle?: string;
}

export interface DeterministicSubjectMatchInput {
  title?: string | null;
  description?: string | null;
  url: string;
  subjects: Array<{
    id: string;
    title: string;
    objective: string;
    domain_category: DomainCategory;
  }>;
  objectives?: Array<{
    id: string;
    subject_id: string;
    title: string;
    description?: string | null;
  }>;
}

export interface SubjectMatchSuggestion {
  subjectId: string | null;
  objectiveId: string | null;
  confidence: number;
  reasoning: string;
  proposed_new_subject_title: string | null;
}

export interface BulkLinkCommitDecision {
  id: string;
  action: "ingest" | "dismiss";
  subjectId?: string | null;
  objectiveId?: string | null;
  createSubjectTitle?: string | null;
  domainCategory?: DomainCategory | null;
}

export interface BulkLinkCommitResult {
  id: string;
  action: "ingest" | "dismiss";
  status: BulkLinkStatus;
  subjectId?: string;
  objectiveId?: string | null;
  materialId?: string;
  chunkCount?: number;
  error?: string;
}

interface BulkLinkQueueRow {
  id: string;
  user_id: string;
  url: string;
  normalized_url: string;
  fetched_title: string | null;
  fetched_description: string | null;
  source_type: BulkLinkSourceType;
  suggested_subject_id: string | null;
  suggested_objective_id: string | null;
  proposed_new_subject_title: string | null;
  confidence: number;
  reasoning: string;
  status: BulkLinkStatus;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

function normalizeQueueUserId(userId: string): string {
  const trimmed = typeof userId === "string" ? userId.trim() : "";
  return trimmed || LOCAL_GUEST_USER_ID;
}

function mapQueueRow(row: BulkLinkQueueRow): BulkLinkItem {
  return {
    id: row.id,
    user_id: row.user_id,
    url: row.url,
    normalized_url: row.normalized_url,
    fetched_title: row.fetched_title,
    fetched_description: row.fetched_description,
    source_type: row.source_type,
    suggested_subject_id: row.suggested_subject_id,
    suggested_objective_id: row.suggested_objective_id,
    proposed_new_subject_title: row.proposed_new_subject_title,
    confidence: Number.isFinite(Number(row.confidence))
      ? Number(row.confidence)
      : 0,
    reasoning: row.reasoning || "",
    status: row.status,
    error_message: row.error_message,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

function cleanHintTitle(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = decodeHtmlEntities(raw.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  // Avoid using a raw URL as its own hint title
  if (/^https?:\/\//i.test(cleaned)) return undefined;
  return cleaned.slice(0, 200);
}

function trimTrailingUrlPunctuation(raw: string): string {
  let s = raw.trim();
  while (s.length > 0) {
    const before = s;
    s = s.replace(/[.,;:!?'"><\]}]+$/, "");
    if (s.endsWith(")")) {
      const openCount = (s.match(/\(/g) || []).length;
      const closeCount = (s.match(/\)/g) || []).length;
      if (closeCount > openCount) {
        s = s.slice(0, -1);
      }
    }
    if (s === before) break;
  }
  return s;
}

export function detectBulkLinkSourceType(urlStr: string): BulkLinkSourceType {
  if (extractYoutubeVideoId(urlStr)) {
    return "youtube";
  }
  try {
    const parsed = new URL(urlStr);
    const pathnameLower = parsed.pathname.toLowerCase();
    if (
      pathnameLower.endsWith(".pdf") ||
      parsed.searchParams.get("format")?.toLowerCase() === "pdf"
    ) {
      return "pdf";
    }
    for (const ext of OTHER_FILE_EXTENSIONS) {
      if (pathnameLower.endsWith(ext)) {
        return "other";
      }
    }
  } catch {
    return "other";
  }
  return "webpage";
}

export function normalizeExternalUrl(rawUrl: string): {
  url: string;
  normalizedUrl: string;
  sourceType: BulkLinkSourceType;
} | null {
  if (typeof rawUrl !== "string") return null;
  const cleaned = trimTrailingUrlPunctuation(rawUrl);
  if (!cleaned) return null;

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username || parsed.password || !parsed.hostname) {
    return null;
  }

  const videoId = extractYoutubeVideoId(cleaned);
  if (videoId) {
    const watchUrl = buildYoutubeWatchUrl(videoId);
    return {
      url: parsed.toString(),
      normalizedUrl: watchUrl,
      sourceType: "youtube",
    };
  }

  const normalized = new URL(parsed.toString());
  normalized.hash = "";
  if (
    (normalized.protocol === "http:" && normalized.port === "80") ||
    (normalized.protocol === "https:" && normalized.port === "443")
  ) {
    normalized.port = "";
  }

  const keptParams: Array<[string, string]> = [];
  normalized.searchParams.forEach((value, key) => {
    const lowerKey = key.toLowerCase();
    if (lowerKey.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lowerKey)) {
      return;
    }
    keptParams.push([key, value]);
  });
  keptParams.sort((a, b) =>
    a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])
  );
  normalized.search = "";
  for (const [k, v] of keptParams) {
    normalized.searchParams.append(k, v);
  }

  if (normalized.pathname.length > 1) {
    const stripped = normalized.pathname.replace(/\/+$/, "");
    normalized.pathname = stripped || "/";
  }

  const normalizedUrl = normalized.toString();
  return {
    url: parsed.toString(),
    normalizedUrl,
    sourceType: detectBulkLinkSourceType(normalizedUrl),
  };
}

interface RawExtractedCandidate {
  index: number;
  rawUrl: string;
  hintTitle?: string;
}

function scanMarkdownLinks(text: string): {
  candidates: RawExtractedCandidate[];
  maskedText: string;
} {
  const candidates: RawExtractedCandidate[] = [];
  const chars = text.split("");
  let i = 0;

  while (i < text.length) {
    if (text[i] === "[" && (i === 0 || text[i - 1] !== "\\")) {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket > i && text[closeBracket + 1] === "(") {
        const titleRaw = text.slice(i + 1, closeBracket);
        // Reject nested newlines inside short link titles if broken
        if (!titleRaw.includes("\n")) {
          let j = closeBracket + 2;
          let depth = 1;
          while (j < text.length && depth > 0 && text[j] !== "\n") {
            if (text[j] === "(") depth++;
            else if (text[j] === ")") depth--;
            j++;
          }
          if (depth === 0) {
            const inner = text.slice(closeBracket + 2, j - 1).trim();
            // Strip optional markdown title: url "title" or <url> "title"
            let urlPart = inner;
            if (urlPart.startsWith("<")) {
              const gtIdx = urlPart.indexOf(">");
              if (gtIdx > 1) {
                urlPart = urlPart.slice(1, gtIdx).trim();
              }
            } else {
              const spaceIdx = urlPart.search(/\s+["'(]/);
              if (spaceIdx > 0) {
                urlPart = urlPart.slice(0, spaceIdx).trim();
              }
            }
            if (/^https?:\/\//i.test(urlPart)) {
              candidates.push({
                index: i,
                rawUrl: urlPart,
                hintTitle: cleanHintTitle(titleRaw),
              });
              for (let k = i; k < j; k++) {
                chars[k] = " ";
              }
              i = j;
              continue;
            }
          }
        }
      }
    }
    i++;
  }

  return { candidates, maskedText: chars.join("") };
}

export function extractAndDedupeUrls(rawText: string): ExtractedBulkUrl[] {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return [];
  }

  const allCandidates: RawExtractedCandidate[] = [];
  const workingChars = rawText.split("");

  // 1. HTML bookmark / anchor tags: <a href="...">Title</a>
  const anchorRe =
    /<a\s+[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  let anchorMatch: RegExpExecArray | null;
  while ((anchorMatch = anchorRe.exec(rawText)) !== null) {
    const href = (
      anchorMatch[1] ||
      anchorMatch[2] ||
      anchorMatch[3] ||
      ""
    ).trim();
    const innerText = anchorMatch[4] || "";
    if (/^https?:\/\//i.test(href)) {
      allCandidates.push({
        index: anchorMatch.index,
        rawUrl: href,
        hintTitle: cleanHintTitle(innerText),
      });
      const end = anchorMatch.index + anchorMatch[0].length;
      for (let k = anchorMatch.index; k < end; k++) {
        workingChars[k] = " ";
      }
    }
  }

  // 2. Markdown links: [Title](https://...)
  const mdResult = scanMarkdownLinks(workingChars.join(""));
  allCandidates.push(...mdResult.candidates);

  // 3. Bare URLs from WhatsApp logs, plain lists, parentheticals, etc.
  const bareUrlRe = /https?:\/\/[^\s<>"{}|\\^`\u0000-\u001f]+/gi;
  let bareMatch: RegExpExecArray | null;
  while ((bareMatch = bareUrlRe.exec(mdResult.maskedText)) !== null) {
    allCandidates.push({
      index: bareMatch.index,
      rawUrl: bareMatch[0],
    });
  }

  allCandidates.sort((a, b) => a.index - b.index);

  const deduped: ExtractedBulkUrl[] = [];
  const byNormalized = new Map<string, ExtractedBulkUrl>();

  for (const candidate of allCandidates) {
    const norm = normalizeExternalUrl(candidate.rawUrl);
    if (!norm) continue;

    const existing = byNormalized.get(norm.normalizedUrl);
    if (existing) {
      if (!existing.hintTitle && candidate.hintTitle) {
        existing.hintTitle = candidate.hintTitle;
      }
      continue;
    }

    const entry: ExtractedBulkUrl = {
      url: norm.url,
      normalizedUrl: norm.normalizedUrl,
      sourceType: norm.sourceType,
      ...(candidate.hintTitle ? { hintTitle: candidate.hintTitle } : {}),
    };
    byNormalized.set(norm.normalizedUrl, entry);
    deduped.push(entry);
    if (deduped.length >= MAX_URLS_PER_PASTE) {
      break;
    }
  }

  return deduped;
}

function tokenizeText(input: string): string[] {
  if (!input) return [];
  const cleaned = input
    .toLowerCase()
    .replace(/https?:\/\//g, " ")
    .replace(/[^a-z0-9\u0900-\u097f]+/g, " ");
  const tokens: string[] = [];
  for (const part of cleaned.split(/\s+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.length < 2) continue;
    if (STOPWORDS.has(trimmed)) continue;
    if (/^\d+$/.test(trimmed) && trimmed.length < 2) continue;
    tokens.push(trimmed);
  }
  return tokens;
}

function tokenizeUrl(rawUrl: string): string[] {
  try {
    const u = new URL(rawUrl);
    const hostParts = u.hostname
      .replace(/^www\./i, "")
      .split(".")
      .slice(0, -1)
      .join(" ");
    const pathParts = decodeURIComponent(`${u.pathname} ${u.search}`);
    return tokenizeText(`${hostParts} ${pathParts}`);
  } catch {
    return tokenizeText(rawUrl);
  }
}

function tokenMatchStrength(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length >= 4 && b.length >= 4) {
    if (a.startsWith(b) || b.startsWith(a)) {
      const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
      if (ratio >= 0.6) return 0.75;
    }
  }
  return 0;
}

function bestTokenOverlap(
  targetTokens: string[],
  linkWeightMap: Map<string, number>
): { matchedWeight: number; matchedCount: number; matchedTerms: string[] } {
  const uniqueTarget = Array.from(new Set(targetTokens));
  let matchedWeight = 0;
  let matchedCount = 0;
  const matchedTerms: string[] = [];

  for (const t of uniqueTarget) {
    let bestStrength = 0;
    let bestLinkWeight = 0;
    for (const [lt, weight] of linkWeightMap.entries()) {
      const strength = tokenMatchStrength(t, lt);
      if (strength > bestStrength) {
        bestStrength = strength;
        bestLinkWeight = weight;
      }
    }
    if (bestStrength > 0) {
      matchedCount += 1;
      matchedWeight += bestStrength * bestLinkWeight;
      matchedTerms.push(t);
    }
  }

  return { matchedWeight, matchedCount, matchedTerms };
}

function deriveTitleFromUrlFallback(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const segments = u.pathname
      .split("/")
      .map((s) => decodeURIComponent(s).trim())
      .filter(Boolean);
    const last = segments[segments.length - 1] || u.hostname.replace(/^www\./, "");
    const cleaned = last
      .replace(/\.[a-z0-9]{1,5}$/i, "")
      .replace(/[-_]+/g, " ")
      .trim();
    if (cleaned.length >= 3) {
      return cleaned
        .split(/\s+/)
        .slice(0, 5)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
    }
    return u.hostname.replace(/^www\./, "");
  } catch {
    return "New Study Topic";
  }
}

export function proposeSubjectTitleFromLink(params: {
  title?: string | null;
  description?: string | null;
  url: string;
}): string {
  const rawTitle = (params.title || "").trim();
  if (rawTitle) {
    const stripped = rawTitle
      .replace(/\s*[|\-–—:]\s*(YouTube|Wikipedia|Medium|GeeksforGeeks|MDN|arXiv|Substack|Coursera|Khan Academy).*$/i, "")
      .replace(/\s+/g, " ")
      .trim();
    const candidate = stripped || rawTitle;
    const words = candidate.split(/\s+/).filter(Boolean);
    if (words.length >= 1) {
      return words.slice(0, 6).join(" ").slice(0, 64);
    }
  }
  return deriveTitleFromUrlFallback(params.url).slice(0, 64);
}

export function scoreDeterministicSubjectMatch(
  input: DeterministicSubjectMatchInput
): SubjectMatchSuggestion {
  const { title, description, url, subjects, objectives = [] } = input;
  const proposedFallback = proposeSubjectTitleFromLink({
    title,
    description,
    url,
  });

  if (!subjects || subjects.length === 0) {
    return {
      subjectId: null,
      objectiveId: null,
      confidence: 0,
      reasoning: `No existing subjects found; suggested new subject "${proposedFallback}".`,
      proposed_new_subject_title: proposedFallback,
    };
  }

  const linkWeightMap = new Map<string, number>();
  const addTokens = (tokens: string[], weight: number) => {
    for (const tok of tokens) {
      const prev = linkWeightMap.get(tok) ?? 0;
      if (weight > prev) linkWeightMap.set(tok, weight);
    }
  };

  const linkTitleTokens = tokenizeText(title || "");
  const linkDescTokens = tokenizeText(description || "");
  const linkUrlTokens = tokenizeUrl(url);

  addTokens(linkTitleTokens, 1.0);
  addTokens(linkDescTokens, 0.7);
  addTokens(linkUrlTokens, 0.55);

  const normalizedLinkBlob = `${title || ""} ${description || ""} ${linkUrlTokens.join(" ")}`
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

  if (linkWeightMap.size === 0) {
    return {
      subjectId: null,
      objectiveId: null,
      confidence: 0,
      reasoning: `Insufficient keywords in link; suggested new subject "${proposedFallback}".`,
      proposed_new_subject_title: proposedFallback,
    };
  }

  let bestSubject: DeterministicSubjectMatchInput["subjects"][number] | null =
    null;
  let bestObjectiveId: string | null = null;
  let bestObjectiveTitle: string | null = null;
  let bestScore = 0;
  let bestMatchedTerms: string[] = [];

  for (const subject of subjects) {
    const subjTitleTokens = tokenizeText(subject.title);
    const subjObjTokens = tokenizeText(subject.objective);
    const domainKeywords = [
      ...(DOMAIN_HINTS[subject.domain_category] || []),
      ...tokenizeText(DOMAIN_MAP[subject.domain_category]?.label || ""),
    ];

    const titleHit = bestTokenOverlap(subjTitleTokens, linkWeightMap);
    const objectiveHit = bestTokenOverlap(subjObjTokens, linkWeightMap);
    const domainHit = bestTokenOverlap(domainKeywords, linkWeightMap);

    const subjTitleCoverage =
      subjTitleTokens.length > 0
        ? titleHit.matchedCount / subjTitleTokens.length
        : 0;
    const subjObjCoverage =
      subjObjTokens.length > 0
        ? objectiveHit.matchedCount / Math.min(subjObjTokens.length, 6)
        : 0;

    // Exact phrase match for subject title boosts confidence cleanly
    const cleanSubjTitle = subject.title.trim().toLowerCase();
    const phraseBonus =
      cleanSubjTitle.length >= 4 && normalizedLinkBlob.includes(cleanSubjTitle)
        ? 0.25
        : 0;

    // Check matching objectives under this subject
    const subjectObjectives = objectives.filter(
      (o) => o.subject_id === subject.id
    );
    let topObjId: string | null = null;
    let topObjTitle: string | null = null;
    let topObjScore = 0;
    let topObjTerms: string[] = [];

    for (const obj of subjectObjectives) {
      const objTokens = tokenizeText(`${obj.title} ${obj.description || ""}`);
      if (objTokens.length === 0) continue;
      const objHit = bestTokenOverlap(objTokens, linkWeightMap);
      const objCoverage =
        objHit.matchedCount / Math.min(objTokens.length, 5);
      const cleanObjTitle = obj.title.trim().toLowerCase();
      const objPhraseBonus =
        cleanObjTitle.length >= 4 && normalizedLinkBlob.includes(cleanObjTitle)
          ? 0.2
          : 0;
      const objScore = Math.min(
        1,
        objCoverage * 0.8 + Math.min(0.25, objHit.matchedWeight * 0.08) + objPhraseBonus
      );
      if (objScore > topObjScore) {
        topObjScore = objScore;
        topObjId = obj.id;
        topObjTitle = obj.title;
        topObjTerms = objHit.matchedTerms;
      }
    }

    // Domain match contributes a small signal only, unless topic words also match
    const domainSignal = Math.min(0.18, domainHit.matchedCount * 0.06);
    const rawScore =
      subjTitleCoverage * 0.62 +
      Math.min(0.28, subjObjCoverage * 0.28) +
      Math.min(0.45, topObjScore * 0.45) +
      domainSignal +
      phraseBonus;

    // Require either title/objective/subject-objective overlap or >=3 domain keyword hits
    const hasTopicOverlap =
      titleHit.matchedCount > 0 ||
      objectiveHit.matchedCount > 0 ||
      topObjScore >= 0.2;
    const adjustedScore = hasTopicOverlap
      ? rawScore
      : domainHit.matchedCount >= 3
        ? Math.min(0.32, domainSignal + 0.08)
        : Math.min(0.18, domainSignal);

    const score = Math.round(Math.min(0.98, Math.max(0, adjustedScore)) * 100) / 100;

    if (score > bestScore) {
      bestScore = score;
      bestSubject = subject;
      bestObjectiveId = topObjScore >= 0.2 ? topObjId : null;
      bestObjectiveTitle = topObjScore >= 0.2 ? topObjTitle : null;
      bestMatchedTerms = Array.from(
        new Set([
          ...titleHit.matchedTerms,
          ...objectiveHit.matchedTerms,
          ...topObjTerms,
          ...domainHit.matchedTerms,
        ])
      ).slice(0, 6);
    }
  }

  if (!bestSubject || bestScore < 0.25) {
    return {
      subjectId: null,
      objectiveId: null,
      confidence: bestScore,
      reasoning:
        bestScore > 0
          ? `Weak keyword overlap (score ${bestScore.toFixed(2)} < 0.25); suggested new subject "${proposedFallback}".`
          : `No keyword match with existing subjects; suggested new subject "${proposedFallback}".`,
      proposed_new_subject_title: proposedFallback,
    };
  }

  const termSummary =
    bestMatchedTerms.length > 0
      ? `Matched keywords (${bestMatchedTerms.join(", ")})`
      : `Matched domain (${DOMAIN_MAP[bestSubject.domain_category]?.label || bestSubject.domain_category})`;
  const objNote = bestObjectiveTitle
    ? ` and milestone "${bestObjectiveTitle}"`
    : "";

  return {
    subjectId: bestSubject.id,
    objectiveId: bestObjectiveId,
    confidence: bestScore,
    reasoning: `${termSummary} against "${bestSubject.title}"${objNote}.`,
    proposed_new_subject_title: null,
  };
}

function isSecurityRejectionError(err: unknown): boolean {
  if (err instanceof SsrfBlockedError) return true;
  const msg = err instanceof Error ? err.message : "";
  return (
    msg.startsWith("Blocked ") ||
    msg.startsWith("Invalid URL:") ||
    msg.startsWith("Only http://") ||
    msg.startsWith("URLs with embedded credentials") ||
    msg.includes("maximum of 3 redirect hops")
  );
}

async function fetchExternalWithSsrfCheck(
  rawUrl: string,
  options: {
    method: "HEAD" | "GET";
    timeoutMs: number;
    headers?: Record<string, string>;
  }
): Promise<{ res: Response; finalUrl: string }> {
  let currentUrl: URL;
  try {
    currentUrl = await assertSafeExternalUrl(rawUrl);
  } catch (err) {
    if (isSecurityRejectionError(err)) {
      throw new SsrfBlockedError(
        err instanceof Error ? err.message : "Blocked unsafe URL."
      );
    }
    throw err;
  }

  let finalUrl = currentUrl.toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);

  try {
    let res: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      res = await fetch(currentUrl.toString(), {
        method: options.method,
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudyStudio/1.0 (+bulk-router)",
          ...(options.headers || {}),
        },
      });

      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        const location = res.headers.get("location");
        if (!location) {
          throw new Error(
            `Target returned HTTP ${res.status} redirect without a Location header.`
          );
        }
        if (hop === MAX_REDIRECT_HOPS) {
          throw new SsrfBlockedError(
            "Target exceeded the maximum of 3 redirect hops."
          );
        }
        const nextUrl = new URL(location, currentUrl).toString();
        try {
          currentUrl = await assertSafeExternalUrl(nextUrl);
        } catch (err) {
          if (isSecurityRejectionError(err)) {
            throw new SsrfBlockedError(
              err instanceof Error ? err.message : "Blocked unsafe redirect target."
            );
          }
          throw err;
        }
        finalUrl = currentUrl.toString();
        continue;
      }

      return { res, finalUrl };
    }

    throw new Error("External request failed.");
  } finally {
    clearTimeout(timer);
  }
}

async function readHeadPrefixBytes(
  res: Response,
  maxBytes: number
): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const remaining = maxBytes - totalBytes;
      if (value.byteLength >= remaining) {
        chunks.push(value.subarray(0, remaining));
        totalBytes += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, totalBytes);
}

async function readBufferWithLimit(
  res: Response,
  maxBytes: number,
  limitLabel: string
): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length") || "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(limitLabel);
  }
  if (!res.body) return Buffer.alloc(0);

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(limitLabel);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, totalBytes);
}

function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const utf8Match = header.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ""));
    } catch {
      return utf8Match[1].trim();
    }
  }
  const basicMatch = header.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i);
  const raw = basicMatch?.[1] || basicMatch?.[2];
  return raw ? raw.trim().replace(/^["']|["']$/g, "") : null;
}

function parseHtmlTagAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(tag)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[key] = decodeHtmlEntities(val).replace(/\s+/g, " ").trim();
  }
  return attrs;
}

function parseHtmlHeadMetadata(html: string): {
  title: string | null;
  description: string | null;
} {
  let title: string | null = null;
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch?.[1]) {
    const cleaned = decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned) title = cleaned.slice(0, 200);
  }

  let description: string | null = null;
  let ogTitle: string | null = null;
  let ogDescription: string | null = null;

  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaTags) {
    const attrs = parseHtmlTagAttributes(tag);
    const name = (attrs.name || "").toLowerCase();
    const prop = (attrs.property || "").toLowerCase();
    const content = attrs.content || "";
    if (!content) continue;

    if (!description && name === "description") {
      description = content.slice(0, 500);
    } else if (!ogDescription && (prop === "og:description" || name === "twitter:description")) {
      ogDescription = content.slice(0, 500);
    } else if (!ogTitle && (prop === "og:title" || name === "twitter:title")) {
      ogTitle = content.slice(0, 200);
    }
  }

  return {
    title: title || ogTitle,
    description: description || ogDescription,
  };
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function fetchMetadataForItem(item: BulkLinkItem): Promise<{
  title: string | null;
  description: string | null;
  sourceType: BulkLinkSourceType;
  blockedError?: string;
}> {
  const existingHint = item.fetched_title?.trim() || null;

  if (item.source_type === "youtube") {
    const videoId = extractYoutubeVideoId(item.url);
    if (!videoId) {
      return {
        title: existingHint,
        description: null,
        sourceType: "youtube",
        blockedError: "Could not parse a valid YouTube video ID from that URL.",
      };
    }

    const watchUrl = buildYoutubeWatchUrl(videoId);
    try {
      const oembedRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
        { signal: AbortSignal.timeout(METADATA_FETCH_TIMEOUT_MS) }
      );
      if (oembedRes.ok) {
        const data = (await oembedRes.json()) as {
          title?: string;
          author_name?: string;
        };
        const title = data.title?.trim() || existingHint || `YouTube Video (${videoId})`;
        const description = data.author_name?.trim()
          ? `YouTube video by ${data.author_name.trim()}`
          : "YouTube video lecture";
        return { title, description, sourceType: "youtube" };
      }
    } catch {
      // Offline or rate-limited oEmbed falls back gracefully to hint/ID
    }
    return {
      title: existingHint || `YouTube Video (${videoId})`,
      description: "YouTube video link",
      sourceType: "youtube",
    };
  }

  if (item.source_type === "pdf") {
    try {
      let { res, finalUrl } = await fetchExternalWithSsrfCheck(item.url, {
        method: "HEAD",
        timeoutMs: METADATA_FETCH_TIMEOUT_MS,
      });

      if (res.status === 405 || res.status === 501 || !res.ok) {
        await res.body?.cancel().catch(() => {});
        const rangeAttempt = await fetchExternalWithSsrfCheck(item.url, {
          method: "GET",
          timeoutMs: METADATA_FETCH_TIMEOUT_MS,
          headers: { Range: "bytes=0-4095" },
        });
        res = rangeAttempt.res;
        finalUrl = rangeAttempt.finalUrl;
      }

      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      const contentDisposition = res.headers.get("content-disposition");
      const contentLength = Number(res.headers.get("content-length") || "");
      await res.body?.cancel().catch(() => {});

      const dispositionName = parseContentDispositionFilename(contentDisposition);
      const urlName = deriveTitleFromUrlFallback(finalUrl);
      const cleanedDisp = dispositionName
        ? dispositionName.replace(/\.pdf$/i, "").replace(/[-_]+/g, " ").trim()
        : null;
      const title = existingHint || cleanedDisp || urlName;
      const sizeStr = formatByteSize(contentLength);
      const host = new URL(finalUrl).hostname.replace(/^www\./, "");
      const description = [
        contentType.includes("pdf") ? "PDF document" : "Document link",
        sizeStr ? `(${sizeStr})` : "",
        `from ${host}`,
      ]
        .filter(Boolean)
        .join(" ");

      return { title, description, sourceType: "pdf" };
    } catch (err) {
      if (isSecurityRejectionError(err)) {
        return {
          title: existingHint,
          description: null,
          sourceType: "pdf",
          blockedError: err instanceof Error ? err.message : "Blocked unsafe URL.",
        };
      }
      return {
        title: existingHint || deriveTitleFromUrlFallback(item.url),
        description: "PDF document link (metadata unavailable offline)",
        sourceType: "pdf",
      };
    }
  }

  // Webpage or other
  try {
    const { res, finalUrl } = await fetchExternalWithSsrfCheck(item.url, {
      method: "GET",
      timeoutMs: METADATA_FETCH_TIMEOUT_MS,
      headers: {
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
      },
    });

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("application/pdf")) {
      const dispositionName = parseContentDispositionFilename(
        res.headers.get("content-disposition")
      );
      await res.body?.cancel().catch(() => {});
      const title =
        existingHint ||
        (dispositionName
          ? dispositionName.replace(/\.pdf$/i, "").replace(/[-_]+/g, " ").trim()
          : deriveTitleFromUrlFallback(finalUrl));
      return {
        title,
        description: `PDF document from ${new URL(finalUrl).hostname.replace(/^www\./, "")}`,
        sourceType: "pdf",
      };
    }

    const headBuffer = await readHeadPrefixBytes(res, METADATA_HTML_MAX_BYTES);
    const text = headBuffer.toString("utf-8");

    if (
      contentType.includes("text/plain") ||
      contentType.includes("text/markdown")
    ) {
      return {
        title: existingHint || deriveTitleFromUrlFallback(finalUrl),
        description: text.replace(/\s+/g, " ").trim().slice(0, 280) || null,
        sourceType: item.source_type,
      };
    }

    const parsed = parseHtmlHeadMetadata(text);
    return {
      title: existingHint || parsed.title || deriveTitleFromUrlFallback(finalUrl),
      description: parsed.description,
      sourceType: item.source_type,
    };
  } catch (err) {
    if (isSecurityRejectionError(err)) {
      return {
        title: existingHint,
        description: null,
        sourceType: item.source_type,
        blockedError: err instanceof Error ? err.message : "Blocked unsafe URL.",
      };
    }
    return {
      title: existingHint || deriveTitleFromUrlFallback(item.url),
      description: null,
      sourceType: item.source_type,
    };
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]);
    }
  }

  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

interface UserAIConfig {
  provider: AIProviderId;
  apiKey: string;
  model: string;
  baseUrl: string;
}

async function getUserScopedAIConfig(
  userId: string
): Promise<UserAIConfig | null> {
  const userScope = getDbUserScope(userId);
  const rawProv = (await getSetting("ai_provider", userScope)) || "gemini";
  const provider: AIProviderId = isValidAIProvider(rawProv)
    ? rawProv
    : "gemini";

  const keySettingName = getProviderKeySettingName(provider);
  const apiKey = ((await getSetting(keySettingName, userScope)) || "").trim();
  const baseUrlRaw = (
    (await getSetting("local_base_url", userScope)) || ""
  ).trim();

  if (provider === "openai_compatible") {
    if (!baseUrlRaw) return null;
  } else if (!apiKey) {
    return null;
  }

  const providerMeta = AI_PROVIDERS.find((p) => p.id === provider);
  const rawModel = (
    (await getSetting("ai_model", userScope)) ||
    providerMeta?.defaultModel ||
    "gemini-helium"
  ).trim();
  const model =
    provider === "gemini"
      ? normalizeDeprecatedGeminiModel(rawModel)
      : rawModel;

  return {
    provider,
    apiKey,
    model,
    baseUrl: (baseUrlRaw || "http://localhost:11434/v1").replace(/\/+$/, ""),
  };
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  return fenceMatch?.[1] ? fenceMatch[1].trim() : trimmed;
}

interface AiClassificationEntry {
  id: string;
  subject_id: string | null;
  objective_id: string | null;
  proposed_new_subject_title: string | null;
  confidence: number;
  reasoning: string;
}

async function classifyBatchWithUserAI(params: {
  config: UserAIConfig;
  items: Array<{
    id: string;
    url: string;
    source_type: BulkLinkSourceType;
    title: string | null;
    description: string | null;
  }>;
  subjects: Subject[];
  objectives: Array<{
    id: string;
    subject_id: string;
    title: string;
    description: string;
  }>;
}): Promise<Map<string, AiClassificationEntry>> {
  const { config, items, subjects, objectives } = params;
  const subjectList = subjects.map((s) => ({
    id: s.id,
    title: s.title,
    objective: s.objective,
    domain_category: s.domain_category,
    objectives: objectives
      .filter((o) => o.subject_id === s.id)
      .map((o) => ({ id: o.id, title: o.title })),
  }));

  const systemInstruction = [
    "You route captured study links into the learner's subjects and study objectives.",
    "For each link, pick the single best matching subject_id (and objective_id if a specific milestone clearly matches),",
    "OR if none of the existing subjects fit well (confidence < 0.25), set subject_id=null, objective_id=null, and provide a concise proposed_new_subject_title.",
    "Never invent subject_id or objective_id values outside the provided list.",
    "Return ONLY valid JSON: an array of objects with keys { id, subject_id, objective_id, proposed_new_subject_title, confidence, reasoning }.",
    "confidence must be a number between 0 and 1. reasoning must be 1 concise sentence.",
  ].join("\n");

  const userPrompt = JSON.stringify({
    subjects: subjectList,
    links: items,
  });

  let rawResponse = "";

  if (config.provider === "gemini") {
    const ai = new GoogleGenAI({ apiKey: config.apiKey });
    const call = ai.models.generateContent({
      model: normalizeDeprecatedGeminiModel(config.model),
      contents: [{ role: "user", parts: [{ text: userPrompt }] }],
      config: {
        systemInstruction,
        temperature: 0.1,
        responseMimeType: "application/json",
      },
    });
    const res = await Promise.race([
      call,
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error("AI classify timeout")), AI_CLASSIFY_TIMEOUT_MS)
      ),
    ]);
    rawResponse = (res.text || "").trim();
  } else if (config.provider === "anthropic") {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": config.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: 2048,
        temperature: 0.1,
        system: systemInstruction,
        messages: [{ role: "user", content: userPrompt }],
      }),
      signal: AbortSignal.timeout(AI_CLASSIFY_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`Anthropic HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    rawResponse = (json.content || [])
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("")
      .trim();
  } else {
    const base =
      config.provider === "openai"
        ? "https://api.openai.com/v1"
        : config.baseUrl;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (config.apiKey) {
      headers.Authorization = `Bearer ${config.apiKey}`;
    }
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: config.model,
        temperature: 0.1,
        messages: [
          { role: "system", content: systemInstruction },
          { role: "user", content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(AI_CLASSIFY_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`OpenAI-compatible HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    rawResponse = (json.choices?.[0]?.message?.content || "").trim();
  }

  const parsed = JSON.parse(stripJsonCodeFences(rawResponse)) as unknown;
  const arr = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as { items?: unknown }).items)
      ? (parsed as { items: unknown[] }).items
      : [];

  const validSubjectIds = new Set(subjects.map((s) => s.id));
  const objectivesById = new Map(objectives.map((o) => [o.id, o]));
  const out = new Map<string, AiClassificationEntry>();

  for (const entry of arr) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    if (!id) continue;

    let subjectId =
      typeof rec.subject_id === "string" && validSubjectIds.has(rec.subject_id)
        ? rec.subject_id
        : null;
    let objectiveId: string | null = null;
    if (subjectId && typeof rec.objective_id === "string") {
      const obj = objectivesById.get(rec.objective_id);
      if (obj && obj.subject_id === subjectId) {
        objectiveId = obj.id;
      }
    }

    const rawConfidence = Number(rec.confidence);
    const confidence = Number.isFinite(rawConfidence)
      ? Math.round(Math.min(1, Math.max(0, rawConfidence)) * 100) / 100
      : subjectId
        ? 0.6
        : 0.1;

    if (confidence < 0.25) {
      subjectId = null;
      objectiveId = null;
    }

    const proposedTitle =
      !subjectId && typeof rec.proposed_new_subject_title === "string"
        ? rec.proposed_new_subject_title.trim().slice(0, 64) || null
        : null;

    const reasoning =
      typeof rec.reasoning === "string" && rec.reasoning.trim()
        ? rec.reasoning.trim().slice(0, 280)
        : subjectId
          ? "Matched by AI study router."
          : "AI router suggested creating a new subject.";

    out.set(id, {
      id,
      subject_id: subjectId,
      objective_id: objectiveId,
      proposed_new_subject_title: proposedTitle,
      confidence,
      reasoning,
    });
  }

  return out;
}

export async function listBulkLinksForUser(
  userId: string
): Promise<BulkLinkItem[]> {
  const db = await getDbClient();
  const queueUserId = normalizeQueueUserId(userId);
  const orderTieBreak = db.dialect === "postgres" ? "id DESC" : "rowid DESC";
  const rows = await db.query<BulkLinkQueueRow>(
    `SELECT * FROM bulk_link_queue
       WHERE user_id = ?
       ORDER BY created_at DESC, ${orderTieBreak}`,
    [queueUserId]
  );
  return rows.map(mapQueueRow);
}

export async function enqueueBulkLinksFromText(
  userId: string,
  rawText: string
): Promise<BulkLinkItem[]> {
  const queueUserId = normalizeQueueUserId(userId);
  const extracted = extractAndDedupeUrls(rawText);
  if (extracted.length === 0) return [];

  const db = await getDbClient();
  const ts = nowIso();
  const insertedIds: string[] = [];

  await db.transaction(async (tx) => {
    const activeRows = await tx.query<{
      id: string;
      normalized_url: string;
      fetched_title: string | null;
    }>(
      `SELECT id, normalized_url, fetched_title
         FROM bulk_link_queue
         WHERE user_id = ?
           AND status IN ('pending', 'classifying', 'ready_for_review')`,
      [queueUserId]
    );

    const activeByNorm = new Map(activeRows.map((r) => [r.normalized_url, r]));
    const insertSql = `INSERT INTO bulk_link_queue (
         id, user_id, url, normalized_url, fetched_title, fetched_description,
         source_type, suggested_subject_id, suggested_objective_id,
         proposed_new_subject_title, confidence, reasoning, status,
         error_message, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, 0, '', 'pending', NULL, ?, ?)`;

    for (const item of extracted) {
      const existing = activeByNorm.get(item.normalizedUrl);
      if (existing) {
        if (!existing.fetched_title && item.hintTitle) {
          await tx.execute(
            "UPDATE bulk_link_queue SET fetched_title = ?, updated_at = ? WHERE id = ?",
            [item.hintTitle, ts, existing.id]
          );
        }
        continue;
      }

      const id = newId();
      await tx.execute(insertSql, [
        id,
        queueUserId,
        item.url,
        item.normalizedUrl,
        item.hintTitle ?? null,
        item.sourceType,
        ts,
        ts,
      ]);
      insertedIds.push(id);
    }
  });

  if (insertedIds.length === 0) return [];

  const placeholders = insertedIds.map(() => "?").join(", ");
  const orderTieBreak = db.dialect === "postgres" ? "id DESC" : "rowid DESC";
  const rows = await db.query<BulkLinkQueueRow>(
    `SELECT * FROM bulk_link_queue
       WHERE user_id = ? AND id IN (${placeholders})
       ORDER BY created_at DESC, ${orderTieBreak}`,
    [queueUserId, ...insertedIds]
  );

  return rows.map(mapQueueRow);
}

export async function deleteBulkLinkItem(
  id: string,
  userId: string
): Promise<boolean> {
  const trimmedId = typeof id === "string" ? id.trim() : "";
  if (!trimmedId) return false;
  const db = await getDbClient();
  const queueUserId = normalizeQueueUserId(userId);
  const res = await db.execute(
    "DELETE FROM bulk_link_queue WHERE id = ? AND user_id = ?",
    [trimmedId, queueUserId]
  );
  return res.changes > 0;
}

export async function clearCompletedBulkLinks(
  userId: string
): Promise<number> {
  const db = await getDbClient();
  const queueUserId = normalizeQueueUserId(userId);
  const res = await db.execute(
    `DELETE FROM bulk_link_queue
       WHERE user_id = ? AND status IN ('ingested', 'dismissed')`,
    [queueUserId]
  );
  return res.changes;
}

async function loadUserObjectives(
  subjects: Subject[]
): Promise<
  Array<{ id: string; subject_id: string; title: string; description: string }>
> {
  if (subjects.length === 0) return [];
  const db = await getDbClient();
  const placeholders = subjects.map(() => "?").join(", ");
  return db.query<{
    id: string;
    subject_id: string;
    title: string;
    description: string;
  }>(
    `SELECT id, subject_id, title, description
       FROM subject_objectives
       WHERE subject_id IN (${placeholders})
       ORDER BY order_index ASC, created_at ASC`,
    subjects.map((s) => s.id)
  );
}

export async function classifyQueuedBulkLinks(params: {
  userId: string;
  itemIds?: string[];
}): Promise<BulkLinkItem[]> {
  const queueUserId = normalizeQueueUserId(params.userId);
  const userScope = getDbUserScope(params.userId);
  const db = await getDbClient();
  const orderTieBreak = db.dialect === "postgres" ? "id DESC" : "rowid DESC";

  const cleanedIds = Array.isArray(params.itemIds)
    ? Array.from(
        new Set(
          params.itemIds
            .filter((id): id is string => typeof id === "string")
            .map((id) => id.trim())
            .filter(Boolean)
        )
      )
    : [];

  const targetRows =
    cleanedIds.length > 0
      ? await db.query<BulkLinkQueueRow>(
          `SELECT * FROM bulk_link_queue
             WHERE user_id = ?
               AND id IN (${cleanedIds.map(() => "?").join(", ")})
               AND status != 'ingested'`,
          [queueUserId, ...cleanedIds]
        )
      : await db.query<BulkLinkQueueRow>(
          `SELECT * FROM bulk_link_queue
             WHERE user_id = ? AND status = 'pending'
             ORDER BY created_at DESC, ${orderTieBreak}`,
          [queueUserId]
        );

  if (targetRows.length === 0) return [];

  const targetItems = targetRows.map(mapQueueRow);
  const markClassifyingTs = nowIso();
  const markClassifyingSql =
    "UPDATE bulk_link_queue SET status = 'classifying', error_message = NULL, updated_at = ? WHERE id = ? AND user_id = ?";
  for (const item of targetItems) {
    await db.execute(markClassifyingSql, [
      markClassifyingTs,
      item.id,
      queueUserId,
    ]);
  }

  // Step 1: SSRF-safe metadata fetching with concurrency <= 4
  const fetchedMeta = await mapWithConcurrency(
    targetItems,
    METADATA_CONCURRENCY,
    async (item) => {
      const meta = await fetchMetadataForItem(item);
      return { item, meta };
    }
  );

  const okForClassification: Array<{
    item: BulkLinkItem;
    title: string | null;
    description: string | null;
    sourceType: BulkLinkSourceType;
  }> = [];

  const failedUpdates: Array<{
    id: string;
    title: string | null;
    description: string | null;
    sourceType: BulkLinkSourceType;
    errorMessage: string;
  }> = [];

  for (const { item, meta } of fetchedMeta) {
    if (meta.blockedError) {
      failedUpdates.push({
        id: item.id,
        title: meta.title,
        description: meta.description,
        sourceType: meta.sourceType,
        errorMessage: meta.blockedError,
      });
    } else {
      okForClassification.push({
        item,
        title: meta.title,
        description: meta.description,
        sourceType: meta.sourceType,
      });
    }
  }

  // Step 2: Classify against user's subjects + objectives (BYOK AI with deterministic fallback)
  const subjects = await listSubjects(userScope);
  const objectives = await loadUserObjectives(subjects);
  const aiConfig = await getUserScopedAIConfig(params.userId);
  let aiResults = new Map<string, AiClassificationEntry>();

  if (okForClassification.length > 0 && aiConfig) {
    try {
      aiResults = await classifyBatchWithUserAI({
        config: aiConfig,
        items: okForClassification.map((entry) => ({
          id: entry.item.id,
          url: entry.item.url,
          source_type: entry.sourceType,
          title: entry.title,
          description: entry.description,
        })),
        subjects,
        objectives,
      });
    } catch {
      // Offline, rate-limited, or invalid response -> deterministic fallback below
      aiResults = new Map();
    }
  }

  const updateFailedSql = `UPDATE bulk_link_queue
     SET fetched_title = ?, fetched_description = ?, source_type = ?,
         status = 'failed', error_message = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`;

  const updateReadySql = `UPDATE bulk_link_queue
     SET fetched_title = ?, fetched_description = ?, source_type = ?,
         suggested_subject_id = ?, suggested_objective_id = ?,
         proposed_new_subject_title = ?, confidence = ?, reasoning = ?,
         status = 'ready_for_review', error_message = NULL, updated_at = ?
     WHERE id = ? AND user_id = ?`;

  const finishTs = nowIso();
  await db.transaction(async (tx) => {
    for (const f of failedUpdates) {
      await tx.execute(updateFailedSql, [
        f.title,
        f.description,
        f.sourceType,
        f.errorMessage,
        finishTs,
        f.id,
        queueUserId,
      ]);
    }

    for (const entry of okForClassification) {
      const aiHit = aiResults.get(entry.item.id);
      const suggestion = aiHit
        ? {
            subjectId: aiHit.subject_id,
            objectiveId: aiHit.objective_id,
            confidence: aiHit.confidence,
            reasoning: aiHit.reasoning,
            proposed_new_subject_title:
              aiHit.proposed_new_subject_title ||
              (!aiHit.subject_id
                ? proposeSubjectTitleFromLink({
                    title: entry.title,
                    description: entry.description,
                    url: entry.item.url,
                  })
                : null),
          }
        : scoreDeterministicSubjectMatch({
            title: entry.title,
            description: entry.description,
            url: entry.item.url,
            subjects,
            objectives,
          });

      await tx.execute(updateReadySql, [
        entry.title,
        entry.description,
        entry.sourceType,
        suggestion.subjectId,
        suggestion.objectiveId,
        suggestion.proposed_new_subject_title,
        suggestion.confidence,
        suggestion.reasoning,
        finishTs,
        entry.item.id,
        queueUserId,
      ]);
    }
  });

  const updatedPlaceholders = targetItems.map(() => "?").join(", ");
  const refreshed = await db.query<BulkLinkQueueRow>(
    `SELECT * FROM bulk_link_queue
       WHERE user_id = ? AND id IN (${updatedPlaceholders})
       ORDER BY created_at DESC, ${orderTieBreak}`,
    [queueUserId, ...targetItems.map((i) => i.id)]
  );

  return refreshed.map(mapQueueRow);
}

function inferDomainCategoryFromText(text: string): DomainCategory {
  const tokens = tokenizeText(text);
  if (tokens.length === 0) return "other";

  const tokenSet = new Set(tokens);
  let bestDomain: DomainCategory = "other";
  let bestHits = 0;

  for (const [domain, keywords] of Object.entries(DOMAIN_HINTS) as Array<
    [DomainCategory, string[]]
  >) {
    if (domain === "other") continue;
    let hits = 0;
    for (const kw of keywords) {
      if (tokenSet.has(kw)) hits += 1;
    }
    if (hits > bestHits) {
      bestHits = hits;
      bestDomain = domain;
    }
  }

  return bestHits > 0 ? bestDomain : "other";
}

function attachPdfMediaToDrafts(
  assets: MediaAsset[],
  drafts: { chapter_title: string; topic_title: string; content_markdown: string }[]
): Map<string, number> {
  const assetChunkIndexMap = new Map<string, number>();
  if (assets.length === 0 || drafts.length === 0) return assetChunkIndexMap;

  const maxPage = Math.max(
    1,
    ...assets.map((a) => (typeof a.page_number === "number" ? a.page_number : 1))
  );
  const perChunkLines = new Map<number, string[]>();

  for (const asset of assets) {
    const pageNum = Math.max(1, asset.page_number ?? 1);
    const idx = Math.min(
      drafts.length - 1,
      Math.max(0, Math.floor(((pageNum - 1) / maxPage) * drafts.length))
    );
    assetChunkIndexMap.set(asset.id, idx);
    const label = asset.caption || asset.alt_text || `Diagram (Page ${pageNum})`;
    const url = asset.public_url || `/api/media/${asset.file_path}`;
    const list = perChunkLines.get(idx) ?? [];
    list.push(`![${label.replace(/[\[\]]/g, "")}](${url})\n*${label}*`);
    perChunkLines.set(idx, list);
  }

  for (const [idx, lines] of perChunkLines.entries()) {
    drafts[idx].content_markdown = `${drafts[idx].content_markdown.trim()}\n\n### Extracted Figures & Diagrams\n\n${lines.join("\n\n")}`;
  }

  return assetChunkIndexMap;
}

async function ingestPdfUrl(params: {
  url: string;
  titleHint: string | null;
  subject: Subject;
}): Promise<{ materialId: string; chunkCount: number }> {
  const { res, finalUrl } = await fetchExternalWithSsrfCheck(params.url, {
    method: "GET",
    timeoutMs: PDF_DOWNLOAD_TIMEOUT_MS,
    headers: {
      Accept: "application/pdf,*/*;q=0.8",
    },
  });

  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`PDF download returned HTTP ${res.status}`);
  }

  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  const dispositionName = parseContentDispositionFilename(
    res.headers.get("content-disposition")
  );
  const buffer = await readBufferWithLimit(
    res,
    MAX_DOC_UPLOAD_BYTES,
    "PDF download exceeds the 25 MB size limit."
  );

  if (buffer.byteLength <= 0) {
    throw new Error("Downloaded PDF file is empty.");
  }

  const hasPdfHeader = buffer.subarray(0, 5).toString("ascii") === "%PDF-";
  const urlLooksPdf = new URL(finalUrl).pathname.toLowerCase().endsWith(".pdf");
  if (!hasPdfHeader && !contentType.includes("pdf") && !urlLooksPdf) {
    throw new Error("URL did not return a valid PDF document.");
  }

  const rawFileName =
    dispositionName ||
    path.posix.basename(new URL(finalUrl).pathname) ||
    `${params.titleHint || "document"}.pdf`;
  const fileName = rawFileName.toLowerCase().endsWith(".pdf")
    ? rawFileName
    : `${rawFileName}.pdf`;
  const sourceTitle =
    params.titleHint?.trim() ||
    fileName.replace(/\.pdf$/i, "").replace(/[-_]+/g, " ").trim() ||
    "Downloaded PDF";

  const preMaterialId = newId();
  const pdfResult = await processPdfBuffer(buffer, {
    languageMode: "bilingual",
    ocrFallback: "off",
    title: sourceTitle,
  });

  const extractedMarkdown = pdfResult.rawText.trim();
  const drafts = pdfResult.chunks.map((c: PdfProcessChunk) => ({
    chapter_title: c.chapterTitle,
    topic_title: c.topicTitle,
    content_markdown: c.contentMarkdown,
  }));

  if (!extractedMarkdown || drafts.length === 0) {
    throw new Error("No readable text could be extracted from this PDF.");
  }

  let extractedPdfAssets: MediaAsset[] = [];
  let pdfAssetChunkIndices = new Map<string, number>();

  try {
    const pdfMedia = await extractPdfMediaAssets({
      pdfBuffer: buffer,
      subjectId: params.subject.id,
      materialId: preMaterialId,
    });
    extractedPdfAssets = pdfMedia.assets;
    pdfAssetChunkIndices = attachPdfMediaToDrafts(extractedPdfAssets, drafts);
  } catch {
    // Visual extraction failure never blocks PDF text ingestion
  }

  const { relativePath, absolutePath } = saveUploadedFile(
    params.subject.id,
    fileName,
    buffer
  );

  try {
    const created = await createSourceWithChunks({
      id: preMaterialId,
      subject_id: params.subject.id,
      title: sourceTitle,
      source_type: "pdf",
      original_ref: relativePath,
      raw_text: extractedMarkdown,
      file_name: fileName,
      language_mode: "bilingual",
      encoding_status: pdfResult.encodingStatus,
      chunks: drafts,
    });

    for (const asset of extractedPdfAssets) {
      const idx = pdfAssetChunkIndices.get(asset.id);
      const chunkId = idx !== undefined ? created.chunks[idx]?.id ?? null : null;
      if (chunkId) {
        await updateMediaAsset(asset.id, { chunk_id: chunkId });
      }
    }

    return {
      materialId: created.source.id,
      chunkCount: created.chunks.length,
    };
  } catch (err) {
    await deleteMediaAssetsByMaterial(preMaterialId);
    if (fs.existsSync(absolutePath)) {
      try {
        fs.unlinkSync(absolutePath);
      } catch {
        // Ignore cleanup failure
      }
    }
    throw err;
  }
}

async function ingestSingleBulkItem(params: {
  item: BulkLinkItem;
  subject: Subject;
}): Promise<{ materialId: string; chunkCount: number }> {
  const { item, subject } = params;

  if (item.source_type === "youtube") {
    const yt = await extractYoutubeToMarkdown({
      url: item.url,
      subjectTitle: subject.title,
      domain: subject.domain_category,
    });
    const title = item.fetched_title?.trim() || yt.title;
    const drafts = attachChunkMediaTimestamps(
      chunkMarkdown(yt.markdown, title),
      yt.durationSec
    );
    const created = await createSourceWithChunks({
      subject_id: subject.id,
      title,
      source_type: "youtube",
      original_ref: item.url,
      raw_text: yt.markdown,
      chunks: drafts,
    });
    if (yt.durationSec > 0) {
      await upsertVideoWatchProgress({
        materialId: created.source.id,
        durationSec: yt.durationSec,
      });
    }
    return {
      materialId: created.source.id,
      chunkCount: created.chunks.length,
    };
  }

  if (item.source_type === "pdf") {
    return ingestPdfUrl({
      url: item.url,
      titleHint: item.fetched_title,
      subject,
    });
  }

  // Webpage or other
  const preMaterialId = newId();
  try {
    const page = await extractWebsiteToMarkdown(item.url, {
      subjectId: subject.id,
      materialId: preMaterialId,
    });
    const title =
      page.title?.trim() || item.fetched_title?.trim() || item.url;
    const drafts = chunkMarkdown(page.markdown, title);
    const created = await createSourceWithChunks({
      id: preMaterialId,
      subject_id: subject.id,
      title,
      source_type: "website",
      original_ref: page.finalUrl,
      raw_text: page.markdown,
      chunks: drafts,
    });

    for (const asset of page.extractedMediaAssets) {
      const mediaUrl = asset.public_url || `/api/media/${asset.file_path}`;
      const matchedChunk =
        created.chunks.find((c) => c.content_markdown.includes(mediaUrl)) ||
        created.chunks[0];
      if (matchedChunk) {
        await updateMediaAsset(asset.id, { chunk_id: matchedChunk.id });
      }
    }

    return {
      materialId: created.source.id,
      chunkCount: created.chunks.length,
    };
  } catch (err) {
    await deleteMediaAssetsByMaterial(preMaterialId);
    throw err;
  }
}

export async function commitBulkLinks(params: {
  userId: string;
  decisions: BulkLinkCommitDecision[];
}): Promise<{
  results: BulkLinkCommitResult[];
  items: BulkLinkItem[];
  createdSubjects: Subject[];
}> {
  const queueUserId = normalizeQueueUserId(params.userId);
  const userScope = getDbUserScope(params.userId);
  const db = await getDbClient();

  const existingSubjects = await listSubjects(userScope);
  const subjectById = new Map(existingSubjects.map((s) => [s.id, s]));
  const batchCreatedByLowerTitle = new Map<string, Subject>();
  const createdSubjects: Subject[] = [];
  const results: BulkLinkCommitResult[] = [];

  for (const decision of params.decisions) {
    const itemId = typeof decision.id === "string" ? decision.id.trim() : "";
    if (!itemId) continue;

    const row =
      (await db.queryOne<BulkLinkQueueRow>(
        "SELECT * FROM bulk_link_queue WHERE id = ? AND user_id = ? LIMIT 1",
        [itemId, queueUserId]
      )) ?? undefined;

    if (!row) {
      results.push({
        id: itemId,
        action: decision.action,
        status: "failed",
        error: "Queued link not found.",
      });
      continue;
    }

    const item = mapQueueRow(row);
    const ts = nowIso();

    if (decision.action === "dismiss") {
      await db.execute(
        `UPDATE bulk_link_queue
         SET status = 'dismissed', error_message = NULL, updated_at = ?
         WHERE id = ? AND user_id = ?`,
        [ts, item.id, queueUserId]
      );
      results.push({
        id: item.id,
        action: "dismiss",
        status: "dismissed",
      });
      continue;
    }

    try {
      let targetSubject: Subject | null = null;
      const createTitle =
        typeof decision.createSubjectTitle === "string"
          ? decision.createSubjectTitle.trim()
          : "";

      if (createTitle) {
        const key = createTitle.toLowerCase();
        const existingInBatch = batchCreatedByLowerTitle.get(key);
        const existingInWorkspace = existingSubjects.find(
          (s) => s.title.trim().toLowerCase() === key
        );
        if (existingInBatch) {
          targetSubject = existingInBatch;
        } else if (existingInWorkspace) {
          targetSubject = existingInWorkspace;
        } else {
          const domain: DomainCategory = isValidDomain(decision.domainCategory)
            ? decision.domainCategory
            : inferDomainCategoryFromText(
                `${createTitle} ${item.fetched_title || ""} ${item.fetched_description || ""}`
              );
          const createdSubj = await createSubject({
            title: createTitle.slice(0, 120),
            objective: `Study and master curated resources for ${createTitle.slice(0, 120)}.`,
            domain_category: domain,
            user_id: userScope,
          });
          batchCreatedByLowerTitle.set(key, createdSubj);
          subjectById.set(createdSubj.id, createdSubj);
          existingSubjects.push(createdSubj);
          createdSubjects.push(createdSubj);
          targetSubject = createdSubj;
        }
      } else {
        const requestedSubjectId =
          typeof decision.subjectId === "string" && decision.subjectId.trim()
            ? decision.subjectId.trim()
            : item.suggested_subject_id;
        if (requestedSubjectId) {
          targetSubject =
            subjectById.get(requestedSubjectId) ??
            (await getSubject(requestedSubjectId, userScope));
          if (targetSubject) {
            subjectById.set(targetSubject.id, targetSubject);
          }
        }
      }

      if (!targetSubject) {
        throw new Error("Target subject not found or not selected.");
      }

      // Resolve objective only if it belongs to targetSubject
      let targetObjectiveId: string | null = null;
      const explicitObjectiveId =
        decision.objectiveId !== undefined
          ? typeof decision.objectiveId === "string" && decision.objectiveId.trim()
            ? decision.objectiveId.trim()
            : null
          : !createTitle && targetSubject.id === item.suggested_subject_id
            ? item.suggested_objective_id
            : null;

      if (explicitObjectiveId) {
        const objRow =
          (await db.queryOne<{ id: string }>(
            "SELECT id FROM subject_objectives WHERE id = ? AND subject_id = ? LIMIT 1",
            [explicitObjectiveId, targetSubject.id]
          )) ?? undefined;
        if (objRow) {
          targetObjectiveId = objRow.id;
        }
      }

      const ingested = await ingestSingleBulkItem({
        item,
        subject: targetSubject,
      });

      if (targetSubject.subject_mode === "current_affairs") {
        try {
          const matChunks = await db.query<Chunk>(
            "SELECT * FROM chunks WHERE material_id = ? OR source_id = ? ORDER BY order_index ASC",
            [ingested.materialId, ingested.materialId]
          );
          const matRow =
            (await db.queryOne<{ title: string }>(
              "SELECT title FROM study_materials WHERE id = ?",
              [ingested.materialId]
            )) ?? undefined;
          const fullSample = `${matRow?.title || item.fetched_title || ""} ${matChunks[0]?.content_markdown?.slice(0, 600) || ""}`;
          const eventDate = extractDateFromText(fullSample) || todayIsoDate();
          const pubName =
            inferPublicationFromText(fullSample) ||
            inferPublicationFromUrl(item.url);
          const caSourceId = newId();
          const caTs = nowIso();
          const entryChunk = matChunks[0] ?? null;
          const headline = (
            matRow?.title ||
            item.fetched_title ||
            entryChunk?.topic_title ||
            item.url
          ).slice(0, 180);
          const summaryMd = entryChunk
            ? entryChunk.content_markdown.slice(0, 2400)
            : `Imported resource from ${item.url}`;
          const theme = classifyCaTheme(`${headline}\n${summaryMd}`);

          await db.execute(
            `INSERT INTO ca_sources (
              id, user_id, subject_id, material_id, publication_name, language,
              coverage_type, edition_date, edition_end_date, source_format,
              file_name, entry_count, created_at
            ) VALUES (?, ?, ?, ?, ?, 'en', 'daily', ?, NULL, ?, ?, 1, ?)`,
            [
              caSourceId,
              queueUserId,
              targetSubject.id,
              ingested.materialId,
              pubName,
              eventDate,
              item.source_type === "pdf" ? "pdf" : "url",
              item.url,
              caTs,
            ]
          );

          const thread = await linkEntryToIssueThread({
            subjectId: targetSubject.id,
            userId: queueUserId,
            headline,
            theme,
            eventDate,
            keyFacts: [],
            summaryMarkdown: summaryMd,
          });

          await db.execute(
            `INSERT INTO ca_entries (
              id, user_id, subject_id, ca_source_id, chunk_id, issue_thread_id,
              event_date, publication_name, headline, theme, summary_markdown,
              key_facts_json, relevance, status, last_tested_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'medium', 'unread', NULL, ?, ?)`,
            [
              newId(),
              queueUserId,
              targetSubject.id,
              caSourceId,
              entryChunk?.id ?? null,
              thread.id,
              eventDate,
              pubName,
              headline,
              theme,
              summaryMd,
              caTs,
              caTs,
            ]
          );
        } catch {
          // Non-fatal: material itself already ingested into chunks
        }
      }

      if (targetObjectiveId) {
        try {
          await addObjectiveItem(targetObjectiveId, {
            item_type: "material",
            material_id: ingested.materialId,
          });
        } catch {
          // Do not fail material ingestion if objective link fails
        }
      }

      await db.execute(
        `UPDATE bulk_link_queue
         SET suggested_subject_id = ?, suggested_objective_id = ?,
             proposed_new_subject_title = NULL, status = 'ingested',
             error_message = NULL, updated_at = ?
         WHERE id = ? AND user_id = ?`,
        [
          targetSubject.id,
          targetObjectiveId,
          nowIso(),
          item.id,
          queueUserId,
        ]
      );

      results.push({
        id: item.id,
        action: "ingest",
        status: "ingested",
        subjectId: targetSubject.id,
        objectiveId: targetObjectiveId,
        materialId: ingested.materialId,
        chunkCount: ingested.chunkCount,
      });
    } catch (err) {
      const errorMessage =
        err instanceof Error && err.message
          ? err.message
          : "Failed to ingest link.";
      await db.execute(
        `UPDATE bulk_link_queue
         SET status = 'failed', error_message = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
        [errorMessage.slice(0, 500), nowIso(), item.id, queueUserId]
      );

      results.push({
        id: item.id,
        action: "ingest",
        status: "failed",
        error: errorMessage,
      });
    }
  }

  return {
    results,
    items: await listBulkLinksForUser(params.userId),
    createdSubjects,
  };
}
