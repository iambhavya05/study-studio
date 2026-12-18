import { JSDOM } from "jsdom";
import { assertSafeExternalUrl } from "@/lib/ingestion/extractors";
import {
  detectImageDimensions,
  detectMimeTypeFromMagic,
  saveMediaAssetBuffer,
} from "@/lib/media/store";
import type { MediaAsset } from "@/types/study-studio-v5";

const MAX_WEB_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB
const MAX_DATA_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
const WEB_IMAGE_TIMEOUT_MS = 8000;
const MAX_REDIRECT_HOPS = 3;

const SKIP_TOKEN_RE =
  /(?:^|[-_/.])(avatar|icon|favicon|sprite|badge|emoji|pixel|tracker|beacon|analytics|spacer|blank|1x1|logo|doubleclick)(?:[-_/.]|$)/i;

const ALLOWED_WEB_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

export interface WebImageCandidate {
  originalSrc: string;
  attrSrcs: string[];
  resolvedUrl: string;
  alt: string;
  caption: string;
  inMainContent: boolean;
  score: number;
  widthHint: number | null;
  heightHint: number | null;
}

function parsePixelHint(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.endsWith("%")) return null;
  const match = trimmed.match(/^(\d+(?:\.\d+)?)(?:px)?$/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

function extractInlineStyleDim(
  styleAttr: string | null,
  prop: "width" | "height"
): number | null {
  if (!styleAttr) return null;
  const re = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i");
  const match = styleAttr.match(re);
  return match ? parsePixelHint(match[1]) : null;
}

function pickBestFromSrcset(srcset: string): string | null {
  const candidates = srcset
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const parts = entry.split(/\s+/);
      const url = parts[0];
      const descriptor = parts[1] || "";
      let weight = 1;
      if (descriptor.endsWith("w")) {
        weight = Number.parseFloat(descriptor.slice(0, -1)) || 1;
      } else if (descriptor.endsWith("x")) {
        weight = (Number.parseFloat(descriptor.slice(0, -1)) || 1) * 1000;
      }
      return { url, weight };
    })
    .filter((item) => Boolean(item.url));

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.weight - a.weight);
  return candidates[0].url;
}

function resolveCandidateUrl(
  rawUrl: string,
  pageUrl: string
): { resolvedUrl: string; isDataUrl: boolean } | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("data:")) {
    const match = trimmed.match(
      /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i
    );
    if (!match) return null;
    const base64Clean = match[2].replace(/\s+/g, "");
    const approxBytes = Math.floor((base64Clean.length * 3) / 4);
    if (approxBytes <= 0 || approxBytes > MAX_DATA_IMAGE_BYTES) return null;
    return {
      resolvedUrl: `data:${match[1].toLowerCase()};base64,${base64Clean}`,
      isDataUrl: true,
    };
  }

  try {
    const parsed = new URL(trimmed, pageUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return { resolvedUrl: parsed.toString(), isDataUrl: false };
  } catch {
    return null;
  }
}

function looksLikeNoiseImage(params: {
  resolvedUrl: string;
  isDataUrl: boolean;
  alt: string;
  className: string;
  id: string;
  widthHint: number | null;
  heightHint: number | null;
}): boolean {
  const {
    resolvedUrl,
    isDataUrl,
    alt,
    className,
    id,
    widthHint,
    heightHint,
  } = params;

  if (widthHint !== null && widthHint < 80) return true;
  if (heightHint !== null && heightHint < 80) return true;

  if (!isDataUrl) {
    try {
      const u = new URL(resolvedUrl);
      const pathAndQuery = `${u.pathname}${u.search}`;
      if (SKIP_TOKEN_RE.test(pathAndQuery)) return true;
      if (u.pathname.toLowerCase().endsWith(".svg")) return true;
    } catch {
      return true;
    }
  }

  const metaTokens = `${className} ${id} ${alt}`.trim();
  if (metaTokens && SKIP_TOKEN_RE.test(metaTokens)) {
    return true;
  }

  return false;
}

/**
 * Pure helper to collect and rank study-relevant image candidates from raw HTML.
 */
