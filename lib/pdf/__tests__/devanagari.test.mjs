import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../.."
);

// Register an in-process TypeScript transpiler + extensionless relative resolver
// so `node --test lib/pdf/__tests__/devanagari.test.mjs` runs our .ts modules directly.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const target = path.join(ROOT_DIR, specifier.slice(2));
      for (const candidate of [
        target,
        `${target}.ts`,
        `${target}.tsx`,
        path.join(target, "index.ts"),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
    }

    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const base = path.resolve(parentDir, specifier);
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        path.join(base, "index.ts"),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
    }

    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      const source = fs.readFileSync(filePath, "utf8");
      const transpiled = ts.transpileModule(source, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
          isolatedModules: true,
        },
      });
      return {
        format: "module",
        source: transpiled.outputText,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const { convertKrutiDevToUnicode } = await import("../converters/krutidev.ts");
const { convertDvTtToUnicode } = await import("../converters/dv-tt.ts");
const { convertChanakyaToUnicode } = await import("../converters/chanakya.ts");
const { convertShreeDevToUnicode } = await import("../converters/shreedev.ts");
const {
  computeScriptRatios,
  detectMojibake,
  encodeRawBitmapToPng,
  filterPageByLanguageMode,
  runOcrFallbackForPage,
} = await import("../mojibake.ts");
const { chunkDocumentStructure, countWords } = await import("../chunker.ts");
const {
  convertSpanWithLegacyFont,
  matchLegacyFont,
  processPdfBuffer,
} = await import("../devanagari-processor.ts");

/**
 * Build a minimal multi-font PDF in memory to exercise pdfjs-dist per-span
 * BaseFont resolution, Y-delta line breaks, and legacy Devanagari conversion.
 */
function buildSyntheticMultiFontPdf() {
  const objects = [];

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n"
  );
  objects.push(
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 7 0 R >>\nendobj\n"
  );
  objects.push(
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F3 8 0 R >> >> /Contents 9 0 R >>\nendobj\n"
  );
  objects.push(
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n"
  );
  objects.push(
    "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /KrutiDev010 /Encoding /WinAnsiEncoding >>\nendobj\n"
  );

  const p1Stream = [
    "BT",
    "/F1 12 Tf 72 720 Td (PART I - UNION AND ITS TERRITORY) Tj",
    "0 -24 Td /F1 12 Tf (Constitution of India - ) Tj /F2 12 Tf (Hkkjr ljdkj) Tj",
    "0 -20 Td /F2 12 Tf (dk;Z fLFkfr) Tj",
    "ET",
  ].join("\n");
  objects.push(
    `7 0 obj\n<< /Length ${Buffer.byteLength(p1Stream, "latin1")} >>\nstream\n${p1Stream}\nendstream\nendobj\n`
  );

  objects.push(
    "8 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /DV-TTYogesh /Encoding /WinAnsiEncoding >>\nendobj\n"
  );

  // £ÉÉ®iÉ BÉEÉ ºÉÆÉÊ´ÉvÉÉxÉ in WinAnsi/Latin-1 bytes
  const dvttLine =
    "\xA3\xC9\xC9\xAEi\xC9 B\xC9E\xC9 \xBA\xC9\xC6\xC9\xCA\xB4\xC9v\xC9\xC9x\xC9";
  const p2Stream = [
    "BT",
    "/F1 12 Tf 72 720 Td (Article 1 - ) Tj /F3 12 Tf (" + dvttLine + ") Tj",
    "ET",
  ].join("\n");
  objects.push(
    `9 0 obj\n<< /Length ${Buffer.byteLength(p2Stream, "latin1")} >>\nstream\n${p2Stream}\nendstream\nendobj\n`
  );

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, "latin1");
}

test("Kruti Dev converter handles required phrase, short-i, reph, half forms, nukta, and vowels", () => {
  assert.equal(convertKrutiDevToUnicode("Hkkjr ljdkj"), "भारत सरकार");
  assert.equal(convertKrutiDevToUnicode("dk;Z"), "कार्य");
  assert.equal(convertKrutiDevToUnicode("fLFkfr"), "स्थिति");
  assert.equal(convertKrutiDevToUnicode("èkkfeZd"), "धार्मिक");
  assert.equal(convertKrutiDevToUnicode("lafoèkku"), "संविधान");
  assert.equal(convertKrutiDevToUnicode("bZ'oj"), "ईश्वर");
  assert.equal(convertKrutiDevToUnicode("d+ye Q+kby"), "क़लम फ़ाइल");
  assert.equal(
    convertKrutiDevToUnicode("भारत का संविधान"),
    "भारत का संविधान"
  );
});

