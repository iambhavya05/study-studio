import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { UPLOAD_DIR } from "@/lib/db";
import {
  buildContentDispositionInline,
  DEFAULT_MAX_PDF_UPLOAD_BYTES,
  isPdfMagicHeader,
  PdfValidationError,
  sanitizePdfFileName,
  sanitizeStoragePathSegment,
  StorageError,
  type DownloadPdfRangeResult,
  type StoredPdfFileRecord,
} from "./types";

export interface LocalUploadResult {
  localRelPath: string;
  fileName: string;
  mimeType: "application/pdf";
  sizeBytes: number;
}

function isPathInsideDir(parentDir: string, targetPath: string): boolean {
  const normParent =
    process.platform === "win32" ? parentDir.toLowerCase() : parentDir;
  const normTarget =
    process.platform === "win32" ? targetPath.toLowerCase() : targetPath;
  const rel = path.relative(normParent, normTarget);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function resolveSafeLocalPdfPath(relPath: string | null | undefined): string | null {
  if (!relPath || typeof relPath !== "string") return null;
  const trimmed = relPath.trim();
  if (!trimmed || trimmed.includes("\0")) return null;

  const rootDir = path.resolve(process.cwd());
  const uploadRoot = path.resolve(UPLOAD_DIR);
  const resolved = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(rootDir, trimmed);

  if (!isPathInsideDir(uploadRoot, resolved)) {
    return null;
  }

  if (!fs.existsSync(resolved)) {
    return resolved; // Caller checks existence / stat to return clean 404
  }

  const realUploadRoot = fs.realpathSync(uploadRoot);
  const realResolved = fs.realpathSync(resolved);
  if (!isPathInsideDir(realUploadRoot, realResolved)) {
    return null;
  }

  return realResolved;
}

export function deleteLocalPdfQuietly(relPath: string | null | undefined): void {
  const abs = resolveSafeLocalPdfPath(relPath);
  if (!abs) return;
  try {
    if (fs.existsSync(abs)) {
      fs.unlinkSync(abs);
    }
  } catch {
    // Best-effort cleanup
  }
}

function writeChunkToStream(
  ws: fs.WriteStream,
  chunk: Uint8Array
): Promise<void> {
  return new Promise((resolve, reject) => {
    const canContinue = ws.write(chunk, (err) => {
      if (err) reject(err);
    });
    if (canContinue) {
      resolve();
      return;
    }
    const onDrain = () => {
      ws.off("error", onError);
      resolve();
    };
    const onError = (err: Error) => {
      ws.off("drain", onDrain);
      reject(err);
    };
    ws.once("drain", onDrain);
    ws.once("error", onError);
  });
}

function closeWriteStream(ws: fs.WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once("error", reject);
    ws.end(() => {
      ws.off("error", reject);
      resolve();
    });
  });
}

export async function uploadPdfToLocal(input: {
  userId: string;
  subjectId?: string | null;
  fileName: string;
  stream: ReadableStream<Uint8Array>;
  maxBytes?: number;
}): Promise<LocalUploadResult> {
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_PDF_UPLOAD_BYTES;
  const folderSeg = sanitizeStoragePathSegment(
    input.subjectId?.trim() || input.userId,
    "user"
  );
  const safeName = sanitizePdfFileName(input.fileName);
  const targetDir = path.join(UPLOAD_DIR, "pdfs", folderSeg);
  await fs.promises.mkdir(targetDir, { recursive: true });

  const diskName = `${crypto.randomUUID()}-${safeName}`;
  const absolutePath = path.join(targetDir, diskName);
  const ws = fs.createWriteStream(absolutePath, { flags: "wx" });

  const reader = input.stream.getReader();
  let totalBytes = 0;
  let headerChecked = false;
  let headerPrefix: Buffer = Buffer.alloc(0);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        throw new PdfValidationError(
          `PDF file exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB upload limit.`,
          413,
          "PDF_TOO_LARGE"
        );
      }

      if (!headerChecked) {
        const needed = Math.max(0, 1024 - headerPrefix.byteLength);
        const take = Math.min(needed, value.byteLength);
        headerPrefix = Buffer.concat([
          headerPrefix,
          Buffer.from(value.buffer, value.byteOffset, take),
        ]);
        if (headerPrefix.byteLength >= 5 && isPdfMagicHeader(headerPrefix)) {
          headerChecked = true;
        } else if (headerPrefix.byteLength >= 1024) {
          throw new PdfValidationError(
            "Invalid PDF file: missing %PDF- header.",
            400,
            "INVALID_PDF"
          );
        }
      }

      await writeChunkToStream(ws, value);
    }

    if (totalBytes === 0) {
      throw new PdfValidationError("PDF file is empty.", 400, "EMPTY_PDF");
    }
    if (!headerChecked && !isPdfMagicHeader(headerPrefix)) {
      throw new PdfValidationError(
        "Invalid PDF file: missing %PDF- header.",
        400,
        "INVALID_PDF"
      );
    }

    await closeWriteStream(ws);

    const localRelPath = path
      .relative(process.cwd(), absolutePath)
      .replace(/\\/g, "/");

    return {
      localRelPath,
      fileName: safeName,
      mimeType: "application/pdf",
      sizeBytes: totalBytes,
    };
  } catch (err) {
    ws.destroy();
    await reader.cancel(err).catch(() => {});
    await fs.promises.unlink(absolutePath).catch(() => {});
    throw err;
  }
}

