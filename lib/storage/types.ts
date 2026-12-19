import path from "node:path";

export type StorageDriverName = "local" | "google_drive";
export type StoredPdfStatus = "available" | "unavailable";

export const DEFAULT_MAX_PDF_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB
export const DRIVE_RESUMABLE_CHUNK_ALIGNMENT = 256 * 1024; // 256 KiB (Drive requirement)
export const DRIVE_RESUMABLE_CHUNK_BYTES = 1024 * 1024; // 1 MiB (4 * 256 KiB)
export const DRIVE_RECONNECT_URL = "/signin?reason=reconsent";

export interface UserDriveFoldersRecord {
  user_id: string;
  root_folder_id: string;
  uploads_folder_id: string;
  guest_temp_folder_id?: string | null;
  updated_at: string;
}

export interface StoredPdfFileRecord {
  id: string;
  user_id: string;
  subject_id: string | null;
  driver: StorageDriverName;
  drive_file_id: string | null;
  drive_parent_id: string | null;
  drive_owner_user_id?: string | null;
  local_rel_path: string | null;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  status: StoredPdfStatus;
  unavailable_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface CaStorageRef {
  driver: StorageDriverName;
  storageFileId: string;
  driveFileId?: string | null;
  localRelPath?: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface UploadPdfStreamInput {
  userId: string;
  subjectId?: string | null;
  fileName: string;
  stream: ReadableStream<Uint8Array>;
  declaredSizeBytes?: number | null;
  contentType?: string | null;
  maxBytes?: number;
  driverOverride?: StorageDriverName;
  chunkSizeBytes?: number;
  fetchFn?: typeof fetch;
}

export interface DownloadPdfRangeResult {
  status: 200 | 206;
  headers: Record<string, string>;
  stream: ReadableStream<Uint8Array>;
  contentLength: number | null;
}

export class StorageError extends Error {
  status: number;
  code: string;
  reconnectUrl?: string;
  contentRange?: string;

  constructor(
    message: string,
    status = 500,
    code = "STORAGE_ERROR",
    opts?: { reconnectUrl?: string; contentRange?: string }
  ) {
    super(message);
    this.name = "StorageError";
    this.status = status;
    this.code = code;
    if (opts?.reconnectUrl) this.reconnectUrl = opts.reconnectUrl;
    if (opts?.contentRange) this.contentRange = opts.contentRange;
  }
}

export class PdfValidationError extends StorageError {
  constructor(message: string, status = 400, code = "INVALID_PDF") {
    super(message, status, code);
    this.name = "PdfValidationError";
  }
}

export class DriveFileUnavailableError extends StorageError {
  override status: 403 | 404;
  override code = "DRIVE_FILE_UNAVAILABLE";
  override reconnectUrl = DRIVE_RECONNECT_URL;
  reason: string;

  constructor(message: string, status: 403 | 404, reason: string) {
    super(message, status, "DRIVE_FILE_UNAVAILABLE", {
      reconnectUrl: DRIVE_RECONNECT_URL,
    });
    this.name = "DriveFileUnavailableError";
    this.status = status;
    this.reason = reason;
  }
}

export function resolveStorageDriver(
  override?: StorageDriverName
): StorageDriverName {
  if (override === "google_drive" || override === "local") {
    return override;
  }
  const envVal = (process.env.STORAGE_DRIVER || "").trim().toLowerCase();
  return envVal === "google_drive" ? "google_drive" : "local";
}

export function sanitizePdfFileName(name: string): string {
  const base = path.win32.basename((name || "").trim() || "document.pdf");
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  const limited = (cleaned || "document.pdf").slice(0, 80);
  return limited.toLowerCase().endsWith(".pdf") ? limited : `${limited}.pdf`;
}

export function buildContentDispositionInline(fileName: string): string {
  const safe = sanitizePdfFileName(fileName).replace(/["\r\n\\]/g, "_");
  return `inline; filename="${safe}"`;
}

export function assertPdfUploadDescriptor(
  fileName: string,
  contentType?: string | null
): void {
  const trimmedName = (fileName || "").trim();
  const mime = (contentType || "").split(";")[0].trim().toLowerCase();
  const hasPdfExt = trimmedName.toLowerCase().endsWith(".pdf");
  const isPdfMime =
    mime === "application/pdf" ||
    mime === "application/x-pdf" ||
    mime === "" ||
    mime === "application/octet-stream";

  if (
    !isPdfMime ||
    (!hasPdfExt && mime !== "application/pdf" && mime !== "application/x-pdf")
  ) {
    throw new PdfValidationError(
      "Only PDF files (.pdf / application/pdf) are supported by this storage route.",
      400,
      "INVALID_FILE_TYPE"
    );
  }
}

export function isPdfMagicHeader(bytes: Uint8Array): boolean {
  const slice = bytes.subarray(0, Math.min(1024, bytes.byteLength));
  const text = Buffer.from(slice).toString("latin1");
  return text.includes("%PDF-");
}

export function toCaStorageRef(record: StoredPdfFileRecord): CaStorageRef {
  return {
    driver: record.driver,
    storageFileId: record.id,
    driveFileId: record.drive_file_id,
    localRelPath: record.local_rel_path,
    fileName: record.file_name,
    mimeType: record.mime_type,
    sizeBytes: record.size_bytes,
  };
}

export function sanitizeStoragePathSegment(value: string, fallback = "user"): string {
  const cleaned = (value || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^\.+/, "");
  return (cleaned || fallback).slice(0, 64);
}
