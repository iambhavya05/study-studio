import { newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  deleteGoogleDriveFileQuietly,
  downloadDrivePdfToTempFile,
  downloadPdfRangeFromGoogleDrive,
  ensureUserDriveFolders,
  getUserDriveFolders,
  resolveDriveStorageActor,
  uploadPdfToGoogleDrive,
  upsertUserDriveFolders,
} from "./google-drive-driver";
import {
  deleteLocalPdfQuietly,
  openLocalPdfRangeStream,
  resolveSafeLocalPdfPath,
  uploadPdfToLocal,
} from "./local-driver";
import {
  assertPdfUploadDescriptor,
  resolveStorageDriver,
  StorageError,
  toCaStorageRef,
  type CaStorageRef,
  type DownloadPdfRangeResult,
  type StoredPdfFileRecord,
  type UploadPdfStreamInput,
} from "./types";

export * from "./types";
export {
  deleteGoogleDriveFileQuietly,
  ensureUserDriveFolders,
  getUserDriveFolders,
  resolveDriveStorageActor,
  upsertUserDriveFolders,
  downloadDrivePdfToTempFile,
  downloadPdfRangeFromGoogleDrive,
  uploadPdfToGoogleDrive,
};
export {
  resolveSafeLocalPdfPath,
  deleteLocalPdfQuietly,
  openLocalPdfRangeStream,
  uploadPdfToLocal,
};

export function getUtcUsageDate(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export async function getStoredPdfFileById(
  id: string
): Promise<StoredPdfFileRecord | null> {
  const db = await getDbClient();
  const row = await db.queryOne<StoredPdfFileRecord>(
    `SELECT id, user_id, subject_id, driver, drive_file_id, drive_parent_id,
            drive_owner_user_id, local_rel_path, file_name, mime_type, size_bytes, status,
            unavailable_reason, created_at, updated_at
     FROM stored_pdf_files
     WHERE id = ?
     LIMIT 1`,
    [id]
  );
  return row ?? null;
}

export async function listStoredPdfFilesByUser(
  userId: string
): Promise<StoredPdfFileRecord[]> {
  const db = await getDbClient();
  return db.query<StoredPdfFileRecord>(
    `SELECT id, user_id, subject_id, driver, drive_file_id, drive_parent_id,
            drive_owner_user_id, local_rel_path, file_name, mime_type, size_bytes, status,
            unavailable_reason, created_at, updated_at
     FROM stored_pdf_files
     WHERE user_id = ?
     ORDER BY created_at DESC`,
    [userId]
  );
}

export async function markStoredPdfUnavailable(
  id: string,
  reason: string
): Promise<void> {
  const db = await getDbClient();
  await db.execute(
    `UPDATE stored_pdf_files
     SET status = 'unavailable',
         unavailable_reason = ?,
         updated_at = ?
     WHERE id = ?`,
    [reason.slice(0, 500), nowIso(), id]
  );
}

export async function markStoredPdfAvailable(id: string): Promise<void> {
  const db = await getDbClient();
  await db.execute(
    `UPDATE stored_pdf_files
     SET status = 'available',
         unavailable_reason = NULL,
         updated_at = ?
     WHERE id = ?`,
    [nowIso(), id]
  );
}

export async function recordStorageEgress(
  userId: string,
  bytesServed: number,
  usageDate: string = getUtcUsageDate()
): Promise<void> {
  const safeBytes = Math.max(0, Math.floor(Number(bytesServed) || 0));
  const ts = nowIso();
  const db = await getDbClient();
  await db.execute(
    `INSERT INTO storage_egress_daily (user_id, usage_date, bytes_served, request_count, updated_at)
     VALUES (?, ?, ?, 1, ?)
     ON CONFLICT(user_id, usage_date) DO UPDATE SET
       bytes_served = bytes_served + excluded.bytes_served,
       request_count = request_count + 1,
       updated_at = excluded.updated_at`,
    [userId, usageDate, safeBytes, ts]
  );
}

export async function getStorageEgressDaily(
  userId: string,
  usageDate: string = getUtcUsageDate()
): Promise<{
  userId: string;
  usageDate: string;
  bytesServed: number;
  requestCount: number;
}> {
  const db = await getDbClient();
  const row = await db.queryOne<{
    bytes_served: number;
    request_count: number;
  }>(
    `SELECT bytes_served, request_count
     FROM storage_egress_daily
     WHERE user_id = ? AND usage_date = ?
     LIMIT 1`,
    [userId, usageDate]
  );
  return {
    userId,
    usageDate,
    bytesServed: Number(row?.bytes_served ?? 0),
    requestCount: Number(row?.request_count ?? 0),
  };
}

export function wrapStreamWithEgressTracking(
  stream: ReadableStream<Uint8Array>,
  userId: string
): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  let bytesServed = 0;
  let recorded = false;

  const flushOnce = async () => {
    if (recorded) return;
    recorded = true;
    try {
      await recordStorageEgress(userId, bytesServed);
    } catch {
      // Never break response streaming on egress accounting errors
    }
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          await flushOnce();
          controller.close();
          return;
        }
        if (value && value.byteLength > 0) {
          bytesServed += value.byteLength;
          controller.enqueue(value);
        }
      } catch (err) {
        await flushOnce();
        controller.error(err);
      }
    },
    async cancel(reason) {
      await flushOnce();
      await reader.cancel(reason).catch(() => {});
    },
  });
}