test("DV-TT converter handles required Constitution phrase, short-i ÉÊ, and half letters", () => {
  assert.equal(
    convertDvTtToUnicode("£ÉÉ®iÉ BÉEÉ ºÉÆÉÊ´ÉvÉÉxÉ"),
    "भारत का संविधान"
  );
  assert.equal(convertDvTtToUnicode("BÉE"), "क");
  assert.equal(convertDvTtToUnicode("iÉ"), "त");
  assert.equal(convertDvTtToUnicode("®"), "र");
  assert.equal(convertDvTtToUnicode("£ÉÉÒ"), "भी");
  assert.equal(convertDvTtToUnicode("¥É"), "य");
});

test("Chanakya and Shree-Dev converters handle short-i reordering and reph rules", () => {
  assert.equal(convertChanakyaToUnicode("Hkkjr ljdkj"), "भारत सरकार");
  assert.equal(convertChanakyaToUnicode("dk;Z"), "कार्य");
  assert.equal(convertChanakyaToUnicode("çd"), "कि");

  assert.equal(convertShreeDevToUnicode("H$m"), "का");
  assert.equal(convertShreeDevToUnicode("ÊH$"), "कि");
  assert.equal(convertShreeDevToUnicode("H$m©"), "र्का");
  assert.equal(convertShreeDevToUnicode("Am°"), "ऑ");
});

test("Span font matching and mixed English/Unicode preservation", () => {
  assert.equal(matchLegacyFont("ABCDEE+KrutiDev010"), "krutidev");
  assert.equal(matchLegacyFont("DevLys 010"), "krutidev");
  assert.equal(matchLegacyFont("DV-TTYogesh"), "dv-tt");
  assert.equal(matchLegacyFont("DV-TTSurekhNormal"), "dv-tt");
  assert.equal(matchLegacyFont("CDAC-ISM"), "dv-tt");
  assert.equal(matchLegacyFont("Walkman-Chanakya-905"), "chanakya");
  assert.equal(matchLegacyFont("Shree-Dev-0708"), "shreedev");
  assert.equal(matchLegacyFont("Shree-Lipi"), "shreedev");
  assert.equal(matchLegacyFont("Helvetica"), null);
  assert.equal(matchLegacyFont("NotoSansDevanagari-Regular"), null);

  const mixed =
    convertSpanWithLegacyFont("Constitution of India — ", null) +
    convertSpanWithLegacyFont("£ÉÉ®iÉ BÉEÉ ºÉÆÉÊ´ÉvÉÉxÉ", "dv-tt");
  assert.equal(mixed, "Constitution of India — भारत का संविधान");
});

test("Mojibake detector flags gibberish/PUA/replacement chars without false-positives on clean English or Hindi", () => {
  assert.equal(
    detectMojibake("Constitution of India — भारत का संविधान").isMojibake,
    false
  );
  assert.equal(
    detectMojibake("Article 21: No person shall be deprived of his life.")
      .isMojibake,
    false
  );
  assert.equal(detectMojibake("भारत सरकार और संविधान").isMojibake, false);

  assert.equal(detectMojibake("£ÉÉ®iÉ BÉEÉ ºÉÆÉÊ´ÉvÉÉxÉ").isMojibake, true);
  assert.equal(detectMojibake("Hkkjr ljdkj dk;Z fLFkfr").isMojibake, true);
  assert.equal(detectMojibake("Broken \uFFFD\uFFFD\uFFFD text").isMojibake, true);
  assert.equal(
    detectMojibake("Dense PUA \uE010\uE011\uE012\uE013").isMojibake,
    true
  );
});

test("Language filter respects bilingual, english_only, and hindi_only modes", () => {
  const mixedPage = [
    "Constitution of India",
    "भारत का संविधान",
    "Article 14 guarantees equality before law.",
    "अनुच्छेद 14 विधि के समक्ष समता की गारंटी देता है।",
  ].join("\n");

  const ratios = computeScriptRatios(mixedPage);
  assert.ok(ratios.latinCount > 0 && ratios.devanagariCount > 0);

  assert.equal(filterPageByLanguageMode(mixedPage, "bilingual"), mixedPage);

  const enOnly = filterPageByLanguageMode(mixedPage, "english_only");
  assert.ok(enOnly?.includes("Constitution of India"));
  assert.ok(!enOnly?.includes("भारत का संविधान"));

  const hiOnly = filterPageByLanguageMode(mixedPage, "hindi_only");
  assert.ok(hiOnly?.includes("भारत का संविधान"));
  assert.ok(!hiOnly?.includes("Article 14 guarantees equality"));
});

