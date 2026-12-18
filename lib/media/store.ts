import fs from "node:fs";
import path from "node:path";
import { MEDIA_DIR, newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import type { MediaAsset, MediaOriginType } from "@/types/study-studio-v5";

export const VALID_MEDIA_ORIGIN_TYPES = new Set<MediaOriginType>([
  "pdf_xobject",
  "pdf_bbox_crop",
  "web_image",
  "youtube_frame",
  "nano_banana_isolated",
  "user_upload",
]);

export function isValidMediaOriginType(
  value: unknown
): value is MediaOriginType {
  return (
    typeof value === "string" &&
    VALID_MEDIA_ORIGIN_TYPES.has(value as MediaOriginType)
  );
}

interface MediaAssetRow {
  id: string;
  subject_id: string;
  material_id: string | null;
  chunk_id: string | null;
  origin_type: MediaOriginType;
  page_number: number | null;
  bbox_json: string | null;
  caption: string;
  alt_text: string;
  file_path: string;
  mime_type: string;
  width: number | null;
  height: number | null;
  source_url: string | null;
  parent_asset_id: string | null;
  is_isolated_transparent: number;
  created_at: string;
}

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};

const EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

export function computeMediaPublicUrl(filePath: string): string {
  const posixRel = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const encoded = posixRel
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `/api/media/${encoded}`;
}

function mapMediaAssetRow(row: MediaAssetRow): MediaAsset {
  const posixPath = row.file_path.replace(/\\/g, "/");
  return {
    id: row.id,
    subject_id: row.subject_id,
    material_id: row.material_id,
    chunk_id: row.chunk_id,
    origin_type: row.origin_type,
    page_number: row.page_number,
    bbox_json: row.bbox_json,
    caption: row.caption,
    alt_text: row.alt_text,
    file_path: posixPath,
    public_url: computeMediaPublicUrl(posixPath),
    mime_type: row.mime_type,
    width: row.width,
    height: row.height,
    source_url: row.source_url,
    parent_asset_id: row.parent_asset_id,
    is_isolated_transparent: row.is_isolated_transparent === 1,
    created_at: row.created_at,
  };
}

/**
 * Detect image dimensions from a PNG buffer's IHDR header.
 */
export function detectPngDimensions(
  buffer: Buffer
): { width: number; height: number } | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] !== 0x89 ||
    buffer[1] !== 0x50 ||
    buffer[2] !== 0x4e ||
    buffer[3] !== 0x47 ||
    buffer[4] !== 0x0d ||
    buffer[5] !== 0x0a ||
    buffer[6] !== 0x1a ||
    buffer[7] !== 0x0a
  ) {
    return null;
  }
  const chunkType = buffer.toString("ascii", 12, 16);
  if (chunkType !== "IHDR") return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function detectJpegDimensions(
  buffer: Buffer
): { width: number; height: number } | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;

  let offset = 2;
  while (offset + 1 < buffer.length) {
    while (offset < buffer.length && buffer[offset] !== 0xff) {
      offset++;
    }
    while (offset < buffer.length && buffer[offset] === 0xff) {
      offset++;
    }
    if (offset >= buffer.length) break;

    const marker = buffer[offset];
    offset++;

    // Standalone markers without length field (TEM, RST0..7, SOI, EOI)
    if (
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd9) ||
      marker === 0x00
    ) {
      if (marker === 0xd9) break;
      continue;
    }

    // Start of Scan (entropy data follows)
    if (marker === 0xda) break;

    if (offset + 2 > buffer.length) break;
    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buffer.length) break;

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;

    if (isSof && offset + 7 <= buffer.length) {
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) {
        return { width, height };
      }
      return null;
    }

    offset += segmentLength;
  }

  return null;
}