export async function uploadPdfStream(
  input: UploadPdfStreamInput
): Promise<{ record: StoredPdfFileRecord; storageRef: CaStorageRef }> {
  assertPdfUploadDescriptor(input.fileName, input.contentType);
  const driver = resolveStorageDriver(input.driverOverride);
  const id = newId();
  const ts = nowIso();
  const subjectId =
    typeof input.subjectId === "string" && input.subjectId.trim()
      ? input.subjectId.trim()
      : null;

  if (driver === "google_drive") {
    const uploaded = await uploadPdfToGoogleDrive({
      userId: input.userId,
      fileName: input.fileName,
      stream: input.stream,
      maxBytes: input.maxBytes,
      chunkSizeBytes: input.chunkSizeBytes,
      fetchFn: input.fetchFn,
    });

    const db = await getDbClient();
    await db.execute(
      `INSERT INTO stored_pdf_files (
        id, user_id, subject_id, driver,
        drive_file_id, drive_parent_id, drive_owner_user_id, local_rel_path,
        file_name, mime_type, size_bytes,
        status, unavailable_reason, created_at, updated_at
      ) VALUES (?, ?, ?, 'google_drive', ?, ?, ?, NULL, ?, ?, ?, 'available', NULL, ?, ?)`,
      [
        id,
        input.userId,
        subjectId,
        uploaded.driveFileId,
        uploaded.driveParentId,
        uploaded.driveOwnerUserId,
        uploaded.fileName,
        uploaded.mimeType,
        uploaded.sizeBytes,
        ts,
        ts,
      ]
    );

    const record = await getStoredPdfFileById(id);
    if (!record) {
      throw new Error("Failed to read newly stored PDF file.");
    }
    return { record, storageRef: toCaStorageRef(record) };
  }

  const saved = await uploadPdfToLocal({
    userId: input.userId,
    subjectId,
    fileName: input.fileName,
    stream: input.stream,
    maxBytes: input.maxBytes,
  });

  try {
    const db = await getDbClient();
    await db.execute(
      `INSERT INTO stored_pdf_files (
        id, user_id, subject_id, driver,
        drive_file_id, drive_parent_id, drive_owner_user_id, local_rel_path,
        file_name, mime_type, size_bytes,
        status, unavailable_reason, created_at, updated_at
      ) VALUES (?, ?, ?, 'local', NULL, NULL, NULL, ?, ?, ?, ?, 'available', NULL, ?, ?)`,
      [
        id,
        input.userId,
        subjectId,
        saved.localRelPath,
        saved.fileName,
        saved.mimeType,
        saved.sizeBytes,
        ts,
        ts,
      ]
    );
  } catch (err) {
    deleteLocalPdfQuietly(saved.localRelPath);
    throw err;
  }

  const record = await getStoredPdfFileById(id);
  if (!record) {
    throw new Error("Failed to read newly stored PDF file.");
  }
  return { record, storageRef: toCaStorageRef(record) };
}

export async function streamStoredPdfFile(input: {
  id: string;
  requesterUserId: string;
  rangeHeader?: string | null;
  fetchFn?: typeof fetch;
}): Promise<{ record: StoredPdfFileRecord; response: DownloadPdfRangeResult }> {
  const record = await getStoredPdfFileById(input.id);
  if (!record) {
    throw new StorageError("Stored PDF file not found.", 404, "FILE_NOT_FOUND");
  }

  // Always enforce strict ownership on every read request
  if (record.user_id !== input.requesterUserId) {
    throw new StorageError("Forbidden", 403, "FORBIDDEN");
  }

  let result: DownloadPdfRangeResult;
  if (record.driver === "google_drive") {
    result = await downloadPdfRangeFromGoogleDrive({
      record,
      rangeHeader: input.rangeHeader,
      fetchFn: input.fetchFn,
    });
  } else {
    try {
      result = await openLocalPdfRangeStream(record, input.rangeHeader);
    } catch (err) {
      if (
        err instanceof StorageError &&
        err.code === "LOCAL_FILE_UNAVAILABLE"
      ) {
        await markStoredPdfUnavailable(record.id, err.message);
      }
      throw err;
    }
  }

  const trackedStream = wrapStreamWithEgressTracking(
    result.stream,
    input.requesterUserId
  );

  return {
    record,
    response: {
      ...result,
      stream: trackedStream,
    },
  };
}

export async function materializePdfToTempFile(
  record: StoredPdfFileRecord,
  opts?: { fetchFn?: typeof fetch }
): Promise<{
  filePath: string;
  isTempFile: boolean;
  cleanup: () => Promise<void>;
}> {
  if (record.driver === "google_drive") {
    const temp = await downloadDrivePdfToTempFile({
      record,
      fetchFn: opts?.fetchFn,
    });
    return {
      filePath: temp.filePath,
      isTempFile: true,
      cleanup: temp.cleanup,
    };
  }

  const abs = resolveSafeLocalPdfPath(record.local_rel_path);
  if (!abs) {
    throw new StorageError(
      "Local PDF path is invalid or outside uploads directory.",
      403,
      "INVALID_LOCAL_PATH"
    );
  }
  return {
    filePath: abs,
    isTempFile: false,
    cleanup: async () => {},
  };
}

export async function deleteStoredPdfAssetQuietly(
  record: StoredPdfFileRecord,
  opts?: { fetchFn?: typeof fetch }
): Promise<void> {
  if (record.driver === "google_drive") {
    await deleteGoogleDriveFileQuietly({
      record,
      fetchFn: opts?.fetchFn,
    });
    return;
  }
  deleteLocalPdfQuietly(record.local_rel_path);
}
