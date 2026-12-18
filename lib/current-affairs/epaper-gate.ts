import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  CaEpaperGateResult,
  CaGateOptions,
  CaGateStatus,
  CaPageExtract,
  CaPageGateEntry,
  CaPrintedHeaderKind,
  CaPrintedHeaderParseResult,
  CaTextItem,
} from "./epaper-types";

let pdfJsInitPromise: Promise<
  typeof import("pdfjs-dist/legacy/build/pdf.mjs")
> | null = null;

async function getPdfJs() {
  if (!pdfJsInitPromise) {
    pdfJsInitPromise = (async () => {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const workerPath = path.join(
        process.cwd(),
        "node_modules",
        "pdfjs-dist",
        "legacy",
        "build",
        "pdf.worker.mjs"
      );
      if (fs.existsSync(workerPath)) {
        const g = globalThis as Record<string, unknown>;
        const workerUrl = pathToFileURL(workerPath).href;
        if (!g.pdfjsWorker) {
          try {
            g.pdfjsWorker = await import(/* webpackIgnore: true */ workerUrl);
          } catch {
            // Fall back to workerSrc below
          }
        }
        if (pdfjs.GlobalWorkerOptions) {
          pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        }
      }
      return pdfjs;
    })();
  }
  return pdfJsInitPromise;
}

function computeMedian(values: number[]): number {
  const valid = values
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) return 0;
  const mid = Math.floor(valid.length / 2);
  if (valid.length % 2 === 1) return valid[mid];
  return (valid[mid - 1] + valid[mid]) / 2;
}

function computeWeightedMedian(
  pairs: Array<{ value: number; weight: number }>
): number {
  const valid = pairs
    .filter(
      (p) => Number.isFinite(p.value) && p.value > 0 && Number.isFinite(p.weight) && p.weight > 0
    )
    .sort((a, b) => a.value - b.value);
  if (valid.length === 0) return 0;
  const totalWeight = valid.reduce((sum, p) => sum + p.weight, 0);
  const half = totalWeight / 2;
  let cumulative = 0;
  for (const pair of valid) {
    cumulative += pair.weight;
    if (cumulative >= half) {
      return pair.value;
    }
  }
  return valid[valid.length - 1].value;
}

const CORNER_BOILERPLATE_PATTERNS: RegExp[] = [
  /^the\s+hindu$/i,
  /^www\./i,
  /^https?:\/\//i,
  /\.(?:com|in|org|net)\b/i,
  /^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i,
  /^(?:delhi|new\s+delhi|chennai|mumbai|kolkata|bengaluru|hyderabad|noida|northern\s+edition)$/i,
  /^(?:vol\.?|no\.?|pages?|rni|regd\.?)\b/i,
];

function isCornerBoilerplate(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (!/[a-z0-9]/i.test(trimmed)) return true;
  return CORNER_BOILERPLATE_PATTERNS.some((re) => re.test(trimmed));
}

function isValidRomanNumeralUpTo30(token: string): boolean {
  if (!token) return false;
  return /^(?:XXX|X{0,2}(?:IX|IV|V?I{0,3}))$/i.test(token);
}

/**
 * Deterministically parse the printed page label/number from a page's top
 * corner slots, or verify an authentic Front Page masthead when no corner label
 * exists. Never guesses an unparsed or missing label.
 */