function detectWebpDimensions(
  buffer: Buffer
): { width: number; height: number } | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 30) return null;
  if (
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WEBP"
  ) {
    return null;
  }

  const chunk = buffer.toString("ascii", 12, 16);
  if (chunk === "VP8 ") {
    // Lossy VP8 bitstream frame header starts at offset 20 (3-byte tag + 3-byte sync code)
    if (
      buffer[23] === 0x9d &&
      buffer[24] === 0x01 &&
      buffer[25] === 0x2a
    ) {
      const width = buffer.readUInt16LE(26) & 0x3fff;
      const height = buffer.readUInt16LE(28) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    }
    return null;
  }

  if (chunk === "VP8L") {
    if (buffer[20] !== 0x2f || buffer.length < 25) return null;
    const bits = buffer.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  if (chunk === "VP8X") {
    const width =
      1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16));
    const height =
      1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16));
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  return null;
}

function detectGifDimensions(
  buffer: Buffer
): { width: number; height: number } | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 10) return null;
  const sig = buffer.toString("ascii", 0, 6);
  if (sig !== "GIF87a" && sig !== "GIF89a") return null;
  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  if (width > 0 && height > 0) return { width, height };
  return null;
}

/**
 * Detect width and height from PNG, JPEG, WebP, or GIF buffer headers.
 */
export function detectImageDimensions(
  buffer: Buffer,
  mimeType?: string
): { width: number; height: number } | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return null;

  const normMime = (mimeType || "").split(";")[0].trim().toLowerCase();
  if (normMime === "image/png") return detectPngDimensions(buffer);
  if (normMime === "image/jpeg" || normMime === "image/jpg") {
    return detectJpegDimensions(buffer);
  }
  if (normMime === "image/webp") return detectWebpDimensions(buffer);
  if (normMime === "image/gif") return detectGifDimensions(buffer);

  return (
    detectPngDimensions(buffer) ||
    detectJpegDimensions(buffer) ||
    detectWebpDimensions(buffer) ||
    detectGifDimensions(buffer)
  );
}

/**
 * Infer image MIME type strictly from buffer magic bytes.
 */
export function detectMimeTypeFromMagic(buffer: Buffer): string | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "image/png";
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  if (buffer.length >= 6) {
    const sig = buffer.toString("ascii", 0, 6);
    if (sig === "GIF87a" || sig === "GIF89a") {
      return "image/gif";
    }
  }
  return null;
}

function normalizeMimeType(rawMime: string | undefined, buffer: Buffer): string {
  const detected = detectMimeTypeFromMagic(buffer);
  const cleaned = (rawMime || "").split(";")[0].trim().toLowerCase();
  if (cleaned === "image/jpg") return "image/jpeg";
  if (detected) {
    if (!cleaned || cleaned === "application/octet-stream") return detected;
    if (cleaned !== detected && MIME_TO_EXT[cleaned]) {
      return detected;
    }
    return cleaned;
  }
  if (MIME_TO_EXT[cleaned]) return cleaned;
  return "image/png";
}

function sanitizePathSegment(raw: string): string {
  const base = path.win32.basename((raw || "").trim());
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned || "subject";
}

/**
 * Resolve a relative POSIX media path safely inside MEDIA_DIR (Windows-safe).
 * Returns null if the path attempts directory traversal or leaves MEDIA_DIR.
 */
export function resolveSafeMediaPath(relPosixPath: string): string | null {
  if (!relPosixPath || relPosixPath.includes("\0")) return null;
  const normalized = relPosixPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return null;

  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (seg === "." || seg === ".." || seg.includes(":")) {
      return null;
    }
  }

  const root = path.resolve(MEDIA_DIR);
  const abs = path.resolve(root, ...segments);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  if (!abs.startsWith(root + path.sep)) {
    return null;
  }
  return abs;
}

export interface SaveMediaAssetInput {
  subjectId: string;
  materialId?: string | null;
  chunkId?: string | null;
  originType: MediaOriginType;
  buffer: Buffer;
  mimeType: string;
  pageNumber?: number | null;
  bbox?: number[] | string | null;
  caption?: string;
  altText?: string;
  width?: number | null;
  height?: number | null;
  sourceUrl?: string | null;
  parentAssetId?: string | null;
  isIsolatedTransparent?: boolean;
}

