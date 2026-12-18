import fs from "node:fs";
import path from "node:path";
import {
  createSourceWithChunks,
  LOCAL_GUEST_USER_ID,
  newId,
  nowIso,
} from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  aiProvider,
  completeStructuredJson,
  hasConfiguredApiKey,
  MissingApiKeyError,
} from "@/lib/ai/provider";
import {
  assertSafeExternalUrl,
  extractDocxToMarkdown,
  extractWebsiteToMarkdown,
  saveUploadedFile,
} from "@/lib/ingestion/extractors";
import { extractPdfMediaAssets } from "@/lib/media/pdf-extractor";
import {
  deleteMediaAssetsByMaterial,
  saveMediaAssetBuffer,
  updateMediaAsset,
} from "@/lib/media/store";
import { processPdfBuffer } from "@/lib/pdf/devanagari-processor";
import { computeScriptRatios, runOcrFallbackForPage } from "@/lib/pdf/mojibake";
import type { Chunk, DomainCategory, SourceType } from "@/lib/types";
import type {
  EncodingStatus,
  LanguageMode as MaterialLanguageMode,
  OcrFallbackMode,
} from "@/types/study-studio-v4";
import type { MediaAsset } from "@/types/study-studio-v5";
import type {
  CaCoverageType,
  CaEntry,
  CaIssueThread,
  CaRelevance,
  CaSource,
  CaSourceFormat,
} from "@/types/study-studio-v6";
import {
  isValidIsoDate,
  linkEntryToIssueThread,
  todayIsoDate,
} from "./calendar";

// ---------------- CONSTANTS & LEXICONS ----------------

