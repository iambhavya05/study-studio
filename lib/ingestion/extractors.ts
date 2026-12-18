import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import mammoth from "mammoth";
import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";
import {
  YoutubeTranscript,
  YoutubeTranscriptDisabledError,
  YoutubeTranscriptTooManyRequestError,
  YoutubeTranscriptVideoUnavailableError,
} from "youtube-transcript";
import { UPLOAD_DIR } from "@/lib/db";
import { aiProvider, hasConfiguredApiKey } from "@/lib/ai/provider";
import {
  buildYoutubeWatchUrl,
  DEFAULT_YOUTUBE_PREFERRED_LANGS,
  extractYoutubeVideoId,
  formatTimestamp,
  parseTimestampToSeconds,
  pickPreferredCaptionLang,
  type YoutubeAudioTrackMeta,
  type YoutubeCaptionTrackMeta,
} from "@/lib/youtube";
import type { ChunkDraft } from "@/lib/ingestion/chunker";
import { extractWebMediaAssets } from "@/lib/media/web-extractor";
import type { DomainCategory, SourceType } from "@/lib/types";
import type { MediaAsset } from "@/types/study-studio-v5";

export const MAX_WEB_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_DOC_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_AUDIO_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

const MAX_REDIRECT_HOPS = 3;

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const ALLOWED_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
const ALLOWED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);
const ALLOWED_AUDIO_EXTS = new Set([
  "webm",
  "mp4",
  "m4a",
  "mp3",
  "wav",
  "ogg",
  "aac",
  "flac",
]);
const ALLOWED_AUDIO_MIMES = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/ogg",
  "audio/aac",
  "audio/flac",
  "video/webm",
]);

export class UploadValidationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "UploadValidationError";
    this.status = status;
  }
}

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
});

function getNormalizedExtension(fileName: string): string {
  const base = path.win32.basename(fileName || "");
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return "";
  return base.slice(dotIdx + 1).toLowerCase();
}

function getNormalizedMime(rawType: string): string {
  return (rawType || "").split(";")[0].trim().toLowerCase();
}

function sanitizeFileName(name: string): string {
  const base = path.win32.basename((name || "").trim() || "upload.bin");
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  return (cleaned || "upload.bin").slice(0, 80);
}

export function validateImageUpload(file: File): {
  mimeType: string;
  ext: string;
} {
  if (file.size <= 0) {
    throw new UploadValidationError("Uploaded image file is empty.", 400);
  }
  if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
    throw new UploadValidationError(
      "Image file exceeds the 10 MB upload limit.",
      413
    );
  }

  const ext = getNormalizedExtension(file.name);
  const mime = getNormalizedMime(file.type);
  const isGenericMime = !mime || mime === "application/octet-stream";

  if (isGenericMime) {
    if (!ALLOWED_IMAGE_EXTS.has(ext)) {
      throw new UploadValidationError(
        "Unsupported image format. Supported: .png, .jpg, .jpeg, .webp, .gif.",
        400
      );
    }
  } else {
    if (!ALLOWED_IMAGE_MIMES.has(mime)) {
      throw new UploadValidationError(
        "Unsupported image MIME type. Supported: PNG, JPEG, WEBP, GIF.",
        400
      );
    }
    if (ext && !ALLOWED_IMAGE_EXTS.has(ext)) {
      throw new UploadValidationError(
        "Image file extension does not match an allowed image format.",
        400
      );
    }
  }

  let mimeType = "image/jpeg";
  if (mime === "image/png" || ext === "png") mimeType = "image/png";
  else if (mime === "image/webp" || ext === "webp") mimeType = "image/webp";
  else if (mime === "image/gif" || ext === "gif") mimeType = "image/gif";

  return { mimeType, ext };
}

