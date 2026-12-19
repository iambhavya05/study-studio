import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getValidGoogleAccessToken,
  ReconsentRequiredError,
} from "@/lib/auth/google-tokens";
import { nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  buildContentDispositionInline,
  DEFAULT_MAX_PDF_UPLOAD_BYTES,
  DRIVE_RESUMABLE_CHUNK_ALIGNMENT,
  DRIVE_RESUMABLE_CHUNK_BYTES,
  DriveFileUnavailableError,
  isPdfMagicHeader,
  PdfValidationError,
  sanitizePdfFileName,
  StorageError,
  type DownloadPdfRangeResult,
  type StoredPdfFileRecord,
  type UserDriveFoldersRecord,
} from "./types";

const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_RESUMABLE_URL =
  "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,parents";
const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
const ROOT_FOLDER_NAME = "Study Studio";
const UPLOADS_FOLDER_NAME = "uploads";
const GUEST_TEMP_FOLDER_NAME = "guest-temp";

class DriveFolderNotFoundError extends Error {
  constructor(message = "Google Drive parent folder not found.") {
    super(message);
    this.name = "DriveFolderNotFoundError";
  }
}

export interface DriveUploadResult {
  driveFileId: string;
  driveParentId: string;
  driveOwnerUserId: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface DriveStorageActor {
  driveOwnerUserId: string;
  isGuestTemp: boolean;
}

/**
 * Resolves whose Google Drive credentials host a user's PDF upload:
 * - Signed-in regular users store files in their own Drive (`isGuestTemp = false`).
 * - Temporary guest testers (`role === 'guest'` or `guest_*`) delegate storage
 *   to the workspace owner's connected Drive (`guest-temp` subfolder) while keeping
 *   tenant ownership strictly keyed to the guest's `user_id` in `stored_pdf_files`.
 */
export async function resolveDriveStorageActor(
  requesterUserId: string
): Promise<DriveStorageActor> {
  const db = await getDbClient();
  const requester = await db.queryOne<{ id: string; role: string }>(
    "SELECT id, role FROM users WHERE id = ? LIMIT 1",
    [requesterUserId]
  );

  const isGuest =
    (requester?.role || "").trim().toLowerCase() === "guest" ||
    requesterUserId.startsWith("guest_");

  if (!isGuest) {
    return { driveOwnerUserId: requesterUserId, isGuestTemp: false };
  }

  const configuredOwnerEmail = (
    process.env.FEEDBACK_OWNER_EMAIL || ""
  )
    .trim()
    .toLowerCase();

  const ownerRow = await db.queryOne<{ user_id: string }>(
    `SELECT t.user_id
     FROM user_google_tokens t
     INNER JOIN users u ON u.id = t.user_id
     WHERE u.role != 'guest'
       AND t.needs_reconsent = 0
       AND t.encrypted_refresh_token IS NOT NULL
       AND TRIM(t.encrypted_refresh_token) != ''
       AND (
         (? != '' AND LOWER(u.email) = ?)
         OR LOWER(u.role) IN ('owner', 'admin')
       )
     ORDER BY
       CASE
         WHEN ? != '' AND LOWER(u.email) = ? THEN 0
         WHEN LOWER(u.role) = 'owner' THEN 1
         ELSE 2
       END ASC,
       u.created_at ASC
     LIMIT 1`,
    [
      configuredOwnerEmail,
      configuredOwnerEmail,
      configuredOwnerEmail,
      configuredOwnerEmail,
    ]
  );

  if (!ownerRow?.user_id) {
    throw new StorageError(
      "Temporary guest PDF storage is currently unavailable because the workspace owner Drive connection is not active. Please sign in with your own Google account to upload PDFs.",
      503,
      "GUEST_DRIVE_UNAVAILABLE"
    );
  }

  return { driveOwnerUserId: ownerRow.user_id, isGuestTemp: true };
}

export async function getUserDriveFolders(
  userId: string
): Promise<UserDriveFoldersRecord | null> {
  const db = await getDbClient();
  const row = await db.queryOne<UserDriveFoldersRecord>(
    `SELECT user_id, root_folder_id, uploads_folder_id, guest_temp_folder_id, updated_at
     FROM user_drive_folders
     WHERE user_id = ?
     LIMIT 1`,
    [userId]
  );
  return row ?? null;
}

export async function upsertUserDriveFolders(
  userId: string,
  rootFolderId: string,
  uploadsFolderId: string,
  guestTempFolderId?: string | null
): Promise<UserDriveFoldersRecord> {
  const updatedAt = nowIso();
  const db = await getDbClient();
  const normalizedGuestTempId =
    guestTempFolderId === undefined ? null : guestTempFolderId;
  await db.execute(
    `INSERT INTO user_drive_folders (user_id, root_folder_id, uploads_folder_id, guest_temp_folder_id, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       root_folder_id = excluded.root_folder_id,
       uploads_folder_id = excluded.uploads_folder_id,
       guest_temp_folder_id = COALESCE(excluded.guest_temp_folder_id, user_drive_folders.guest_temp_folder_id),
       updated_at = excluded.updated_at`,
    [userId, rootFolderId, uploadsFolderId, normalizedGuestTempId, updatedAt]
  );
  return {
    user_id: userId,
    root_folder_id: rootFolderId,
    uploads_folder_id: uploadsFolderId,
    guest_temp_folder_id: normalizedGuestTempId,
    updated_at: updatedAt,
  };
}

async function readDriveErrorReason(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return fallback;
    try {
      const parsed = JSON.parse(text) as {
        error?: { message?: string; errors?: Array<{ message?: string; reason?: string }> };
      };
      const msg =
        parsed?.error?.message ||
        parsed?.error?.errors?.[0]?.message ||
        parsed?.error?.errors?.[0]?.reason;
      if (typeof msg === "string" && msg.trim()) {
        return msg.trim().slice(0, 240);
      }
    } catch {
      // Plain text error body
    }
    return text.trim().slice(0, 240) || fallback;
  } catch {
    return fallback;
  }
}