const ENGLISH_MONTH_MAP: Record<string, number> = {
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

const HINDI_MONTH_MAP: Record<string, number> = {
  जनवरी: 1,
  फरवरी: 2,
  फ़रवरी: 2,
  मार्च: 3,
  अप्रैल: 4,
  मई: 5,
  जून: 6,
  जुलाई: 7,
  अगस्त: 8,
  सितंबर: 9,
  सितम्बर: 9,
  अक्टूबर: 10,
  अक्तूबर: 10,
  नवंबर: 11,
  नवम्बर: 11,
  दिसंबर: 12,
  दिसम्बर: 12,
};

const KNOWN_PUBLICATIONS: Array<{ pattern: RegExp; canonical: string }> = [
  { pattern: /\bthe\s+hindu\b/i, canonical: "The Hindu" },
  { pattern: /\bthe\s+indian\s+express\b|\bindian\s+express\b/i, canonical: "The Indian Express" },
  { pattern: /\bpress\s+information\s+bureau\b|\bpib\b/i, canonical: "PIB" },
  { pattern: /\blivemint\b|\bmint\b/i, canonical: "Mint" },
  { pattern: /\bbusiness\s+standard\b/i, canonical: "Business Standard" },
  { pattern: /\bthe\s+economic\s+times\b|\beconomic\s+times\b/i, canonical: "The Economic Times" },
  { pattern: /\bhindustan\s+times\b/i, canonical: "Hindustan Times" },
  { pattern: /\btimes\s+of\s+india\b/i, canonical: "The Times of India" },
  { pattern: /\bfinancial\s+express\b/i, canonical: "Financial Express" },
  { pattern: /\bdown\s+to\s+earth\b/i, canonical: "Down To Earth" },
  { pattern: /\bprs\s+legislative\b|\bprsindia\b/i, canonical: "PRS Legislative Research" },
  { pattern: /\byojana\b/i, canonical: "Yojana" },
  { pattern: /\bkurukshetra\b/i, canonical: "Kurukshetra" },
  { pattern: /दैनिक\s*जागरण|\bdainik\s+jagran\b/i, canonical: "Dainik Jagran" },
  { pattern: /दैनिक\s*भास्कर|\bdainik\s+bhaskar\b/i, canonical: "Dainik Bhaskar" },
  { pattern: /जनसत्ता|\bjansatta\b/i, canonical: "Jansatta" },
  { pattern: /नवभारत\s*टाइम्स|\bnavbharat\s+times\b/i, canonical: "Navbharat Times" },
  { pattern: /अमर\s*उजाला|\bamar\s+ujala\b/i, canonical: "Amar Ujala" },
  { pattern: /राजस्थान\s*पत्रिका|\brajasthan\s+patrika\b/i, canonical: "Rajasthan Patrika" },
  { pattern: /हिन्दुस्तान|हिंदुस्तान/i, canonical: "Hindustan" },
];

const URL_HOST_PUBLICATIONS: Array<{ match: RegExp; name: string }> = [
  { match: /thehindu\.com$/i, name: "The Hindu" },
  { match: /indianexpress\.com$/i, name: "The Indian Express" },
  { match: /pib\.gov\.in$/i, name: "PIB" },
  { match: /livemint\.com$/i, name: "Mint" },
  { match: /business-standard\.com$/i, name: "Business Standard" },
  { match: /economictimes\.indiatimes\.com$/i, name: "The Economic Times" },
  { match: /hindustantimes\.com$/i, name: "Hindustan Times" },
  { match: /timesofindia\.indiatimes\.com$/i, name: "The Times of India" },
  { match: /financialexpress\.com$/i, name: "Financial Express" },
  { match: /downtoearth\.org\.in$/i, name: "Down To Earth" },
  { match: /prsindia\.org$/i, name: "PRS Legislative Research" },
  { match: /jansatta\.com$/i, name: "Jansatta" },
  { match: /jagran\.com$/i, name: "Dainik Jagran" },
  { match: /bhaskar\.com$/i, name: "Dainik Bhaskar" },
  { match: /livehindustan\.com$/i, name: "Hindustan" },
];

const THEME_RULES: Array<{ theme: string; patterns: RegExp[] }> = [
  {
    theme: "Polity & Governance",
    patterns: [
      /\b(?:constitution|constitutional|parliament|lok\s+sabha|rajya\s+sabha|supreme\s+court|high\s+court|ordinance|bill|amendment|governor|election\s+commission|panchayat|federal|tribunal|judicial|article\s+\d+|citizenship|fundamental\s+rights)\b/i,
      /संविधान|संसद|लोकसभा|राज्यसभा|सर्वोच्च\s*न्यायालय|उच्च\s*न्यायालय|विधेयक|अध्यादेश|चुनाव\s*आयोग|राज्यपाल|अनुच्छेद|प्रशासन|न्यायपालिका/,
    ],
  },
  {
    theme: "Economy & Finance",
    patterns: [
      /\b(?:rbi|reserve\s+bank|repo\s+rate|monetary\s+policy|mpc|inflation|cpi|wpi|gdp|fiscal|budget|sebi|gst|cbdc|digital\s+rupee|e-rupee|tariff|trade\s+deficit|forex|fdi|upi|banking|msp|semiconductor|industrial)\b/i,
      /आरबीआई|रिजर्व\s*बैंक|मौद्रिक\s*नीति|रेपो\s*दर|मुद्रास्फीति|महंगाई|बजट|अर्थव्यवस्था|जीडीपी|राजकोषीय|व्यापार|जीएसटी|डिजिटल\s*रुपया|सेमीकंडक्टर/,
    ],
  },
  {
    theme: "International Relations",
    patterns: [
      /\b(?:bilateral|summit|treaty|united\s+nations|unsc|brics|g20|g7|quad|asean|nato|wto|imf|diplomatic|embassy|foreign\s+minister|indo-pacific|european\s+union|cbam|geopolitical|border\s+talks)\b/i,
      /विदेश|द्विपक्षीय|शिखर\s*सम्मेलन|संयुक्त\s*राष्ट्र|ब्रिक्स|जी20|क्वाड|नाटो|कूटनीतिक|संधि|अंतरराष्ट्रीय|सीमा\s*वार्ता/,
    ],
  },
  {
    theme: "Environment & Ecology",
    patterns: [
      /\b(?:climate|carbon|emissions|biodiversity|wetland|ramsar|tiger|wildlife|forest|conservation|renewable|solar|green\s+hydrogen|cop\d*|pollution|aqi|glacier|monsoon|cyclone|ecology)\b/i,
      /पर्यावरण|जलवायु|कार्बन|जैव\s*विविधता|आर्द्रभूमि|रामसर|वन्यजीव|संरक्षण|नवीकरणीय|सौर\s*ऊर्जा|प्रदूषण|हरित\s*हाइड्रोजन/,
    ],
  },
  {
    theme: "Science & Tech",
    patterns: [
      /\b(?:isro|nasa|satellite|space|quantum|artificial\s+intelligence|machine\s+learning|biotech|genome|vaccine|crispr|cyber|robotics|5g|6g|nuclear|fusion|mission|gaganyaan|chandrayaan)\b/i,
      /इसरो|उपग्रह|अंतरिक्ष|क्वांटम|कृत्रिम\s*बुद्धिमत्ता|बायोटेक|जीनोम|टीका|साइबर|विज्ञान|प्रौद्योगिकी|गगनयान|चंद्रयान/,
    ],
  },
  {
    theme: "Social Issues & Welfare",
    patterns: [
      /\b(?:education|literacy|health|nutrition|poshan|women|empowerment|tribal|welfare|yojana|scheme|poverty|employment|skill|mgnrega|ayushman|sanitation|rural\s+development|census)\b/i,
      /शिक्षा|स्वास्थ्य|पोषण|महिला|जनजातीय|कल्याण|योजना|गरीबी|रोजगार|कौशल|आयुष्मान|मनरेगा|ग्रामीण\s*विकास|डिजिटल\s*कृषि/,
    ],
  },
  {
    theme: "Security & Defence",
    patterns: [
      /\b(?:drdo|missile|defence|defense|navy|army|air\s+force|indigenous\s+aircraft|submarine|border\s+security|insurgency|counter-terrorism|cybersecurity|exercise|joint\s+drill|rafale|tejas)\b/i,
      /रक्षा|डीआरडीओ|मिसाइल|नौसेना|थलसेना|वायुसेना|पनडुब्बी|सुरक्षा|आतंकवाद|सैन्य\s*अभ्यास|तेजस/,
    ],
  },
  {
    theme: "Art, Culture & Heritage",
    patterns: [
      /\b(?:unesco|heritage|archaeolog|temple|monument|gi\s+tag|classical\s+language|festival|museum|manuscript|sculpture|craft)\b/i,
      /यूनेस्को|विरासत|पुरातत्व|मंदिर|स्मारक|जीआई\s*टैग|शास्त्रीय\s*भाषा|संस्कृति|कला|संग्रहालय/,
    ],
  },
];

const INTERNAL_SUBHEADING_RE =
  /^(?:key\s*(?:points?|highlights?|facts?|takeaways?|features?)|highlights?|background|context|overview|summary|about(?:\s+the)?|significance|importance|impact|challenges?|concerns?|way\s+forward|conclusion|details|analysis|timeline|मुख्य\s*बिंदु|पृष्ठभूमि|महत्व|चुनौतियाँ|चुनौतियां|आगे\s*की\s*राह|निष्कर्ष|संदर्भ|सारांश)$/i;

const HIGH_RELEVANCE_RE =
  /\b(?:supreme\s+court|constitution|parliament|bill|act|rbi|monetary\s+policy|budget|fiscal|isro|drdo|unesco|ramsar|treaty|summit|cabinet|amendment|report|index|commission|gdp|inflation)\b|संविधान|संसद|सर्वोच्च\s*न्यायालय|आरबीआई|मौद्रिक\s*नीति|बजट|इसरो|मंत्रिमंडल|विधेयक|योजना/i;

// ---------------- PURE EXTRACTION & PARSING HELPERS ----------------

export function normalizeDevanagariDigits(text: string): string {
  return text.replace(/[\u0966-\u096F]/g, (ch) =>
    String(ch.charCodeAt(0) - 0x0966)
  );
}

function buildValidatedIsoDate(
  year: number,
  month: number,
  day: number
): string | null {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isValidIsoDate(iso) ? iso : null;
}

/**
 * Extracts a YYYY-MM-DD calendar date from English, Hindi Devanagari, or numeric formats.
 */
export function extractDateFromText(rawText: string): string | null {
  const text = normalizeDevanagariDigits(rawText || "");
  if (!text.trim()) return null;

  // 1. YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = text.match(
    /\b(19\d{2}|20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b/
  );
  if (isoMatch) {
    const valid = buildValidatedIsoDate(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3])
    );
    if (valid) return valid;
  }

  // 2. DD Month YYYY (English)
  const dmyNameMatch = text.match(
    /\b(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?[\s,]+(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.?,?\s+(19\d{2}|20\d{2})\b/i
  );
  if (dmyNameMatch) {
    const month = ENGLISH_MONTH_MAP[dmyNameMatch[2].toLowerCase()];
    const valid = buildValidatedIsoDate(
      Number(dmyNameMatch[3]),
      month,
      Number(dmyNameMatch[1])
    );
    if (valid) return valid;
  }

  // 3. Month DD, YYYY (English)
  const mdyNameMatch = text.match(
    /\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.?\s+(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?,?\s+(19\d{2}|20\d{2})\b/i
  );
  if (mdyNameMatch) {
    const month = ENGLISH_MONTH_MAP[mdyNameMatch[1].toLowerCase()];
    const valid = buildValidatedIsoDate(
      Number(mdyNameMatch[3]),
      month,
      Number(mdyNameMatch[2])
    );
    if (valid) return valid;
  }

  // 4. Hindi Devanagari: DD हिंदी_माह[,]? YYYY
  const hindiMonthsPattern = Object.keys(HINDI_MONTH_MAP).join("|");
  const hindiMatch = text.match(
    new RegExp(
      `(?:^|[\\s(\\[,:·\\-])(0?[1-9]|[12]\\d|3[01])\\s+(${hindiMonthsPattern})[,\\s]+(19\\d{2}|20\\d{2})(?=$|[\\s)\\],.:;|])`
    )
  );
  if (hindiMatch) {
    const month = HINDI_MONTH_MAP[hindiMatch[2]];
    const valid = buildValidatedIsoDate(
      Number(hindiMatch[3]),
      month,
      Number(hindiMatch[1])
    );
    if (valid) return valid;
  }

  // 5. Numeric DD-MM-YYYY / DD/MM/YYYY / DD.MM.YYYY
  const numericMatch = text.match(
    /\b(0?[1-9]|[12]\d|3[01])[-/.](0?[1-9]|[12]\d|3[01])[-/.](19\d{2}|20\d{2})\b/
  );
  if (numericMatch) {
    const first = Number(numericMatch[1]);
    const second = Number(numericMatch[2]);
    const year = Number(numericMatch[3]);
    // Prefer DD/MM/YYYY unless second > 12 (MM/DD/YYYY)
    const valid =
      second <= 12
        ? buildValidatedIsoDate(year, second, first)
        : first <= 12
          ? buildValidatedIsoDate(year, first, second)
          : null;
    if (valid) return valid;
  }

  return null;
}

export function inferPublicationFromText(text: string): string | null {
  const trimmed = (text || "").trim();
  if (!trimmed) return null;

  const explicitMeta = trimmed.match(
    /^(?:publication|source|newspaper|paper|edition|स्रोत|अखबार)\s*[:\-–—]\s*([^|\n\r(]+)/im
  );
  if (explicitMeta) {
    const rawPub = explicitMeta[1].trim();
    for (const rule of KNOWN_PUBLICATIONS) {
      if (rule.pattern.test(rawPub)) return rule.canonical;
    }
    if (rawPub.length >= 2 && rawPub.length <= 60) {
      return rawPub;
    }
  }

  const bracketTag = trimmed.match(/^\s*\[([^\]]{2,45})\]/);
  if (bracketTag) {
    const tag = bracketTag[1].trim();
    for (const rule of KNOWN_PUBLICATIONS) {
      if (rule.pattern.test(tag)) return rule.canonical;
    }
    if (!extractDateFromText(tag) && !/^\d+$/.test(tag)) {
      return tag;
    }
  }

  for (const rule of KNOWN_PUBLICATIONS) {
    if (rule.pattern.test(trimmed)) return rule.canonical;
  }

  return null;
}

export function inferPublicationFromUrl(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
    for (const entry of URL_HOST_PUBLICATIONS) {
      if (entry.match.test(host)) return entry.name;
    }
    const base = host.split(".")[0] || host;
    return base.charAt(0).toUpperCase() + base.slice(1);
  } catch {
    return "Web Article";
  }
}

export function classifyCaTheme(
  text: string,
  customThemes?: string[],
  fallbackTheme?: string | null
): string {
  const cleanText = (text || "").trim();
  if (customThemes && customThemes.length > 0 && cleanText) {
    const lower = cleanText.toLowerCase();
    for (const ct of customThemes) {
      const trimmed = ct.trim();
      if (!trimmed) continue;
      const words = trimmed
        .toLowerCase()
        .split(/[\s&,/]+/)
        .filter((w) => w.length >= 3);
      if (words.some((w) => lower.includes(w))) {
        return trimmed;
      }
    }
  }

  let bestTheme: string | null = null;
  let bestHits = 0;

  for (const rule of THEME_RULES) {
    let hits = 0;
    for (const pat of rule.patterns) {
      const matches = cleanText.match(
        new RegExp(pat.source, pat.flags.includes("g") ? pat.flags : `${pat.flags}g`)
      );
      if (matches) hits += matches.length;
    }
    if (hits > bestHits) {
      bestHits = hits;
      bestTheme = rule.theme;
    }
  }

  if (bestTheme && bestHits > 0) return bestTheme;
  if (fallbackTheme?.trim()) return fallbackTheme.trim();
  return "General Affairs";
}

function matchExplicitThemeLine(line: string): string | null {
  const cleaned = line.replace(/^#+\s*/, "").trim();
  if (!cleaned || cleaned.length > 70) return null;

  const explicit = cleaned.match(/^(?:theme|category|topic|विषय)\s*[:\-–—]\s*(.+)$/i);
  if (explicit) return explicit[1].trim();

  for (const rule of THEME_RULES) {
    if (cleaned.toLowerCase() === rule.theme.toLowerCase()) {
      return rule.theme;
    }
  }
  if (/^(?:polity|economy|international\s+relations|environment|science\s*(?:&|and)\s*tech|social\s+issues|security|defence|art\s*(?:&|and)\s*culture|अर्थव्यवस्था|राजनीति|अंतरराष्ट्रीय\s*संबंध|पर्यावरण|विज्ञान)$/i.test(cleaned)) {
    return classifyCaTheme(cleaned);
  }
  return null;
}

function isDateOnlyHeaderLine(line: string): boolean {
  const cleaned = line
    .replace(/^#+\s*/, "")
    .replace(/^(?:date|dated|edition|दिनांक)\s*[:\-–—]?\s*/i, "")
    .trim();
  if (!cleaned || cleaned.length > 60) return false;
  const date = extractDateFromText(cleaned);
  if (!date) return false;
  // Check that removing date/punctuation leaves little else (except maybe a theme or pub)
  const remainder = normalizeDevanagariDigits(cleaned)
    .replace(/\b(19\d{2}|20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b/g, "")
    .replace(/\b(0?[1-9]|[12]\d|3[01])[-/.](0?[1-9]|[12]\d|3[01])[-/.](19\d{2}|20\d{2})\b/g, "")
    .replace(/\b(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?[\s,]+(?:january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.?,?\s+(?:19\d{2}|20\d{2})\b/gi, "")
    .replace(/\b(?:january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.?\s+(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?,?\s+(?:19\d{2}|20\d{2})\b/gi, "")
    .replace(/[·|,\-–—:()\[\]\s]/g, "")
    .trim();
  return remainder.length <= 28;
}

function stripMetadataFromHeadline(rawHeadline: string): {
  headline: string;
  inlineDate: string | null;
  inlinePub: string | null;
} {
  let text = rawHeadline
    .replace(/^#+\s*/, "")
    .replace(/^(?:item|news|article|समाचार)\s*\d*\s*[:.\-–—]\s*/i, "")
    .replace(/^\d{1,3}[.)]\s+/, "")
    .trim();

  const inlineDate = extractDateFromText(text);
  const inlinePub = inferPublicationFromText(text);

  // Strip leading "[The Hindu]" or "[The Hindu | 2026-03-14]" tag
  const leadingBracket = text.match(/^\s*\[([^\]]+)\]\s*(.+)$/);
  if (leadingBracket && (inferPublicationFromText(leadingBracket[1]) || extractDateFromText(leadingBracket[1]))) {
    text = leadingBracket[2].trim();
  }

  // Strip leading "The Hindu · 14 March 2026:" or "जनसत्ता · 15 मार्च 2026:"
  const prefixSep = text.match(/^([^:]{2,55}):\s+(.+)$/);
  if (
    prefixSep &&
    (inferPublicationFromText(prefixSep[1]) || extractDateFromText(prefixSep[1]))
  ) {
    text = prefixSep[2].trim();
  }

  // Strip trailing "(The Hindu, 14 March 2026)" or "(Date: 2026-03-14)" only if it contains a date or publication
  const trailingParen = text.match(/\s*\(([^)]{2,80})\)\s*$/);
  if (
    trailingParen &&
    (extractDateFromText(trailingParen[1]) ||
      inferPublicationFromText(trailingParen[1]))
  ) {
    text = text.slice(0, trailingParen.index).trim();
  }
  const trailingBracket = text.match(/\s*\[([^\]]{2,80})\]\s*$/);
  if (
    trailingBracket &&
    (extractDateFromText(trailingBracket[1]) ||
      inferPublicationFromText(trailingBracket[1]))
  ) {
    text = text.slice(0, trailingBracket.index).trim();
  }

  if (!text) {
    text = rawHeadline.replace(/^#+\s*/, "").trim();
  }

  return {
    headline: text.slice(0, 220),
    inlineDate,
    inlinePub,
  };
}

function extractKeyFacts(bodyText: string, headline: string): string[] {
  const cleanBody = bodyText
    .replace(/^#{1,6}\s+.*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .trim();
  if (!cleanBody) return headline ? [headline] : [];

  const bulletFacts: string[] = [];
  for (const line of cleanBody.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*•]\s+(.+)$/);
    if (m && m[1].trim().length >= 16) {
      bulletFacts.push(m[1].replace(/\s+/g, " ").trim());
    }
  }
  if (bulletFacts.length >= 2) {
    return bulletFacts.slice(0, 5);
  }

  const sentences = cleanBody
    .replace(/\n+/g, " ")
    .split(/(?<=[.!?।॥])\s+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length >= 18);

  const prioritized = [...sentences].sort((a, b) => {
    const scoreA =
      (/\d/.test(a) ? 2 : 0) +
      (/(?:percent|%|\bact\b|\bbill\b|\brs\b|\bcrore\b|करोड़|प्रतिशत|अनुच्छेद)/i.test(a) ? 2 : 0);
    const scoreB =
      (/\d/.test(b) ? 2 : 0) +
      (/(?:percent|%|\bact\b|\bbill\b|\brs\b|\bcrore\b|करोड़|प्रतिशत|अनुच्छेद)/i.test(b) ? 2 : 0);
    return scoreB - scoreA;
  });

  const facts = (prioritized.length > 0 ? prioritized : sentences).slice(0, 4);
  return facts.length > 0 ? facts : [headline];
}

function buildSummaryMarkdown(bodyText: string, keyFacts: string[]): string {
  const cleanBody = bodyText
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!cleanBody) {
    return keyFacts.map((f) => `- ${f}`).join("\n");
  }

  if (cleanBody.length <= 700) {
    return cleanBody;
  }

  const paras = cleanBody.split(/\n{2,}/).filter(Boolean);
  const lead = paras[0].slice(0, 460).trim();
  const bullets = keyFacts
    .slice(0, 4)
    .map((f) => `- ${f}`)
    .join("\n");
  return bullets ? `${lead}\n\n**Key Facts**\n${bullets}` : lead;
}

export interface SegmentedCaArticle {
  headline: string;
  event_date: string;
  publication_name: string;
  theme: string;
  summary_markdown: string;
  key_facts: string[];
  relevance: CaRelevance;
  body_markdown: string;
}

function isPlainTextHeadlineCandidate(
  line: string,
  nextLine: string | undefined
): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length < 10 || trimmed.length > 130) return false;
  if (!nextLine || nextLine.trim().length < 25) return false;
  if (/^[-*•>]|^!\s*\[/.test(trimmed)) return false;
  if (/[.!?।॥]$/.test(trimmed)) return false;
  const wordCount = trimmed.split(/\s+/).length;
  if (wordCount > 18) return false;
  // Must have a substantive following line (not another short label)
  if (nextLine.trim().split(/\s+/).length < 6) return false;
  return true;
}

/**
 * Deterministic multi-newspaper & compilation article segmenter (works 100% offline
 * with English, Unicode Devanagari Hindi, and mixed bilingual editions).
 */
export function segmentCurrentAffairsDeterministic(
  rawText: string,
  options: {
    defaultDate?: string;
    defaultPublication?: string;
    coverageType?: CaCoverageType;
    sourceFormat?: CaSourceFormat;
    customThemes?: string[];
  } = {}
): SegmentedCaArticle[] {
  const normalized = (rawText || "")
    .replace(/\r\n/g, "\n")
    .replace(/^--\s*\d+\s+of\s+\d+\s*--$/gim, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!normalized) return [];

  const fallbackDate =
    options.defaultDate && isValidIsoDate(options.defaultDate)
      ? options.defaultDate
      : todayIsoDate();
  const fallbackPub =
    options.defaultPublication?.trim() || "General Current Affairs";

  const lines = normalized.split("\n");
  const hasMarkdownHeadings = lines.some((l) => /^#{1,3}\s+\S/.test(l.trim()));

  interface RawArticleBlock {
    rawHeadline: string;
    contextDate: string;
    contextPub: string;
    contextTheme: string | null;
    lines: string[];
  }

  const blocks: RawArticleBlock[] = [];
  let currentDate = fallbackDate;
  let currentPub = fallbackPub;
  let currentTheme: string | null = null;
  let activeBlock: RawArticleBlock | null = null;
  let articleHeadingLevel: number | null = null;

  const flushBlock = () => {
    if (!activeBlock) return;
    const body = activeBlock.lines.join("\n").trim();
    if (body || activeBlock.rawHeadline.trim()) {
      blocks.push({ ...activeBlock, lines: body ? [body] : [] });
    }
    activeBlock = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      if (activeBlock) activeBlock.lines.push("");
      continue;
    }

    if (/^(?:---+|===+|\*\*\*+)$/.test(trimmed)) {
      flushBlock();
      continue;
    }

    const mdMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (mdMatch) {
      const level = mdMatch[1].length;
      const headingText = mdMatch[2].trim();
      const cleanedNoTags = headingText.replace(/[*_`]/g, "").trim();

      // Check if it is an internal sub-section heading inside an active article
      if (
        activeBlock &&
        INTERNAL_SUBHEADING_RE.test(cleanedNoTags) &&
        !extractDateFromText(cleanedNoTags)
      ) {
        activeBlock.lines.push(`### ${cleanedNoTags}`);
        continue;
      }

      // Check if it's a pure date / publication / theme section container header
      const maybeDate = extractDateFromText(cleanedNoTags);
      const maybePub = inferPublicationFromText(cleanedNoTags);
      const maybeTheme = matchExplicitThemeLine(cleanedNoTags);
      const isPureContainer =
        isDateOnlyHeaderLine(cleanedNoTags) ||
        (maybePub &&
          cleanedNoTags.length <= maybePub.length + 28 &&
          !cleanedNoTags.includes(":")) ||
        Boolean(maybeTheme) ||
        (level === 1 &&
          /(?:compilation|digest|current\s+affairs|daily\s+brief|monthly|weekly|संस्करण|करेंट\s+अफेयर्स)/i.test(
            cleanedNoTags
          ));

      if (isPureContainer) {
        flushBlock();
        if (maybeDate) currentDate = maybeDate;
        if (maybePub) currentPub = maybePub;
        if (maybeTheme) currentTheme = maybeTheme;
        continue;
      }

      // If URL clip already has a root H1 article and uses H2 as subheadings
      if (
        options.sourceFormat === "url" &&
        activeBlock &&
        articleHeadingLevel === 1 &&
        level >= 2 &&
        !maybeDate &&
        !maybePub
      ) {
        activeBlock.lines.push(trimmed);
        continue;
      }

      // If previous active block was H2 and this is H3 without pub/date, keep inside article
      if (
        activeBlock &&
        articleHeadingLevel === 2 &&
        level === 3 &&
        !maybeDate &&
        !maybePub
      ) {
        activeBlock.lines.push(trimmed);
        continue;
      }

      flushBlock();
      articleHeadingLevel = level;
      activeBlock = {
        rawHeadline: cleanedNoTags,
        contextDate: currentDate,
        contextPub: currentPub,
        contextTheme: currentTheme,
        lines: [],
      };
      continue;
    }

    // Check standalone container lines in plain-text (non-markdown) PDFs
    if (!hasMarkdownHeadings) {
      if (isDateOnlyHeaderLine(trimmed)) {
        flushBlock();
        const d = extractDateFromText(trimmed);
        if (d) currentDate = d;
        const p = inferPublicationFromText(trimmed);
        if (p) currentPub = p;
        const th = matchExplicitThemeLine(trimmed);
        if (th) currentTheme = th;
        continue;
      }

      const standalonePub = inferPublicationFromText(trimmed);
      if (
        standalonePub &&
        trimmed.length <= standalonePub.length + 12 &&
        !trimmed.includes(":")
      ) {
        flushBlock();
        currentPub = standalonePub;
        continue;
      }

      const standaloneTheme = matchExplicitThemeLine(trimmed);
      if (standaloneTheme && trimmed.length <= 45) {
        flushBlock();
        currentTheme = standaloneTheme;
        continue;
      }
    }

    const nextNonEmpty = lines.slice(i + 1).find((l) => l.trim().length > 0);
    const nextIsNumberedItem = Boolean(
      nextNonEmpty && /^\d{1,2}[.)]\s+\S/.test(nextNonEmpty.trim())
    );

    // Explicit numbered / labeled news item headers:
    // e.g. "News 2: Headline...", "1. Headline..." (when followed by prose, not a numbered list)
    const isExplicitLabeledNews =
      /^(?:item|news|article|समाचार)\s*\d+\s*[:.\-–—]\s*\S/i.test(trimmed);
    const isNumberedArticle =
      /^\d{1,2}[.)]\s+\S.{8,140}$/.test(trimmed) &&
      !nextIsNumberedItem &&
      Boolean(nextNonEmpty && nextNonEmpty.trim().length >= 25) &&
      (!/[.!?।॥]$/.test(trimmed) ||
        Boolean(extractDateFromText(trimmed)) ||
        Boolean(inferPublicationFromText(trimmed)));
    const isNumberedNewsHeader = isExplicitLabeledNews || isNumberedArticle;

    const isTaggedItemHeader =
      /^\s*\[[^\]]{2,45}\]\s+\S/.test(trimmed) ||
      (/^(?:the\s+hindu|indian\s+express|pib|mint|business\s+standard|जनसत्ता|दैनिक\s*जागरण|दैनिक\s*भास्कर)\s*[·|—–-]/i.test(
        trimmed
      ) &&
        trimmed.length <= 150);

    const prevLineBlank = i === 0 || !lines[i - 1].trim();
    const isPlainHeadline =
      !hasMarkdownHeadings &&
      prevLineBlank &&
      isPlainTextHeadlineCandidate(trimmed, nextNonEmpty) &&
      (!activeBlock || activeBlock.lines.join("").trim().length > 40);

    if (isNumberedNewsHeader || isTaggedItemHeader || isPlainHeadline) {
      flushBlock();
      activeBlock = {
        rawHeadline: trimmed,
        contextDate: currentDate,
        contextPub: currentPub,
        contextTheme: currentTheme,
        lines: [],
      };
      continue;
    }

    if (!activeBlock) {
      activeBlock = {
        rawHeadline: "",
        contextDate: currentDate,
        contextPub: currentPub,
        contextTheme: currentTheme,
        lines: [],
      };
    }
    activeBlock.lines.push(rawLine);
  }
  flushBlock();

  // If no explicit blocks were formed, treat entire text as 1 entry (or split huge text)
  if (blocks.length === 0) {
    blocks.push({
      rawHeadline: "",
      contextDate: currentDate,
      contextPub: currentPub,
      contextTheme: currentTheme,
      lines: [normalized],
    });
  }

  const articles: SegmentedCaArticle[] = [];

  for (const blk of blocks) {
    const bodyText = blk.lines.join("\n").trim();
    const rawHead = blk.rawHeadline.trim();

    let metaSource = rawHead;
    let effectiveBody = bodyText;
    if (!metaSource && effectiveBody) {
      const bodyLines = effectiveBody.split("\n");
      metaSource = bodyLines[0].trim();
      if (bodyLines.length > 1 && metaSource.length <= 140) {
        effectiveBody = bodyLines.slice(1).join("\n").trim();
      }
    }

    const { headline: parsedHeadline, inlineDate, inlinePub } =
      stripMetadataFromHeadline(metaSource || "Current Affairs Update");

    // Inspect first 4 lines of body for datelines/metadata (`Date: ...`, `Source: ...`)
    const headInspectText = `${rawHead}\n${effectiveBody.split("\n").slice(0, 4).join("\n")}`;
    const bodyDate = extractDateFromText(headInspectText);
    const bodyPub = inferPublicationFromText(headInspectText);

    const eventDate = inlineDate || bodyDate || blk.contextDate || fallbackDate;
    const publicationName =
      inlinePub ||
      (blk.contextPub !== fallbackPub ? blk.contextPub : bodyPub || blk.contextPub);

    const combinedText = `${parsedHeadline}\n\n${effectiveBody || parsedHeadline}`;
    const theme = classifyCaTheme(
      combinedText,
      options.customThemes,
      blk.contextTheme
    );

    const finalBody = effectiveBody || parsedHeadline;
    const keyFacts = extractKeyFacts(finalBody, parsedHeadline);
    const summaryMarkdown = buildSummaryMarkdown(finalBody, keyFacts);
    const relevance: CaRelevance = HIGH_RELEVANCE_RE.test(combinedText)
      ? "high"
      : finalBody.length >= 160
        ? "medium"
        : "low";

    articles.push({
      headline: parsedHeadline || "Current Affairs Brief",
      event_date: eventDate,
      publication_name: publicationName,
      theme,
      summary_markdown: summaryMarkdown,
      key_facts: keyFacts,
      relevance,
      body_markdown: finalBody,
    });
  }

  return articles;
}

// ---------------- AI SEGMENTATION (WHEN KEY CONFIGURED) ----------------

async function segmentCurrentAffairsWithAi(
  rawText: string,
  options: {
    defaultDate: string;
    defaultPublication: string;
    coverageType: CaCoverageType;
    customThemes?: string[];
  }
): Promise<SegmentedCaArticle[] | null> {
  if (!(await hasConfiguredApiKey()) || rawText.trim().length < 80) {
    return null;
  }

  const themeHint =
    options.customThemes && options.customThemes.length > 0
      ? `Prefer these subject themes when applicable: ${options.customThemes.join(", ")}. Otherwise use: Polity & Governance, Economy & Finance, International Relations, Environment & Ecology, Science & Tech, Social Issues & Welfare, Security & Defence, Art, Culture & Heritage.`
      : `Classify each item into a concise theme such as: Polity & Governance, Economy & Finance, International Relations, Environment & Ecology, Science & Tech, Social Issues & Welfare, Security & Defence, or Art, Culture & Heritage.`;

  const systemInstruction = [
    `You extract structured Current Affairs news entries from newspapers, multi-newspaper digests, weekly/monthly compilations, or web articles.`,
    `Preserve original English or Hindi (Devanagari) faithfully — never translate Hindi news away into English unless the source is English.`,
    `Extract per-item dates accurately as YYYY-MM-DD (using ${options.defaultDate} only when no item or section date appears).`,
    `Detect per-item publication names (e.g. The Hindu, The Indian Express, PIB, Dainik Jagran, Jansatta) or default to "${options.defaultPublication}".`,
    themeHint,
  ].join("\n\n");

  const prompt = [
    `Coverage Type: ${options.coverageType} | Default Date: ${options.defaultDate} | Default Publication: ${options.defaultPublication}`,
    ``,
    `Source Text:`,
    rawText.slice(0, 36000),
  ].join("\n");

  const jsonDescription = `{
  "articles": [
    {
      "headline": "string",
      "event_date": "YYYY-MM-DD",
      "publication_name": "string",
      "theme": "string",
      "summary_markdown": "string (concise 2-4 sentence summary + bullets)",
      "key_facts": ["string"],
      "relevance": "high" | "medium" | "low",
      "body_markdown": "string (full faithful article text)"
    }
  ]
}`;

  try {
    const raw = await completeStructuredJson({
      systemInstruction,
      prompt,
      jsonDescription,
      temperature: 0.15,
    });

    const trimmed = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/```\s*$/i, "")
      .trim();
    const parsed = JSON.parse(trimmed) as {
      articles?: Array<Partial<SegmentedCaArticle>>;
    };
    const items = parsed?.articles;
    if (!Array.isArray(items) || items.length === 0) {
      return null;
    }

    const out: SegmentedCaArticle[] = [];
    for (const item of items) {
      const headline = (item.headline || "").trim();
      if (!headline) continue;
      const eventDate =
        item.event_date && isValidIsoDate(item.event_date.trim())
          ? item.event_date.trim()
          : options.defaultDate;
      const pub =
        (item.publication_name || "").trim() || options.defaultPublication;
      const body =
        (item.body_markdown || item.summary_markdown || headline).trim();
      const keyFacts = Array.isArray(item.key_facts)
        ? item.key_facts.map((f) => String(f).trim()).filter(Boolean).slice(0, 5)
        : extractKeyFacts(body, headline);
      const summary =
        (item.summary_markdown || "").trim() ||
        buildSummaryMarkdown(body, keyFacts);
      const theme =
        (item.theme || "").trim() ||
        classifyCaTheme(`${headline}\n${body}`, options.customThemes);
      const relevance: CaRelevance =
        item.relevance === "high" ||
        item.relevance === "medium" ||
        item.relevance === "low"
          ? item.relevance
          : "medium";

      out.push({
        headline: headline.slice(0, 220),
        event_date: eventDate,
        publication_name: pub,
        theme,
        summary_markdown: summary,
        key_facts: keyFacts.length > 0 ? keyFacts : [headline],
        relevance,
        body_markdown: body,
      });
    }

    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

// ---------------- INGESTION ORCHESTRATOR ----------------

export interface IngestCurrentAffairsInput {
  subjectId: string;
  subjectTitle?: string;
  domain?: DomainCategory;
  userId?: string | null;
  sourceFormat: CaSourceFormat;
  coverageType?: CaCoverageType;
  publicationName?: string;
  language?: string;
  editionDate?: string;
  editionEndDate?: string | null;
  fileName?: string | null;
  buffer?: Buffer;
  mimeType?: string;
  url?: string;
  text?: string;
  title?: string;
  ocrFallback?: OcrFallbackMode;
  materialLanguageMode?: MaterialLanguageMode;
  useAi?: boolean;
  customThemes?: string[];
}

export interface IngestCurrentAffairsResult {
  caSource: CaSource;
  entries: CaEntry[];
  threads: CaIssueThread[];
  materialId: string;
  chunks: Chunk[];
  extractedMediaCount: number;
  encodingStatus: EncodingStatus;
  detectedFonts: string[];
}

function attachMediaToChunkDrafts(
  assets: MediaAsset[],
  drafts: Array<{
    chapter_title: string;
    topic_title: string;
    content_markdown: string;
  }>,
  totalPages = 1
): Map<string, number> {
  const map = new Map<string, number>();
  if (assets.length === 0 || drafts.length === 0) return map;

  const maxPage = Math.max(
    1,
    totalPages,
    ...assets.map((a) => (typeof a.page_number === "number" ? a.page_number : 1))
  );
  const perChunkLines = new Map<number, string[]>();

  for (const asset of assets) {
    const pageNum = Math.max(1, asset.page_number ?? 1);
    const idx = Math.min(
      drafts.length - 1,
      Math.max(0, Math.floor(((pageNum - 1) / maxPage) * drafts.length))
    );
    map.set(asset.id, idx);
    const label = asset.caption || asset.alt_text || `Figure (Page ${pageNum})`;
    const url = asset.public_url || `/api/media/${asset.file_path}`;
    const list = perChunkLines.get(idx) ?? [];
    list.push(`![${label.replace(/[\[\]]/g, "")}](${url})\n*${label}*`);
    perChunkLines.set(idx, list);
  }

  for (const [idx, lines] of perChunkLines.entries()) {
    drafts[idx].content_markdown = `${drafts[idx].content_markdown.trim()}\n\n### Extracted Figures & Maps\n\n${lines.join("\n\n")}`;
  }

  return map;
}

function mapSourceFormatToMaterialType(
  sourceFormat: CaSourceFormat,
  fileName?: string | null
): SourceType {
  if (sourceFormat === "pdf") return "pdf";
  if (sourceFormat === "url") return "website";
  if (sourceFormat === "image") return "image";
  if (fileName && /\.(?:docx|txt|md)$/i.test(fileName)) return "doc";
  return "manual";
}

function detectLanguageCode(
  explicitLang: string | undefined,
  rawText: string
): string {
  const norm = (explicitLang || "").trim().toLowerCase();
  if (norm === "en" || norm === "hi" || norm === "bilingual") return norm;
  if (norm === "english_only") return "en";
  if (norm === "hindi_only") return "hi";

  const ratios = computeScriptRatios(rawText);
  if (ratios.devanagariRatio >= 0.65) return "hi";
  if (ratios.devanagariRatio >= 0.12 && ratios.latinRatio >= 0.12) {
    return "bilingual";
  }
  return "en";
}

function toMaterialLanguageMode(
  explicitMode: MaterialLanguageMode | undefined,
  caLanguage: string
): MaterialLanguageMode {
  if (explicitMode) return explicitMode;
  if (caLanguage === "hi") return "hindi_only";
  if (caLanguage === "en") return "english_only";
  return "bilingual";
}

export async function ingestCurrentAffairs(
  input: IngestCurrentAffairsInput
): Promise<IngestCurrentAffairsResult> {
  const effectiveUserId = input.userId?.trim() || LOCAL_GUEST_USER_ID;
  const coverageType: CaCoverageType =
    input.coverageType === "weekly" ||
    input.coverageType === "monthly" ||
    input.coverageType === "clip"
      ? input.coverageType
      : "daily";

  const preMaterialId = newId();
  let uploadedAbsPath: string | null = null;
  let originalRef = "manual-paste";
  let rawText = "";
  let encodingStatus: EncodingStatus = "clean";
  let detectedFonts: string[] = [];
  let totalPages = 1;
  let extractedAssets: MediaAsset[] = [];
  let inferredPublication = input.publicationName?.trim() || "";
  let urlInferredDate: string | null = null;

  try {
    if (input.sourceFormat === "pdf") {
      if (!input.buffer || input.buffer.byteLength === 0) {
        throw new Error("PDF buffer is required and must be non-empty.");
      }

      const ocrFallback: OcrFallbackMode = input.ocrFallback ?? "off";
      const geminiOcrFn =
        ocrFallback === "gemini_vision" && (await hasConfiguredApiKey())
          ? async (pageImageBase64: string, mimeType: string) =>
              aiProvider.ocrImageToMarkdown({
                base64Data: pageImageBase64,
                mimeType,
                purpose: "source_page",
                subjectTitle: input.subjectTitle || "Current Affairs",
                domain: input.domain || "other",
              })
          : undefined;

      // Always keep bilingual during PDF extraction so English date headers
      // inside Hindi newspapers are preserved before per-entry segmentation.
      const pdfResult = await processPdfBuffer(input.buffer, {
        languageMode: input.materialLanguageMode ?? "bilingual",
        ocrFallback,
        title: input.title || input.fileName || "Current Affairs PDF",
        geminiOcrFn,
      });

      rawText = pdfResult.rawText.trim();
      encodingStatus = pdfResult.encodingStatus;
      detectedFonts = pdfResult.detectedFonts;
      totalPages = pdfResult.totalPages;

      if (!rawText) {
        throw new Error(
          "No readable text could be extracted from this PDF. Try enabling Gemini Vision OCR or Local Tesseract OCR."
        );
      }

      try {
        const pdfMedia = await extractPdfMediaAssets({
          pdfBuffer: input.buffer,
          subjectId: input.subjectId,
          materialId: preMaterialId,
        });
        extractedAssets = pdfMedia.assets;
      } catch {
        // Diagram extraction never blocks text ingestion
      }

      const savedFile = saveUploadedFile(
        input.subjectId,
        input.fileName || "newspaper.pdf",
        input.buffer
      );
      originalRef = savedFile.relativePath;
      uploadedAbsPath = savedFile.absolutePath;
    } else if (input.sourceFormat === "image") {
      if (!input.buffer || input.buffer.byteLength === 0) {
        throw new Error("E-paper image buffer is required.");
      }
      const mimeType = input.mimeType || "image/png";

      if (input.text?.trim()) {
        rawText = input.text.trim();
      } else if (await hasConfiguredApiKey()) {
        rawText = (
          await aiProvider.ocrImageToMarkdown({
            base64Data: input.buffer.toString("base64"),
            mimeType,
            purpose: "source_page",
            subjectTitle: input.subjectTitle || "Current Affairs",
            domain: input.domain || "other",
          })
        ).trim();
        encodingStatus = "ocr_fallback";
      } else {
        const localOcr = await runOcrFallbackForPage({
          pageNumber: 1,
          imageBuffer: input.buffer,
          mimeType,
          ocrFallback: "tesseract_local",
        });
        if (!localOcr) {
          throw new MissingApiKeyError(
            "Configure an AI key in Settings for E-paper Vision OCR, or paste the article text."
          );
        }
        rawText = localOcr.trim();
        encodingStatus = "ocr_fallback";
      }

      const imgAsset = await saveMediaAssetBuffer({
        subjectId: input.subjectId,
        materialId: preMaterialId,
        originType: "user_upload",
        buffer: input.buffer,
        mimeType,
        caption: input.title || input.fileName || "E-paper clipping",
      });
      extractedAssets = [imgAsset];

      const savedFile = saveUploadedFile(
        input.subjectId,
        input.fileName || "epaper.png",
        input.buffer
      );
      originalRef = savedFile.relativePath;
      uploadedAbsPath = savedFile.absolutePath;
    } else if (input.sourceFormat === "url") {
      const targetUrl = (input.url || "").trim();
      if (!targetUrl) {
        throw new Error("Article URL is required.");
      }
      await assertSafeExternalUrl(targetUrl);
      const page = await extractWebsiteToMarkdown(targetUrl, {
        subjectId: input.subjectId,
        materialId: preMaterialId,
      });
      rawText = page.markdown.trim();
      originalRef = page.finalUrl;
      extractedAssets = page.extractedMediaAssets;
      if (!inferredPublication) {
        inferredPublication = inferPublicationFromUrl(page.finalUrl);
      }
      urlInferredDate = extractDateFromText(`${page.finalUrl}\n${rawText.slice(0, 600)}`);
    } else {
      // sourceFormat === "text" (including .docx / .txt / .md buffers or pasted text)
      if (input.buffer && input.buffer.byteLength > 0) {
        const ext = path.win32.extname(input.fileName || "").toLowerCase();
        if (ext === ".docx") {
          rawText = (await extractDocxToMarkdown(input.buffer)).trim();
        } else {
          rawText = input.buffer.toString("utf-8").trim();
        }
        const savedFile = saveUploadedFile(
          input.subjectId,
          input.fileName || "current-affairs.txt",
          input.buffer
        );
        originalRef = savedFile.relativePath;
        uploadedAbsPath = savedFile.absolutePath;
      } else {
        rawText = (input.text || "").trim();
        originalRef = "manual-paste";
      }

      if (!rawText) {
        throw new Error("Provide or paste current affairs text to ingest.");
      }
    }

    const resolvedLanguage = detectLanguageCode(input.language, rawText);
    const defaultDate =
      (input.editionDate && isValidIsoDate(input.editionDate)
        ? input.editionDate
        : null) ||
      urlInferredDate ||
      extractDateFromText(input.fileName || "") ||
      todayIsoDate();

    const defaultPub =
      inferredPublication ||
      inferPublicationFromText(input.fileName || "") ||
      inferPublicationFromText(rawText.slice(0, 350)) ||
      "General Current Affairs";

    const aiArticles =
      input.useAi !== false && (await hasConfiguredApiKey())
        ? await segmentCurrentAffairsWithAi(rawText, {
            defaultDate,
            defaultPublication: defaultPub,
            coverageType,
            customThemes: input.customThemes,
          })
        : null;

    const articles =
      aiArticles ??
      segmentCurrentAffairsDeterministic(rawText, {
        defaultDate,
        defaultPublication: defaultPub,
        coverageType,
        sourceFormat: input.sourceFormat,
        customThemes: input.customThemes,
      });

    if (articles.length === 0) {
      throw new Error("No distinct news items could be segmented from this source.");
    }

    const distinctPubs = Array.from(
      new Set(articles.map((a) => a.publication_name).filter(Boolean))
    );
    const sourcePublication =
      input.publicationName?.trim() ||
      (distinctPubs.length > 1 ? "Multi-Newspaper Digest" : distinctPubs[0] || defaultPub);

    const sortedDates = articles
      .map((a) => a.event_date)
      .filter((d) => isValidIsoDate(d))
      .sort();
    const effectiveEditionDate =
      input.editionDate && isValidIsoDate(input.editionDate)
        ? input.editionDate
        : sortedDates[0] || defaultDate;
    const effectiveEditionEndDate =
      input.editionEndDate && isValidIsoDate(input.editionEndDate)
        ? input.editionEndDate
        : sortedDates.length > 1 &&
            sortedDates[sortedDates.length - 1] > effectiveEditionDate
          ? sortedDates[sortedDates.length - 1]
          : null;

    const materialTitle =
      input.title?.trim() ||
      `${sourcePublication} (${effectiveEditionDate}${
        effectiveEditionEndDate ? ` to ${effectiveEditionEndDate}` : ""
      })`;

    const chunkDrafts = articles.map((a) => ({
      chapter_title: `${a.publication_name} · ${a.event_date}`,
      topic_title: a.headline,
      content_markdown: [
        `# ${a.headline}`,
        `*${a.publication_name} · ${a.event_date} · ${a.theme}*`,
        ``,
        a.body_markdown,
        a.key_facts.length > 0
          ? `\n### Key Facts\n${a.key_facts.map((f) => `- ${f}`).join("\n")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    }));

    const assetChunkMap = attachMediaToChunkDrafts(
      extractedAssets,
      chunkDrafts,
      totalPages
    );

    const createdMaterial = await createSourceWithChunks({
      id: preMaterialId,
      subject_id: input.subjectId,
      title: materialTitle,
      source_type: mapSourceFormatToMaterialType(
        input.sourceFormat,
        input.fileName
      ),
      original_ref: originalRef,
      raw_text: rawText,
      file_name: input.fileName || null,
      language_mode: toMaterialLanguageMode(
        input.materialLanguageMode,
        resolvedLanguage
      ),
      encoding_status: encodingStatus,
      chunks: chunkDrafts,
    });

    for (const asset of extractedAssets) {
      const idx = assetChunkMap.get(asset.id);
      const chunkId =
        idx !== undefined ? createdMaterial.chunks[idx]?.id ?? null : null;
      if (chunkId) {
        await updateMediaAsset(asset.id, { chunk_id: chunkId });
      }
    }

    const db = await getDbClient();
    const ts = nowIso();
    const caSourceId = newId();

    const createdEntries: CaEntry[] = [];
    const touchedThreads = new Map<string, CaIssueThread>();

    await db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO ca_sources (
          id, user_id, subject_id, material_id, publication_name, language,
          coverage_type, edition_date, edition_end_date, source_format,
          file_name, entry_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          caSourceId,
          effectiveUserId,
          input.subjectId,
          preMaterialId,
          sourcePublication,
          resolvedLanguage,
          coverageType,
          effectiveEditionDate,
          effectiveEditionEndDate,
          input.sourceFormat,
          input.fileName || null,
          articles.length,
          ts,
        ]
      );

      const insertEntrySql = `INSERT INTO ca_entries (
          id, user_id, subject_id, ca_source_id, chunk_id, issue_thread_id,
          event_date, publication_name, headline, theme, summary_markdown,
          key_facts_json, relevance, status, last_tested_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread', NULL, ?, ?)`;

      for (let i = 0; i < articles.length; i++) {
        const article = articles[i];
        const chunk = createdMaterial.chunks[i];
        const thread = await linkEntryToIssueThread({
          subjectId: input.subjectId,
          userId: effectiveUserId,
          headline: article.headline,
          theme: article.theme,
          eventDate: article.event_date,
          keyFacts: article.key_facts,
          summaryMarkdown: article.summary_markdown,
        });
        touchedThreads.set(thread.id, thread);

        const entryId = newId();
        await tx.execute(insertEntrySql, [
          entryId,
          effectiveUserId,
          input.subjectId,
          caSourceId,
          chunk ? chunk.id : null,
          thread.id,
          article.event_date,
          article.publication_name,
          article.headline,
          article.theme,
          article.summary_markdown,
          JSON.stringify(article.key_facts),
          article.relevance,
          ts,
          ts,
        ]);

        const row = (await tx.queryOne<CaEntry>(
          "SELECT * FROM ca_entries WHERE id = ?",
          [entryId]
        ))!;
        createdEntries.push(row);
      }
    });

    const caSource = (await db.queryOne<CaSource>(
      "SELECT * FROM ca_sources WHERE id = ?",
      [caSourceId]
    ))!;

    return {
      caSource,
      entries: createdEntries,
      threads: Array.from(touchedThreads.values()),
      materialId: preMaterialId,
      chunks: createdMaterial.chunks,
      extractedMediaCount: extractedAssets.length,
      encodingStatus,
      detectedFonts,
    };
  } catch (err) {
    await deleteMediaAssetsByMaterial(preMaterialId);
    if (uploadedAbsPath && fs.existsSync(uploadedAbsPath)) {
      try {
        fs.unlinkSync(uploadedAbsPath);
      } catch {
        // Ignore cleanup failures
      }
    }
    throw err;
  }
}