test("Structure-aware chunker detects English and Hindi headings without repetitive (Part N) titles", () => {
  const longPara = Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ");
  const doc = [
    "PART III",
    "FUNDAMENTAL RIGHTS",
    "",
    "Article 14",
    "Equality before law",
    longPara,
    "",
    "भाग 4",
    "राज्य की नीति के निदेशक तत्व",
    "",
    "अनुच्छेद 39",
    "राज्य द्वारा अनुसरणीय कुछ नीति तत्व " + longPara,
    "",
    "Article 21: Protection of life and personal liberty",
    Array.from({ length: 820 }, (_, i) => `clause${i}.`).join(" "),
  ].join("\n");

  const chunks = chunkDocumentStructure(doc, "Constitution");
  assert.ok(chunks.length >= 4);
  for (let i = 0; i < chunks.length; i++) {
    assert.equal(chunks[i].orderIndex, i);
    assert.ok(!/\(Part \d+\)/i.test(chunks[i].topicTitle));
    assert.ok(countWords(chunks[i].contentMarkdown) <= 700);
  }
  assert.ok(chunks.some((c) => c.chapterTitle.includes("PART III")));
  assert.ok(chunks.some((c) => c.chapterTitle.includes("भाग 4")));
});

test("processPdfBuffer processes synthetic multi-font PDF per span via pdfjs-dist in Node", async () => {
  const pdfBuffer = buildSyntheticMultiFontPdf();
  const result = await processPdfBuffer(pdfBuffer, {
    title: "Indian Constitution",
    languageMode: "bilingual",
    ocrFallback: "off",
  });

  assert.equal(result.totalPages, 2);
  assert.equal(result.encodingStatus, "legacy_converted");
  assert.deepEqual(result.mojibakePages, []);
  assert.ok(result.detectedFonts.includes("Helvetica"));
  assert.ok(result.detectedFonts.includes("KrutiDev010"));
  assert.ok(result.detectedFonts.includes("DV-TTYogesh"));

  assert.ok(result.rawText.includes("PART I - UNION AND ITS TERRITORY"));
  assert.ok(result.rawText.includes("Constitution of India - भारत सरकार"));
  assert.ok(result.rawText.includes("कार्य स्थिति"));
  assert.ok(result.rawText.includes("Article 1 - भारत का संविधान"));
  assert.ok(result.chunks.length >= 1);
  assert.ok(
    result.chunks.some((c) =>
      c.contentMarkdown.includes("Article 1 - भारत का संविधान")
    )
  );
});

test("OCR fallback skips text-only pages gracefully and invokes geminiOcrFn when image buffer is present", async () => {
  const noImageResult = await runOcrFallbackForPage({
    pageNumber: 1,
    imageBuffer: null,
    mimeType: "image/png",
    ocrFallback: "tesseract_local",
  });
  assert.equal(noImageResult, null);

  const png = encodeRawBitmapToPng({
    width: 2,
    height: 2,
    kind: 2,
    data: new Uint8Array([
      255, 0, 0, 0, 255, 0,
      0, 0, 255, 255, 255, 255,
    ]),
  });
  assert.ok(png && png.subarray(0, 4).toString("hex") === "89504e47");

  let calledPage = 0;
  const geminiResult = await runOcrFallbackForPage({
    pageNumber: 3,
    imageBuffer: png,
    mimeType: "image/png",
    ocrFallback: "gemini_vision",
    geminiOcrFn: async (base64, mimeType, pageNum) => {
      calledPage = pageNum;
      assert.ok(base64.length > 0);
      assert.equal(mimeType, "image/png");
      return "भारत का संविधान";
    },
  });
  assert.equal(calledPage, 3);
  assert.equal(geminiResult, "भारत का संविधान");
});

test("processPdfBuffer does not detach caller Buffer so downstream PDF parsers still receive data", async () => {
  const pdfBuffer = Buffer.from(buildSyntheticMultiFontPdf());
  const originalByteLen = pdfBuffer.byteLength;
  assert.ok(originalByteLen > 0);

  const firstPass = await processPdfBuffer(pdfBuffer, {
    title: "Pass 1",
    languageMode: "bilingual",
    ocrFallback: "off",
  });
  assert.equal(firstPass.totalPages, 2);
  assert.equal(pdfBuffer.byteLength, originalByteLen);
  assert.ok(pdfBuffer.buffer.byteLength >= originalByteLen);

  // Second pass on the exact same caller Buffer must not throw "PDFDocument: stream must have data"
  const secondPass = await processPdfBuffer(pdfBuffer, {
    title: "Pass 2",
    languageMode: "bilingual",
    ocrFallback: "off",
  });
  assert.equal(secondPass.totalPages, 2);
});