function validateUploadSessionUrl(rawLocation: string, usingCustomFetch: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawLocation);
  } catch {
    throw new StorageError(
      "Google Drive returned an invalid resumable upload URL.",
      502,
      "DRIVE_UPLOAD_ERROR"
    );
  }
  if (usingCustomFetch) {
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new StorageError(
        "Google Drive returned an unsupported upload URL protocol.",
        502,
        "DRIVE_UPLOAD_ERROR"
      );
    }
    return parsed.toString();
  }
  if (
    parsed.protocol !== "https:" ||
    (!parsed.hostname.endsWith(".googleapis.com") &&
      parsed.hostname !== "googleapis.com")
  ) {
    throw new StorageError(
      "Google Drive returned an unexpected resumable upload host.",
      502,
      "DRIVE_UPLOAD_ERROR"
    );
  }
  return parsed.toString();
}

async function createDriveFolder(params: {
  accessToken: string;
  name: string;
  parentId?: string;
  fetchFn: typeof fetch;
}): Promise<string> {
  const metadata: {
    name: string;
    mimeType: string;
    parents?: string[];
  } = {
    name: params.name,
    mimeType: DRIVE_FOLDER_MIME,
  };
  if (params.parentId) {
    metadata.parents = [params.parentId];
  }

  const res = await params.fetchFn(`${DRIVE_FILES_URL}?fields=id,name,mimeType,parents`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(metadata),
  });

  if (res.status === 401) {
    throw new ReconsentRequiredError(
      "Google Drive authorization expired. Please reconnect Drive."
    );
  }
  if (res.status === 404 && params.parentId) {
    throw new DriveFolderNotFoundError(
      `Parent Drive folder '${params.parentId}' was not found.`
    );
  }
  if (!res.ok) {
    const reason = await readDriveErrorReason(
      res,
      `Failed to create Google Drive folder '${params.name}'.`
    );
    throw new StorageError(reason, res.status >= 500 ? 502 : res.status, "DRIVE_FOLDER_ERROR");
  }

  const payload = (await res.json()) as { id?: unknown };
  if (typeof payload?.id !== "string" || !payload.id.trim()) {
    throw new StorageError(
      "Google Drive did not return a folder id.",
      502,
      "DRIVE_FOLDER_ERROR"
    );
  }
  return payload.id.trim();
}

/**
 * Ensures the user has `"Study Studio"` root folder and `"uploads"` child folder
 * stored in `user_drive_folders`. NEVER queries or searches folders by name.
 * Recreates missing folders cleanly when `forceRecreateUploads` or `forceRecreateRoot` is set.
 */