export function parsePrintedPageHeader(input: {
  text_items: CaTextItem[];
  width: number;
  height: number;
  word_count: number;
  median_body_font_size: number;
}): CaPrintedHeaderParseResult {
  const { text_items, width, height, word_count, median_body_font_size } = input;

  const cornerCandidates = text_items
    .filter((item) => {
      const t = item.text.trim();
      if (!t) return false;
      const inTopBand = item.y < height * 0.06;
      const inLeftOrRightCorner =
        item.x < width * 0.12 || item.x + item.w > width * 0.88;
      return (
        inTopBand &&
        inLeftOrRightCorner &&
        item.fontSize >= 12 &&
        !isCornerBoilerplate(t)
      );
    })
    .sort((a, b) => a.y - b.y || a.x - b.x);

  if (cornerCandidates.length > 0) {
    for (const candidate of cornerCandidates) {
      const token = candidate.text.trim();
      if (/^J\d+$/i.test(token)) {
        return {
          printed_label: token.toUpperCase(),
          printed_page: null,
          kind: "j_label",
          needs_review: false,
        };
      }
      if (/^[1-9]\d{0,2}$/.test(token)) {
        return {
          printed_label: token,
          printed_page: Number(token),
          kind: "arabic",
          needs_review: false,
        };
      }
      if (isValidRomanNumeralUpTo30(token)) {
        const roman = token.toUpperCase();
        return {
          printed_label: roman,
          printed_page: roman,
          kind: "roman",
          needs_review: false,
        };
      }
    }

    return {
      printed_label: cornerCandidates[0].text.trim(),
      printed_page: null,
      kind: "unparsed",
      needs_review: true,
    };
  }

  const mastheadText = text_items
    .filter((item) => item.y < height * 0.12)
    .map((item) => item.text.trim())
    .filter(Boolean)
    .join(" ");

  const hasVol = /\bVol\.?\s*\d+/i.test(mastheadText);
  const hasNo = /\bNo\.?\s*\d+/i.test(mastheadText);
  const hasPagesOrUrl =
    /\b\d+\s*Pages?\b/i.test(mastheadText) ||
    /\bwww\.thehindu\.com\b/i.test(mastheadText);

  const passesEditorialThresholds =
    word_count >= 150 && median_body_font_size >= 7.8;

  if (hasVol && hasNo && hasPagesOrUrl && passesEditorialThresholds) {
    return {
      printed_label: "1",
      printed_page: 1,
      kind: "front_masthead",
      needs_review: false,
    };
  }

  return {
    printed_label: null,
    printed_page: null,
    kind: "missing",
    needs_review: true,
  };
}

/**
 * Extract the top centered large-font section header (e.g. "States", "Editorial",
 * "Text&Context", "News", "Sport", "HEALTH") while excluding masthead and
 * standalone numbers/headlines.
 */
export function extractSectionHeader(
  textItems: CaTextItem[],
  width: number,
  height: number
): string | null {
  if (width <= 0 || height <= 0) return null;

  const candidates = textItems
    .filter((item) => {
      const text = item.text.trim();
      if (!text || text.length <= 1) return false;
      if (/^the\s+hindu$/i.test(text)) return false;
      if (/^\d+(?:\.\d+)?$/.test(text)) return false;
      if (item.y >= height * 0.12) return false;
      if (item.fontSize < 22) return false;

      const centerX = item.x + item.w / 2;
      if (centerX < width * 0.15 || centerX > width * 0.78) return false;

      // Section labels are short (1-3 words), distinguishing them from
      // full-width promo headlines or multi-word story titles.
      const wordCount = text.split(/\s+/).filter(Boolean).length;
      if (wordCount > 3 || text.length > 32) return false;

      return true;
    })
    .sort((a, b) => {
      if (Math.abs(a.y - b.y) > 12) return a.y - b.y;
      const distA = Math.abs(a.x + a.w / 2 - width * 0.5);
      const distB = Math.abs(b.x + b.w / 2 - width * 0.5);
      if (Math.abs(distA - distB) > 5) return distA - distB;
      return b.fontSize - a.fontSize;
    });

  return candidates[0]?.text.trim() ?? null;
}

function extractTopHeadlines(params: {
  textItems: CaTextItem[];
  height: number;
  sectionHeader: string | null;
  printedLabel: string | null;
}): string[] {
  const { textItems, height, sectionHeader, printedLabel } = params;
  const normalizedSection = sectionHeader?.trim().toLowerCase() ?? null;
  const normalizedPrinted = printedLabel?.trim().toLowerCase() ?? null;

  const rawItems = textItems
    .filter((item) => {
      const text = item.text.trim();
      if (!text) return false;
      if (item.y >= height * 0.5) return false;
      if (item.fontSize < 15) return false;
      if (/^the\s+hindu$/i.test(text)) return false;
      if (normalizedSection && text.toLowerCase() === normalizedSection) {
        return false;
      }
      if (normalizedPrinted && text.toLowerCase() === normalizedPrinted) {
        return false;
      }
      if (/^\d+(?:\.\d+)?$/.test(text)) return false;
      if (/^[A-Za-z]$/.test(text)) return false;
      if (!/[a-zA-Z0-9\u0900-\u097F]/.test(text)) return false;
      return true;
    })
    .sort((a, b) => {
      if (Math.abs(a.y - b.y) > 2) return a.y - b.y;
      return a.x - b.x;
    });

  const grouped: Array<{
    text: string;
    x: number;
    y: number;
    endX: number;
    endY: number;
    fontSize: number;
  }> = [];

  for (const item of rawItems) {
    const text = item.text.trim();
    const match = grouped.find((g) => {
      if (Math.abs(g.fontSize - item.fontSize) > 1.2) return false;
      const sameLine = Math.abs(item.y - g.y) <= item.fontSize * 0.35;
      if (sameLine) {
        const inlineGap = item.x - g.endX;
        return inlineGap >= -4 && inlineGap <= item.fontSize * 0.9;
      }
      const dy = item.y - g.endY;
      const nextLine = dy >= -item.fontSize * 0.25 && dy <= item.fontSize * 0.85;
      if (!nextLine) return false;
      const horizontalOverlap =
        Math.min(g.endX, item.x + item.w) - Math.max(g.x, item.x);
      const closeLeftEdge = Math.abs(item.x - g.x) <= 45;
      return horizontalOverlap > 0 || closeLeftEdge;
    });

    if (match) {
      match.text = `${match.text} ${text}`.replace(/\s+/g, " ").trim();
      match.x = Math.min(match.x, item.x);
      match.endX = Math.max(match.endX, item.x + item.w);
      match.endY = Math.max(match.endY, item.y + item.h);
    } else {
      grouped.push({
        text,
        x: item.x,
        y: item.y,
        endX: item.x + item.w,
        endY: item.y + item.h,
        fontSize: item.fontSize,
      });
    }
  }

  grouped.sort((a, b) => b.fontSize - a.fontSize || a.y - b.y);

  const seen = new Set<string>();
  const headlines: string[] = [];
  for (const g of grouped) {
    if (g.text.length < 3) continue;
    const key = g.text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    headlines.push(g.text);
    if (headlines.length >= 8) break;
  }

  return headlines;
}

