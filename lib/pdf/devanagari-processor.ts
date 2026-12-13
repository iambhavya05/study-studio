import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  EncodingStatus,
  PdfProcessOptions,
  PdfProcessResult,
  ProcessPdfBufferFn,
} from "@/types/study-studio-v4";
import { convertKrutiDevToUnicode } from "./converters/krutidev";
import { convertDvTtToUnicode } from "./converters/dv-tt";
import { convertChanakyaToUnicode } from "./converters/chanakya";
import { convertShreeDevToUnicode } from "./converters/shreedev";
import {
  detectMojibake,
  encodeRawBitmapToPng,
  filterPageByLanguageMode,
  runOcrFallbackForPage,
} from "./mojibake";
import { chunkDocumentStructure } from "./chunker";

export type LegacyFontFamily =
  | "krutidev"
  | "dv-tt"
  | "chanakya"
  | "shreedev";

interface PdfTextItemLike {
  str: string;
  transform?: number[];
  width?: number;
  height?: number;
  fontName?: string;
  hasEOL?: boolean;
}

interface PdfFontObjLike {
  name?: string;
  baseFontName?: string;
  loadedName?: string;
}

interface PdfOperatorListLike {
  fnArray: number[];
  argsArray: unknown[][];
}

interface PdfPageLike {
  getTextContent: (params?: {
    includeMarkedContent?: boolean;
    disableNormalization?: boolean;
  }) => Promise<{
    items: Array<PdfTextItemLike | Record<string, unknown>>;
    styles?: Record<string, { fontFamily?: string }>;
  }>;
  getOperatorList: () => Promise<PdfOperatorListLike>;
  commonObjs?: {
    has?: (id: string) => boolean;
    get: (id: string) => unknown;
  };
  objs?: {
    has?: (id: string) => boolean;
    get: (id: string, cb?: (data: unknown) => void) => unknown;
  };
  cleanup?: (resetStats?: boolean) => void;
}

let pdfJsInitPromise: Promise<typeof import("pdfjs-dist/legacy/build/pdf.mjs")> | null =
  null;