export async function ensureUserDriveFolders(params: {
  userId: string;
  accessToken?: string;
  fetchFn?: typeof fetch;
  forceRecreateUploads?: boolean;
  forceRecreateGuestTemp?: boolean;
  forceRecreateRoot?: boolean;
  forGuestTemp?: boolean;
}): Promise<UserDriveFoldersRecord> {
  const fetchFn = params.fetchFn ?? fetch;
  const existing = await getUserDriveFolders(params.userId);
  const needGuestTemp = Boolean(params.forGuestTemp || params.forceRecreateGuestTemp);

  if (
    !params.forceRecreateRoot &&
    !params.forceRecreateUploads &&
    !params.forceRecreateGuestTemp &&
    existing?.root_folder_id &&
    existing?.uploads_folder_id &&
    (!needGuestTemp || existing.guest_temp_folder_id)
  ) {
    return existing;
  }

  const accessToken =
    params.accessToken ??
    (await getValidGoogleAccessToken(params.userId, { fetchFn }));

  let rootFolderId =
    !params.forceRecreateRoot && existing?.root_folder_id
      ? existing.root_folder_id
      : null;
  let uploadsFolderId =
    !params.forceRecreateRoot && !params.forceRecreateUploads && existing?.uploads_folder_id
      ? existing.uploads_folder_id
      : null;
  let guestTempFolderId =
    !params.forceRecreateRoot &&
    !params.forceRecreateGuestTemp &&
    existing?.guest_temp_folder_id
      ? existing.guest_temp_folder_id
      : null;

  if (rootFolderId && !uploadsFolderId) {
    try {
      uploadsFolderId = await createDriveFolder({
        accessToken,
        name: UPLOADS_FOLDER_NAME,
        parentId: rootFolderId,
        fetchFn,
      });
    } catch (err) {
      if (!(err instanceof DriveFolderNotFoundError)) {
        throw err;
      }
      // Root folder was deleted too; recreate everything below.
      rootFolderId = null;
      guestTempFolderId = null;
    }
  }

  if (rootFolderId && needGuestTemp && !guestTempFolderId) {
    try {
      guestTempFolderId = await createDriveFolder({
        accessToken,
        name: GUEST_TEMP_FOLDER_NAME,
        parentId: rootFolderId,
        fetchFn,
      });
    } catch (err) {
      if (!(err instanceof DriveFolderNotFoundError)) {
        throw err;
      }
      rootFolderId = null;
      uploadsFolderId = null;
    }
  }

  if (!rootFolderId) {
    rootFolderId = await createDriveFolder({
      accessToken,
      name: ROOT_FOLDER_NAME,
      fetchFn,
    });
  }

  if (!uploadsFolderId) {
    uploadsFolderId = await createDriveFolder({
      accessToken,
      name: UPLOADS_FOLDER_NAME,
      parentId: rootFolderId,
      fetchFn,
    });
  }

  if (needGuestTemp && !guestTempFolderId) {
    guestTempFolderId = await createDriveFolder({
      accessToken,
      name: GUEST_TEMP_FOLDER_NAME,
      parentId: rootFolderId,
      fetchFn,
    });
  }

  return await upsertUserDriveFolders(
    params.userId,
    rootFolderId,
    uploadsFolderId,
    guestTempFolderId
  );
}

async function initiateResumableUploadSession(params: {
  accessToken: string;
  fileName: string;
  parentId: string;
  fetchFn: typeof fetch;
  usingCustomFetch: boolean;
}): Promise<string> {
  const res = await params.fetchFn(DRIVE_UPLOAD_RESUMABLE_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": "application/pdf",
    },
    body: JSON.stringify({
      name: params.fileName,
      mimeType: "application/pdf",
      parents: [params.parentId],
    }),
  });

  if (res.status === 401) {
    throw new ReconsentRequiredError(
      "Google Drive authorization expired. Please reconnect Drive."
    );
  }
  if (res.status === 404) {
    throw new DriveFolderNotFoundError(
      "Google Drive uploads folder was not found."
    );
  }
  if (!res.ok) {
    const reason = await readDriveErrorReason(
      res,
      "Failed to initiate Google Drive resumable upload session."
    );
    throw new StorageError(reason, res.status >= 500 ? 502 : res.status, "DRIVE_UPLOAD_ERROR");
  }

  const location = res.headers.get("location") || "";
  if (!location.trim()) {
    throw new StorageError(
      "Google Drive did not return a resumable upload Location URL.",
      502,
      "DRIVE_UPLOAD_ERROR"
    );
  }
  return validateUploadSessionUrl(location.trim(), params.usingCustomFetch);
}

