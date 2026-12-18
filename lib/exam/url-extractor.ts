import path from "node:path";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { JSDOM } from "jsdom";
import { hasConfiguredApiKey } from "@/lib/ai/provider";
import { getSetting } from "@/lib/db";
import {
  assertSafeExternalUrl,
  extractPdfToMarkdown,
} from "@/lib/ingestion/extractors";

export const DEFAULT_URL_TIMEOUT_MS = 12_000;
export const DEFAULT_MAX_URL_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_EXTRACTED_URL_TEXT_CHARS = 16_000;
export const MAX_URL_REDIRECT_HOPS = 3;

export interface UrlDocumentLink {
  text: string;
  url: string;
}

export interface ExtractedUrlDocument {
  url: string;
  finalUrl: string;
  contentType: "pdf" | "html" | "text";
  title: string;
  text: string;
  links: UrlDocumentLink[];
  ocrUsed?: boolean;
  ocrModel?: string | null;
  warning?: string | null;
}

export interface PdfOcrExtractionResult {
  text: string;
  model?: string | null;
  warning?: string | null;
}

export interface ExtractCleanUrlDocumentOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  maxChars?: number;
  pdfExtractor?: (buf: Buffer) => Promise<string>;
  pdfOcrExtractor?: (buf: Buffer) => Promise<PdfOcrExtractionResult>;
  useOcr?: boolean;
  aiClientFactory?: (apiKey: string) => GoogleGenAI;
}

const PRIMARY_PDF_OCR_MODEL = "gemini-helium";
const FALLBACK_PDF_OCR_MODEL = "gemini-3.5-flash-lite";
const MIN_SELECTABLE_PDF_TEXT_CHARS = 120;

const PDF_OCR_CRUX_PROMPT = [
  "Extract high-signal official exam document facts from this scanned PDF.",
  "Preserve exact wording, numbers, and dates verbatim without inventing unstated fields.",
  "Focus especially on:",
  "- Exam dates, shifts, and schedule milestones (YYYY-MM-DD where stated)",
  "- Application / registration start and closing deadlines",
  "- Eligibility criteria and qualifying conditions",
  "- Exam stages, papers, sections, and timer modes",
  "- Question counts and marks weight per section",
  "- Exam and section duration (minutes / hours)",
  "- Complete marking scheme: correct marks, wrong/negative penalty, and blank/unanswered/unattempted penalty",
  "- Shortlisting ratios, sectional cutoffs, and qualifying thresholds",
  "- Official syllabus topics and subtopics",
].join("\n");

function extractStructuredErrorDetails(err: unknown): {
  rawText: string;
  statusCode: number | null;
  statusText: string | null;
  apiMessage: string | null;
} {
  let rawText = "";
  let statusCode: number | null = null;
  let statusText: string | null = null;
  let apiMessage: string | null = null;

  if (typeof err === "string") {
    rawText = err.trim();
  } else if (err instanceof Error) {
    rawText = (err.message || "").trim();
    const rec = err as unknown as Record<string, unknown>;
    if (typeof rec.status === "number") statusCode = rec.status;
    else if (typeof rec.code === "number") statusCode = rec.code;
  } else if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    const nestedErr =
      rec.error && typeof rec.error === "object"
        ? (rec.error as Record<string, unknown>)
        : null;
    if (typeof rec.status === "number") statusCode = rec.status;
    else if (typeof nestedErr?.code === "number") statusCode = nestedErr.code;
    if (typeof rec.status === "string") statusText = rec.status;
    else if (typeof nestedErr?.status === "string") statusText = nestedErr.status;
    if (typeof nestedErr?.message === "string") apiMessage = nestedErr.message;
    else if (typeof rec.message === "string") apiMessage = rec.message;
    try {
      rawText = apiMessage || JSON.stringify(err);
    } catch {
      rawText = apiMessage || "";
    }
  }

  const firstBrace = rawText.indexOf("{");
  const lastBrace = rawText.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const candidateJson = rawText.slice(firstBrace, lastBrace + 1);
    try {
      const parsed = JSON.parse(candidateJson) as Record<string, unknown>;
      const nested =
        parsed.error && typeof parsed.error === "object"
          ? (parsed.error as Record<string, unknown>)
          : parsed;
      if (typeof nested.code === "number") statusCode = nested.code;
      if (typeof nested.status === "string") statusText = nested.status;
      if (typeof nested.message === "string" && nested.message.trim()) {
        apiMessage = nested.message.trim();
      }
    } catch {
      // Malformed/truncated JSON payload; strip JSON tail below
    }
  }

  return { rawText, statusCode, statusText, apiMessage };
}