export function validateIngestUpload(file: File): {
  kind: "pdf" | "doc" | "text" | "image";
  sourceType: SourceType;
  mimeType: string;
  maxBytes: number;
} {
  if (file.size <= 0) {
    throw new UploadValidationError("Uploaded file is empty.", 400);
  }

  const ext = getNormalizedExtension(file.name);
  const mime = getNormalizedMime(file.type);
  const isGenericMime = !mime || mime === "application/octet-stream";

  if (
    (ext === "pdf" && (isGenericMime || mime === "application/pdf")) ||
    (!ext && mime === "application/pdf")
  ) {
    if (file.size > MAX_DOC_UPLOAD_BYTES) {
      throw new UploadValidationError(
        "PDF file exceeds the 25 MB upload limit.",
        413
      );
    }
    return {
      kind: "pdf",
      sourceType: "pdf",
      mimeType: "application/pdf",
      maxBytes: MAX_DOC_UPLOAD_BYTES,
    };
  }

  if (
    (ext === "docx" &&
      (isGenericMime || mime === DOCX_MIME || mime === "application/zip")) ||
    (!ext && mime === DOCX_MIME)
  ) {
    if (file.size > MAX_DOC_UPLOAD_BYTES) {
      throw new UploadValidationError(
        "DOCX file exceeds the 25 MB upload limit.",
        413
      );
    }
    return {
      kind: "doc",
      sourceType: "doc",
      mimeType: DOCX_MIME,
      maxBytes: MAX_DOC_UPLOAD_BYTES,
    };
  }

  const isAllowedTextMime =
    mime === "text/plain" ||
    mime === "text/markdown" ||
    mime === "text/x-markdown";
  if (
    ((ext === "txt" || ext === "md") && (isGenericMime || isAllowedTextMime)) ||
    (!ext && isAllowedTextMime)
  ) {
    if (file.size > MAX_DOC_UPLOAD_BYTES) {
      throw new UploadValidationError(
        "Text/Markdown file exceeds the 25 MB upload limit.",
        413
      );
    }
    return {
      kind: "text",
      sourceType: "doc",
      mimeType: mime || "text/plain",
      maxBytes: MAX_DOC_UPLOAD_BYTES,
    };
  }

  if (ALLOWED_IMAGE_EXTS.has(ext) || ALLOWED_IMAGE_MIMES.has(mime)) {
    const img = validateImageUpload(file);
    return {
      kind: "image",
      sourceType: "image",
      mimeType: img.mimeType,
      maxBytes: MAX_IMAGE_UPLOAD_BYTES,
    };
  }

  throw new UploadValidationError(
    "Unsupported file format. Supported: .pdf, .docx, .txt, .md, and images (.png, .jpg, .webp, .gif).",
    400
  );
}

export function validateAudioUpload(file: File): { mimeType: string } {
  if (file.size <= 0) {
    throw new UploadValidationError("Uploaded audio clip is empty.", 400);
  }
  if (file.size > MAX_AUDIO_UPLOAD_BYTES) {
    throw new UploadValidationError(
      "Audio clip exceeds the 25 MB upload limit.",
      413
    );
  }

  const ext = getNormalizedExtension(file.name);
  const mime = getNormalizedMime(file.type);
  const isGenericMime = !mime || mime === "application/octet-stream";

  if (isGenericMime) {
    if (!ALLOWED_AUDIO_EXTS.has(ext)) {
      throw new UploadValidationError(
        "Unsupported audio format. Supported: webm, mp4, mp3, wav, ogg, aac, flac.",
        400
      );
    }
    const fallbackMime =
      ext === "mp4" || ext === "m4a"
        ? "audio/mp4"
        : ext === "wav"
          ? "audio/wav"
          : ext === "mp3"
            ? "audio/mpeg"
            : ext === "ogg"
              ? "audio/ogg"
              : "audio/webm";
    return { mimeType: fallbackMime };
  }

  if (!ALLOWED_AUDIO_MIMES.has(mime)) {
    throw new UploadValidationError(
      "Unsupported audio MIME type.",
      400
    );
  }
  return { mimeType: mime === "video/webm" ? "audio/webm" : mime };
}

