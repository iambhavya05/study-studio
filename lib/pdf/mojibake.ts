import zlib from "node:zlib";
import type { LanguageMode, OcrFallbackMode } from "@/types/study-studio-v4";

export interface MojibakeDetectionResult {
  isMojibake: boolean;
  score: number;
  reason?: string;
  signals: string[];
}

export interface ScriptRatios {
  latinRatio: number;
  devanagariRatio: number;
  latinCount: number;
  devanagariCount: number;
  totalAlpha: number;
}

const KRUTI_TOKEN_RE =
  /\b(?:Hkkjr|ljdkj|lafoèkku|lafo|dk;Z|vFkZ|fLFkfr|izdk'k|Hkk"kk|jk"Vª|rFkk|gSa|osQ|dks|esa|;Z)\b|(?:[A-Za-z]{1,6}(?:'k|"k|\.k|\[k|\?k|èk|Ùk|\{k|;Z)[A-Za-z'"]*)/g;

const ISFOC_CLUSTER_RE =
  /(?:BÉE|ÉÊ|ÉÒ|Éä|Éå|£É|ºÉ|´É|vÉ|xÉ|iÉ|¥É|¤É|¶É|¸É|[£¤¥§¨©ª«®¯°±²³´µ¶·¸¹º»¼½¾¿À-ÖØ-öø-ÿ][A-Za-zÉÊÒäåÖÚÛ])/g;

const COMMON_ENGLISH_WORD_RE =
  /\b(?:the|and|of|in|to|is|for|that|with|this|from|are|was|by|as|or|an|be|on|at|not|which|have|has|shall|article|section|chapter|part|constitution|india)\b/gi;

/**
 * Detect unconverted legacy Devanagari gibberish, dense PUAs, replacement chars,
 * or suspicious Latin/symbol clusters masquerading as Hindi.
 */
export function detectMojibake(text: string): MojibakeDetectionResult {
  const trimmed = (text || "").trim();
  if (!trimmed) {
    return { isMojibake: false, score: 0, signals: [] };
  }

  let nonSpace = 0;
  let replacementCount = 0;
  let puaCount = 0;
  let controlCount = 0;
  let devanagariCount = 0;
  let extendedLatinCount = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x20 || code === 0xa0) continue;
    nonSpace += 1;

    if (code === 0xfffd) {
      replacementCount += 1;
    } else if (code >= 0xe000 && code <= 0xf8ff) {
      puaCount += 1;
    } else if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f)
    ) {
      controlCount += 1;
    } else if (code >= 0x0900 && code <= 0x097f) {
      devanagariCount += 1;
    } else if (code >= 0x00c0 && code <= 0x00ff) {
      extendedLatinCount += 1;
    }
  }

  if (nonSpace === 0) {
    return { isMojibake: false, score: 0, signals: [] };
  }

  const signals: string[] = [];
  let score = 0;

  // 1. Replacement chars (\uFFFD)
  const replacementRatio = replacementCount / nonSpace;
  if (replacementCount >= 2 || replacementRatio > 0.015) {
    signals.push(`replacement_chars:${replacementCount}`);
    score += Math.min(1, 0.55 + replacementRatio * 4);
  }

  // 2. Private Use Area glyphs (\uE000-\uF8FF)
  const puaRatio = puaCount / nonSpace;
  if (puaCount >= 3 || puaRatio > 0.02) {
    signals.push(`pua_glyphs:${puaCount}`);
    score += Math.min(1, 0.6 + puaRatio * 4);
  }

  // 3. Control characters from broken ToUnicode CMap tables
  const controlRatio = controlCount / nonSpace;
  if (controlCount >= 3 || controlRatio > 0.02) {
    signals.push(`control_chars:${controlCount}`);
    score += 0.6;
  }

  // 4. ISFOC / DV-TT / Shree-Dev Latin-1 clusters
  const isfocMatches = trimmed.match(ISFOC_CLUSTER_RE) || [];
  const extendedRatio = extendedLatinCount / nonSpace;
  if (
    isfocMatches.length >= 2 ||
    (isfocMatches.length >= 1 && extendedRatio >= 0.08) ||
    extendedRatio >= 0.2
  ) {
    signals.push(`isfoc_clusters:${isfocMatches.length}`);
    score += 0.75;
  }

  // 5. Kruti Dev / Chanakya ASCII-encoded gibberish clusters
  const krutiMatches = trimmed.match(KRUTI_TOKEN_RE) || [];
  const englishMatches = trimmed.match(COMMON_ENGLISH_WORD_RE) || [];
  const words = trimmed.split(/\s+/).filter(Boolean);
  const devanagariRatio = devanagariCount / nonSpace;

  if (
    krutiMatches.length >= 2 ||
    (krutiMatches.length === 1 &&
      words.length <= 6 &&
      englishMatches.length === 0 &&
      devanagariRatio < 0.2)
  ) {
    signals.push(`legacy_ascii_tokens:${krutiMatches.length}`);
    score += 0.7;
  }

  // 6. Mid-word punctuation typical of Kruti Dev (e.g. "fo'o", "Hkk\"kk", "dk;Z", "jk\"Vª")
  // Exclude standard English apostrophes like don't / it's / constitution's
  const weirdMidPunct = trimmed.match(
    /[A-Za-z][;"\[{}\\~ª][A-Za-z]|[A-Za-z]'[A-Za-z]{3,}|[A-Za-z]"[A-Za-z]/g
  );
  if (
    weirdMidPunct &&
    weirdMidPunct.length >= 2 &&
    englishMatches.length < weirdMidPunct.length * 2
  ) {
    signals.push(`mid_word_legacy_punct:${weirdMidPunct.length}`);
    score += 0.6;
  }

  // Valid UTF-8 Devanagari with no PUA / replacement / control anomalies is clean
  if (
    devanagariRatio >= 0.4 &&
    replacementCount === 0 &&
    puaCount === 0 &&
    controlCount === 0 &&
    isfocMatches.length === 0 &&
    krutiMatches.length === 0
  ) {
    return { isMojibake: false, score: 0, signals: [] };
  }

  const normalizedScore = Math.min(1, Number(score.toFixed(3)));
  const isMojibake = normalizedScore >= 0.5;
  return {
    isMojibake,
    score: normalizedScore,
    reason: isMojibake ? signals.join(", ") : undefined,
    signals,
  };
}