function normalizeChunkSize(rawChunkSize?: number): number {
  const desired = rawChunkSize ?? DRIVE_RESUMABLE_CHUNK_BYTES;
  if (
    !Number.isInteger(desired) ||
    desired < DRIVE_RESUMABLE_CHUNK_ALIGNMENT ||
    desired % DRIVE_RESUMABLE_CHUNK_ALIGNMENT !== 0
  ) {
    throw new StorageError(
      `Drive upload chunk size must be a positive multiple of ${DRIVE_RESUMABLE_CHUNK_ALIGNMENT} bytes.`,
      500,
      "INVALID_CHUNK_SIZE"
    );
  }
  return desired;
}

class BoundedStreamChunker {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private chunkSize: number;
  private leftover: Uint8Array = new Uint8Array(0);
  private eof = false;

  constructor(stream: ReadableStream<Uint8Array>, chunkSize: number) {
    this.reader = stream.getReader();
    this.chunkSize = chunkSize;
  }

  private async readNonEmpty(): Promise<Uint8Array | null> {
    while (!this.eof) {
      const { done, value } = await this.reader.read();
      if (done) {
        this.eof = true;
        return null;
      }
      if (value && value.byteLength > 0) {
        return value;
      }
    }
    return null;
  }

  async nextChunk(): Promise<{ data: Uint8Array; isFinal: boolean } | null> {
    const pieces: Uint8Array[] = [];
    let collected = 0;

    if (this.leftover.byteLength > 0) {
      if (this.leftover.byteLength >= this.chunkSize) {
        const data = this.leftover.subarray(0, this.chunkSize);
        this.leftover = this.leftover.subarray(this.chunkSize);
        const hasMore = this.leftover.byteLength > 0 || (await this.peekHasMore());
        return { data, isFinal: !hasMore };
      }
      pieces.push(this.leftover);
      collected += this.leftover.byteLength;
      this.leftover = new Uint8Array(0);
    }

    while (collected < this.chunkSize) {
      const piece = await this.readNonEmpty();
      if (!piece) break;

      const remaining = this.chunkSize - collected;
      if (piece.byteLength > remaining) {
        pieces.push(piece.subarray(0, remaining));
        this.leftover = piece.subarray(remaining);
        collected += remaining;
      } else {
        pieces.push(piece);
        collected += piece.byteLength;
      }
    }

    if (collected === 0) {
      return null;
    }

    const data =
      pieces.length === 1
        ? pieces[0]
        : new Uint8Array(Buffer.concat(pieces.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength))));

    const hasMore = this.leftover.byteLength > 0 || (await this.peekHasMore());
    return { data, isFinal: !hasMore };
  }

  private async peekHasMore(): Promise<boolean> {
    if (this.leftover.byteLength > 0) return true;
    const next = await this.readNonEmpty();
    if (!next) return false;
    this.leftover = next;
    return true;
  }

  async cancel(reason?: unknown): Promise<void> {
    await this.reader.cancel(reason).catch(() => {});
  }
}

function parseAckedBytesFromRangeHeader(rangeHeader: string | null): number | null {
  if (!rangeHeader) return null;
  const match = /^bytes=0-(\d+)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const end = Number(match[1]);
  return Number.isInteger(end) && end >= 0 ? end + 1 : null;
}

/**
 * Streams a PDF into the user's Google Drive `"Study Studio/uploads"` folder using
 * a chunked resumable upload session. Keeps peak memory bounded to a single chunk
 * buffer (~1 MiB). Recreates deleted folders once on 404 (session init or first chunk).
 */