export function saveUploadedFile(
  subjectId: string,
  originalName: string,
  buffer: Buffer
): { relativePath: string; absolutePath: string } {
  const dir = path.join(UPLOAD_DIR, subjectId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const safe = sanitizeFileName(originalName || "upload.bin");
  const fileName = `${crypto.randomUUID()}-${safe}`;
  const absolutePath = path.join(dir, fileName);
  fs.writeFileSync(absolutePath, buffer);
  const relativePath = `${subjectId}/${fileName}`;
  return { relativePath, absolutePath };
}

export async function extractPdfToMarkdown(buffer: Buffer): Promise<string> {
  // Import internal implementation directly to bypass pdf-parse/index.js test fixture check
  const pdfParseModule = await import("pdf-parse/lib/pdf-parse.js");
  const pdfParse = (pdfParseModule.default ?? pdfParseModule) as (
    dataBuffer: Buffer
  ) => Promise<{ text: string; numpages: number }>;
  const data = await pdfParse(buffer);
  const cleaned = (data.text || "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!cleaned) {
    throw new Error(
      "No selectable text was found in this PDF. If it is a scanned PDF, upload page images for Vision OCR."
    );
  }
  return cleaned;
}

export async function extractDocxToMarkdown(buffer: Buffer): Promise<string> {
  const result = await mammoth.convertToHtml({ buffer });
  const md = turndown.turndown(result.value || "").trim();
  if (!md) {
    const raw = await mammoth.extractRawText({ buffer });
    return (raw.value || "").trim();
  }
  return md;
}

export async function extractImageViaOcr(params: {
  buffer: Buffer;
  mimeType: string;
  subjectTitle: string;
  domain: DomainCategory;
}): Promise<string> {
  const base64Data = params.buffer.toString("base64");
  return aiProvider.ocrImageToMarkdown({
    base64Data,
    mimeType: params.mimeType,
    purpose: "source_page",
    subjectTitle: params.subjectTitle,
    domain: params.domain,
  });
}

function isDisallowedIpv4Octets(
  a: number,
  b: number,
  c: number
): boolean {
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a >= 224) return true; // Multicast + reserved + broadcast
  return false;
}

function parseIpv6Hextets(rawIp: string): number[] | null {
  const ip = rawIp.split("%")[0].toLowerCase();
  const parts = ip.split("::");
  if (parts.length > 2) return null;

  const parseSegmentList = (segStr: string): number[] | null => {
    if (!segStr) return [];
    const tokens = segStr.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes(".")) {
        // Dotted-quad IPv4 suffix must be the last token
        if (i !== tokens.length - 1) return null;
        const octets = tok.split(".").map((x) => Number(x));
        if (
          octets.length !== 4 ||
          octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
        ) {
          return null;
        }
        out.push((octets[0] << 8) | octets[1]);
        out.push((octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  if (parts.length === 1) {
    const segs = parseSegmentList(parts[0]);
    return segs && segs.length === 8 ? segs : null;
  }

  const left = parseSegmentList(parts[0]);
  const right = parseSegmentList(parts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isDisallowedIp(rawIp: string): boolean {
  const ip = rawIp.split("%")[0].trim();
  const version = net.isIP(ip);
  if (version === 4) {
    const [a, b, c] = ip.split(".").map((n) => Number(n));
    return isDisallowedIpv4Octets(a, b, c);
  }
  if (version === 6) {
    const g = parseIpv6Hextets(ip);
    if (!g) return true;
    const isAllZero = g.every((x) => x === 0);
    if (isAllZero) return true; // ::
    const isLoopback =
      g[0] === 0 &&
      g[1] === 0 &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0 &&
      g[6] === 0 &&
      g[7] === 1;
    if (isLoopback) return true; // ::1

    // IPv4-mapped (::ffff:0:0/96) or IPv4-compatible (::/96)
    if (
      g[0] === 0 &&
      g[1] === 0 &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      (g[5] === 0xffff || g[5] === 0)
    ) {
      return isDisallowedIpv4Octets(
        (g[6] >> 8) & 0xff,
        g[6] & 0xff,
        (g[7] >> 8) & 0xff
      );
    }

    // NAT64 (64:ff9b::/96)
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      return isDisallowedIpv4Octets(
        (g[6] >> 8) & 0xff,
        g[6] & 0xff,
        (g[7] >> 8) & 0xff
      );
    }

    // 6to4 (2002::/16)
    if (g[0] === 0x2002) {
      return isDisallowedIpv4Octets(
        (g[1] >> 8) & 0xff,
        g[1] & 0xff,
        (g[2] >> 8) & 0xff
      );
    }

    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }
  return true;
}

export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only http:// and https:// URLs are supported.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials are not supported.");
  }

  const rawHost = parsed.hostname.toLowerCase();
  const host =
    rawHost.startsWith("[") && rawHost.endsWith("]")
      ? rawHost.slice(1, -1)
      : rawHost;

  if (
    !host ||
    host.includes("%") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error("Blocked unsafe or local network URL.");
  }

  if (net.isIP(host) !== 0) {
    if (isDisallowedIp(host)) {
      throw new Error(
        "Blocked URL pointing to a private, loopback, or link-local IP address."
      );
    }
    return parsed;
  }

  let resolved: { address: string; family: number }[];
  try {
    resolved = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`Could not resolve hostname: ${host}`);
  }

  if (!resolved || resolved.length === 0) {
    throw new Error(`Could not resolve hostname: ${host}`);
  }

  for (const entry of resolved) {
    if (isDisallowedIp(entry.address)) {
      throw new Error(
        "Blocked URL resolving to a private, loopback, or link-local IP address."
      );
    }
  }

  return parsed;
}

async function readResponseTextWithLimit(
  res: Response,
  maxBytes: number
): Promise<string> {
  const contentLengthHeader = res.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error("Website response exceeds the 5 MB size limit.");
    }
  }

  if (!res.body) {
    return "";
  }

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
        throw new Error("Website response exceeds the 5 MB size limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, totalBytes).toString("utf-8");
}