/**
 * Compute Latin vs Devanagari script ratios over alphabetic characters in text.
 */
export function computeScriptRatios(text: string): ScriptRatios {
  let latinCount = 0;
  let devanagariCount = 0;

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a)
    ) {
      latinCount += 1;
    } else if (code >= 0x0900 && code <= 0x097f) {
      // Exclude Devanagari danda/digits when measuring script letter ratios?
      // Counting all 0900-097F except danda/digits keeps ratio faithful to Hindi words.
      if (code !== 0x0964 && code !== 0x0965 && (code < 0x0966 || code > 0x096f)) {
        devanagariCount += 1;
      }
    }
  }

  const totalAlpha = latinCount + devanagariCount;
  if (totalAlpha === 0) {
    return {
      latinRatio: 0,
      devanagariRatio: 0,
      latinCount: 0,
      devanagariCount: 0,
      totalAlpha: 0,
    };
  }

  return {
    latinRatio: latinCount / totalAlpha,
    devanagariRatio: devanagariCount / totalAlpha,
    latinCount,
    devanagariCount,
    totalAlpha,
  };
}

/**
 * Filter a page's text according to the user's LanguageMode using script ratios.
 * Returns null if the page should be excluded entirely.
 */
export function filterPageByLanguageMode(
  pageText: string,
  languageMode: LanguageMode = "bilingual"
): string | null {
  const trimmed = pageText.trim();
  if (!trimmed) return null;
  if (languageMode === "bilingual") return trimmed;

  const pageRatios = computeScriptRatios(trimmed);
  if (pageRatios.totalAlpha === 0) {
    return trimmed;
  }

  if (languageMode === "english_only") {
    // Purely/mostly Hindi page -> exclude
    if (pageRatios.devanagariRatio > 0.72 && pageRatios.latinRatio < 0.28) {
      return null;
    }
    // If page is mixed bilingual, filter individual lines that are Hindi-only
    if (pageRatios.devanagariRatio >= 0.15) {
      const keptLines = trimmed
        .split(/\r?\n/)
        .filter((line) => {
          const lineTrimmed = line.trim();
          if (!lineTrimmed) return true;
          const r = computeScriptRatios(lineTrimmed);
          if (r.totalAlpha === 0) return true;
          return !(r.devanagariRatio > 0.65 && r.latinCount < 3);
        })
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      return keptLines || null;
    }
    return trimmed;
  }

  // languageMode === "hindi_only"
  if (pageRatios.latinRatio > 0.72 && pageRatios.devanagariRatio < 0.28) {
    return null;
  }
  if (pageRatios.latinRatio >= 0.15) {
    const keptLines = trimmed
      .split(/\r?\n/)
      .filter((line) => {
        const lineTrimmed = line.trim();
        if (!lineTrimmed) return true;
        const r = computeScriptRatios(lineTrimmed);
        if (r.totalAlpha === 0) return true;
        return !(r.latinRatio > 0.7 && r.devanagariCount === 0 && r.latinCount >= 4);
      })
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return keptLines || null;
  }

  return trimmed;
}