export async function saveMediaAssetBuffer(
  input: SaveMediaAssetInput
): Promise<MediaAsset> {
  const subjectId = (input.subjectId || "").trim();
  if (!subjectId) {
    throw new Error("subjectId is required to save a media asset.");
  }
  if (!Buffer.isBuffer(input.buffer) || input.buffer.length === 0) {
    throw new Error("Media buffer must be non-empty.");
  }
  if (!isValidMediaOriginType(input.originType)) {
    throw new Error(`Invalid media origin type: ${String(input.originType)}`);
  }

  const mimeType = normalizeMimeType(input.mimeType, input.buffer);
  const ext = MIME_TO_EXT[mimeType] || "png";
  const safeSubjectId = sanitizePathSegment(subjectId);
  const assetId = newId();
  const relFilePath = `${safeSubjectId}/${assetId}.${ext}`;
  const absPath = resolveSafeMediaPath(relFilePath);
  if (!absPath) {
    throw new Error("Failed to resolve safe storage path inside MEDIA_DIR.");
  }

  let width =
    typeof input.width === "number" && Number.isFinite(input.width) && input.width > 0
      ? Math.round(input.width)
      : null;
  let height =
    typeof input.height === "number" && Number.isFinite(input.height) && input.height > 0
      ? Math.round(input.height)
      : null;

  if (width === null || height === null) {
    const dims = detectImageDimensions(input.buffer, mimeType);
    if (dims) {
      width = width ?? dims.width;
      height = height ?? dims.height;
    }
  }

  const bboxJson =
    typeof input.bbox === "string"
      ? input.bbox
      : Array.isArray(input.bbox)
        ? JSON.stringify(input.bbox)
        : null;

  const pageNumber =
    typeof input.pageNumber === "number" && Number.isFinite(input.pageNumber)
      ? Math.trunc(input.pageNumber)
      : null;

  const caption = (input.caption ?? "").trim().slice(0, 500);
  const altText = (input.altText ?? caption).trim().slice(0, 500);
  const materialId = input.materialId ? input.materialId.trim() : null;
  const chunkId = input.chunkId ? input.chunkId.trim() : null;
  const sourceUrl = input.sourceUrl ? input.sourceUrl.trim().slice(0, 2000) : null;
  const parentAssetId = input.parentAssetId ? input.parentAssetId.trim() : null;
  const isIsolatedInt = input.isIsolatedTransparent ? 1 : 0;
  const createdAt = nowIso();

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, input.buffer);

  try {
    const db = await getDbClient();
    await db.execute(
      `INSERT INTO media_assets (
        id, subject_id, material_id, chunk_id, origin_type,
        page_number, bbox_json, caption, alt_text, file_path,
        mime_type, width, height, source_url, parent_asset_id,
        is_isolated_transparent, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        assetId,
        subjectId,
        materialId,
        chunkId,
        input.originType,
        pageNumber,
        bboxJson,
        caption,
        altText,
        relFilePath,
        mimeType,
        width,
        height,
        sourceUrl,
        parentAssetId,
        isIsolatedInt,
        createdAt,
      ]
    );
  } catch (err) {
    fs.rmSync(absPath, { force: true });
    throw err;
  }

  return {
    id: assetId,
    subject_id: subjectId,
    material_id: materialId,
    chunk_id: chunkId,
    origin_type: input.originType,
    page_number: pageNumber,
    bbox_json: bboxJson,
    caption,
    alt_text: altText,
    file_path: relFilePath,
    public_url: computeMediaPublicUrl(relFilePath),
    mime_type: mimeType,
    width,
    height,
    source_url: sourceUrl,
    parent_asset_id: parentAssetId,
    is_isolated_transparent: isIsolatedInt === 1,
    created_at: createdAt,
  };
}

export async function listMediaAssetsBySubject(
  subjectId: string,
  filter?: {
    materialId?: string;
    chunkId?: string;
    originType?: MediaOriginType;
  }
): Promise<MediaAsset[]> {
  const db = await getDbClient();
  const clauses: string[] = ["subject_id = ?"];
  const params: unknown[] = [subjectId];

  if (filter?.materialId) {
    clauses.push("material_id = ?");
    params.push(filter.materialId);
  }
  if (filter?.chunkId) {
    clauses.push("chunk_id = ?");
    params.push(filter.chunkId);
  }
  if (filter?.originType) {
    clauses.push("origin_type = ?");
    params.push(filter.originType);
  }

  const tieBreaker = db.dialect === "postgres" ? "id" : "rowid";
  const rows = await db.query<MediaAssetRow>(
    `SELECT * FROM media_assets
     WHERE ${clauses.join(" AND ")}
     ORDER BY created_at DESC, COALESCE(page_number, 0) ASC, ${tieBreaker} DESC`,
    params
  );

  return rows.map(mapMediaAssetRow);
}

export async function getMediaAsset(id: string): Promise<MediaAsset | null> {
  const db = await getDbClient();
  const row =
    (await db.queryOne<MediaAssetRow>(
      "SELECT * FROM media_assets WHERE id = ?",
      [id]
    )) ?? undefined;
  return row ? mapMediaAssetRow(row) : null;
}

export async function updateMediaAsset(
  id: string,
  patch: {
    caption?: string;
    alt_text?: string;
    chunk_id?: string | null;
  }
): Promise<MediaAsset | null> {
  const existing = await getMediaAsset(id);
  if (!existing) return null;

  const nextCaption =
    patch.caption !== undefined
      ? patch.caption.trim().slice(0, 500)
      : existing.caption;
  const nextAltText =
    patch.alt_text !== undefined
      ? patch.alt_text.trim().slice(0, 500)
      : existing.alt_text;
  const nextChunkId =
    patch.chunk_id !== undefined
      ? patch.chunk_id
        ? patch.chunk_id.trim()
        : null
      : existing.chunk_id;

  const db = await getDbClient();
  await db.execute(
    `UPDATE media_assets
     SET caption = ?, alt_text = ?, chunk_id = ?
     WHERE id = ?`,
    [nextCaption, nextAltText, nextChunkId, id]
  );

  return getMediaAsset(id);
}

export async function deleteMediaAsset(id: string): Promise<boolean> {
  const db = await getDbClient();
  const row =
    (await db.queryOne<{ id: string; file_path: string }>(
      "SELECT id, file_path FROM media_assets WHERE id = ?",
      [id]
    )) ?? undefined;
  if (!row) return false;

  const res = await db.execute("DELETE FROM media_assets WHERE id = ?", [id]);
  if (res.changes > 0) {
    const absPath = resolveSafeMediaPath(row.file_path);
    if (absPath) {
      fs.rmSync(absPath, { force: true });
    }
    return true;
  }
  return false;
}

export async function deleteMediaAssetsByMaterial(
  materialId: string
): Promise<number> {
  const db = await getDbClient();
  const rows = await db.query<{ id: string; file_path: string }>(
    "SELECT id, file_path FROM media_assets WHERE material_id = ?",
    [materialId]
  );

  if (rows.length === 0) return 0;

  const res = await db.execute(
    "DELETE FROM media_assets WHERE material_id = ?",
    [materialId]
  );

  for (const row of rows) {
    const absPath = resolveSafeMediaPath(row.file_path);
    if (absPath) {
      fs.rmSync(absPath, { force: true });
    }
  }

  return res.changes;
}

export function readMediaAssetBytes(
  asset: MediaAsset
): { buffer: Buffer; mimeType: string } | null {
  const absPath = resolveSafeMediaPath(asset.file_path);
  if (!absPath) return null;

  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) return null;
    const buffer = fs.readFileSync(absPath);
    const ext = path.extname(absPath).toLowerCase();
    const mimeType =
      asset.mime_type ||
      detectMimeTypeFromMagic(buffer) ||
      EXT_TO_MIME[ext] ||
      "application/octet-stream";
    return { buffer, mimeType };
  } catch {
    return null;
  }
}