export function isGeminiQuotaError(err: unknown): boolean {
  const { rawText, statusCode, statusText, apiMessage } =
    extractStructuredErrorDetails(err);
  if (statusCode === 429) return true;
  if (statusText && /RESOURCE_EXHAUSTED/i.test(statusText)) return true;
  const combined = `${rawText} ${apiMessage ?? ""}`;
  return /\b429\b|RESOURCE_EXHAUSTED|quota|rate[\s_-]?limit|too\s+many\s+requests/i.test(
    combined
  );
}

function cleanHumanReadableMessage(raw: string): string {
  return raw
    .replace(/\{[\s\S]*$/g, "")
    .replace(/For more information on this error[\s\S]*/i, "")
    .replace(/\*\s*Quota exceeded[\s\S]*/i, "")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\s+/g, " ")
    .replace(/^got status:\s*/i, "")
    .replace(/[\s.;:,-]+$/, "")
    .trim();
}

export function formatCleanGeminiWarning(
  err: unknown,
  fallbackMessage?: string
): string {
  const cleanFallback = fallbackMessage?.trim() || "";
  const { rawText, statusCode, statusText, apiMessage } =
    extractStructuredErrorDetails(err);

  if (isGeminiQuotaError(err)) {
    if (cleanFallback) {
      if (/\b(?:429|quota|rate\s*limit)\b/i.test(cleanFallback)) {
        return cleanFallback;
      }
      return `Gemini API quota reached (429): ${cleanFallback}`;
    }
    return "Gemini API quota reached (429). Please retry shortly or check your API quota.";
  }

  if (apiMessage) {
    const cleanedApi = cleanHumanReadableMessage(apiMessage);
    if (cleanedApi) {
      const shortened =
        cleanedApi.length > 160
          ? `${cleanedApi.slice(0, 157).trim()}...`
          : cleanedApi;
      const prefix = statusCode
        ? `Gemini API error (${statusCode})`
        : statusText
          ? `Gemini API error (${statusText})`
          : "Gemini API error";
      return `${prefix}: ${shortened}`;
    }
  }

  const cleanedRaw = cleanHumanReadableMessage(rawText);
  if (
    cleanedRaw &&
    !/^(?:error|\[object object\]|\d+\s+[a-z\s]+)$/i.test(cleanedRaw)
  ) {
    const shortened =
      cleanedRaw.length > 160
        ? `${cleanedRaw.slice(0, 157).trim()}...`
        : cleanedRaw;
    return cleanFallback ? `${cleanFallback} (${shortened})` : shortened;
  }

  return cleanFallback || "Gemini AI request failed.";
}

function extractGeminiOcrText(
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

async function runGeminiPdfOcr(
  ai: GoogleGenAI,
  buf: Buffer
): Promise<{ text: string; model: string }> {
  const base64Pdf = buf.toString("base64");
  const callModel = async (model: string) => {
    const res = await ai.models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: "application/pdf",
                data: base64Pdf,
              },
            },
            {
              text: PDF_OCR_CRUX_PROMPT,
            },
          ],
        },
      ],
      config: {
        systemInstruction:
          "You are an official exam PDF OCR and crux extractor. Read every page of the scanned PDF and return clean, accurate plain text/markdown preserving exact dates, numbers, and rules.",
        httpOptions: { retryOptions: { attempts: 1 } },
        ...(model === PRIMARY_PDF_OCR_MODEL
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        temperature: 0.1,
        maxOutputTokens: 4000,
      },
    });
    return extractGeminiOcrText(res);
  };

  try {
    const text = await callModel(PRIMARY_PDF_OCR_MODEL);
    return { text, model: PRIMARY_PDF_OCR_MODEL };
  } catch (err) {
    if (!isGeminiQuotaError(err)) {
      throw err;
    }
    const text = await callModel(FALLBACK_PDF_OCR_MODEL);
    return { text, model: FALLBACK_PDF_OCR_MODEL };
  }
}