// --- Pure Node PNG encoder for raw PDF image bitmaps (zero native canvas deps) ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Encode raw PDF.js ImageData (`GRAYSCALE_1BPP`, `RGB_24BPP`, or `RGBA_32BPP`)
 * into a standard PNG Buffer in pure Node.js without native canvas bindings.
 */
export function encodeRawBitmapToPng(params: {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
  kind?: number;
}): Buffer | null {
  const { width, height, data, kind } = params;
  if (!width || !height || width <= 0 || height <= 0 || !data?.length) {
    return null;
  }

  const pixelCount = width * height;
  // PDF.js ImageKind: 1 = GRAYSCALE_1BPP, 2 = RGB_24BPP, 3 = RGBA_32BPP
  let colorType = 6; // RGBA
  let bytesPerPixel = 4;

  if (kind === 2 || data.length === pixelCount * 3) {
    colorType = 2; // RGB
    bytesPerPixel = 3;
  } else if (kind === 3 || data.length === pixelCount * 4) {
    colorType = 6; // RGBA
    bytesPerPixel = 4;
  } else if (data.length === pixelCount) {
    colorType = 0; // Grayscale 8-bit
    bytesPerPixel = 1;
  } else {
    return null;
  }

  const stride = width * bytesPerPixel;
  const rawScanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    rawScanlines[rowStart] = 0; // Filter type 0 (None)
    const srcStart = y * stride;
    for (let x = 0; x < stride; x++) {
      rawScanlines[rowStart + 1 + x] = data[srcStart + x];
    }
  }

  const compressed = zlib.deflateSync(rawScanlines, { level: 6 });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export interface PageOcrContext {
  pageNumber: number;
  imageBuffer: Buffer | null;
  mimeType: string;
  ocrFallback: OcrFallbackMode;
  geminiOcrFn?: (
    pageImageBase64: string,
    mimeType: string,
    pageNumber: number
  ) => Promise<string>;
}

/**
 * Run OCR fallback ONLY on a flagged mojibake page when an image buffer is available.
 * Cleanly returns null for text-only PDFs or when OCR yields empty output.
 */
export async function runOcrFallbackForPage(
  ctx: PageOcrContext
): Promise<string | null> {
  if (ctx.ocrFallback === "off" || !ctx.imageBuffer) {
    return null;
  }

  if (ctx.ocrFallback === "gemini_vision") {
    if (!ctx.geminiOcrFn) return null;
    try {
      const base64 = ctx.imageBuffer.toString("base64");
      const text = await ctx.geminiOcrFn(base64, ctx.mimeType, ctx.pageNumber);
      const cleaned = (text || "").trim();
      return cleaned || null;
    } catch {
      return null;
    }
  }

  if (ctx.ocrFallback === "tesseract_local") {
    let worker: {
      recognize: (img: Buffer) => Promise<{ data?: { text?: string } }>;
      terminate: () => Promise<unknown>;
    } | null = null;
    try {
      const tesseract = await import("tesseract.js");
      worker = await tesseract.createWorker("hin+eng");
      const result = await worker.recognize(ctx.imageBuffer);
      const text = (result?.data?.text || "").trim();
      return text || null;
    } catch {
      return null;
    } finally {
      if (worker) {
        await worker.terminate().catch(() => {});
      }
    }
  }

  return null;
}