export function parseByteRangeHeader(
  rangeHeader: string | null | undefined,
  totalSize: number
): { start: number; end: number } | null | "unsatisfiable" {
  if (!rangeHeader || !rangeHeader.trim()) return null;
  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return "unsatisfiable";

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "unsatisfiable";
  if (totalSize <= 0) return "unsatisfiable";

  if (!rawStart) {
    // Suffix byte range: bytes=-N
    const suffix = Number(rawEnd);
    if (!Number.isInteger(suffix) || suffix <= 0) return "unsatisfiable";
    const start = Math.max(0, totalSize - suffix);
    return { start, end: totalSize - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isInteger(start) || start < 0 || start >= totalSize) {
    return "unsatisfiable";
  }

  if (!rawEnd) {
    return { start, end: totalSize - 1 };
  }

  const end = Number(rawEnd);
  if (!Number.isInteger(end) || end < start) {
    return "unsatisfiable";
  }

  return { start, end: Math.min(end, totalSize - 1) };
}

function nodeReadStreamToWebStream(
  rs: fs.ReadStream
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      rs.on("data", (chunk) => {
        const buf =
          typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk);
        controller.enqueue(
          new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        );
      });
      rs.on("end", () => {
        try {
          controller.close();
        } catch {
          // Already closed/cancelled
        }
      });
      rs.on("error", (err) => {
        try {
          controller.error(err);
        } catch {
          // Already closed/cancelled
        }
      });
    },
    cancel() {
      rs.destroy();
    },
  });
}

export async function openLocalPdfRangeStream(
  record: StoredPdfFileRecord,
  rangeHeader?: string | null
): Promise<DownloadPdfRangeResult> {
  const abs = resolveSafeLocalPdfPath(record.local_rel_path);
  if (!abs) {
    throw new StorageError(
      "Local PDF path is invalid or outside uploads directory.",
      403,
      "INVALID_LOCAL_PATH"
    );
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(abs);
  } catch {
    throw new StorageError(
      "Stored local PDF file could not be found on disk.",
      404,
      "LOCAL_FILE_UNAVAILABLE"
    );
  }
  if (!stat.isFile()) {
    throw new StorageError(
      "Stored local PDF path does not point to a file.",
      404,
      "LOCAL_FILE_UNAVAILABLE"
    );
  }

  const parsedRange = parseByteRangeHeader(rangeHeader, stat.size);
  if (parsedRange === "unsatisfiable") {
    throw new StorageError(
      "Requested byte range is not satisfiable.",
      416,
      "RANGE_NOT_SATISFIABLE",
      { contentRange: `bytes */${stat.size}` }
    );
  }

  const baseHeaders: Record<string, string> = {
    "Content-Type": record.mime_type || "application/pdf",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
    "Content-Disposition": buildContentDispositionInline(record.file_name),
  };

  if (parsedRange) {
    const { start, end } = parsedRange;
    const length = end - start + 1;
    const rs = fs.createReadStream(abs, { start, end });
    return {
      status: 206,
      contentLength: length,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Content-Length": String(length),
      },
      stream: nodeReadStreamToWebStream(rs),
    };
  }

  const rs = fs.createReadStream(abs);
  return {
    status: 200,
    contentLength: stat.size,
    headers: {
      ...baseHeaders,
      "Content-Length": String(stat.size),
    },
    stream: nodeReadStreamToWebStream(rs),
  };
}