export type GateablePageInput<T extends CaPageGateEntry = CaPageGateEntry> = T & {
  header_kind?: CaPrintedHeaderKind;
  header_needs_review?: boolean;
};

/**
 * Apply Stage A deterministic page gate rules across all pages of an e-paper:
 * 1. Aspect-ratio outlier (>20% deviation from median) -> skipped_promo
 * 2. J-label ad jacket -> skipped_ad
 * 3. Low text density (<150 words) or tiny median font (<7.8pt) -> needs_layout
 * 4. Sport section when includeSportPages is false -> skipped_section
 * 5. Otherwise -> eligible
 */
export function applyGateRules<T extends CaPageGateEntry>(
  pages: Array<GateablePageInput<T>>,
  options?: CaGateOptions
): T[] {
  const medianAr = computeMedian(pages.map((p) => p.aspect_ratio));
  const includeSport = Boolean(options?.includeSportPages);

  return pages.map((page) => {
    const {
      header_kind: headerKind,
      header_needs_review: headerNeedsReview,
      ...rest
    } = page;

    let gate_status: CaGateStatus;
    let gate_reason: string;
    let needs_review: boolean;

    const isJLabel =
      headerKind === "j_label" ||
      (page.printed_page === null &&
        typeof page.printed_label === "string" &&
        /^J\d+$/i.test(page.printed_label.trim()));

    const arDiffRatio =
      medianAr > 0 ? Math.abs(page.aspect_ratio - medianAr) / medianAr : 0;

    if (arDiffRatio > 0.2) {
      gate_status = "skipped_promo";
      gate_reason = `Aspect ratio ${page.aspect_ratio.toFixed(3)} deviates >20% from median ${medianAr.toFixed(3)}`;
      needs_review = false;
    } else if (isJLabel) {
      gate_status = "skipped_ad";
      gate_reason = `Jacket ad page label (${page.printed_label ?? "J-page"})`;
      needs_review = false;
    } else if (page.word_count < 150 || page.median_body_font_size < 7.8) {
      gate_status = "needs_layout";
      gate_reason = `Low editorial text density (words=${page.word_count}, medianFont=${page.median_body_font_size.toFixed(2)})`;
      needs_review = true;
    } else if (
      page.section_header?.trim().toLowerCase() === "sport" &&
      !includeSport
    ) {
      gate_status = "skipped_section";
      gate_reason = "Sport section skipped (includeSportPages=false)";
      needs_review = false;
    } else {
      gate_status = "eligible";
      gate_reason = "Passed Stage A deterministic gate";
      needs_review =
        headerNeedsReview !== undefined
          ? headerNeedsReview
          : page.printed_page === null;
    }

    return {
      ...(rest as unknown as T),
      gate_status,
      gate_reason,
      needs_review,
    };
  });
}

interface RawPdfTextItem {
  str?: unknown;
  transform?: unknown;
  width?: unknown;
  height?: unknown;
}

/**
 * Extract page geometry, viewport-normalized text items, printed page labels,
 * section headers, and Stage A deterministic gate decisions for an e-paper PDF.
 * Runs purely deterministically in Node.js without AI calls or node-canvas.
 */