export async function extractWebsiteToMarkdown(
  rawUrl: string,
  mediaContext?: { subjectId: string; materialId: string }
): Promise<{
  title: string;
  markdown: string;
  finalUrl: string;
  extractedMediaAssets: MediaAsset[];
}> {
  let currentUrl = await assertSafeExternalUrl(rawUrl);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let html = "";
  let finalUrl = currentUrl.toString();

  try {
    let res: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      res = await fetch(currentUrl.toString(), {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudyStudio/1.0 (+local-reader)",
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
        },
      });

      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        const location = res.headers.get("location");
        if (!location) {
          throw new Error(
            `Website returned HTTP ${res.status} redirect without a Location header.`
          );
        }
        if (hop === MAX_REDIRECT_HOPS) {
          throw new Error("Website exceeded the maximum of 3 redirect hops.");
        }
        const nextUrl = new URL(location, currentUrl).toString();
        currentUrl = await assertSafeExternalUrl(nextUrl);
        finalUrl = currentUrl.toString();
        continue;
      }

      break;
    }

    if (!res) {
      throw new Error("Website request failed.");
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Website returned HTTP ${res.status}`);
    }

    const contentType = res.headers.get("content-type") || "";
    const text = await readResponseTextWithLimit(res, MAX_WEB_RESPONSE_BYTES);
    if (contentType.includes("text/plain") || contentType.includes("markdown")) {
      return {
        title: currentUrl.hostname + currentUrl.pathname,
        markdown: text.trim(),
        finalUrl,
        extractedMediaAssets: [],
      };
    }
    html = text;
  } finally {
    clearTimeout(timer);
  }

  const dom = new JSDOM(html, { url: finalUrl });
  const reader = new Readability(dom.window.document);
  const article = reader.parse();

  if (!article || !article.content) {
    // Fallback to body text
    const bodyText = (dom.window.document.body?.textContent || "").trim();
    if (!bodyText) {
      throw new Error("Could not extract readable text from this webpage.");
    }
    return {
      title: dom.window.document.title || currentUrl.hostname,
      markdown: bodyText,
      finalUrl,
      extractedMediaAssets: [],
    };
  }

  let contentHtmlForMarkdown = article.content;
  let extractedMediaAssets: MediaAsset[] = [];

  if (mediaContext) {
    try {
      const mediaResult = await extractWebMediaAssets({
        html: article.content,
        pageUrl: finalUrl,
        subjectId: mediaContext.subjectId,
        materialId: mediaContext.materialId,
      });
      extractedMediaAssets = mediaResult.assets;

      if (Object.keys(mediaResult.urlToPublicMap).length > 0) {
        const rewriteDom = new JSDOM(article.content, { url: finalUrl });
        const doc = rewriteDom.window.document;
        for (const img of Array.from(doc.querySelectorAll("img"))) {
          const rawCandidates = [
            img.getAttribute("src"),
            img.getAttribute("data-src"),
            img.getAttribute("data-lazy-src"),
            img.getAttribute("data-original"),
            img.src,
          ].filter((v): v is string => Boolean(v && v.trim()));

          const matchedPublicUrl = rawCandidates
            .map((key) => mediaResult.urlToPublicMap[key.trim()])
            .find(Boolean);

          if (matchedPublicUrl) {
            img.setAttribute("src", matchedPublicUrl);
            img.removeAttribute("srcset");
          }
        }
        contentHtmlForMarkdown = doc.body.innerHTML;
      }
    } catch {
      // Never block webpage ingestion if external media extraction fails
    }
  }

  const markdown = turndown.turndown(contentHtmlForMarkdown).trim();
  return {
    title: (
      article.title ||
      dom.window.document.title ||
      currentUrl.hostname
    ).trim(),
    markdown: `# ${article.title || currentUrl.hostname}\n\n${markdown}`,
    finalUrl,
    extractedMediaAssets,
  };
}