const CANDIDATE_LINK_RE =
  /\b(?:pdf|notif\w*|notices?|brochur\w*|prospectus|bulletins?|syllabus(?:es)?|curricul\w*|patterns?|schedules?|timetables?|date\s*sheets?|datesheets?|circulars?|corrigend\w*|amendments?|past\s*(?:question\s*)?papers?|previous\s*years?|pyqs?|sample\s*papers?|question\s*papers?|model\s*papers?|answer\s*keys?|guidelines?|exam(?:ination)?s?|admissions?|apply|registrations?|admit\s*cards?|downloads?)\b/i;

const NOISE_LINK_RE =
  /\b(?:privacy|cookie|terms\s+of\s+use|sitemap|accessibility|facebook|twitter|instagram|linkedin|youtube|whatsapp|telegram|skip\s+to\s+(?:main|content))\b/i;

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&lsquo;|&rsquo;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&ndash;|&mdash;/gi, "-")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : " ";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : " ";
    });
}

function fragmentToPlainText(fragmentHtml: string): string {
  if (!fragmentHtml) return "";
  const cleaned = decodeHtmlEntities(
    fragmentHtml
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "\n")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "\n")
      .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "\n")
      .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, "\n")
      .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, "\n")
      .replace(/<\/(?:td|th)>/gi, " | ")
      .replace(/<\/tr>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(
        /<\/?(?:p|div|li|ul|ol|h[1-6]|section|article|main|header|footer|aside|nav|blockquote|table|thead|tbody|dt|dd|hr|tr)\b[^>]*>/gi,
        "\n"
      )
      .replace(/<[^>]+>/g, " ")
  );

  return cleaned
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(/[ \t]+/g, " ")
        .replace(/^\|\s*|\s*\|$/g, "")
        .trim()
    )
    .filter(
      (line, idx, arr) => line.length > 0 || (idx > 0 && arr[idx - 1] !== "")
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripBoilerplateTagsRegex(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "\n")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "\n")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "\n")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, "\n")
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, "\n")
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, "\n")
    .replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, "\n")
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, "\n")
    .replace(/<aside\b[^>]*>[\s\S]*?<\/aside>/gi, "\n");
}

function removeBoilerplateNodesFromDocument(doc: Document): void {
  const selectors = [
    "script",
    "style",
    "noscript",
    "svg",
    "template",
    "nav",
    "header",
    "footer",
    "aside",
  ];
  for (const sel of selectors) {
    const nodes = Array.from(doc.querySelectorAll(sel));
    for (const node of nodes) {
      node.remove();
    }
  }
}

export function stripHtmlToCleanText(
  html: string,
  options?: { preferMainContent?: boolean }
): string {
  if (!html || !html.trim()) return "";

  try {
    const dom = new JSDOM(html);
    const doc = dom.window.document;
    removeBoilerplateNodesFromDocument(doc);

    if (options?.preferMainContent) {
      const mainEl = doc.querySelector("main");
      if (mainEl) {
        const mainText = fragmentToPlainText(mainEl.innerHTML);
        if (mainText.length > 0) return mainText;
      }

      const articles = Array.from(doc.querySelectorAll("article"));
      if (articles.length > 0) {
        const articleText = articles
          .map((el) => fragmentToPlainText(el.innerHTML))
          .filter(Boolean)
          .join("\n\n");
        if (articleText.length > 0) return articleText;
      }
    }

    const bodyHtml = doc.body?.innerHTML ?? "";
    const bodyText = fragmentToPlainText(bodyHtml);
    if (bodyText) return bodyText;
  } catch {
    // Fall through to deterministic regex stripping
  }

  return fragmentToPlainText(stripBoilerplateTagsRegex(html));
}