export function collectCandidateWebImages(
  html: string,
  pageUrl: string
): WebImageCandidate[] {
  if (!html || !pageUrl) return [];

  const dom = new JSDOM(html, { url: pageUrl });
  const doc = dom.window.document;
  const seenUrls = new Set<string>();
  const results: WebImageCandidate[] = [];

  const images = Array.from(doc.querySelectorAll("img"));
  for (const img of images) {
    if (img.closest("nav, footer")) continue;

    const attrSrcs: string[] = [];
    const directSrc = img.getAttribute("src")?.trim() || "";
    const dataSrc =
      img.getAttribute("data-src")?.trim() ||
      img.getAttribute("data-original")?.trim() ||
      img.getAttribute("data-lazy-src")?.trim() ||
      "";
    const imgSrcset = img.getAttribute("srcset")?.trim() || "";

    let pictureSourceSrc = "";
    const picture = img.closest("picture");
    if (picture) {
      for (const source of Array.from(picture.querySelectorAll("source"))) {
        const typeAttr = (source.getAttribute("type") || "").toLowerCase();
        if (typeAttr && !ALLOWED_WEB_IMAGE_MIMES.has(typeAttr)) continue;
        const ss = source.getAttribute("srcset")?.trim();
        if (ss) {
          const best = pickBestFromSrcset(ss);
          if (best) {
            pictureSourceSrc = best;
            break;
          }
        }
      }
    }

    const srcsetBest = imgSrcset ? pickBestFromSrcset(imgSrcset) : null;

    for (const candidateRaw of [
      dataSrc,
      pictureSourceSrc,
      srcsetBest || "",
      directSrc,
    ]) {
      if (candidateRaw && !attrSrcs.includes(candidateRaw)) {
        attrSrcs.push(candidateRaw);
      }
    }

    let chosenOriginal = "";
    let chosenResolved = "";
    let chosenIsData = false;
    for (const raw of attrSrcs) {
      const resolved = resolveCandidateUrl(raw, pageUrl);
      if (resolved) {
        chosenOriginal = raw;
        chosenResolved = resolved.resolvedUrl;
        chosenIsData = resolved.isDataUrl;
        break;
      }
    }
    if (!chosenResolved) continue;

    if (directSrc && !attrSrcs.includes(directSrc)) {
      attrSrcs.push(directSrc);
    }

    const widthHint =
      parsePixelHint(img.getAttribute("width")) ??
      extractInlineStyleDim(img.getAttribute("style"), "width");
    const heightHint =
      parsePixelHint(img.getAttribute("height")) ??
      extractInlineStyleDim(img.getAttribute("style"), "height");

    const alt = (img.getAttribute("alt") || "").trim();
    const className = img.getAttribute("class") || "";
    const id = img.getAttribute("id") || "";

    if (
      looksLikeNoiseImage({
        resolvedUrl: chosenResolved,
        isDataUrl: chosenIsData,
        alt,
        className,
        id,
        widthHint,
        heightHint,
      })
    ) {
      continue;
    }

    if (seenUrls.has(chosenResolved)) continue;
    seenUrls.add(chosenResolved);

    const figure = img.closest("figure");
    const figcaption =
      figure?.querySelector("figcaption")?.textContent?.trim() || "";
    const titleAttr = (img.getAttribute("title") || "").trim();
    const caption = figcaption || titleAttr || alt;

    const inMainContent = Boolean(
      img.closest("article, main, [role='main']")
    );
    let score = inMainContent ? 100 : 10;
    if (figure) score += 25;
    if (figcaption) score += 15;
    if (alt.length >= 8) score += 10;
    if (widthHint !== null && widthHint >= 300) score += 15;

    results.push({
      originalSrc: chosenOriginal,
      attrSrcs,
      resolvedUrl: chosenResolved,
      alt,
      caption,
      inMainContent,
      score,
      widthHint,
      heightHint,
    });
  }

  results.sort((a, b) => b.score - a.score);
  return results;
}