export async function uploadPdfToGoogleDrive(input: {
  userId: string;
  fileName: string;
  stream: ReadableStream<Uint8Array>;
  maxBytes?: number;
  chunkSizeBytes?: number;
  fetchFn?: typeof fetch;
}): Promise<DriveUploadResult> {
  const usingCustomFetch = Boolean(input.fetchFn);
  const fetchFn = input.fetchFn ?? fetch;
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_PDF_UPLOAD_BYTES;
  const chunkSize = normalizeChunkSize(input.chunkSizeBytes);
  const safeName = sanitizePdfFileName(input.fileName);

  const actor = await resolveDriveStorageActor(input.userId);
  const accessToken = await getValidGoogleAccessToken(actor.driveOwnerUserId, {
    fetchFn,
  });
  let folders = await ensureUserDriveFolders({
    userId: actor.driveOwnerUserId,
    accessToken,
    fetchFn,
    forGuestTemp: actor.isGuestTemp,
  });
  const resolveTargetParentId = (f: UserDriveFoldersRecord) =>
    actor.isGuestTemp
      ? f.guest_temp_folder_id || f.uploads_folder_id
      : f.uploads_folder_id;

  const chunker = new BoundedStreamChunker(input.stream, chunkSize);

  try {
    const first = await chunker.nextChunk();
    if (!first || first.data.byteLength === 0) {
      throw new PdfValidationError("PDF file is empty.", 400, "EMPTY_PDF");
    }
    if (first.data.byteLength > maxBytes) {
      throw new PdfValidationError(
        `PDF file exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB upload limit.`,
        413,
        "PDF_TOO_LARGE"
      );
    }
    if (!isPdfMagicHeader(first.data)) {
      throw new PdfValidationError(
        "Invalid PDF file: missing %PDF- header.",
        400,
        "INVALID_PDF"
      );
    }

    let retriedFolders = false;
    let uploadUrl = "";

    const openSession = async (): Promise<void> => {
      try {
        uploadUrl = await initiateResumableUploadSession({
          accessToken,
          fileName: safeName,
          parentId: resolveTargetParentId(folders),
          fetchFn,
          usingCustomFetch,
        });
      } catch (err) {
        if (err instanceof DriveFolderNotFoundError && !retriedFolders) {
          retriedFolders = true;
          folders = await ensureUserDriveFolders({
            userId: actor.driveOwnerUserId,
            accessToken,
            fetchFn,
            forceRecreateUploads: !actor.isGuestTemp,
            forceRecreateGuestTemp: actor.isGuestTemp,
            forGuestTemp: actor.isGuestTemp,
          });
          uploadUrl = await initiateResumableUploadSession({
            accessToken,
            fileName: safeName,
            parentId: resolveTargetParentId(folders),
            fetchFn,
            usingCustomFetch,
          });
          return;
        }
        throw err;
      }
    };

    await openSession();

    let current = first;
    let bytesSent = 0;

    while (true) {
      let chunkOffset = 0;
      let partialRetries = 0;

      while (chunkOffset < current.data.byteLength) {
        const slice = current.data.subarray(chunkOffset);
        const start = bytesSent;
        const end = start + slice.byteLength - 1;
        const totalHeader = current.isFinal ? String(start + slice.byteLength) : "*";
        const contentRange = `bytes ${start}-${end}/${totalHeader}`;

        const bodyCopy = new Uint8Array(slice.byteLength);
        bodyCopy.set(slice);
        const res = await fetchFn(uploadUrl, {
          method: "PUT",
          headers: {
            "Content-Type": "application/pdf",
            "Content-Length": String(slice.byteLength),
            "Content-Range": contentRange,
          },
          body: bodyCopy,
        });

        if (res.status === 401) {
          throw new ReconsentRequiredError(
            "Google Drive authorization expired. Please reconnect Drive."
          );
        }

        if (res.status === 404 && bytesSent === 0 && !retriedFolders) {
          retriedFolders = true;
          folders = await ensureUserDriveFolders({
            userId: actor.driveOwnerUserId,
            accessToken,
            fetchFn,
            forceRecreateUploads: !actor.isGuestTemp,
            forceRecreateGuestTemp: actor.isGuestTemp,
            forGuestTemp: actor.isGuestTemp,
          });
          await openSession();
          chunkOffset = 0;
          continue;
        }

        if (res.status === 308) {
          if (current.isFinal) {
            throw new StorageError(
              "Google Drive returned 308 Resume Incomplete on final PDF chunk.",
              502,
              "DRIVE_UPLOAD_INCOMPLETE"
            );
          }
          const maybeNewLocation = res.headers.get("location");
          if (maybeNewLocation && maybeNewLocation.trim()) {
            uploadUrl = validateUploadSessionUrl(
              maybeNewLocation.trim(),
              usingCustomFetch
            );
          }
          const ackedBytes = parseAckedBytesFromRangeHeader(
            res.headers.get("range")
          );
          if (ackedBytes !== null) {
            const expectedAck = start + slice.byteLength;
            if (ackedBytes < expectedAck) {
              if (ackedBytes <= start || partialRetries >= 3) {
                throw new StorageError(
                  "Google Drive did not acknowledge uploaded PDF chunk bytes.",
                  502,
                  "DRIVE_UPLOAD_STALLED"
                );
              }
              partialRetries += 1;
              chunkOffset += ackedBytes - start;
              bytesSent = ackedBytes;
              continue;
            }
          }
          bytesSent = start + slice.byteLength;
          break;
        }

        if (res.status === 200 || res.status === 201) {
          bytesSent = start + slice.byteLength;
          const meta = (await res.json()) as {
            id?: unknown;
            name?: unknown;
            mimeType?: unknown;
            size?: unknown;
            parents?: unknown;
          };
          if (typeof meta?.id !== "string" || !meta.id.trim()) {
            throw new StorageError(
              "Google Drive upload succeeded without returning a file id.",
              502,
              "DRIVE_UPLOAD_ERROR"
            );
          }

          // Always store Drive's returned size and mimeType (never client-supplied values)
          const parsedDriveSize =
            meta.size !== undefined && meta.size !== null
              ? Number(meta.size)
              : NaN;
          const sizeBytes =
            Number.isFinite(parsedDriveSize) && parsedDriveSize >= 0
              ? Math.floor(parsedDriveSize)
              : bytesSent;
          const mimeType =
            typeof meta.mimeType === "string" && meta.mimeType.trim()
              ? meta.mimeType.trim()
              : "application/pdf";
          const fileName =
            typeof meta.name === "string" && meta.name.trim()
              ? meta.name.trim()
              : safeName;
          const driveParentId =
            Array.isArray(meta.parents) &&
            typeof meta.parents[0] === "string" &&
            meta.parents[0].trim()
              ? meta.parents[0].trim()
              : resolveTargetParentId(folders);

          return {
            driveFileId: meta.id.trim(),
            driveParentId,
            driveOwnerUserId: actor.isGuestTemp ? actor.driveOwnerUserId : null,
            fileName,
            mimeType,
            sizeBytes,
          };
        }

        const reason = await readDriveErrorReason(
          res,
          "Google Drive resumable upload chunk failed."
        );
        throw new StorageError(
          reason,
          res.status >= 500 ? 502 : res.status,
          "DRIVE_UPLOAD_ERROR"
        );
      }

      if (current.isFinal) {
        throw new StorageError(
          "Google Drive upload ended unexpectedly without finalizing the file.",
          502,
          "DRIVE_UPLOAD_INCOMPLETE"
        );
      }

      const next = await chunker.nextChunk();
      if (!next) {
        throw new StorageError(
          "Upload stream ended unexpectedly before final chunk.",
          502,
          "DRIVE_UPLOAD_INCOMPLETE"
        );
      }
      if (bytesSent + next.data.byteLength > maxBytes) {
        throw new PdfValidationError(
          `PDF file exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB upload limit.`,
          413,
          "PDF_TOO_LARGE"
        );
      }
      current = next;
    }
  } catch (err) {
    await chunker.cancel(err);
    throw err;
  }
}