export async function extractAndGateEpaperBuffer(
  pdfBytes: Uint8Array | Buffer,
  options?: CaGateOptions
): Promise<CaEpaperGateResult> {
  const startedAt = Date.now();
  // Always copy caller buffer into a fresh Uint8Array so pdfjs worker transfers
  // never detach or mutate the caller's Buffer/Uint8Array.
  const safeBytes = new Uint8Array(pdfBytes);

  const pdfjs = await getPdfJs();
  const standardFontsDir = path.join(
    process.cwd(),
    "node_modules",
    "pdfjs-dist",
    "standard_fonts"
  );
  const cmapsDir = path.join(
    process.cwd(),
    "node_modules",
    "pdfjs-dist",
    "cmaps"
  );

  const loadingTask = pdfjs.getDocument({
    data: safeBytes,
    verbosity: pdfjs.VerbosityLevel?.ERRORS ?? 0,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    ...(fs.existsSync(standardFontsDir)
      ? { standardFontDataUrl: `${pathToFileURL(standardFontsDir).href}/` }
      : {}),
    ...(fs.existsSync(cmapsDir)
      ? { cMapUrl: `${pathToFileURL(cmapsDir).href}/`, cMapPacked: true }
      : {}),
  });

  const doc = await loadingTask.promise;
  const rawPages: Array<GateablePageInput<CaPageExtract>> = [];

  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      try {
        const vp = page.getViewport({ scale: 1 });
        const width = vp.width;
        const height = vp.height;
        const aspect_ratio = height > 0 ? width / height : 0;

        const textContent = await page.getTextContent({
          includeMarkedContent: false,
        });

        const text_items: CaTextItem[] = [];
        let word_count = 0;
        const fontWeights: Array<{ value: number; weight: number }> = [];

        for (const rawUnknown of textContent.items) {
          const raw = rawUnknown as RawPdfTextItem;
          if (!raw || typeof raw.str !== "string") continue;
          const text = raw.str.trim();
          if (!text) continue;

          const tr = Array.isArray(raw.transform)
            ? (raw.transform as number[])
            : [1, 0, 0, 1, 0, 0];

          const fontSize =
            Math.hypot(tr[2] ?? 0, tr[3] ?? 0) ||
            Math.hypot(tr[0] ?? 0, tr[1] ?? 0) ||
            (typeof raw.height === "number" && raw.height > 0 ? raw.height : 0);

          const h =
            typeof raw.height === "number" && raw.height > 0
              ? raw.height
              : fontSize;
          const w =
            typeof raw.width === "number" && raw.width >= 0 ? raw.width : 0;

          const mapped = pdfjs.Util.transform(vp.transform, tr);
          const x = mapped[4];
          const y = mapped[5] - h;

          text_items.push({ text, x, y, w, h, fontSize });

          const words = text.split(/\s+/).filter(Boolean).length;
          word_count += words;
          fontWeights.push({ value: fontSize, weight: words });
        }

        const median_body_font_size = computeWeightedMedian(fontWeights);

        const header = parsePrintedPageHeader({
          text_items,
          width,
          height,
          word_count,
          median_body_font_size,
        });

        const section_header = extractSectionHeader(text_items, width, height);
        const top_headlines = extractTopHeadlines({
          textItems: text_items,
          height,
          sectionHeader: section_header,
          printedLabel: header.printed_label,
        });

        rawPages.push({
          pdf_page: pageNum,
          width,
          height,
          aspect_ratio,
          word_count,
          median_body_font_size,
          printed_label: header.printed_label,
          printed_page: header.printed_page,
          section_header,
          top_headlines,
          gate_status: "eligible",
          gate_reason: "",
          needs_review: header.needs_review,
          header_kind: header.kind,
          header_needs_review: header.needs_review,
          text_items,
        });
      } finally {
        page.cleanup?.();
      }
    }
  } finally {
    await doc.cleanup?.().catch(() => {});
    await loadingTask.destroy().catch(() => {});
  }

  const pages = applyGateRules(rawPages, options);
  const pageMap: CaPageGateEntry[] = pages.map((page) => ({
    pdf_page: page.pdf_page,
    width: page.width,
    height: page.height,
    aspect_ratio: page.aspect_ratio,
    word_count: page.word_count,
    median_body_font_size: page.median_body_font_size,
    printed_label: page.printed_label,
    printed_page: page.printed_page,
    section_header: page.section_header,
    top_headlines: page.top_headlines,
    gate_status: page.gate_status,
    gate_reason: page.gate_reason,
    needs_review: page.needs_review,
  }));
  const gateMs = Math.max(0, Date.now() - startedAt);

  return { pages, pageMap, gateMs };
}
