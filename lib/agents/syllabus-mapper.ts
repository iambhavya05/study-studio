import { newId, nowIso } from "@/lib/db";
import { getDbClient, type DbClient } from "@/lib/db/client";
import { hasConfiguredApiKey } from "@/lib/ai/provider";
import {
  callTieredGeminiJson,
  cleanTextDeterministically,
  computeContentDedupHash,
  computeJaccardShingleSimilarity,
  ensureChunkThreeLayerProvenance,
  formatMediaTimestamp,
  normalizeDevanagariDigits,
  normalizeForDedup,
} from "@/lib/exam/provenance";
import type {
  ProvenanceLayer,
  SourceConflictItem,
  SyllabusLinkType,
  SyllabusNode,
  SyllabusNodeLink,
} from "@/types/study-studio-v6-5";

const DEDUP_SHINGLE_THRESHOLD = 0.85;

export interface MapTrackSourcesParams {
  trackId: string;
  subjectIds?: string[];
  chunkIds?: string[];
  caEntryIds?: string[];
  useAi?: boolean;
}

export interface MapTrackSourcesResult {
  mappedLinks: number;
  skippedDuplicates: number;
  flaggedConflicts: number;
  links: SyllabusNodeLink[];
}

export type ConflictResolutionType = "keep_this" | "dismiss_this" | "keep_both";

export interface ResolveSyllabusConflictParams {
  trackId: string;
  linkId: string;
  resolution: ConflictResolutionType;
}

interface CandidateSourceItem {
  linkType: SyllabusLinkType;
  targetId: string;
  subjectId: string;
  title: string;
  chapterTitle: string;
  text: string;
  rawExcerpt: string;
  cleanedExcerpt: string | null;
  sourcePageRef: string | null;
  provenanceLayer: ProvenanceLayer;
  isCurrentAffairs: boolean;
  caTheme?: string;
}