export function extractCandidateDocumentLinks(
  html: string,
  baseUrl: string
): UrlDocumentLink[] {
  if (!html || !html.trim()) return [];
  const results: UrlDocumentLink[] = [];
  const seen = new Set<string>();

  try {
    const dom = new JSDOM(html, { url: baseUrl });
    const doc = dom.window.document;
    for (const el of Array.from(
      doc.querySelectorAll("script, style, noscript, svg, template")
    )) {
      el.remove();
    }

    for (const anchor of Array.from(doc.querySelectorAll("a[href]"))) {
      const rawHref = (anchor.getAttribute("href") || "").trim();
      if (
        !rawHref ||
        rawHref.startsWith("#") ||
        /^javascript:/i.test(rawHref) ||
        /^mailto:/i.test(rawHref) ||
        /^tel:/i.test(rawHref)
      ) {
        continue;
      }

      let resolvedUrl: string;
      try {
        const parsed = new URL(rawHref, baseUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          continue;
        }
        parsed.hash = "";
        resolvedUrl = parsed.toString();
      } catch {
        continue;
      }

      const rawText = (anchor.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      const titleAttr = (anchor.getAttribute("title") || "").trim();
      const label = rawText || titleAttr || resolvedUrl.split("/").pop() || "Document";

      const isPdfUrl = /\.pdf(?:$|\?)/i.test(resolvedUrl);
      const combined = `${label} ${resolvedUrl}`;
      if (!isPdfUrl && NOISE_LINK_RE.test(combined)) {
        continue;
      }
      if (!isPdfUrl && !CANDIDATE_LINK_RE.test(combined)) {
        continue;
      }

      if (seen.has(resolvedUrl)) continue;
      seen.add(resolvedUrl);
      results.push({
        text: label.slice(0, 200),
        url: resolvedUrl,
      });

      if (results.length >= 25) break;
    }
  } catch {
    return [];
  }

  return results;
}

function extractHtmlTitle(html: string, fallbackUrl: URL): string {
  try {
    const dom = new JSDOM(html, { url: fallbackUrl.toString() });
    const doc = dom.window.document;
    const rawTitle = (doc.title || "").replace(/\s+/g, " ").trim();
    if (rawTitle) return rawTitle;
    const heading = doc.querySelector("main h1, article h1, h1");
    const hText = (heading?.textContent || "").replace(/\s+/g, " ").trim();
    if (hText) return hText;
  } catch {
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch?.[1]) {
      const cleaned = decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim();
      if (cleaned) return cleaned;
    }
  }
  return fallbackUrl.hostname;
}

function extractFilenameTitle(
  contentDisposition: string | null | undefined,
  url: URL
): string | null {
  if (contentDisposition) {
    const starMatch = contentDisposition.match(/filename\*=UTF-8''([^;\r\n]+)/i);
    if (starMatch?.[1]) {
      try {
        return decodeURIComponent(starMatch[1].trim());
      } catch {
        return starMatch[1].trim();
      }
    }
    const plainMatch = contentDisposition.match(/filename="?([^";\r\n]+)"?/i);
    if (plainMatch?.[1]) {
      return plainMatch[1].trim();
    }
  }

  const base = path.posix.basename(url.pathname || "");
  if (base && base !== "/") {
    try {
      return decodeURIComponent(base);
    } catch {
      return base;
    }
  }
  return null;
}

function hasPdfMagicBytes(buf: Buffer): boolean {
  if (buf.byteLength < 5) return false;
  const header = buf
    .subarray(0, Math.min(buf.byteLength, 32))
    .toString("latin1")
    .trimStart();
  return header.startsWith("%PDF-");
}

