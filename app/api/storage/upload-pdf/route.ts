import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertSubjectOwnership, withUserScope } from "@/lib/auth/guards";
import { ReconsentRequiredError } from "@/lib/auth/google-tokens";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { streamMultipartPdfUpload } from "@/lib/storage/multipart-stream";
import {
  deleteLocalPdfQuietly,
  DRIVE_RECONNECT_URL,
  StorageError,
  uploadPdfStream,
  type CaStorageRef,
  type StoredPdfFileRecord,
} from "@/lib/storage";

function storageErrorResponse(err: unknown): NextResponse {
  if (err instanceof ReconsentRequiredError) {
    return NextResponse.json(
      {
        error: err.message,
        code: err.code,
        reconnectUrl: DRIVE_RECONNECT_URL,
      },
      { status: 401 }
    );
  }
  if (err instanceof StorageError) {
    const body: Record<string, unknown> = {
      error: err.message,
      code: err.code,
    };
    if (err.reconnectUrl) {
      body.reconnectUrl = err.reconnectUrl;
    }
    return NextResponse.json(body, { status: err.status });
  }
  return errorResponse(err, 400);
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async ({ scope }) => {
      const userId = scope ?? LOCAL_GUEST_USER_ID;
      const contentType = (req.headers.get("content-type") || "").toLowerCase();
      const searchParams =
        req.nextUrl?.searchParams ?? new URL(req.url).searchParams;

      const querySubjectId = (
        searchParams.get("subjectId") ??
        searchParams.get("subject_id") ??
        req.headers.get("x-subject-id") ??
        ""
      ).trim();

      if (querySubjectId) {
        await assertSubjectOwnership(querySubjectId, scope);
      }

      let uploadResult: {
        record: StoredPdfFileRecord;
        storageRef: CaStorageRef;
      } | null = null;

      if (contentType.includes("multipart/form-data")) {
        const parsed = await streamMultipartPdfUpload(
          req,
          async ({ fileName, contentType: partMime, stream, fieldsSoFar }) => {
            const earlySubjectId = (
              querySubjectId ||
              fieldsSoFar.subjectId ||
              fieldsSoFar.subject_id ||
              ""
            ).trim();
            if (earlySubjectId) {
              await assertSubjectOwnership(earlySubjectId, scope);
            }
            const resolvedName = (
              fieldsSoFar.fileName ||
              fileName ||
              "document.pdf"
            ).trim();

            return uploadPdfStream({
              userId,
              subjectId: earlySubjectId || null,
              fileName: resolvedName,
              contentType: partMime,
              stream,
            });
          }
        );

        if (!parsed.fileFound || !parsed.fileResult) {
          throw new StorageError(
            "A PDF file field named 'file' is required.",
            400,
            "MISSING_FILE"
          );
        }

        uploadResult = parsed.fileResult;

        const lateSubjectId = (
          querySubjectId ||
          parsed.fields.subjectId ||
          parsed.fields.subject_id ||
          ""
        ).trim();
        if (lateSubjectId && uploadResult.record.subject_id !== lateSubjectId) {
          const db = await getDbClient();
          try {
            await assertSubjectOwnership(lateSubjectId, scope);
            await db.execute(
              "UPDATE stored_pdf_files SET subject_id = ? WHERE id = ?",
              [lateSubjectId, uploadResult.record.id]
            );
            uploadResult.record = {
              ...uploadResult.record,
              subject_id: lateSubjectId,
            };
          } catch (err) {
            await db.execute("DELETE FROM stored_pdf_files WHERE id = ?", [
              uploadResult.record.id,
            ]);
            if (uploadResult.record.driver === "local") {
              deleteLocalPdfQuietly(uploadResult.record.local_rel_path);
            }
            throw err;
          }
        }
      } else {
        if (!req.body) {
          throw new StorageError(
            "PDF request body stream is required.",
            400,
            "EMPTY_BODY"
          );
        }

        const rawFileName = (
          searchParams.get("fileName") ??
          searchParams.get("file_name") ??
          req.headers.get("x-file-name") ??
          "document.pdf"
        ).trim();

        const rawLength = req.headers.get("content-length");
        const parsedLength =
          rawLength !== null && rawLength !== "" ? Number(rawLength) : NaN;

        uploadResult = await uploadPdfStream({
          userId,
          subjectId: querySubjectId || null,
          fileName: rawFileName || "document.pdf",
          contentType: contentType || "application/pdf",
          declaredSizeBytes: Number.isFinite(parsedLength)
            ? parsedLength
            : null,
          stream: req.body,
        });
      }

      return NextResponse.json(
        {
          file: uploadResult.record,
          storageRef: uploadResult.storageRef,
          url: `/api/storage/drive-file/${encodeURIComponent(uploadResult.record.id)}`,
        },
        { status: 201 }
      );
    });
  } catch (err) {
    return storageErrorResponse(err);
  }
}