interface ExistingNodeLinkHydrated {
  id: string;
  syllabus_node_id: string;
  link_type: SyllabusLinkType;
  target_id: string;
  provenance_layer: ProvenanceLayer;
  relevance_score: number;
  dedup_hash: string | null;
  conflict_flag: 0 | 1;
  conflict_note: string | null;
  conflict_resolved_at: string | null;
  created_at: string;
  target_title: string;
  source_page_ref: string | null;
  raw_excerpt: string;
  cleaned_excerpt: string | null;
  effective_text: string;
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

const SHORT_DOMAIN_TOKENS = new Set([
  "ipc", "bns", "crpc", "bnss", "iea", "bsa", "rbi", "gdp", "cpi", "wpi",
  "gst", "fir", "pib", "sc", "hc", "rc", "cr", "ca", "gk", "ai", "ml",
  "uk", "us", "eu", "un", "tax", "law", "act", "irac", "sebi", "cbdc",
]);

const SYNONYM_GROUPS: string[][] = [
  ["ipc", "indian penal code", "bns", "bharatiya nyaya sanhita", "penal", "criminal", "offence", "offense", "murder", "homicide"],
  ["crpc", "code of criminal procedure", "bnss", "bharatiya nagarik suraksha sanhita", "criminal procedure", "bail", "fir", "arrest", "cognizable"],
  ["iea", "indian evidence act", "bsa", "bharatiya sakshya adhiniyam", "evidence", "admissibility", "confession", "witness"],
  ["constitution", "constitutional", "polity", "fundamental rights", "article", "writ", "basic structure", "judicial review", "dpsp", "parliament"],
  ["contract", "agreement", "offer", "acceptance", "consideration", "breach", "void", "voidable", "indemnity", "damages"],
  ["tort", "torts", "negligence", "defamation", "nuisance", "strict liability", "vicarious", "duty of care"],
  ["economy", "economic", "economics", "finance", "monetary", "fiscal", "rbi", "repo rate", "inflation", "cpi", "gdp", "banking", "budget"],
  ["current affairs", "general knowledge", "contemporary", "news", "policy", "governance", "summit", "treaty", "scheme", "bill"],
  ["reading comprehension", "passage", "main idea", "central theme", "tone", "inference"],
  ["critical reasoning", "logical reasoning", "premise", "conclusion", "assumption", "strengthen", "weaken", "paradox", "fallacy"],
  ["legal reasoning", "legal aptitude", "rule extraction", "fact principle", "irac", "ratio", "precedent", "exception"],
  ["analytical writing", "essay", "thesis", "counterargument", "counter argument", "precision"],
];

const REPEALED_STATUS_PATTERNS = [
  /\b(?:repealed|struck\s+down|unconstitutional|omitted|abolished|overruled|invalidated|rescinded|quashed|void|null\s+and\s+void|no\s+longer\s+(?:in\s+force|valid|applicable)|not\s+applicable|does\s+not\s+apply|do\s+not\s+apply|ceased\s+to\s+exist|prohibited|forbidden|barred|exempt(?:ed)?)\b/i,
  /निरस्त|असंवैधानिक|समाप्त|खारिज|अमान्य|वर्जित|प्रतिबंधित|लागू\s+नहीं/,
];

const IN_FORCE_STATUS_PATTERNS = [
  /\b(?:in\s+force|remains\s+(?:valid|in\s+force|applicable)|(?:is|are|remains)\s+applicable|applies\s+to|governing|upheld|(?:held|declared|is|are|remains)\s+constitutional|enforceable|validly\s+enacted|continues\s+to\s+apply|mandatory|compulsory|permitted|allowed|shall\s+apply)\b/i,
  /लागू\s+है|प्रभावी\s+है|वैध\s+है|अनिवार्य/,
];

const METRIC_ANCHORS: Array<{ label: string; pattern: RegExp }> = [
  { label: "repo rate", pattern: /\brepo\s+rate\b/i },
  { label: "inflation / CPI / GDP", pattern: /\b(?:inflation|cpi|wpi|gdp|growth\s+rate)\b/i },
  { label: "unanswered penalty", pattern: /\bunanswered(?:\s+penalty|\s+marks)?\b/i },
  { label: "wrong / negative marking", pattern: /\b(?:wrong|negative)\s+(?:marking|penalty)\b/i },
  { label: "correct marks", pattern: /\bcorrect\s+marks?\b/i },
  { label: "duration / time limit", pattern: /\b(?:duration|time\s+limit|minutes|hours)\b/i },
  { label: "shortlist ratio", pattern: /\b(?:shortlist\s+ratio|ratio)\b/i },
  { label: "word limit", pattern: /\bword\s+limit\b/i },
  { label: "imprisonment / sentence", pattern: /\b(?:imprisonment|jail|sentence|punishment|term)\b/i },
  { label: "fine / compensation", pattern: /\b(?:fine|penalty|compensation|crore|lakh)\b/i },
  { label: "age limit", pattern: /\bage\s*(?:limit|minimum|maximum)?\b/i },
  { label: "quorum / majority / threshold", pattern: /\b(?:quorum|majority|threshold|cutoff|percent|%)\b/i },
  { label: "seats / strength", pattern: /\b(?:seats?|judges?|members?|strength)\b/i },
  { label: "tax / GST / rate", pattern: /\b(?:tax|gst|duty|interest\s+rate|rate)\b/i },
];

const DATED_EVENT_ANCHORS =
  /\b(?:commenced|effective\s+from|enacted|came\s+into\s+force|passed\s+on|notified\s+on|deadline|last\s+date|exam\s+date|judgment\s+date|amended\s+in|established\s+in|repealed\s+on|ratified|enforced)\b/i;

/**
 * Legacy-to-replacement Indian statutory equivalents where asserting the legacy
 * statute vs new statute for the same offence indicates a transition conflict.
 */
const STATUTE_TRANSITION_PAIRS: Array<{
  legacyCode: "ipc" | "crpc" | "iea";
  legacySec: string;
  newCode: "bns" | "bnss" | "bsa";
  newSec: string;
  topic: string;
}> = [
  { legacyCode: "ipc", legacySec: "302", newCode: "bns", newSec: "103", topic: "murder punishment" },
  { legacyCode: "ipc", legacySec: "304", newCode: "bns", newSec: "105", topic: "culpable homicide" },
  { legacyCode: "ipc", legacySec: "304a", newCode: "bns", newSec: "106", topic: "negligent death" },
  { legacyCode: "ipc", legacySec: "307", newCode: "bns", newSec: "109", topic: "attempt to murder" },
  { legacyCode: "ipc", legacySec: "124a", newCode: "bns", newSec: "152", topic: "sedition / sovereignty" },
  { legacyCode: "ipc", legacySec: "375", newCode: "bns", newSec: "63", topic: "sexual offence" },
  { legacyCode: "ipc", legacySec: "376", newCode: "bns", newSec: "64", topic: "sexual assault punishment" },
  { legacyCode: "ipc", legacySec: "378", newCode: "bns", newSec: "303", topic: "theft" },
  { legacyCode: "ipc", legacySec: "379", newCode: "bns", newSec: "303", topic: "punishment for theft" },
  { legacyCode: "ipc", legacySec: "420", newCode: "bns", newSec: "318", topic: "cheating" },
  { legacyCode: "ipc", legacySec: "499", newCode: "bns", newSec: "356", topic: "defamation" },
  { legacyCode: "ipc", legacySec: "500", newCode: "bns", newSec: "356", topic: "defamation punishment" },
  { legacyCode: "crpc", legacySec: "41", newCode: "bnss", newSec: "35", topic: "arrest without warrant" },
  { legacyCode: "crpc", legacySec: "144", newCode: "bnss", newSec: "163", topic: "urgent nuisance order" },
  { legacyCode: "crpc", legacySec: "154", newCode: "bnss", newSec: "173", topic: "FIR registration" },
  { legacyCode: "crpc", legacySec: "438", newCode: "bnss", newSec: "482", topic: "anticipatory bail" },
  { legacyCode: "crpc", legacySec: "482", newCode: "bnss", newSec: "528", topic: "inherent powers of High Court" },
  { legacyCode: "iea", legacySec: "65b", newCode: "bsa", newSec: "63", topic: "electronic evidence admissibility" },
];

function sqlIn(values: string[]): string {
  return values.map(() => "?").join(",");
}

function buildSnippet(text: string, maxLen = 220): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function extractMeaningfulTokens(text: string): string[] {
  const norm = normalizeForDedup(text);
  if (!norm) return [];
  const out = new Set<string>();
  for (const w of norm.split(" ")) {
    if (!w || STOPWORDS.has(w)) continue;
    if (/^\d+$/.test(w)) continue;
    if (w.length < 3 && !SHORT_DOMAIN_TOKENS.has(w)) continue;
    out.add(w);
  }
  return Array.from(out);
}

function expandWithSynonyms(text: string, baseTokens: string[]): Set<string> {
  const expanded = new Set(baseTokens);
  const lower = normalizeDevanagariDigits(text || "").toLowerCase();

  for (const group of SYNONYM_GROUPS) {
    const matched = group.some((term) =>
      term.includes(" ") ? lower.includes(term) : expanded.has(term)
    );
    if (matched) {
      for (const term of group) {
        for (const piece of term.split(/\s+/)) {
          if (piece.length >= 2 && !STOPWORDS.has(piece)) {
            expanded.add(piece);
          }
        }
      }
    }
  }

  return expanded;
}

function extractLegalProvisions(text: string): string[] {
  const norm = normalizeDevanagariDigits(text || "").toLowerCase();
  const matches =
    norm.match(
      /\b(?:article|art\.|section|sec\.|s\.|rule|clause|schedule|amendment|order)\s+\d+[a-z0-9()-]*/gi
    ) || [];
  const hindiMatches =
    norm.match(/(?:अनुच्छेद|धारा|नियम)\s+\d+[a-z\u0900-\u097f()\-]*/gi) || [];
  const out = new Set<string>();
  for (const m of [...matches, ...hindiMatches]) {
    out.add(
      m
        .replace(/\bart\.\s*/i, "article ")
        .replace(/\b(?:sec\.|s\.)\s*/i, "section ")
        .replace(/\s+/g, " ")
        .trim()
    );
  }
  return Array.from(out);
}

interface StatuteMention {
  code: "ipc" | "bns" | "crpc" | "bnss" | "iea" | "bsa";
  section: string;
  label: string;
}

function extractCodeStatuteMentions(text: string): StatuteMention[] {
  const norm = normalizeDevanagariDigits(text || "");
  const codePatterns: Array<{
    code: StatuteMention["code"];
    codeRe: string;
    display: string;
  }> = [
    { code: "ipc", codeRe: "(?:IPC|Indian\\s+Penal\\s+Code)", display: "IPC" },
    { code: "bns", codeRe: "(?:BNS|Bharatiya\\s+Nyaya\\s+Sanhita)", display: "BNS" },
    {
      code: "crpc",
      codeRe: "(?:Cr\\.?P\\.?C\\.?|Code\\s+of\\s+Criminal\\s+Procedure)",
      display: "CrPC",
    },
    {
      code: "bnss",
      codeRe: "(?:BNSS|Bharatiya\\s+Nagarik\\s+Suraksha\\s+Sanhita)",
      display: "BNSS",
    },
    { code: "iea", codeRe: "(?:IEA|Indian\\s+Evidence\\s+Act)", display: "IEA" },
    {
      code: "bsa",
      codeRe: "(?:BSA|Bharatiya\\s+Sakshya\\s+Adhiniyam)",
      display: "BSA",
    },
  ];

  const found: StatuteMention[] = [];
  const seen = new Set<string>();

  for (const cp of codePatterns) {
    // e.g. "IPC Section 302", "IPC S. 302", "BNS 103"
    const r1 = new RegExp(
      `\\b${cp.codeRe}\\s*(?:,\\s*)?(?:Section|Sec\\.?|S\\.?|u\\/s)?\\s*(\\d+[A-Za-z]?)\\b`,
      "gi"
    );
    // e.g. "Section 302 IPC", "Section 302 of the Indian Penal Code"
    const r2 = new RegExp(
      `\\b(?:Section|Sec\\.?|S\\.?|u\\/s)\\s*(\\d+[A-Za-z]?)\\s*(?:of\\s+(?:the\\s+)?)?${cp.codeRe}\\b`,
      "gi"
    );

    for (const re of [r1, r2]) {
      let m: RegExpExecArray | null;
      while ((m = re.exec(norm)) !== null) {
        const sec = m[1].toLowerCase();
        const key = `${cp.code}:${sec}`;
        if (!seen.has(key)) {
          seen.add(key);
          found.push({
            code: cp.code,
            section: sec,
            label: `${cp.display} Section ${m[1].toUpperCase()}`,
          });
        }
      }
    }
  }

  return found;
}

function splitSentences(text: string): string[] {
  return (text || "")
    .replace(/\r\n/g, "\n")
    .split(/(?<=[.!?।॥])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
}

function matchesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((p) => p.test(text));
}

function extractNumbersForMetricComparison(sentence: string): number[] {
  const norm = normalizeDevanagariDigits(sentence)
    .replace(
      /\b(?:article|art\.|section|sec\.|s\.|rule|clause|schedule|amendment|part|chapter|order|para|page|p\.)\s*\d+[a-z0-9()-]*/gi,
      " "
    )
    .replace(/(?:अनुच्छेद|धारा|नियम)\s+\d+[a-z\u0900-\u097f()\-]*/gi, " ")
    .replace(
      /\b\d+[a-z]?\s*(?:of\s+(?:the\s+)?)?(?:IPC|BNS|Cr\.?P\.?C\.?|BNSS|IEA|BSA)\b/gi,
      " "
    )
    .replace(/\b(?:19|20)\d{2}\b/g, " ");

  const matches = norm.match(/(?<![a-z0-9])-?\d+(?:\.\d+)?(?![a-z0-9])/gi) || [];
  return matches.map((m) => Number(m)).filter((n) => Number.isFinite(n));
}

function extractDatesAndYears(text: string): {
  isoDates: string[];
  years: string[];
} {
  const norm = normalizeDevanagariDigits(text || "");
  const isoDates = Array.from(
    new Set(
      norm.match(
        /\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g
      ) || []
    )
  );
  const years = Array.from(new Set(norm.match(/\b(?:19|20)\d{2}\b/g) || []));
  return { isoDates, years };
}

/**
 * Deterministic source contradiction detector covering:
 * 1) Repealed vs replacement statutes (e.g. IPC Section 302 vs BNS Section 103, CrPC vs BNSS, IEA vs BSA)
 * 2) Opposite legal validity rules (repealed/struck down vs in force/valid)
 * 3) Mismatched numeric figures/percentages/thresholds on shared metrics or entities
 * 4) Conflicting dates/years on shared dated events
 */
export function detectSourceContradictionDeterministic(
  textA: string,
  textB: string
): { contradicts: boolean; reason: string } {
  const mentionsA = extractCodeStatuteMentions(textA);
  const mentionsB = extractCodeStatuteMentions(textB);

  const tokensA = new Set(extractMeaningfulTokens(textA));
  const tokensB = new Set(extractMeaningfulTokens(textB));
  const sharedTokens = Array.from(tokensA).filter((t) => tokensB.has(t));

  // 1. Repealed vs Enacted Replacement Statute Conflict (IPC<->BNS, CrPC<->BNSS, IEA<->BSA)
  if (mentionsA.length > 0 && mentionsB.length > 0) {
    const codesA = new Set(mentionsA.map((m) => m.code));
    const codesB = new Set(mentionsB.map((m) => m.code));

    const codePairs: Array<["ipc" | "crpc" | "iea", "bns" | "bnss" | "bsa"]> = [
      ["ipc", "bns"],
      ["crpc", "bnss"],
      ["iea", "bsa"],
    ];

    for (const [legacyCode, newCode] of codePairs) {
      const aHasLegacyOnly = codesA.has(legacyCode) && !codesA.has(newCode);
      const bHasNewOnly = codesB.has(newCode) && !codesB.has(legacyCode);
      const bHasLegacyOnly = codesB.has(legacyCode) && !codesB.has(newCode);
      const aHasNewOnly = codesA.has(newCode) && !codesA.has(legacyCode);

      if ((aHasLegacyOnly && bHasNewOnly) || (bHasLegacyOnly && aHasNewOnly)) {
        const legacySide = aHasLegacyOnly ? mentionsA : mentionsB;
        const newSide = aHasLegacyOnly ? mentionsB : mentionsA;
        const legacyItem = legacySide.find((m) => m.code === legacyCode)!;
        const newItem = newSide.find((m) => m.code === newCode)!;

        const mappedPair = STATUTE_TRANSITION_PAIRS.find(
          (p) =>
            p.legacyCode === legacyCode &&
            p.newCode === newCode &&
            legacySide.some((l) => l.section === p.legacySec) &&
            newSide.some((n) => n.section === p.newSec)
        );

        if (mappedPair) {
          return {
            contradicts: true,
            reason: `Repealed statute vs replacement conflict: ${legacyItem.label} vs ${newItem.label} (${mappedPair.topic}).`,
          };
        }

        if (sharedTokens.length >= 1) {
          return {
            contradicts: true,
            reason: `Repealed statute vs replacement conflict: ${legacyItem.label} vs ${newItem.label} on overlapping topic (${sharedTokens.slice(0, 3).join(", ")}).`,
          };
        }
      }
    }
  }

  const provsA = extractLegalProvisions(textA);
  const provsB = new Set(extractLegalProvisions(textB));
  const sharedProvs = provsA.filter((p) => provsB.has(p));

  if (sharedTokens.length < 2 && sharedProvs.length === 0) {
    return { contradicts: false, reason: "" };
  }

  const sentsA = splitSentences(textA);
  const sentsB = splitSentences(textB);

  // 2. Opposite legal status ("repealed / struck down" vs "in force / valid")
  for (const sa of sentsA) {
    const saNeg = matchesAny(sa, REPEALED_STATUS_PATTERNS);
    const saPos = matchesAny(sa, IN_FORCE_STATUS_PATTERNS);
    if (!saNeg && !saPos) continue;
    const saTokens = new Set(extractMeaningfulTokens(sa));
    const saProvs = new Set(extractLegalProvisions(sa));

    for (const sb of sentsB) {
      const sbNeg = matchesAny(sb, REPEALED_STATUS_PATTERNS);
      const sbPos = matchesAny(sb, IN_FORCE_STATUS_PATTERNS);
      if (!sbNeg && !sbPos) continue;

      const opposite = (saNeg && sbPos && !saPos) || (saPos && sbNeg && !saNeg);
      if (!opposite) continue;

      const sbTokens = new Set(extractMeaningfulTokens(sb));
      const sbProvs = extractLegalProvisions(sb);
      const sentSharedProv = sbProvs.find((p) => saProvs.has(p));
      const sentTokenOverlap = Array.from(saTokens).filter((t) =>
        sbTokens.has(t)
      ).length;

      if (sentSharedProv || sentTokenOverlap >= 2) {
        const anchor =
          sentSharedProv || sharedProvs[0] || sharedTokens.slice(0, 2).join(" / ");
        return {
          contradicts: true,
          reason: `Conflicting validity rule for ${anchor} (repealed/invalid vs in force/valid).`,
        };
      }
    }
  }

  // 3. Conflicting numeric figures on shared metric anchors or overlapping entities
  for (const metric of METRIC_ANCHORS) {
    const metricSentsA = sentsA.filter((s) => metric.pattern.test(s));
    const metricSentsB = sentsB.filter((s) => metric.pattern.test(s));
    if (metricSentsA.length === 0 || metricSentsB.length === 0) continue;

    for (const sa of metricSentsA) {
      const numsA = extractNumbersForMetricComparison(sa);
      if (numsA.length === 0) continue;
      const saToks = new Set(extractMeaningfulTokens(sa));

      for (const sb of metricSentsB) {
        const numsB = extractNumbersForMetricComparison(sb);
        if (numsB.length === 0) continue;
        const sbToks = new Set(extractMeaningfulTokens(sb));
        const overlap = Array.from(saToks).filter((t) => sbToks.has(t)).length;
        if (overlap < 2 && sharedProvs.length === 0) continue;

        const hasSameNumber = numsA.some((a) =>
          numsB.some((b) => Math.abs(a - b) < 1e-6)
        );
        if (!hasSameNumber) {
          return {
            contradicts: true,
            reason: `Conflicting numeric values for ${metric.label} (${numsA.join(", ")} vs ${numsB.join(", ")}).`,
          };
        }

        // Also check when multiple numbers exist and one value diverges (e.g. "75 Qs and -0.25" vs "75 Qs and -0.5")
        if (
          numsA.length === numsB.length &&
          numsA.length > 1 &&
          numsA.some((a) => !numsB.some((b) => Math.abs(a - b) < 1e-6))
        ) {
          const diffA = numsA.filter(
            (a) => !numsB.some((b) => Math.abs(a - b) < 1e-6)
          );
          const diffB = numsB.filter(
            (b) => !numsA.some((a) => Math.abs(a - b) < 1e-6)
          );
          return {
            contradicts: true,
            reason: `Conflicting numeric values for ${metric.label} (${diffA.join(", ")} vs ${diffB.join(", ")}).`,
          };
        }
      }
    }
  }

  // 3b. General entity-overlapping numeric mismatch (when no named metric keyword matched)
  for (const sa of sentsA) {
    const numsA = extractNumbersForMetricComparison(sa);
    if (numsA.length === 0) continue;
    const saToks = new Set(extractMeaningfulTokens(sa));

    for (const sb of sentsB) {
      const numsB = extractNumbersForMetricComparison(sb);
      if (numsB.length === 0) continue;
      const sbToks = new Set(extractMeaningfulTokens(sb));
      const overlap = Array.from(saToks).filter((t) => sbToks.has(t)).length;
      if (overlap < 3) continue;

      const hasSameNumber = numsA.some((a) =>
        numsB.some((b) => Math.abs(a - b) < 1e-6)
      );
      if (!hasSameNumber) {
        return {
          contradicts: true,
          reason: `Conflicting numeric figures on overlapping claim (${numsA.join(", ")} vs ${numsB.join(", ")}).`,
        };
      }
    }
  }

  // 4. Conflicting ISO dates or years on shared dated events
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
        if (!dA.isoDates.some((x) => dB.isoDates.includes(x))) {
          return {
            contradicts: true,
            reason: `Conflicting dates (${dA.isoDates.join(", ")} vs ${dB.isoDates.join(", ")}).`,
          };
        }
      } else if (dA.years.length > 0 && dB.years.length > 0) {
        if (!dA.years.some((x) => dB.years.includes(x))) {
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

  const hasSpecific = (t: string) =>
    /\d/.test(normalizeDevanagariDigits(t)) ||
    extractLegalProvisions(t).length > 0 ||
    extractCodeStatuteMentions(t).length > 0 ||
    matchesAny(t, REPEALED_STATUS_PATTERNS) ||
    matchesAny(t, IN_FORCE_STATUS_PATTERNS);

  return hasSpecific(textA) && hasSpecific(textB);
}

async function detectContradiction(params: {
  newLabel: string;
  newText: string;
  existingLabel: string;
  existingText: string;
  useAi: boolean;
}): Promise<{ contradicts: boolean; reason: string }> {
  const det = detectSourceContradictionDeterministic(
    params.newText,
    params.existingText
  );
  if (det.contradicts) {
    return det;
  }

  if (
    !params.useAi ||
    !(await hasConfiguredApiKey()) ||
    !hasOverlapAndSpecificClaims(params.newText, params.existingText)
  ) {
    return { contradicts: false, reason: "" };
  }

  const aiCheck = await callTieredGeminiJson<{
    contradicts?: boolean;
    reason?: string;
  }>({
    systemInstruction:
      "You compare two study source excerpts mapped to the same syllabus node for factual, numeric, chronological, or statutory contradictions (e.g., repealed IPC vs active BNS, incompatible figures or dates on the same entity). Set contradicts=true ONLY when claims are genuinely incompatible.",
    prompt: [
      `New Source (${params.newLabel}):\n${params.newText.slice(0, 1800)}`,
      `Existing Source (${params.existingLabel}):\n${params.existingText.slice(0, 1800)}`,
    ].join("\n\n"),
    jsonDescription: `{ "contradicts": boolean, "reason": "string (concise summary of contradiction or empty)" }`,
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

async function loadCandidateSourceItems(params: {
  trackId: string;
  subjectIds?: string[];
  chunkIds?: string[];
  caEntryIds?: string[];
}): Promise<{ items: CandidateSourceItem[]; chunkIdsForProvenance: string[] }> {
  const db = await getDbClient();
  const explicitSubjectIds = Array.isArray(params.subjectIds)
    ? Array.from(new Set(params.subjectIds.map((s) => s.trim()).filter(Boolean)))
    : undefined;
  const explicitChunkIds = Array.isArray(params.chunkIds)
    ? Array.from(new Set(params.chunkIds.map((s) => s.trim()).filter(Boolean)))
    : undefined;
  const explicitCaIds = Array.isArray(params.caEntryIds)
    ? Array.from(new Set(params.caEntryIds.map((s) => s.trim()).filter(Boolean)))
    : undefined;

  let targetSubjectIds: string[] = explicitSubjectIds ?? [];
  if (!explicitSubjectIds) {
    const linkedRows = await db.query<{ subject_id: string }>(
      `SELECT subject_id FROM track_subjects WHERE track_id = ?
         UNION
         SELECT DISTINCT subject_id FROM exam_sections WHERE track_id = ? AND subject_id IS NOT NULL
         UNION
         SELECT DISTINCT subject_id FROM syllabus_nodes WHERE track_id = ? AND subject_id IS NOT NULL`,
      [params.trackId, params.trackId, params.trackId]
    );
    targetSubjectIds = Array.from(
      new Set(linkedRows.map((r) => r.subject_id).filter(Boolean))
    );
  }

  const caRows: Array<{
    id: string;
    subject_id: string;
    chunk_id: string | null;
    event_date: string;
    publication_name: string;
    headline: string;
    theme: string;
    summary_markdown: string;
    key_facts_json: string;
    chunk_raw_text: string | null;
    chunk_cleaned_text: string | null;
    chunk_source_page_ref: string | null;
  }> = [];

  if (explicitCaIds !== undefined) {
    if (explicitCaIds.length > 0) {
      const rows = await db.query<(typeof caRows)[number]>(
        `SELECT ce.id, ce.subject_id, ce.chunk_id, ce.event_date,
                  ce.publication_name, ce.headline, ce.theme, ce.summary_markdown,
                  ce.key_facts_json,
                  c.raw_text AS chunk_raw_text,
                  c.cleaned_text AS chunk_cleaned_text,
                  c.source_page_ref AS chunk_source_page_ref
           FROM ca_entries ce
           LEFT JOIN chunks c ON c.id = ce.chunk_id
           WHERE ce.id IN (${sqlIn(explicitCaIds)})
           ORDER BY ce.event_date DESC`,
        explicitCaIds
      );
      caRows.push(...rows);
    }
  } else if (explicitChunkIds === undefined && targetSubjectIds.length > 0) {
    const rows = await db.query<(typeof caRows)[number]>(
      `SELECT ce.id, ce.subject_id, ce.chunk_id, ce.event_date,
                ce.publication_name, ce.headline, ce.theme, ce.summary_markdown,
                ce.key_facts_json,
                c.raw_text AS chunk_raw_text,
                c.cleaned_text AS chunk_cleaned_text,
                c.source_page_ref AS chunk_source_page_ref
         FROM ca_entries ce
         LEFT JOIN chunks c ON c.id = ce.chunk_id
         WHERE ce.subject_id IN (${sqlIn(targetSubjectIds)})
         ORDER BY ce.event_date DESC`,
      targetSubjectIds
    );
    caRows.push(...rows);
  }

  const caOwnedChunkIds = new Set(
    caRows.map((c) => c.chunk_id).filter((id): id is string => Boolean(id))
  );

  const chunkRows: Array<{
    id: string;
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
    media_start_sec: number | null;
    media_end_sec: number | null;
    source_type: string | null;
    subject_mode: string | null;
  }> = [];

  if (explicitChunkIds !== undefined) {
    if (explicitChunkIds.length > 0) {
      const subjectFilter =
        explicitSubjectIds && explicitSubjectIds.length > 0
          ? `AND c.subject_id IN (${sqlIn(explicitSubjectIds)})`
          : "";
      const rows = await db.query<(typeof chunkRows)[number]>(
        `SELECT c.id, c.subject_id, c.source_id, c.material_id, c.chapter_title,
                  c.topic_title, c.content_markdown, c.raw_text, c.cleaned_text,
                  c.provenance_type, c.source_page_ref, c.media_start_sec, c.media_end_sec,
                  COALESCE(s.source_type, sm.source_type, 'manual') AS source_type,
                  subj.subject_mode
           FROM chunks c
           LEFT JOIN sources s ON s.id = c.source_id
           LEFT JOIN study_materials sm ON sm.id = COALESCE(c.material_id, c.source_id)
           LEFT JOIN subjects subj ON subj.id = c.subject_id
           WHERE c.id IN (${sqlIn(explicitChunkIds)}) ${subjectFilter}
           ORDER BY c.order_index ASC`,
        [
          ...explicitChunkIds,
          ...(explicitSubjectIds && explicitSubjectIds.length > 0
            ? explicitSubjectIds
            : []),
        ]
      );
      chunkRows.push(...rows);
    }
  } else if (explicitCaIds === undefined && targetSubjectIds.length > 0) {
    const rows = await db.query<(typeof chunkRows)[number]>(
      `SELECT c.id, c.subject_id, c.source_id, c.material_id, c.chapter_title,
                c.topic_title, c.content_markdown, c.raw_text, c.cleaned_text,
                c.provenance_type, c.source_page_ref, c.media_start_sec, c.media_end_sec,
                COALESCE(s.source_type, sm.source_type, 'manual') AS source_type,
                subj.subject_mode
         FROM chunks c
         LEFT JOIN sources s ON s.id = c.source_id
         LEFT JOIN study_materials sm ON sm.id = COALESCE(c.material_id, c.source_id)
         LEFT JOIN subjects subj ON subj.id = c.subject_id
         WHERE c.subject_id IN (${sqlIn(targetSubjectIds)})
           AND COALESCE(sm.is_active, 1) = 1
         ORDER BY c.order_index ASC`,
      targetSubjectIds
    );
    for (const r of rows) {
      if (!caOwnedChunkIds.has(r.id)) {
        chunkRows.push(r);
      }
    }
  }

  // Materials with zero chunks (so material-only records still map cleanly without double-linking chunked PDFs)
  const materialRows: Array<{
    id: string;
    subject_id: string;
    title: string;
    source_type: string;
    file_name: string | null;
    raw_text: string | null;
    original_ref: string | null;
  }> = [];

  if (
    explicitChunkIds === undefined &&
    explicitCaIds === undefined &&
    targetSubjectIds.length > 0
  ) {
    const rows = await db.query<(typeof materialRows)[number]>(
      `SELECT sm.id, sm.subject_id, sm.title, sm.source_type, sm.file_name,
                s.raw_text, s.original_ref
         FROM study_materials sm
         LEFT JOIN sources s ON s.id = sm.id
         WHERE sm.subject_id IN (${sqlIn(targetSubjectIds)})
           AND COALESCE(sm.is_active, 1) = 1
           AND NOT EXISTS (
             SELECT 1 FROM chunks c
             WHERE c.material_id = sm.id OR c.source_id = sm.id
           )`,
      targetSubjectIds
    );
    materialRows.push(...rows);
  }

  const chunkIdsForProvenance = Array.from(
    new Set([
      ...chunkRows.map((c) => c.id),
      ...Array.from(caOwnedChunkIds),
    ])
  );

  const items: CandidateSourceItem[] = [];

  for (const c of chunkRows) {
    const isVideoSeg =
      c.media_start_sec !== null && c.media_start_sec !== undefined;
    const rawExcerpt = c.raw_text ?? c.content_markdown;
    const cleanedExcerpt = c.cleaned_text ?? null;
    const effectiveText = (cleanedExcerpt || c.content_markdown || rawExcerpt).trim();
    const fallbackTs = isVideoSeg
      ? formatMediaTimestamp(c.media_start_sec!)
      : null;

    items.push({
      linkType: isVideoSeg ? "video_segment" : "chunk",
      targetId: c.id,
      subjectId: c.subject_id,
      title: c.topic_title,
      chapterTitle: c.chapter_title,
      text: `${c.chapter_title}\n${c.topic_title}\n${effectiveText}`,
      rawExcerpt,
      cleanedExcerpt,
      sourcePageRef: c.source_page_ref || fallbackTs,
      provenanceLayer:
        c.provenance_type === "ai_generated"
          ? "ai_generated"
          : cleanedExcerpt
            ? "ai_cleaned"
            : "verbatim",
      isCurrentAffairs:
        c.provenance_type === "current_affairs" ||
        c.subject_mode === "current_affairs",
    });
  }

  for (const ce of caRows) {
    let keyFacts = "";
    try {
      const parsed = JSON.parse(ce.key_facts_json || "[]");
      if (Array.isArray(parsed)) {
        keyFacts = parsed.filter((f) => typeof f === "string").join(" ");
      }
    } catch {
      keyFacts = "";
    }
    const rawExcerpt = ce.chunk_raw_text ?? ce.summary_markdown;
    const cleanedExcerpt =
      ce.chunk_cleaned_text ?? cleanTextDeterministically(ce.summary_markdown);
    const effectiveText = (cleanedExcerpt || ce.summary_markdown || rawExcerpt).trim();

    items.push({
      linkType: "ca_entry",
      targetId: ce.id,
      subjectId: ce.subject_id,
      title: ce.headline,
      chapterTitle: `${ce.publication_name} · ${ce.theme}`,
      text: `${ce.headline}\n${ce.theme}\n${keyFacts}\n${effectiveText}`,
      rawExcerpt,
      cleanedExcerpt,
      sourcePageRef: ce.chunk_source_page_ref || `CA ${ce.event_date}`,
      provenanceLayer: ce.chunk_cleaned_text ? "ai_cleaned" : "verbatim",
      isCurrentAffairs: true,
      caTheme: ce.theme,
    });
  }

  for (const mat of materialRows) {
    const rawText = (mat.raw_text || mat.title).trim();
    const cleanedText = cleanTextDeterministically(rawText);
    items.push({
      linkType: "material",
      targetId: mat.id,
      subjectId: mat.subject_id,
      title: mat.title,
      chapterTitle: mat.file_name || mat.title,
      text: `${mat.title}\n${cleanedText}`,
      rawExcerpt: rawText,
      cleanedExcerpt: cleanedText,
      sourcePageRef: mat.original_ref || null,
      provenanceLayer: "verbatim",
      isCurrentAffairs: false,
    });
  }

  return { items, chunkIdsForProvenance };
}

interface NodeMatchCandidate {
  nodeId: string;
  score: number;
}

function isCaSyllabusNode(node: SyllabusNode): boolean {
  const hay = `${node.title} ${node.description || ""}`.toLowerCase();
  return /\b(?:current\s+affairs|general\s+knowledge|gk|ca|contemporary|news)\b/.test(
    hay
  );
}

function scoreItemAgainstNodesTier1(
  item: CandidateSourceItem,
  allNodes: SyllabusNode[]
): NodeMatchCandidate[] {
  const parentIds = new Set(
    allNodes.map((n) => n.parent_id).filter((id): id is string => Boolean(id))
  );
  const leafNodes = allNodes.filter((n) => !parentIds.has(n.id));
  const candidateNodes = leafNodes.length > 0 ? leafNodes : allNodes;
  const nodeById = new Map(allNodes.map((n) => [n.id, n]));

  const itemBaseTokens = extractMeaningfulTokens(item.text);
  const itemTokens = expandWithSynonyms(item.text, itemBaseTokens);
  const itemLower = item.text.toLowerCase();
  const itemProvisions = new Set(extractLegalProvisions(item.text));
  const itemCodeMentions = extractCodeStatuteMentions(item.text);

  const scored: NodeMatchCandidate[] = [];

  for (const node of candidateNodes) {
    const parent = node.parent_id ? nodeById.get(node.parent_id) : undefined;
    const nodeOwnText = `${node.title} ${node.description || ""}`;
    const nodeBaseTokens = extractMeaningfulTokens(nodeOwnText);
    const nodeTokens = expandWithSynonyms(nodeOwnText, nodeBaseTokens);

    let matchedBase = 0;
    for (const nt of nodeBaseTokens) {
      if (itemTokens.has(nt)) matchedBase += 1;
    }
    let matchedExpanded = 0;
    for (const nt of nodeTokens) {
      if (itemTokens.has(nt)) matchedExpanded += 1;
    }

    const baseRecall =
      nodeBaseTokens.length > 0 ? matchedBase / nodeBaseTokens.length : 0;
    const expandedRecall =
      nodeTokens.size > 0 ? matchedExpanded / nodeTokens.size : 0;

    let score = baseRecall * 0.58 + expandedRecall * 0.25;
    if (matchedBase >= 2) score += 0.12;

    // Exact title phrase or title token overlap
    const titleLower = node.title.trim().toLowerCase();
    if (titleLower.length >= 4 && itemLower.includes(titleLower)) {
      score += 0.4;
    } else {
      const titleWords = extractMeaningfulTokens(node.title);
      const titleHit = titleWords.filter((w) => itemTokens.has(w)).length;
      if (titleWords.length > 0) {
        score += (titleHit / titleWords.length) * 0.28;
      }
    }

    // Weak parent context bonus when child aligns within parent domain
    if (parent) {
      const parentWords = extractMeaningfulTokens(parent.title);
      const parentHit = parentWords.filter((w) => itemTokens.has(w)).length;
      if (parentWords.length > 0 && parentHit > 0 && matchedExpanded > 0) {
        score += 0.08 * (parentHit / parentWords.length);
      }
    }

    // Bare-act section / article exact match & IPC<->BNS equivalent match
    const nodeProvisions = extractLegalProvisions(nodeOwnText);
    if (nodeProvisions.some((p) => itemProvisions.has(p))) {
      score += 0.36;
    }

    const nodeCodeMentions = extractCodeStatuteMentions(nodeOwnText);
    if (itemCodeMentions.length > 0 && nodeCodeMentions.length > 0) {
      const sameStatute = itemCodeMentions.some((im) =>
        nodeCodeMentions.some(
          (nm) => nm.code === im.code && nm.section === im.section
        )
      );
      const transitionEquivalent = STATUTE_TRANSITION_PAIRS.some(
        (pair) =>
          (itemCodeMentions.some(
            (m) => m.code === pair.legacyCode && m.section === pair.legacySec
          ) &&
            nodeCodeMentions.some(
              (m) => m.code === pair.newCode && m.section === pair.newSec
            )) ||
          (itemCodeMentions.some(
            (m) => m.code === pair.newCode && m.section === pair.newSec
          ) &&
            nodeCodeMentions.some(
              (m) => m.code === pair.legacyCode && m.section === pair.legacySec
            ))
      );
      if (sameStatute || transitionEquivalent) {
        score += 0.42;
      }
    }

    if (item.isCurrentAffairs && isCaSyllabusNode(node)) {
      score = Math.max(score + 0.35, 0.72);
      if (
        item.caTheme &&
        nodeOwnText
          .toLowerCase()
          .includes(item.caTheme.toLowerCase().split(" ")[0])
      ) {
        score += 0.1;
      }
    }

    if (node.subject_id && node.subject_id === item.subjectId && score >= 0.15) {
      score += 0.1;
    }

    const clamped = Math.min(0.99, Math.round(score * 1000) / 1000);
    if (clamped >= 0.3) {
      scored.push({ nodeId: node.id, score: clamped });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  if (scored.length === 0) return [];

  if (item.isCurrentAffairs) {
    const selected: NodeMatchCandidate[] = [];
    const bestCa = scored.find((s) => {
      const n = nodeById.get(s.nodeId);
      return n ? isCaSyllabusNode(n) : false;
    });
    if (bestCa) selected.push(bestCa);
    for (const s of scored) {
      if (selected.length >= 2) break;
      if (!selected.some((x) => x.nodeId === s.nodeId) && s.score >= 0.45) {
        selected.push(s);
      }
    }
    return selected.length > 0 ? selected : scored.slice(0, 1);
  }

  const best = scored[0];
  const out = [best];
  if (
    scored[1] &&
    scored[1].score >= 0.55 &&
    best.score - scored[1].score <= 0.15
  ) {
    out.push(scored[1]);
  }
  return out;
}

async function mapAmbiguousItemsWithTier2Ai(params: {
  items: CandidateSourceItem[];
  nodes: SyllabusNode[];
}): Promise<Map<string, NodeMatchCandidate[]>> {
  const result = new Map<string, NodeMatchCandidate[]>();
  if (params.items.length === 0 || !(await hasConfiguredApiKey())) {
    return result;
  }

  const parentIds = new Set(
    params.nodes
      .map((n) => n.parent_id)
      .filter((id): id is string => Boolean(id))
  );
  const leafNodes = params.nodes.filter((n) => !parentIds.has(n.id));
  const catalogNodes = (leafNodes.length > 0 ? leafNodes : params.nodes).map(
    (n) => ({
      id: n.id,
      title: n.title,
      description: (n.description || "").slice(0, 160),
      node_kind: n.node_kind,
    })
  );
  const validNodeIds = new Set(params.nodes.map((n) => n.id));

  const BATCH_SIZE = 8;
  for (let i = 0; i < params.items.length; i += BATCH_SIZE) {
    const batch = params.items.slice(i, i + BATCH_SIZE);
    const aiRes = await callTieredGeminiJson<{
      mappings?: Array<{
        target_id?: string;
        nodes?: Array<{ syllabus_node_id?: string; relevance_score?: number }>;
      }>;
    }>({
      systemInstruction: [
        "Map each ambiguous study source item to 1-2 best matching syllabus_nodes.",
        "Only select syllabus_node_ids from the provided catalog with relevance_score >= 0.4.",
      ].join(" "),
      prompt: JSON.stringify({
        syllabus_nodes: catalogNodes,
        items: batch.map((it) => ({
          target_id: it.targetId,
          link_type: it.linkType,
          title: it.title,
          chapter: it.chapterTitle,
          is_current_affairs: it.isCurrentAffairs,
          excerpt: it.text.slice(0, 900),
        })),
      }),
      jsonDescription: `{ "mappings": [{ "target_id": "string", "nodes": [{ "syllabus_node_id": "string", "relevance_score": 0.85 }] }] }`,
      temperature: 0.1,
      maxTokens: 2048,
    });

    if (!aiRes?.mappings || !Array.isArray(aiRes.mappings)) continue;
    for (const m of aiRes.mappings) {
      if (!m.target_id || !Array.isArray(m.nodes)) continue;
      const valid = m.nodes
        .filter(
          (n): n is { syllabus_node_id: string; relevance_score: number } =>
            typeof n.syllabus_node_id === "string" &&
            validNodeIds.has(n.syllabus_node_id) &&
            typeof n.relevance_score === "number" &&
            Number.isFinite(n.relevance_score) &&
            n.relevance_score >= 0.4
        )
        .map((n) => ({
          nodeId: n.syllabus_node_id,
          score: Math.min(1, Math.max(0.4, n.relevance_score)),
        }))
        .slice(0, 2);

      if (valid.length > 0) {
        result.set(m.target_id, valid);
      }
    }
  }

  return result;
}

async function hydrateLinksForSyllabusNode(
  syllabusNodeId: string
): Promise<ExistingNodeLinkHydrated[]> {
  const db = await getDbClient();
  const rows = await db.query<{
    id: string;
    syllabus_node_id: string;
    link_type: SyllabusLinkType;
    target_id: string;
    provenance_layer: ProvenanceLayer;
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
       ORDER BY created_at DESC`,
    [syllabusNodeId]
  );

  if (rows.length === 0) return [];

  const chunkIds: string[] = [];
  const caIds: string[] = [];
  const matIds: string[] = [];
  for (const r of rows) {
    if (r.link_type === "chunk" || r.link_type === "video_segment") {
      chunkIds.push(r.target_id);
    } else if (r.link_type === "ca_entry") {
      caIds.push(r.target_id);
    } else if (r.link_type === "material") {
      matIds.push(r.target_id);
    }
  }

  const chunkMap = new Map<
    string,
    {
      topic_title: string;
      chapter_title: string;
      content_markdown: string;
      raw_text: string | null;
      cleaned_text: string | null;
      source_page_ref: string | null;
      media_start_sec: number | null;
    }
  >();
  if (chunkIds.length > 0) {
    const cRows = await db.query<{
      id: string;
      topic_title: string;
      chapter_title: string;
      content_markdown: string;
      raw_text: string | null;
      cleaned_text: string | null;
      source_page_ref: string | null;
      media_start_sec: number | null;
    }>(
      `SELECT id, topic_title, chapter_title, content_markdown, raw_text,
                cleaned_text, source_page_ref, media_start_sec
         FROM chunks WHERE id IN (${sqlIn(chunkIds)})`,
      chunkIds
    );
    for (const c of cRows) chunkMap.set(c.id, c);
  }

  const caMap = new Map<
    string,
    {
      headline: string;
      publication_name: string;
      theme: string;
      event_date: string;
      summary_markdown: string;
      chunk_raw_text: string | null;
      chunk_cleaned_text: string | null;
      chunk_source_page_ref: string | null;
    }
  >();
  if (caIds.length > 0) {
    const rowsCa = await db.query<{
      id: string;
      headline: string;
      publication_name: string;
      theme: string;
      event_date: string;
      summary_markdown: string;
      chunk_raw_text: string | null;
      chunk_cleaned_text: string | null;
      chunk_source_page_ref: string | null;
    }>(
      `SELECT ce.id, ce.headline, ce.publication_name, ce.theme, ce.event_date,
                ce.summary_markdown,
                c.raw_text AS chunk_raw_text,
                c.cleaned_text AS chunk_cleaned_text,
                c.source_page_ref AS chunk_source_page_ref
         FROM ca_entries ce
         LEFT JOIN chunks c ON c.id = ce.chunk_id
         WHERE ce.id IN (${sqlIn(caIds)})`,
      caIds
    );
    for (const ce of rowsCa) caMap.set(ce.id, ce);
  }

  const matMap = new Map<
    string,
    { title: string; raw_text: string | null; original_ref: string | null }
  >();
  if (matIds.length > 0) {
    const rowsMat = await db.query<{
      id: string;
      title: string;
      raw_text: string | null;
      original_ref: string | null;
    }>(
      `SELECT sm.id, sm.title, s.raw_text, s.original_ref
         FROM study_materials sm
         LEFT JOIN sources s ON s.id = sm.id
         WHERE sm.id IN (${sqlIn(matIds)})`,
      matIds
    );
    for (const m of rowsMat) matMap.set(m.id, m);
  }

  return rows.map((r) => {
    let targetTitle = r.target_id;
    let sourcePageRef: string | null = null;
    let rawExcerpt = "";
    let cleanedExcerpt: string | null = null;
    let effectiveText = "";

    if (r.link_type === "chunk" || r.link_type === "video_segment") {
      const c = chunkMap.get(r.target_id);
      if (c) {
        targetTitle = c.topic_title;
        sourcePageRef =
          c.source_page_ref ||
          (c.media_start_sec != null ? formatMediaTimestamp(c.media_start_sec) : null);
        rawExcerpt = c.raw_text ?? c.content_markdown;
        cleanedExcerpt = c.cleaned_text ?? null;
        effectiveText = `${c.chapter_title}\n${c.topic_title}\n${(cleanedExcerpt || c.content_markdown || rawExcerpt).trim()}`;
      }
    } else if (r.link_type === "ca_entry") {
      const ce = caMap.get(r.target_id);
      if (ce) {
        targetTitle = ce.headline;
        sourcePageRef = ce.chunk_source_page_ref || `CA ${ce.event_date}`;
        rawExcerpt = ce.chunk_raw_text ?? ce.summary_markdown;
        cleanedExcerpt =
          ce.chunk_cleaned_text ?? cleanTextDeterministically(ce.summary_markdown);
        effectiveText = `${ce.headline}\n${ce.theme}\n${(cleanedExcerpt || ce.summary_markdown || rawExcerpt).trim()}`;
      }
    } else if (r.link_type === "material") {
      const m = matMap.get(r.target_id);
      if (m) {
        targetTitle = m.title;
        sourcePageRef = m.original_ref ?? null;
        rawExcerpt = m.raw_text || m.title;
        cleanedExcerpt = cleanTextDeterministically(rawExcerpt);
        effectiveText = `${m.title}\n${cleanedExcerpt}`;
      }
    }

    return {
      id: r.id,
      syllabus_node_id: r.syllabus_node_id,
      link_type: r.link_type,
      target_id: r.target_id,
      provenance_layer: r.provenance_layer,
      relevance_score: Number(r.relevance_score ?? 1),
      dedup_hash: r.dedup_hash,
      conflict_flag: r.conflict_flag ? 1 : 0,
      conflict_note: r.conflict_note,
      conflict_resolved_at: r.conflict_resolved_at,
      created_at: r.created_at,
      target_title: targetTitle,
      source_page_ref: sourcePageRef,
      raw_excerpt: rawExcerpt,
      cleaned_excerpt: cleanedExcerpt,
      effective_text: effectiveText,
    };
  });
}

async function recomputeTrackNodeSourceCounts(
  trackId: string,
  db?: DbClient
): Promise<void> {
  const ts = nowIso();
  const client = db ?? (await getDbClient());
  await client.execute(
    `UPDATE syllabus_nodes
       SET source_count = (
         SELECT COUNT(DISTINCT id)
         FROM syllabus_node_links
         WHERE syllabus_node_links.syllabus_node_id = syllabus_nodes.id
       ),
       updated_at = ?
       WHERE track_id = ?`,
    [ts, trackId]
  );
}

/**
 * Runtime Agent 2: Syllabus Mapper + Smart Deduplicator + Source Conflict Detector.
 * Ensures 3-layer provenance first, maps chunks/materials/CA entries/YouTube segments
 * via 2-tier deterministic + optional Gemini Helium routing, deduplicates via SHA-256
 * fingerprint & 4-word shingle similarity >= 0.85 (unless contradictory), flags conflicts,
 * and atomically recomputes `syllabus_nodes.source_count` without inflating maturity.
 */
export async function mapTrackSourcesToSyllabus(
  params: MapTrackSourcesParams
): Promise<MapTrackSourcesResult> {
  const trackId = (params.trackId || "").trim();
  if (!trackId) {
    throw new Error("trackId is required.");
  }

  const useAi = params.useAi !== false;
  const db = await getDbClient();

  const { items: initialItems, chunkIdsForProvenance } =
    await loadCandidateSourceItems({
      trackId,
      subjectIds: params.subjectIds,
      chunkIds: params.chunkIds,
      caEntryIds: params.caEntryIds,
    });

  if (chunkIdsForProvenance.length > 0) {
    await ensureChunkThreeLayerProvenance({
      chunkIds: chunkIdsForProvenance,
      useAi,
    });
  }

  const nodes = await db.query<SyllabusNode>(
    `SELECT id, track_id, subject_id, parent_id, title, description,
              node_kind, weight, estimated_minutes, order_index, source_count,
              maturity_level, study_percent, drill_reps, accuracy_percent,
              avg_sec_per_q, updated_at
       FROM syllabus_nodes
       WHERE track_id = ?
       ORDER BY order_index ASC`,
    [trackId]
  );

  if (nodes.length === 0 || initialItems.length === 0) {
    return {
      mappedLinks: 0,
      skippedDuplicates: 0,
      flaggedConflicts: 0,
      links: [],
    };
  }

  // Reload items after 3-layer provenance ensures freshly cleaned_text & source_page_ref
  const { items } = await loadCandidateSourceItems({
    trackId,
    subjectIds: params.subjectIds,
    chunkIds: params.chunkIds,
    caEntryIds: params.caEntryIds,
  });

  const tier1Scores = new Map<string, NodeMatchCandidate[]>();
  const ambiguousItems: CandidateSourceItem[] = [];

  for (const item of items) {
    const key = `${item.linkType}:${item.targetId}`;
    const matches = scoreItemAgainstNodesTier1(item, nodes);
    tier1Scores.set(key, matches);
    if (matches.length === 0 || matches[0].score < 0.55) {
      ambiguousItems.push(item);
    }
  }

  const tier2Scores =
    useAi && ambiguousItems.length > 0
      ? await mapAmbiguousItemsWithTier2Ai({ items: ambiguousItems, nodes })
      : new Map<string, NodeMatchCandidate[]>();

  const existingByNodeCache = new Map<string, ExistingNodeLinkHydrated[]>();
  const getExistingLinks = async (
    nodeId: string
  ): Promise<ExistingNodeLinkHydrated[]> => {
    let list = existingByNodeCache.get(nodeId);
    if (!list) {
      list = await hydrateLinksForSyllabusNode(nodeId);
      existingByNodeCache.set(nodeId, list);
    }
    return list;
  };

  const insertSql = `INSERT INTO syllabus_node_links (
      id, syllabus_node_id, link_type, target_id, provenance_layer,
      relevance_score, dedup_hash, conflict_flag, conflict_note,
      conflict_resolved_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`;

  let mappedLinks = 0;
  let skippedDuplicates = 0;
  let flaggedConflicts = 0;
  const createdLinks: SyllabusNodeLink[] = [];

  for (const item of items) {
    const key = `${item.linkType}:${item.targetId}`;
    const det = tier1Scores.get(key) ?? [];
    const ai = tier2Scores.get(item.targetId);
    const candidates = ai && ai.length > 0 ? ai : det;
    if (candidates.length === 0) continue;

    const dedupHash = computeContentDedupHash(item.cleanedExcerpt || item.rawExcerpt || item.text);
    const newLabel = item.sourcePageRef
      ? `${item.title} (${item.sourcePageRef})`
      : item.title;

    for (const candidate of candidates) {
      const existingList = await getExistingLinks(candidate.nodeId);

      // Exact (syllabus_node_id, link_type, target_id) already mapped
      if (
        existingList.some(
          (e) => e.link_type === item.linkType && e.target_id === item.targetId
        )
      ) {
        skippedDuplicates += 1;
        continue;
      }

      // Identical normalized content hash -> skip immediately
      if (
        existingList.some((e) => {
          const existingHash =
            e.dedup_hash ||
            computeContentDedupHash(e.cleaned_excerpt || e.raw_excerpt || e.effective_text);
          return existingHash === dedupHash;
        })
      ) {
        skippedDuplicates += 1;
        continue;
      }

      // Check for contradictions BEFORE near-duplicate shingle skipping so conflicting facts are never dropped
      let conflictFound: {
        peer: ExistingNodeLinkHydrated;
        reason: string;
      } | null = null;
      let nearDuplicateFound = false;

      for (const existing of existingList) {
        const contradiction = await detectContradiction({
          newLabel,
          newText: item.text,
          existingLabel: existing.source_page_ref
            ? `${existing.target_title} (${existing.source_page_ref})`
            : existing.target_title,
          existingText: existing.effective_text,
          useAi,
        });

        if (contradiction.contradicts) {
          conflictFound = { peer: existing, reason: contradiction.reason };
          break;
        }

        const sim = computeJaccardShingleSimilarity(
          item.cleanedExcerpt || item.rawExcerpt || item.text,
          existing.cleaned_excerpt || existing.raw_excerpt || existing.effective_text
        );
        if (sim >= DEDUP_SHINGLE_THRESHOLD) {
          nearDuplicateFound = true;
          break;
        }
      }

      if (!conflictFound && nearDuplicateFound) {
        skippedDuplicates += 1;
        continue;
      }

      const id = newId();
      const ts = nowIso();
      const conflictFlag: 0 | 1 = conflictFound ? 1 : 0;
      const peerLabel = conflictFound
        ? conflictFound.peer.source_page_ref
          ? `${conflictFound.peer.target_title} (${conflictFound.peer.source_page_ref})`
          : conflictFound.peer.target_title
        : "";
      const conflictNote = conflictFound
        ? `Conflict between "${newLabel}" and "${peerLabel}": ${conflictFound.reason}`
        : null;

      await db.execute(insertSql, [
        id,
        candidate.nodeId,
        item.linkType,
        item.targetId,
        item.provenanceLayer,
        candidate.score,
        dedupHash,
        conflictFlag,
        conflictNote,
        ts,
      ]);

      mappedLinks += 1;
      if (conflictFlag === 1) flaggedConflicts += 1;

      const createdLink: SyllabusNodeLink = {
        id,
        syllabus_node_id: candidate.nodeId,
        link_type: item.linkType,
        target_id: item.targetId,
        provenance_layer: item.provenanceLayer,
        relevance_score: candidate.score,
        dedup_hash: dedupHash,
        conflict_flag: conflictFlag,
        conflict_note: conflictNote,
        conflict_resolved_at: null,
        created_at: ts,
        target_title: item.title,
        source_page_ref: item.sourcePageRef,
        raw_excerpt: buildSnippet(item.rawExcerpt),
        cleaned_excerpt: item.cleanedExcerpt ? buildSnippet(item.cleanedExcerpt) : null,
      };
      createdLinks.push(createdLink);

      existingList.unshift({
        id,
        syllabus_node_id: candidate.nodeId,
        link_type: item.linkType,
        target_id: item.targetId,
        provenance_layer: item.provenanceLayer,
        relevance_score: candidate.score,
        dedup_hash: dedupHash,
        conflict_flag: conflictFlag,
        conflict_note: conflictNote,
        conflict_resolved_at: null,
        created_at: ts,
        target_title: item.title,
        source_page_ref: item.sourcePageRef,
        raw_excerpt: item.rawExcerpt,
        cleaned_excerpt: item.cleanedExcerpt,
        effective_text: item.text,
      });
    }
  }

  await db.transaction(async (tx) => {
    await recomputeTrackNodeSourceCounts(trackId, tx);
  });

  return {
    mappedLinks,
    skippedDuplicates,
    flaggedConflicts,
    links: createdLinks,
  };
}

function rankPeerSourcesForConflict(
  subjectLink: ExistingNodeLinkHydrated,
  peers: ExistingNodeLinkHydrated[]
): ExistingNodeLinkHydrated[] {
  const noteLower = (subjectLink.conflict_note || "").toLowerCase();

  return [...peers].sort((a, b) => {
    const scorePeer = (p: ExistingNodeLinkHydrated): number => {
      let score = 0;
      if (p.target_title && noteLower.includes(p.target_title.toLowerCase())) {
        score += 4;
      }
      if (p.source_page_ref && noteLower.includes(p.source_page_ref.toLowerCase())) {
        score += 2;
      }
      if (
        detectSourceContradictionDeterministic(
          subjectLink.effective_text,
          p.effective_text
        ).contradicts
      ) {
        score += 5;
      }
      return score;
    };

    return scorePeer(b) - scorePeer(a);
  });
}

/**
 * Lists flagged (or optionally resolved) source conflicts for a GoalTrack.
 */
export async function listTrackSourceConflicts(
  trackId: string,
  includeResolved = false
): Promise<SourceConflictItem[]> {
  const cleanTrackId = (trackId || "").trim();
  if (!cleanTrackId) return [];

  const db = await getDbClient();
  const filterSql = includeResolved
    ? "(snl.conflict_flag = 1 OR snl.conflict_resolved_at IS NOT NULL)"
    : "snl.conflict_flag = 1";

  const rows = await db.query<{
    link_id: string;
    syllabus_node_id: string;
    syllabus_node_title: string;
  }>(
    `SELECT snl.id AS link_id,
              snl.syllabus_node_id,
              sn.title AS syllabus_node_title
       FROM syllabus_node_links snl
       JOIN syllabus_nodes sn ON sn.id = snl.syllabus_node_id
       WHERE sn.track_id = ? AND ${filterSql}
       ORDER BY snl.conflict_flag DESC, snl.created_at DESC`,
    [cleanTrackId]
  );

  if (rows.length === 0) return [];

  const hydratedCache = new Map<string, ExistingNodeLinkHydrated[]>();
  const getNodeLinks = async (nodeId: string) => {
    let list = hydratedCache.get(nodeId);
    if (!list) {
      list = await hydrateLinksForSyllabusNode(nodeId);
      hydratedCache.set(nodeId, list);
    }
    return list;
  };

  const out: SourceConflictItem[] = [];

  for (const r of rows) {
    const nodeLinks = await getNodeLinks(r.syllabus_node_id);
    const current = nodeLinks.find((l) => l.id === r.link_id);
    if (!current) continue;

    const peers = rankPeerSourcesForConflict(
      current,
      nodeLinks.filter((l) => l.id !== current.id)
    );

    out.push({
      link_id: current.id,
      syllabus_node_id: current.syllabus_node_id,
      syllabus_node_title: r.syllabus_node_title,
      link_type: current.link_type,
      target_id: current.target_id,
      target_title: current.target_title,
      provenance_layer: current.provenance_layer,
      relevance_score: current.relevance_score,
      conflict_flag: Boolean(current.conflict_flag),
      conflict_note: current.conflict_note,
      conflict_resolved_at: current.conflict_resolved_at,
      raw_excerpt: buildSnippet(current.raw_excerpt, 280),
      cleaned_excerpt: current.cleaned_excerpt
        ? buildSnippet(current.cleaned_excerpt, 280)
        : null,
      source_page_ref: current.source_page_ref,
      created_at: current.created_at,
      peer_sources: peers.map((p) => ({
        link_id: p.id,
        link_type: p.link_type,
        target_id: p.target_id,
        target_title: p.target_title,
        provenance_layer: p.provenance_layer,
        source_page_ref: p.source_page_ref,
        excerpt: buildSnippet(p.cleaned_excerpt || p.raw_excerpt, 280),
        created_at: p.created_at,
      })),
    });
  }

  return out;
}

/**
 * Resolves a syllabus source conflict (`keep_this`, `dismiss_this`, `keep_both`),
 * clears `conflict_flag`, stamps `conflict_resolved_at`, cleans up superseded/rejected
 * links as requested, and atomically updates `syllabus_nodes.source_count`.
 */
export async function resolveSyllabusSourceConflict(
  params: ResolveSyllabusConflictParams
): Promise<{ resolved: boolean; updatedCount: number }> {
  const trackId = (params.trackId || "").trim();
  const linkId = (params.linkId || "").trim();
  if (!trackId || !linkId) {
    return { resolved: false, updatedCount: 0 };
  }

  const db = await getDbClient();
  const targetRow = await db.queryOne<{
    id: string;
    syllabus_node_id: string;
  }>(
    `SELECT snl.id, snl.syllabus_node_id
       FROM syllabus_node_links snl
       JOIN syllabus_nodes sn ON sn.id = snl.syllabus_node_id
       WHERE snl.id = ? AND sn.track_id = ?`,
    [linkId, trackId]
  );

  if (!targetRow) {
    return { resolved: false, updatedCount: 0 };
  }

  const nodeLinks = await hydrateLinksForSyllabusNode(targetRow.syllabus_node_id);
  const current = nodeLinks.find((l) => l.id === linkId);
  const rankedPeers = current
    ? rankPeerSourcesForConflict(
        current,
        nodeLinks.filter((l) => l.id !== linkId)
      )
    : [];

  const conflictingPeerIds = new Set<string>();
  if (current) {
    const noteLower = (current.conflict_note || "").toLowerCase();
    for (const p of rankedPeers) {
      const mentionedInNote =
        (p.target_title && noteLower.includes(p.target_title.toLowerCase())) ||
        (p.source_page_ref &&
          noteLower.includes(p.source_page_ref.toLowerCase()));
      const contradicts = detectSourceContradictionDeterministic(
        current.effective_text,
        p.effective_text
      ).contradicts;
      if (mentionedInNote || contradicts || p.conflict_flag === 1) {
        conflictingPeerIds.add(p.id);
      }
    }
    if (conflictingPeerIds.size === 0 && rankedPeers.length === 1) {
      conflictingPeerIds.add(rankedPeers[0].id);
    }
  }

  const ts = nowIso();

  const updatedCount = await db.transaction(async (tx) => {
    let count = 0;

    if (params.resolution === "dismiss_this") {
      const del = await tx.execute(
        "DELETE FROM syllabus_node_links WHERE id = ?",
        [linkId]
      );
      count += del.changes;

      const clearPeerSql = `UPDATE syllabus_node_links
         SET conflict_flag = 0, conflict_resolved_at = ?
         WHERE id = ? AND conflict_flag = 1`;
      for (const peerId of conflictingPeerIds) {
        count += (await tx.execute(clearPeerSql, [ts, peerId])).changes;
      }
    } else if (params.resolution === "keep_this") {
      const upd = await tx.execute(
        `UPDATE syllabus_node_links
           SET conflict_flag = 0, conflict_resolved_at = ?
           WHERE id = ?`,
        [ts, linkId]
      );
      count += upd.changes;

      const delPeerSql =
        "DELETE FROM syllabus_node_links WHERE id = ? AND syllabus_node_id = ?";
      for (const peerId of conflictingPeerIds) {
        count += (
          await tx.execute(delPeerSql, [peerId, targetRow.syllabus_node_id])
        ).changes;
      }
    } else if (params.resolution === "keep_both") {
      const upd = await tx.execute(
        `UPDATE syllabus_node_links
           SET conflict_flag = 0, conflict_resolved_at = ?
           WHERE id = ?`,
        [ts, linkId]
      );
      count += upd.changes;

      const updPeerSql = `UPDATE syllabus_node_links
         SET conflict_flag = 0, conflict_resolved_at = ?
         WHERE id = ? AND syllabus_node_id = ? AND conflict_flag = 1`;
      for (const peerId of conflictingPeerIds) {
        count += (
          await tx.execute(updPeerSql, [
            ts,
            peerId,
            targetRow.syllabus_node_id,
          ])
        ).changes;
      }
    }

    await tx.execute(
      `UPDATE syllabus_nodes
       SET source_count = (
         SELECT COUNT(DISTINCT id)
         FROM syllabus_node_links
         WHERE syllabus_node_links.syllabus_node_id = syllabus_nodes.id
       ),
       updated_at = ?
       WHERE id = ? AND track_id = ?`,
      [ts, targetRow.syllabus_node_id, trackId]
    );

    return count;
  });

  return {
    resolved: updatedCount > 0,
    updatedCount,
  };
}