async function readBoundedResponseBuffer(
  res: Response,
  maxBytes: number
): Promise<Buffer> {
  const limitMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
  const cl = res.headers?.get?.("content-length");
  if (cl) {
    const declared = Number(cl);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      throw new Error(`Official portal response exceeded ${limitMb} MB limit.`);
    }
  }

  if (res.body && typeof res.body.getReader === "function") {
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
          throw new Error(
            `Official portal response exceeded ${limitMb} MB limit.`
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, totalBytes);
  }

  if (typeof res.arrayBuffer === "function") {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(`Official portal response exceeded ${limitMb} MB limit.`);
    }
    return Buffer.from(ab);
  }

  const txt = await res.text();
  const buf = Buffer.from(txt, "utf-8");
  if (buf.byteLength > maxBytes) {
    throw new Error(`Official portal response exceeded ${limitMb} MB limit.`);
  }
  return buf;
}

/**
 * Fetches an external HTTP/HTTPS URL safely across SSRF-validated redirects,
 * routing PDFs to binary text extraction and stripping HTML boilerplate cleanly.
 */
export async function extractCleanUrlDocument(
  rawUrl: string,
  options?: ExtractCleanUrlDocumentOptions
): Promise<ExtractedUrlDocument> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const timeoutMs = Math.max(
    500,
    options?.timeoutMs ?? DEFAULT_URL_TIMEOUT_MS
  );
  const maxBytes = Math.max(
    1024,
    options?.maxBytes ?? DEFAULT_MAX_URL_BYTES
  );
  const maxChars = Math.max(
    100,
    options?.maxChars ?? MAX_EXTRACTED_URL_TEXT_CHARS
  );

  let currentUrl = await assertSafeExternalUrl(rawUrl);
  let finalUrl = currentUrl.toString();
  let res: Response | null = null;

  for (let hop = 0; hop <= MAX_URL_REDIRECT_HOPS; hop++) {
    res = await fetchFn(currentUrl.toString(), {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudyStudio/1.0 (+official-exam-scout)",
        Accept:
          "text/html,application/xhtml+xml,text/plain,application/pdf;q=0.9,*/*;q=0.8",
      },
    });

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel?.().catch(() => {});
      const location = res.headers?.get?.("location");
      if (!location) {
        throw new Error(
          `Portal returned HTTP ${res.status} redirect without a Location header.`
        );
      }
      if (hop === MAX_URL_REDIRECT_HOPS) {
        throw new Error("Portal exceeded the maximum of 3 redirect hops.");
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = await assertSafeExternalUrl(nextUrl);
      finalUrl = currentUrl.toString();
      continue;
    }

    break;
  }

  if (!res) {
    throw new Error("Official portal fetch returned no response.");
  }
  if (!res.ok) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`Portal returned HTTP ${res.status}`);
  }

  const contentTypeHeader = (
    res.headers?.get?.("content-type") || ""
  ).toLowerCase();
  const buf = await readBoundedResponseBuffer(res, maxBytes);

  const isPdf =
    contentTypeHeader.includes("application/pdf") ||
    contentTypeHeader.includes("application/x-pdf") ||
    /\.pdf$/i.test(currentUrl.pathname) ||
    hasPdfMagicBytes(buf);

  if (isPdf) {
    const pdfExtractor = options?.pdfExtractor ?? extractPdfToMarkdown;
    let rawText = "";
    let pdfExtractError: unknown = null;
    try {
      rawText = (await pdfExtractor(buf)) || "";
    } catch (err) {
      rawText = "";
      pdfExtractError = err;
    }

    const trimmed = rawText.trim();
    let finalText = trimmed;
    let ocrUsed = false;
    let ocrModel: string | null = null;
    let warning: string | null = null;

    if (
      trimmed.length < MIN_SELECTABLE_PDF_TEXT_CHARS &&
      options?.useOcr !== false &&
      buf.byteLength <= DEFAULT_MAX_URL_BYTES
    ) {
      const geminiKey = ((await getSetting("gemini_api_key")) || "").trim();
      const activeProvider = (
        (await getSetting("ai_provider")) || "gemini"
      ).trim();
      const canUseGeminiOcr =
        Boolean(options?.aiClientFactory) ||
        ((await hasConfiguredApiKey()) &&
          Boolean(geminiKey) &&
          activeProvider === "gemini");

      if (options?.pdfOcrExtractor) {
        try {
          const ocrRes = await options.pdfOcrExtractor(buf);
          const ocrText = (ocrRes?.text || "").trim();
          if (ocrText.length > 0) {
            finalText = ocrText;
            ocrUsed = true;
            ocrModel = ocrRes.model ?? null;
          } else if (!finalText) {
            warning = "Scanned PDF yielded no readable text from OCR.";
          }
          if (ocrRes?.warning) {
            warning = /\{[\s\S]*"error"/i.test(ocrRes.warning)
              ? formatCleanGeminiWarning(ocrRes.warning)
              : ocrRes.warning;
          }
        } catch (err) {
          warning = formatCleanGeminiWarning(err, "Scanned PDF OCR failed");
        }
      } else if (canUseGeminiOcr) {
        try {
          const ai = options?.aiClientFactory
            ? options.aiClientFactory(geminiKey || "test-gemini-key")
            : new GoogleGenAI({
                apiKey: geminiKey,
                httpOptions: { retryOptions: { attempts: 1 } },
              });
          const ocrRes = await runGeminiPdfOcr(ai, buf);
          const ocrText = ocrRes.text.trim();
          if (ocrText.length > 0) {
            finalText = ocrText;
            ocrUsed = true;
            ocrModel = ocrRes.model;
          } else if (!finalText) {
            warning = "Scanned PDF yielded no readable text from OCR.";
          }
        } catch (err) {
          warning = formatCleanGeminiWarning(
            err,
            "Scanned PDF OCR unavailable (Gemini quota or API limit reached)"
          );
        }
      } else if (pdfExtractError) {
        warning = formatCleanGeminiWarning(
          pdfExtractError,
          "PDF contains no selectable text; configure a Gemini API key for scanned PDF OCR"
        );
      }
    } else if (trimmed.length < MIN_SELECTABLE_PDF_TEXT_CHARS && pdfExtractError) {
      warning = formatCleanGeminiWarning(
        pdfExtractError,
        buf.byteLength > DEFAULT_MAX_URL_BYTES
          ? "PDF exceeds 15 MB OCR limit and has no selectable text"
          : "PDF contains no selectable text (OCR disabled)"
      );
    }

    const title =
      extractFilenameTitle(
        res.headers?.get?.("content-disposition"),
        currentUrl
      ) || currentUrl.hostname;
    return {
      url: rawUrl,
      finalUrl,
      contentType: "pdf",
      title,
      text: finalText.slice(0, maxChars),
      links: [],
      ocrUsed,
      ocrModel,
      warning,
    };
  }

  const rawText = buf.toString("utf-8");
  if (
    contentTypeHeader.includes("text/plain") ||
    contentTypeHeader.includes("markdown")
  ) {
    const title =
      extractFilenameTitle(
        res.headers?.get?.("content-disposition"),
        currentUrl
      ) || currentUrl.hostname;
    return {
      url: rawUrl,
      finalUrl,
      contentType: "text",
      title,
      text: rawText.trim().slice(0, maxChars),
      links: [],
    };
  }

  const title = extractHtmlTitle(rawText, currentUrl);
  const links = extractCandidateDocumentLinks(rawText, finalUrl);
  const cleanedText = stripHtmlToCleanText(rawText, {
    preferMainContent: true,
  });

  return {
    url: rawUrl,
    finalUrl,
    contentType: "html",
    title,
    text: (cleanedText || rawText.trim()).slice(0, maxChars),
    links,
  };
}