async function markStoredPdfUnavailableInDb(
  id: string,
  reason: string
): Promise<void> {
  try {
    const db = await getDbClient();
    await db.execute(
      `UPDATE stored_pdf_files
       SET status = 'unavailable',
           unavailable_reason = ?,
           updated_at = ?
       WHERE id = ?`,
      [reason.slice(0, 500), nowIso(), id]
    );
  } catch {
    // Do not mask original Drive error
  }
}

export async function downloadPdfRangeFromGoogleDrive(input: {
  record: StoredPdfFileRecord;
  rangeHeader?: string | null;
  fetchFn?: typeof fetch;
}): Promise<DownloadPdfRangeResult> {
  const { record } = input;
  if (!record.drive_file_id) {
    const reason = "Missing Google Drive file reference.";
    await markStoredPdfUnavailableInDb(record.id, reason);
    throw new DriveFileUnavailableError(reason, 404, reason);
  }

  const fetchFn = input.fetchFn ?? fetch;
  const tokenUserId = record.drive_owner_user_id || record.user_id;
  const accessToken = await getValidGoogleAccessToken(tokenUserId, {
    fetchFn,
  });

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
  };
  if (input.rangeHeader && input.rangeHeader.trim()) {
    headers.Range = input.rangeHeader.trim();
  }

  const url = `${DRIVE_FILES_URL}/${encodeURIComponent(record.drive_file_id)}?alt=media`;
  const res = await fetchFn(url, {
    method: "GET",
    headers,
  });

  if (res.status === 401) {
    throw new ReconsentRequiredError(
      "Google Drive authorization expired. Please reconnect Drive."
    );
  }

  if (res.status === 404 || res.status === 403) {
    const fallbackReason =
      res.status === 404
        ? "File was deleted or moved in Google Drive."
        : "Access to this Google Drive file was revoked or denied.";
    const reason = await readDriveErrorReason(res, fallbackReason);
    await markStoredPdfUnavailableInDb(record.id, reason);
    throw new DriveFileUnavailableError(fallbackReason, res.status, reason);
  }

  if (res.status === 416) {
    throw new StorageError(
      "Requested byte range is not satisfiable.",
      416,
      "RANGE_NOT_SATISFIABLE",
      { contentRange: res.headers.get("content-range") || undefined }
    );
  }

  if (!res.ok && res.status !== 206) {
    const reason = await readDriveErrorReason(
      res,
      "Failed to download PDF from Google Drive."
    );
    throw new StorageError(
      reason,
      res.status >= 500 ? 502 : res.status,
      "DRIVE_DOWNLOAD_ERROR"
    );
  }

  const status: 200 | 206 = res.status === 206 ? 206 : 200;
  const rawContentLength = res.headers.get("content-length");
  const parsedLength =
    rawContentLength !== null && rawContentLength !== ""
      ? Number(rawContentLength)
      : NaN;
  const contentLength =
    Number.isFinite(parsedLength) && parsedLength >= 0 ? parsedLength : null;

  const responseHeaders: Record<string, string> = {
    "Content-Type":
      res.headers.get("content-type")?.split(";")[0].trim() ||
      record.mime_type ||
      "application/pdf",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
    "Content-Disposition": buildContentDispositionInline(record.file_name),
  };
  if (contentLength !== null) {
    responseHeaders["Content-Length"] = String(contentLength);
  }
  if (status === 206) {
    const contentRange = res.headers.get("content-range");
    if (contentRange) {
      responseHeaders["Content-Range"] = contentRange;
    }
  }

  const stream =
    res.body ??
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });

  return {
    status,
    headers: responseHeaders,
    stream,
    contentLength,
  };
}