export interface YoutubeChunkDraft extends ChunkDraft {
  media_start_sec: number | null;
  media_end_sec: number | null;
}

const TIMESTAMP_MARKER_RE = /\*{0,2}\[(\d+:[0-5]\d(?::[0-5]\d)?)\]\*{0,2}/g;

/**
 * Derive [media_start_sec, media_end_sec] spans for YouTube transcript chunks
 * from embedded `[m:ss]` / `[h:mm:ss]` markers.
 */
export function attachChunkMediaTimestamps(
  drafts: ChunkDraft[],
  durationSec?: number | null
): YoutubeChunkDraft[] {
  const starts: (number | null)[] = drafts.map((d, idx) => {
    const matches = Array.from(d.content_markdown.matchAll(TIMESTAMP_MARKER_RE));
    for (const m of matches) {
      const parsed = parseTimestampToSeconds(m[1]);
      if (parsed !== null) return parsed;
    }
    return idx === 0 ? 0 : null;
  });

  const validDuration =
    typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0
      ? durationSec
      : null;

  return drafts.map((d, idx) => {
    const startSec = starts[idx];
    let endSec: number | null = null;
    for (let j = idx + 1; j < starts.length; j++) {
      const candidate = starts[j];
      if (candidate !== null) {
        endSec = startSec !== null ? Math.max(startSec, candidate) : candidate;
        break;
      }
    }
    if (endSec === null && validDuration !== null) {
      endSec =
        startSec !== null ? Math.max(startSec, validDuration) : validDuration;
    }
    return {
      ...d,
      media_start_sec: startSec,
      media_end_sec: endSec,
    };
  });
}

const YOUTUBE_INNERTUBE_URL =
  "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
const YOUTUBE_INNERTUBE_VERSION = "20.10.38";

async function inspectYoutubeCaptionMeta(videoId: string): Promise<{
  captionTracks: YoutubeCaptionTrackMeta[];
  audioTracks: YoutubeAudioTrackMeta[];
  defaultAudioTrackIndex?: number;
} | null> {
  try {
    const resp = await fetch(YOUTUBE_INNERTUBE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": `com.google.android.youtube/${YOUTUBE_INNERTUBE_VERSION} (Linux; U; Android 14)`,
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: "ANDROID",
            clientVersion: YOUTUBE_INNERTUBE_VERSION,
          },
        },
        videoId,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      captions?: {
        playerCaptionsTracklistRenderer?: {
          captionTracks?: YoutubeCaptionTrackMeta[];
          audioTracks?: YoutubeAudioTrackMeta[];
          defaultAudioTrackIndex?: number;
        };
      };
    };
    const renderer = data?.captions?.playerCaptionsTracklistRenderer;
    if (!renderer || !Array.isArray(renderer.captionTracks)) {
      return null;
    }
    return {
      captionTracks: renderer.captionTracks,
      audioTracks: Array.isArray(renderer.audioTracks)
        ? renderer.audioTracks
        : [],
      defaultAudioTrackIndex: renderer.defaultAudioTrackIndex,
    };
  } catch {
    return null;
  }
}