async function getPdfJs() {
  if (!pdfJsInitPromise) {
    pdfJsInitPromise = (async () => {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      // Pre-register the worker module on globalThis.pdfjsWorker so PDF.js's
      // Node fake-worker path runs in-process without spawning browser Web Workers
      // or failing relative ./pdf.worker.mjs resolution under Next.js bundling.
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

/**
 * Strip PDF subset prefix (e.g. "ABCDEE+KrutiDev010" -> "KrutiDev010").
 */
export function normalizePdfFontName(rawFontName: string): string {
  return rawFontName.replace(/^[A-Z]{6}\+/, "").trim();
}

/**
 * Match a resolved PDF BaseFont name to a legacy Devanagari font converter.
 * Returns null for standard English/ASCII/Unicode fonts.
 */
export function matchLegacyFont(
  baseFont: string | null | undefined
): LegacyFontFamily | null {
  if (!baseFont) return null;
  const clean = normalizePdfFontName(baseFont);

  if (/kruti\s*-?\s*dev|krutidev|devlys/i.test(clean)) {
    return "krutidev";
  }
  if (/dv-?tt|yogesh|surekh|ism|bhaskar|isfoc/i.test(clean)) {
    return "dv-tt";
  }
  if (/chanakya|walkman/i.test(clean)) {
    return "chanakya";
  }
  if (/shree-?dev|shree-?lipi|shreelipi/i.test(clean)) {
    return "shreedev";
  }

  return null;
}

/**
 * Convert a single text run using the matched legacy Devanagari font converter.
 * Spans that are already valid Unicode Devanagari or have no converter remain untouched.
 */
export function convertSpanWithLegacyFont(
  text: string,
  family: LegacyFontFamily | null
): string {
  if (!text || !family) return text;

  // If the text already consists primarily of valid Unicode Devanagari, leave it intact
  if (/^[\u0900-\u097F\s\d.,;:!?'"()\-–—]+$/.test(text)) {
    return text;
  }

  switch (family) {
    case "krutidev":
      return convertKrutiDevToUnicode(text);
    case "dv-tt":
      return convertDvTtToUnicode(text);
    case "chanakya":
      return convertChanakyaToUnicode(text);
    case "shreedev":
      return convertShreeDevToUnicode(text);
    default:
      return text;
  }
}

function resolveSpanBaseFont(
  page: PdfPageLike,
  fontKey: string | undefined,
  styles?: Record<string, { fontFamily?: string }>
): string | null {
  if (!fontKey) return null;

  if (page.commonObjs) {
    try {
      const canRead =
        typeof page.commonObjs.has === "function"
          ? page.commonObjs.has(fontKey)
          : true;
      if (canRead) {
        const fontObj = page.commonObjs.get(fontKey) as
          | PdfFontObjLike
          | null
          | undefined;
        if (fontObj) {
          const candidate = fontObj.name || fontObj.baseFontName;
          if (candidate && typeof candidate === "string") {
            return normalizePdfFontName(candidate);
          }
          if (fontObj.loadedName && !/^g_d\d+_f\d+$/.test(fontObj.loadedName)) {
            return normalizePdfFontName(fontObj.loadedName);
          }
        }
      }
    } catch {
      // Font object not resolved yet; fall back gracefully
    }
  }

  const styleFamily = styles?.[fontKey]?.fontFamily;
  if (
    styleFamily &&
    !/^(?:sans-serif|serif|monospace)$/i.test(styleFamily.trim())
  ) {
    return normalizePdfFontName(styleFamily);
  }

  return null;
}

interface TextRun {
  text: string;
  family: LegacyFontFamily | null;
  fontKey: string;
  hasTrailingSpace: boolean;
}

function isTextItem(item: unknown): item is PdfTextItemLike {
  return (
    typeof item === "object" &&
    item !== null &&
    "str" in item &&
    typeof (item as { str?: unknown }).str === "string"
  );
}

/**
 * Reconstruct lines using Y-coordinate deltas (`transform[5]`), merging adjacent
 * spans on the same line that share the same legacy font family before conversion
 * so kerning-split glyphs (like `f` + `drkc` or `dk;` + `Z`) reorder properly.
 */
function extractPageTextPerSpan(
  page: PdfPageLike,
  textContent: {
    items: Array<PdfTextItemLike | Record<string, unknown>>;
    styles?: Record<string, { fontFamily?: string }>;
  },
  detectedFonts: Set<string>
): { text: string; usedLegacyConverter: boolean } {
  const lines: TextRun[][] = [];
  let currentLine: TextRun[] = [];
  let prevY: number | null = null;
  let prevEndX: number | null = null;
  let prevHeight = 12;
  let prevHasEOL = false;
  let usedLegacyConverter = false;

  const pushRun = (
    str: string,
    family: LegacyFontFamily | null,
    fontKey: string,
    insertSpaceBefore: boolean
  ) => {
    const prevRun = currentLine[currentLine.length - 1];
    if (insertSpaceBefore && prevRun && !prevRun.text.endsWith(" ") && !str.startsWith(" ")) {
      prevRun.text += " ";
    }
    if (
      prevRun &&
      prevRun.family === family &&
      prevRun.fontKey === fontKey
    ) {
      prevRun.text += str;
    } else {
      currentLine.push({
        text: str,
        family,
        fontKey,
        hasTrailingSpace: false,
      });
    }
  };

  for (const rawItem of textContent.items) {
    if (!isTextItem(rawItem)) continue;

    const str = rawItem.str;
    const transform = Array.isArray(rawItem.transform)
      ? rawItem.transform
      : undefined;
    const x: number =
      transform && typeof transform[4] === "number" ? transform[4] : 0;
    const y: number =
      transform && typeof transform[5] === "number" ? transform[5] : (prevY ?? 0);
    const height =
      typeof rawItem.height === "number" && rawItem.height > 0
        ? rawItem.height
        : transform && typeof transform[3] === "number" && Math.abs(transform[3]) > 0
          ? Math.abs(transform[3])
          : prevHeight;
    const width = typeof rawItem.width === "number" ? rawItem.width : 0;

    const baseFont = resolveSpanBaseFont(page, rawItem.fontName, textContent.styles);
    if (baseFont) {
      detectedFonts.add(baseFont);
    }
    const family = matchLegacyFont(baseFont);
    if (family && str.trim().length > 0) {
      usedLegacyConverter = true;
    }

    const lineThreshold = Math.max(2.5, Math.min(prevHeight, height) * 0.45);
    const yDelta = prevY === null ? 0 : Math.abs(y - prevY);
    const isNewLine =
      prevY !== null && (yDelta > lineThreshold || (prevHasEOL && str.length > 0));

    if (isNewLine) {
      if (currentLine.length > 0) {
        lines.push(currentLine);
        currentLine = [];
      }
      const paraThreshold = Math.max(14, prevHeight * 1.55);
      if (yDelta > paraThreshold) {
        // Insert an empty line marker to preserve paragraph boundaries
        lines.push([]);
      }
      prevEndX = null;
    }

    if (str.length > 0) {
      const spaceThreshold = Math.max(1.8, height * 0.22);
      const insertSpace =
        prevEndX !== null &&
        !isNewLine &&
        x - prevEndX > spaceThreshold;

      pushRun(str, family, rawItem.fontName || "", insertSpace);
      prevEndX = x + width;
    } else if (rawItem.hasEOL && currentLine.length > 0) {
      // Empty EOL item acts as line terminator
      lines.push(currentLine);
      currentLine = [];
      prevEndX = null;
    }

    prevY = y;
    prevHeight = height;
    prevHasEOL = Boolean(rawItem.hasEOL);
  }

  if (currentLine.length > 0) {
    lines.push(currentLine);
  }

  const renderedLines = lines.map((runs) => {
    if (runs.length === 0) return "";
    return runs
      .map((run) => convertSpanWithLegacyFont(run.text, run.family))
      .join("")
      .replace(/[ \t]+$/g, "");
  });

  const text = renderedLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { text, usedLegacyConverter };
}

async function extractLargestPageImageBuffer(
  page: PdfPageLike,
  opList: PdfOperatorListLike | null,
  ops: Record<string, number>
): Promise<Buffer | null> {
  if (!opList || !page.objs) return null;

  const candidates: Array<{ width: number; height: number; data: Uint8Array | Uint8ClampedArray; kind?: number }> =
    [];

  const paintImageXObject = ops.paintImageXObject;
  const paintInlineImageXObject = ops.paintInlineImageXObject;

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (!args || args.length === 0) continue;

    if (fn === paintInlineImageXObject) {
      const img = args[0] as {
        width?: number;
        height?: number;
        data?: Uint8Array | Uint8ClampedArray;
        kind?: number;
      } | null;
      if (img?.width && img?.height && img?.data) {
        candidates.push({
          width: img.width,
          height: img.height,
          data: img.data,
          kind: img.kind,
        });
      }
    } else if (fn === paintImageXObject) {
      const objId = args[0];
      if (typeof objId !== "string") continue;
      try {
        const img = await new Promise<{
          width?: number;
          height?: number;
          data?: Uint8Array | Uint8ClampedArray;
          kind?: number;
        } | null>((resolve) => {
          if (page.objs?.has?.(objId)) {
            resolve(page.objs.get(objId) as never);
            return;
          }
          const timer = setTimeout(() => resolve(null), 500);
          page.objs?.get(objId, (data) => {
            clearTimeout(timer);
            resolve((data as never) ?? null);
          });
        });
        if (img?.width && img?.height && img?.data) {
          candidates.push({
            width: img.width,
            height: img.height,
            data: img.data,
            kind: img.kind,
          });
        }
      } catch {
        // Ignore unavailable embedded image
      }
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => b.width * b.height - a.width * a.height);
  const largest = candidates[0];
  return encodeRawBitmapToPng(largest);
}

/**
 * Process a PDF buffer in Node.js with per-span BaseFont inspection,
 * deterministic legacy Devanagari conversion, mojibake detection, language filtering,
 * optional OCR fallback, and structure-aware chunking.
 */
export const processPdfBuffer: ProcessPdfBufferFn = async (
  buffer,
  options: PdfProcessOptions = {}
): Promise<PdfProcessResult> => {
  const languageMode = options.languageMode ?? "bilingual";
  const ocrFallback = options.ocrFallback ?? "off";
  const defaultTitle = (options.title || "").trim() || "Document";

  const uint8 =
    buffer instanceof Uint8Array
      ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
      : new Uint8Array(buffer);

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
    data: uint8,
    verbosity: pdfjs.VerbosityLevel?.ERRORS ?? 0,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    fontExtraProperties: true,
    ...(fs.existsSync(standardFontsDir)
      ? { standardFontDataUrl: `${pathToFileURL(standardFontsDir).href}/` }
      : {}),
    ...(fs.existsSync(cmapsDir)
      ? { cMapUrl: `${pathToFileURL(cmapsDir).href}/`, cMapPacked: true }
      : {}),
  });

  const doc = await loadingTask.promise;
  const totalPages = doc.numPages;

  const detectedFontsSet = new Set<string>();
  const mojibakePages: number[] = [];
  const ocrPages: number[] = [];
  const processedPages: string[] = [];
  let anyLegacyConverted = false;

  try {
    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      const page = (await doc.getPage(pageNum)) as unknown as PdfPageLike;

      let opList: PdfOperatorListLike | null = null;
      try {
        // Running getOperatorList ensures page.commonObjs resolves Font objects
        opList = await page.getOperatorList();
      } catch {
        opList = null;
      }

      const textContent = await page.getTextContent({
        includeMarkedContent: false,
        disableNormalization: false,
      });

      const { text: extractedText, usedLegacyConverter } =
        extractPageTextPerSpan(page, textContent, detectedFontsSet);

      if (usedLegacyConverter) {
        anyLegacyConverted = true;
      }

      let pageText = extractedText;
      const mojibakeCheck = detectMojibake(pageText);
      const isEmptyScannedPage = !pageText && opList !== null;

      if (mojibakeCheck.isMojibake || isEmptyScannedPage) {
        if (mojibakeCheck.isMojibake) {
          mojibakePages.push(pageNum);
        }

        if (ocrFallback !== "off") {
          const imageBuffer = await extractLargestPageImageBuffer(
            page,
            opList,
            (pdfjs.OPS as unknown as Record<string, number>) || {}
          );
          const ocrText = await runOcrFallbackForPage({
            pageNumber: pageNum,
            imageBuffer,
            mimeType: "image/png",
            ocrFallback,
            geminiOcrFn: options.geminiOcrFn,
          });
          if (ocrText) {
            pageText = ocrText;
            ocrPages.push(pageNum);
          }
        }
      }

      const filtered = filterPageByLanguageMode(pageText, languageMode);
      if (filtered) {
        processedPages.push(filtered);
      }

      page.cleanup?.();
    }
  } finally {
    await doc.cleanup?.().catch(() => {});
    await loadingTask.destroy().catch(() => {});
  }

  const rawText = processedPages.join("\n\n").trim();
  const chunks = chunkDocumentStructure(rawText, defaultTitle);

  let encodingStatus: EncodingStatus = "clean";
  if (anyLegacyConverted && (ocrPages.length > 0 || mojibakePages.length > 0)) {
    encodingStatus = "mixed_repaired";
  } else if (ocrPages.length > 0) {
    encodingStatus = "ocr_fallback";
  } else if (anyLegacyConverted) {
    encodingStatus = "legacy_converted";
  }

  return {
    chunks,
    rawText,
    encodingStatus,
    detectedFonts: Array.from(detectedFontsSet),
    mojibakePages,
    ...(ocrPages.length > 0 ? { ocrPages } : {}),
    totalPages,
  };
};