function writeChunk(ws: fs.WriteStream, chunk: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = ws.write(chunk, (err) => {
      if (err) reject(err);
    });
    if (ok) {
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

function finishStream(ws: fs.WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once("error", reject);
    ws.end(() => {
      ws.off("error", reject);
      resolve();
    });
  });
}

export async function deleteGoogleDriveFileQuietly(input: {
  record: Pick<
    StoredPdfFileRecord,
    "user_id" | "driver" | "drive_file_id" | "drive_owner_user_id"
  >;
  fetchFn?: typeof fetch;
}): Promise<boolean> {
  if (input.record.driver !== "google_drive" || !input.record.drive_file_id) {
    return false;
  }
  try {
    const tokenUserId =
      input.record.drive_owner_user_id || input.record.user_id;
    const fetchFn = input.fetchFn ?? fetch;
    const accessToken = await getValidGoogleAccessToken(tokenUserId, {
      fetchFn,
    });
    const url = `${DRIVE_FILES_URL}/${encodeURIComponent(input.record.drive_file_id)}`;
    const res = await fetchFn(url, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

export async function downloadDrivePdfToTempFile(input: {
  record: StoredPdfFileRecord;
  fetchFn?: typeof fetch;
}): Promise<{ filePath: string; sizeBytes: number; cleanup: () => Promise<void> }> {
  const downloaded = await downloadPdfRangeFromGoogleDrive({
    record: input.record,
    fetchFn: input.fetchFn,
  });

  const tempPath = path.join(
    os.tmpdir(),
    `study-studio-drive-${crypto.randomUUID()}.pdf`
  );
  const ws = fs.createWriteStream(tempPath, { flags: "wx" });
  const reader = downloaded.stream.getReader();
  let sizeBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      sizeBytes += value.byteLength;
      await writeChunk(ws, value);
    }
    await finishStream(ws);
    return {
      filePath: tempPath,
      sizeBytes,
      cleanup: async () => {
        await fs.promises.unlink(tempPath).catch(() => {});
      },
    };
  } catch (err) {
    ws.destroy();
    await reader.cancel(err).catch(() => {});
    await fs.promises.unlink(tempPath).catch(() => {});
    throw err;
  }
}