async function fetchPreferredYoutubeTranscript(
  videoId: string,
  preferredLangs: readonly string[] = DEFAULT_YOUTUBE_PREFERRED_LANGS
): Promise<Awaited<ReturnType<typeof YoutubeTranscript.fetchTranscript>>> {
  // Inspect available tracks first so we don't blindly pick captionTracks[0]
  // (YouTube often orders auto-generated tracks alphabetically, e.g. `ar` before `en`).
  const meta = await inspectYoutubeCaptionMeta(videoId);
  const pickedLang = meta
    ? pickPreferredCaptionLang({ ...meta, preferredLangs })
    : null;

  const candidateLangs = Array.from(
    new Set([...(pickedLang ? [pickedLang] : []), ...preferredLangs])
  );

  for (const lang of candidateLangs) {
    try {
      const items = await YoutubeTranscript.fetchTranscript(videoId, { lang });
      if (items.length > 0) return items;
    } catch (err) {
      if (
        err instanceof YoutubeTranscriptDisabledError ||
        err instanceof YoutubeTranscriptVideoUnavailableError ||
        err instanceof YoutubeTranscriptTooManyRequestError
      ) {
        return [];
      }
    }
  }

  try {
    return await YoutubeTranscript.fetchTranscript(videoId);
  } catch {
    return [];
  }
}

export async function extractYoutubeToMarkdown(params: {
  url: string;
  subjectTitle: string;
  domain: DomainCategory;
  skipTranscript?: boolean;
  preferredLang?: string;
}): Promise<{
  title: string;
  markdown: string;
  videoId: string;
  hasCaptions: boolean;
  durationSec: number;
}> {
  const videoId = extractYoutubeVideoId(params.url);
  if (!videoId) {
    throw new Error("Could not parse a valid YouTube video ID from that URL.");
  }

  const watchUrl = buildYoutubeWatchUrl(videoId);
  let videoTitle = `YouTube Video (${videoId})`;
  try {
    const oembed = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
      { signal: AbortSignal.timeout(15000) }
    );
    if (oembed.ok) {
      const json = (await oembed.json()) as { title?: string };
      if (json.title) videoTitle = json.title;
    }
  } catch {
    // Ignore oEmbed failure and keep fallback title
  }

  let items: Awaited<ReturnType<typeof YoutubeTranscript.fetchTranscript>> = [];
  if (!params.skipTranscript) {
    const preferredLangs = params.preferredLang?.trim()
      ? [params.preferredLang.trim(), ...DEFAULT_YOUTUBE_PREFERRED_LANGS]
      : DEFAULT_YOUTUBE_PREFERRED_LANGS;
    items = await fetchPreferredYoutubeTranscript(videoId, preferredLangs);
  }

  if (!items || items.length === 0) {
    const captionNotice = params.skipTranscript
      ? "Transcript fetch was skipped. Watch the video in the embedded player above and capture timestamped bookmarks or notes below."
      : "No captions or transcript were available for this YouTube video. Watch the video directly in the embedded player above and capture timestamped bookmarks or notes below.";
    return {
      title: videoTitle,
      markdown: `# ${videoTitle}\n\n## Video Study & Notes\n\n> ${captionNotice}\n\n- **Video:** ${watchUrl}\n`,
      videoId,
      hasCaptions: false,
      durationSec: 0,
    };
  }

  const lastItem = items[items.length - 1];
  const durationSec = Math.max(
    0,
    Math.ceil(((lastItem.offset || 0) + (lastItem.duration || 0)) / 1000)
  );

  // Group segments into readable paragraphs with timestamps
  const paragraphs: string[] = [];
  let buf: string[] = [];
  let startSec = Math.floor((items[0].offset || 0) / 1000);

  for (const item of items) {
    const text = item.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    buf.push(text);
    if (buf.join(" ").split(/\s+/).length >= 90) {
      paragraphs.push(`**[${formatTimestamp(startSec)}]** ${buf.join(" ")}`);
      buf = [];
      startSec = Math.floor((item.offset || 0) / 1000);
    }
  }
  if (buf.length > 0) {
    paragraphs.push(`**[${formatTimestamp(startSec)}]** ${buf.join(" ")}`);
  }

  const rawJoined = paragraphs.join("\n\n");

  if (await hasConfiguredApiKey()) {
    try {
      const structured = await aiProvider.segmentTranscript({
        rawTranscript: rawJoined,
        videoTitle,
        subjectTitle: params.subjectTitle,
        domain: params.domain,
      });
      if (structured.trim()) {
        return {
          title: videoTitle,
          markdown: structured,
          videoId,
          hasCaptions: true,
          durationSec,
        };
      }
    } catch {
      // Fall back to timestamped paragraphs if AI fails
    }
  }

  return {
    title: videoTitle,
    markdown: `# ${videoTitle}\n\n${rawJoined}`,
    videoId,
    hasCaptions: true,
    durationSec,
  };
}