async function fetchExternalImageWithLimits(
  rawUrl: string
): Promise<{ buffer: Buffer; mimeType: string; finalUrl: string } | null> {
  let currentUrl = await assertSafeExternalUrl(rawUrl);
  let finalUrl = currentUrl.toString();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEB_IMAGE_TIMEOUT_MS);

  try {
    let res: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      res = await fetch(currentUrl.toString(), {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudyStudio/1.0 (+local-reader)",
          Accept: "image/png,image/jpeg,image/webp,image/gif,image/*;q=0.8",
        },
      });

      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        const location = res.headers.get("location");
        if (!location || hop === MAX_REDIRECT_HOPS) return null;
        const nextUrl = new URL(location, currentUrl).toString();
        currentUrl = await assertSafeExternalUrl(nextUrl);
        finalUrl = currentUrl.toString();
        continue;
      }

      break;
    }

    if (!res || !res.ok) {
      await res?.body?.cancel().catch(() => {});
      return null;
    }

    const contentLengthHeader = res.headers.get("content-length");
    if (contentLengthHeader) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > MAX_WEB_IMAGE_BYTES) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
    }

    if (!res.body) return null;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_WEB_IMAGE_BYTES) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const buffer = Buffer.concat(chunks, totalBytes);
    const headerMime = (res.headers.get("content-type") || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    const magicMime = detectMimeTypeFromMagic(buffer);

    const effectiveMime =
      magicMime ||
      (ALLOWED_WEB_IMAGE_MIMES.has(headerMime) ? headerMime : null);
    if (!effectiveMime || !ALLOWED_WEB_IMAGE_MIMES.has(effectiveMime)) {
      return null;
    }

    return { buffer, mimeType: effectiveMime, finalUrl };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function extractWebMediaAssets(params: {
  html: string;
  pageUrl: string;
  subjectId: string;
  materialId: string;
  maxImages?: number;
}): Promise<{ assets: MediaAsset[]; urlToPublicMap: Record<string, string> }> {
  const { html, pageUrl, subjectId, materialId, maxImages = 12 } = params;

  const assets: MediaAsset[] = [];
  const urlToPublicMap: Record<string, string> = {};
  if (!html || !pageUrl || maxImages <= 0) {
    return { assets, urlToPublicMap };
  }

  const candidates = collectCandidateWebImages(html, pageUrl);

  for (const candidate of candidates) {
    if (assets.length >= maxImages) break;

    try {
      let buffer: Buffer;
      let mimeType: string;
      let sourceUrl: string;

      if (candidate.resolvedUrl.startsWith("data:")) {
        const match = candidate.resolvedUrl.match(
          /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i
        );
        if (!match) continue;
        buffer = Buffer.from(match[2], "base64");
        if (buffer.length === 0 || buffer.length > MAX_DATA_IMAGE_BYTES) {
          continue;
        }
        const magic = detectMimeTypeFromMagic(buffer);
        if (!magic) continue;
        mimeType = magic;
        sourceUrl = pageUrl;
      } else {
        const fetched = await fetchExternalImageWithLimits(
          candidate.resolvedUrl
        );
        if (!fetched) continue;
        buffer = fetched.buffer;
        mimeType = fetched.mimeType;
        sourceUrl = fetched.finalUrl;
      }

      const dims = detectImageDimensions(buffer, mimeType);
      if (dims && (dims.width < 80 || dims.height < 80)) {
        continue;
      }

      const asset = await saveMediaAssetBuffer({
        subjectId,
        materialId,
        originType: "web_image",
        buffer,
        mimeType,
        width: dims?.width ?? null,
        height: dims?.height ?? null,
        caption: candidate.caption,
        altText: candidate.alt || candidate.caption,
        sourceUrl,
      });

      assets.push(asset);
      const publicUrl = asset.public_url || `/api/media/${asset.file_path}`;
      urlToPublicMap[candidate.originalSrc] = publicUrl;
      urlToPublicMap[candidate.resolvedUrl] = publicUrl;
      for (const rawAttr of candidate.attrSrcs) {
        if (!urlToPublicMap[rawAttr]) {
          urlToPublicMap[rawAttr] = publicUrl;
        }
      }
    } catch {
      // Skip blocked or invalid individual candidate cleanly
    }
  }

  return { assets, urlToPublicMap };
}
