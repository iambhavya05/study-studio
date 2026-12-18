import { nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  DIRECT_INTAKE_UPLOAD_BYTES,
  MAX_INTAKE_CHUNKS,
  MAX_INTAKE_FILE_BYTES,
  buildFileTooLargeMessage,
} from "@/lib/exam/intake-constants";

const UPLOAD_ID_RE = /^[A-Za-z0-9_-]{12,80}$/;
const STALE_CHUNK_AGE_MS = 15 * 60 * 1000;

export class IntakeChunkError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "IntakeChunkError";
    this.status = status;
  }
}

interface StoredChunkRow {
  upload_id: string;
  user_id: string;
  chunk_index: number;
  total_chunks: number;
  file_name: string;
  mime_type: string;
  byte_length: number;
  data_b64: string;
  created_at: string;
}

export async function saveIntakeChunk(params: {
  userId: string;
  uploadId: string;
  chunkIndex: number;
  totalChunks: number;
  fileName: string;
  mimeType: string;
  chunkBuffer: Buffer;
}): Promise<{ receivedBytes: number; existingBytes: number }> {
  const {
    userId,
    uploadId,
    chunkIndex,
    totalChunks,
    fileName,
    mimeType,
    chunkBuffer,
  } = params;

  if (!UPLOAD_ID_RE.test(uploadId)) {
    throw new IntakeChunkError("Invalid uploadId format.", 400);
  }
  if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > MAX_INTAKE_CHUNKS) {
    throw new IntakeChunkError(
      `totalChunks must be between 1 and ${MAX_INTAKE_CHUNKS}.`,
      400
    );
  }
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
    throw new IntakeChunkError("chunkIndex out of bounds.", 400);
  }
  if (chunkBuffer.byteLength <= 0) {
    throw new IntakeChunkError("Uploaded chunk is empty.", 400);
  }
  if (chunkBuffer.byteLength > DIRECT_INTAKE_UPLOAD_BYTES) {
    throw new IntakeChunkError(
      buildFileTooLargeMessage(fileName, chunkBuffer.byteLength),
      413
    );
  }

  const db = await getDbClient();
  const staleCutoff = new Date(Date.now() - STALE_CHUNK_AGE_MS).toISOString();
  await db.execute(
    "DELETE FROM intake_upload_chunks WHERE user_id = ? AND created_at < ?",
    [userId, staleCutoff]
  );

  const existingRow = await db.queryOne<{ total: number | string | null }>(
    `SELECT COALESCE(SUM(byte_length), 0) AS total
     FROM intake_upload_chunks
     WHERE upload_id = ? AND user_id = ? AND chunk_index <> ?`,
    [uploadId, userId, chunkIndex]
  );
  const priorBytes = Number(existingRow?.total ?? 0);
  if (priorBytes + chunkBuffer.byteLength > MAX_INTAKE_FILE_BYTES) {
    throw new IntakeChunkError(
      buildFileTooLargeMessage(fileName, priorBytes + chunkBuffer.byteLength),
      413
    );
  }

  await db.execute(
    `INSERT INTO intake_upload_chunks (
       upload_id, user_id, chunk_index, total_chunks, file_name, mime_type, byte_length, data_b64, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(upload_id, chunk_index) DO UPDATE SET
       total_chunks = excluded.total_chunks,
       file_name = excluded.file_name,
       mime_type = excluded.mime_type,
       byte_length = excluded.byte_length,
       data_b64 = excluded.data_b64,
       created_at = excluded.created_at`,
    [
      uploadId,
      userId,
      chunkIndex,
      totalChunks,
      fileName.slice(0, 240),
      mimeType.slice(0, 120),
      chunkBuffer.byteLength,
      chunkBuffer.toString("base64"),
      nowIso(),
    ]
  );

  return {
    receivedBytes: chunkBuffer.byteLength,
    existingBytes: priorBytes + chunkBuffer.byteLength,
  };
}

export async function deleteIntakeChunks(
  uploadId: string,
  userId: string
): Promise<void> {
  if (!UPLOAD_ID_RE.test(uploadId)) return;
  const db = await getDbClient();
  await db.execute(
    "DELETE FROM intake_upload_chunks WHERE upload_id = ? AND user_id = ?",
    [uploadId, userId]
  );
}

export async function assembleAndDeleteIntakeChunks(
  uploadId: string,
  userId: string
): Promise<{
  buffer: Buffer;
  fileName: string;
  mimeType: string;
}> {
  if (!UPLOAD_ID_RE.test(uploadId)) {
    throw new IntakeChunkError("Invalid stagedUploadId.", 400);
  }

  const db = await getDbClient();
  try {
    const rows = await db.query<StoredChunkRow>(
      `SELECT upload_id, user_id, chunk_index, total_chunks, file_name, mime_type, byte_length, data_b64, created_at
       FROM intake_upload_chunks
       WHERE upload_id = ? AND user_id = ?
       ORDER BY chunk_index ASC`,
      [uploadId, userId]
    );

    if (rows.length === 0) {
      throw new IntakeChunkError(
        "Staged file upload was not found or expired. Please re-select your file.",
        404
      );
    }

    const expectedTotal = Number(rows[0].total_chunks);
    if (rows.length !== expectedTotal) {
      throw new IntakeChunkError(
        `Staged upload is incomplete (${rows.length}/${expectedTotal} parts received). Please retry.`,
        400
      );
    }

    const buffers: Buffer[] = [];
    let totalBytes = 0;
    for (let i = 0; i < expectedTotal; i++) {
      const row = rows[i];
      if (!row || Number(row.chunk_index) !== i) {
        throw new IntakeChunkError(
          `Missing upload part ${i + 1} of ${expectedTotal}. Please retry.`,
          400
        );
      }
      const buf = Buffer.from(row.data_b64, "base64");
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_INTAKE_FILE_BYTES) {
        throw new IntakeChunkError(
          buildFileTooLargeMessage(row.file_name, totalBytes),
          413
        );
      }
      buffers.push(buf);
    }

    return {
      buffer: Buffer.concat(buffers),
      fileName: rows[0].file_name || "upload.pdf",
      mimeType: rows[0].mime_type || "application/pdf",
    };
  } finally {
    await db
      .execute(
        "DELETE FROM intake_upload_chunks WHERE upload_id = ? AND user_id = ?",
        [uploadId, userId]
      )
      .catch(() => undefined);
  }
}
