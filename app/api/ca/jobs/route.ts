import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertSubjectOwnership, withUserScope } from "@/lib/auth/guards";
import { ReconsentRequiredError } from "@/lib/auth/google-tokens";
import { isValidIsoDate } from "@/lib/current-affairs/calendar";
import { extractAndGateEpaperBuffer } from "@/lib/current-affairs/epaper-gate";
import {
  CaJobStoreError,
  createCaIngestionJob,
  listCaIngestionJobs,
  reconcileExpiredJobLeases,
} from "@/lib/current-affairs/epaper-store";
import type { CaGateOptions } from "@/lib/current-affairs/epaper-types";
import { LOCAL_GUEST_USER_ID, UPLOAD_DIR } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { streamMultipartPdfUpload } from "@/lib/storage/multipart-stream";
import {
  deleteLocalPdfQuietly,
  DRIVE_RECONNECT_URL,
  DriveFileUnavailableError,
  getStoredPdfFileById,
  materializePdfToTempFile,
  StorageError,
  toCaStorageRef,
  uploadPdfStream,
  type CaStorageRef,
  type StoredPdfFileRecord,
} from "@/lib/storage";

const MAX_EPAPER_PDF_BYTES = 100 * 1024 * 1024; // 100 MB

function sanitizePdfFileName(name: string): string {
  const base = path.win32.basename((name || "").trim() || "epaper.pdf");
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  const limited = (cleaned || "epaper.pdf").slice(0, 80);
  return limited.toLowerCase().endsWith(".pdf") ? limited : `${limited}.pdf`;
}

function parseBooleanFlag(raw: unknown): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw !== 0;
  if (typeof raw !== "string") return false;
  const norm = raw.trim().toLowerCase();
  return norm === "true" || norm === "1" || norm === "on" || norm === "yes";
}

function assertValidPdfBuffer(buffer: Buffer): void {
  if (buffer.byteLength <= 0) {
    throw new CaJobStoreError("PDF file is empty.", 400, "EMPTY_PDF");
  }
  if (buffer.byteLength > MAX_EPAPER_PDF_BYTES) {
    throw new CaJobStoreError(
      "PDF file exceeds the 100 MB upload limit.",
      413,
      "PDF_TOO_LARGE"
    );
  }
  const headerSlice = buffer.subarray(0, 1024).toString("latin1");
  if (!headerSlice.includes("%PDF-")) {
    throw new CaJobStoreError(
      "Invalid PDF file: missing %PDF- header.",
      400,
      "INVALID_PDF"
    );
  }
}

function isPathInsideDir(parentDir: string, targetPath: string): boolean {
  const normParent =
    process.platform === "win32" ? parentDir.toLowerCase() : parentDir;
  const normTarget =
    process.platform === "win32" ? targetPath.toLowerCase() : targetPath;
  const rel = path.relative(normParent, normTarget);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function resolveAllowedPdfPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new CaJobStoreError(
      "filePath must not be empty.",
      400,
      "INVALID_FILE_PATH"
    );
  }

  const rootDir = path.resolve(/*turbopackIgnore: true*/ process.cwd());
  const resolved = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(/*turbopackIgnore: true*/ rootDir, trimmed);

  const allowedRoots = [
    path.resolve(rootDir, "data", "uploads"),
    path.resolve(rootDir, "tests", "fixtures"),
  ];

  const insideLexical = allowedRoots.some((root) =>
    isPathInsideDir(root, resolved)
  );
  if (!insideLexical) {
    throw new CaJobStoreError(
      "filePath must resolve inside data/uploads or tests/fixtures.",
      400,
      "INVALID_FILE_PATH"
    );
  }

  if (!fs.existsSync(resolved)) {
    throw new CaJobStoreError(
      "Referenced PDF file was not found.",
      404,
      "FILE_NOT_FOUND"
    );
  }

  const realResolved = fs.realpathSync(resolved);
  const insideReal = allowedRoots.some((root) => {
    if (!fs.existsSync(root)) return false;
    return isPathInsideDir(fs.realpathSync(root), realResolved);
  });
  if (!insideReal) {
    throw new CaJobStoreError(
      "filePath must resolve inside data/uploads or tests/fixtures.",
      400,
      "INVALID_FILE_PATH"
    );
  }

  const stat = fs.statSync(realResolved);
  if (!stat.isFile()) {
    throw new CaJobStoreError(
      "filePath must point to a file.",
      400,
      "INVALID_FILE_PATH"
    );
  }

  return realResolved;
}

function saveEpaperPdfUpload(originalName: string, buffer: Buffer): string {
  const dir = path.join(UPLOAD_DIR, "epaper-jobs");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const safeName = sanitizePdfFileName(originalName);
  const diskName = `${crypto.randomUUID()}-${safeName}`;
  const absolutePath = path.join(dir, diskName);
  fs.writeFileSync(absolutePath, buffer);
  return path.relative(process.cwd(), absolutePath).replace(/\\/g, "/");
}

function buildValidatedGateOptions(raw: {
  includeSportPages?: unknown;
  editionDate?: unknown;
  publicationName?: unknown;
  subjectId?: unknown;
  trackName?: unknown;
}): CaGateOptions {
  const editionDate =
    typeof raw.editionDate === "string" ? raw.editionDate.trim() : "";
  if (editionDate && !isValidIsoDate(editionDate)) {
    throw new CaJobStoreError(
      "Invalid editionDate. Expected YYYY-MM-DD.",
      400,
      "INVALID_DATE"
    );
  }

  const publicationName =
    typeof raw.publicationName === "string" ? raw.publicationName.trim() : "";
  const subjectId =
    typeof raw.subjectId === "string" ? raw.subjectId.trim() : "";
  const trackName =
    typeof raw.trackName === "string" ? raw.trackName.trim() : "";

  const options: CaGateOptions = {
    includeSportPages: parseBooleanFlag(raw.includeSportPages),
  };
  if (editionDate) options.editionDate = editionDate;
  if (publicationName) options.publicationName = publicationName;
  if (subjectId) options.subjectId = subjectId;
  if (trackName) options.trackName = trackName;
  return options;
}

export async function GET(req: NextRequest) {
  try {
    try {
      await connection();
    } catch (err) {
      if (
        !(err instanceof Error && err.message.includes("outside a request scope"))
      ) {
        throw err;
      }
    }
    return await withUserScope(req, async ({ scope }) => {
      const userId = scope ?? LOCAL_GUEST_USER_ID;
      await reconcileExpiredJobLeases();
      const searchParams =
        req.nextUrl?.searchParams ?? new URL(req.url).searchParams;
      const subjectId = searchParams.get("subjectId")?.trim() || undefined;
      const jobs = await listCaIngestionJobs(userId, subjectId);
      return NextResponse.json({ jobs });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async ({ scope }) => {
      const userId = scope ?? LOCAL_GUEST_USER_ID;
      const contentType = (req.headers.get("content-type") || "").toLowerCase();

      let subjectId: string | null = null;
      let fileName = "epaper.pdf";
      let sourceFilePath: string | null = null;
      let storageRef: CaStorageRef | null = null;
      let pdfBuffer: Buffer | null = null;
      let storedRecordToGate: StoredPdfFileRecord | null = null;
      let gateOptions: CaGateOptions;

      if (contentType.includes("multipart/form-data")) {
        const parsed = await streamMultipartPdfUpload(
          req,
          async ({
            fileName: rawPartName,
            contentType: partMime,
            stream,
            fieldsSoFar,
          }) => {
            const earlySubjectId = (
              fieldsSoFar.subjectId ||
              fieldsSoFar.subject_id ||
              ""
            ).trim();
            if (earlySubjectId) {
              await assertSubjectOwnership(earlySubjectId, scope);
            }

            const rawName = (rawPartName || "epaper.pdf").trim();
            return uploadPdfStream({
              userId,
              subjectId: earlySubjectId || null,
              fileName: rawName,
              contentType: partMime,
              maxBytes: MAX_EPAPER_PDF_BYTES,
              stream,
            });
          }
        );

        if (!parsed.fileFound || !parsed.fileResult) {
          throw new CaJobStoreError(
            "A PDF file field named 'file' is required.",
            400,
            "MISSING_FILE"
          );
        }

        let uploadedRecord = parsed.fileResult.record;
        const fields = parsed.fields;

        const rawSubjectId = String(
          fields.subjectId ?? fields.subject_id ?? ""
        ).trim();
        if (rawSubjectId) {
          const db = await getDbClient();
          try {
            await assertSubjectOwnership(rawSubjectId, scope);
            if (uploadedRecord.subject_id !== rawSubjectId) {
              await db.execute(
                "UPDATE stored_pdf_files SET subject_id = ? WHERE id = ?",
                [rawSubjectId, uploadedRecord.id]
              );
              uploadedRecord = { ...uploadedRecord, subject_id: rawSubjectId };
            }
            subjectId = rawSubjectId;
          } catch (err) {
            await db.execute("DELETE FROM stored_pdf_files WHERE id = ?", [
              uploadedRecord.id,
            ]);
            if (uploadedRecord.driver === "local") {
              deleteLocalPdfQuietly(uploadedRecord.local_rel_path);
            }
            throw err;
          }
        }

        gateOptions = buildValidatedGateOptions({
          includeSportPages:
            fields.includeSportPages ?? fields.include_sport_pages,
          editionDate: fields.editionDate ?? fields.edition_date,
          publicationName: fields.publicationName ?? fields.publication_name,
          subjectId: subjectId ?? undefined,
          trackName: fields.trackName ?? fields.track_name,
        });

        fileName = uploadedRecord.file_name || "epaper.pdf";
        storageRef = toCaStorageRef(uploadedRecord);
        sourceFilePath =
          uploadedRecord.driver === "local"
            ? uploadedRecord.local_rel_path
            : null;
        storedRecordToGate = uploadedRecord;
      } else {
        let body: {
          subjectId?: unknown;
          pdfBase64?: unknown;
          fileName?: unknown;
          filePath?: unknown;
          storageFileId?: unknown;
          storageRef?: { storageFileId?: unknown } | null;
          options?: Record<string, unknown>;
          includeSportPages?: unknown;
          editionDate?: unknown;
          publicationName?: unknown;
          trackName?: unknown;
        };
        try {
          body = (await req.json()) as typeof body;
        } catch {
          throw new CaJobStoreError(
            "Invalid JSON request body.",
            400,
            "INVALID_JSON"
          );
        }

        const rawSubjectId =
          typeof body?.subjectId === "string" ? body.subjectId.trim() : "";
        if (rawSubjectId) {
          await assertSubjectOwnership(rawSubjectId, scope);
          subjectId = rawSubjectId;
        }

        const bodyOptions =
          body?.options && typeof body.options === "object" ? body.options : {};

        gateOptions = buildValidatedGateOptions({
          includeSportPages:
            bodyOptions.includeSportPages ?? body?.includeSportPages,
          editionDate: bodyOptions.editionDate ?? body?.editionDate,
          publicationName:
            bodyOptions.publicationName ?? body?.publicationName,
          subjectId:
            subjectId ??
            (typeof bodyOptions.subjectId === "string"
              ? bodyOptions.subjectId
              : undefined),
          trackName: bodyOptions.trackName ?? body?.trackName,
        });

        const rawStorageFileId =
          typeof body?.storageFileId === "string" && body.storageFileId.trim()
            ? body.storageFileId.trim()
            : typeof body?.storageRef?.storageFileId === "string" &&
                body.storageRef.storageFileId.trim()
              ? body.storageRef.storageFileId.trim()
              : "";
        const rawFilePath =
          typeof body?.filePath === "string" ? body.filePath.trim() : "";
        const rawBase64 =
          typeof body?.pdfBase64 === "string" ? body.pdfBase64.trim() : "";

        if (rawStorageFileId) {
          const record = await getStoredPdfFileById(rawStorageFileId);
          if (!record) {
            throw new CaJobStoreError(
              "Referenced stored PDF file was not found.",
              404,
              "FILE_NOT_FOUND"
            );
          }
          if (record.user_id !== userId) {
            throw new StorageError("Forbidden", 403, "FORBIDDEN");
          }
          fileName =
            typeof body?.fileName === "string" && body.fileName.trim()
              ? body.fileName.trim()
              : record.file_name;
          storageRef = toCaStorageRef(record);
          sourceFilePath =
            record.driver === "local" ? record.local_rel_path : null;
          storedRecordToGate = record;
        } else if (rawFilePath) {
          const resolvedPath = resolveAllowedPdfPath(rawFilePath);
          pdfBuffer = fs.readFileSync(resolvedPath);
          assertValidPdfBuffer(pdfBuffer);
          fileName =
            typeof body?.fileName === "string" && body.fileName.trim()
              ? body.fileName.trim()
              : path.basename(resolvedPath);
          sourceFilePath = path
            .relative(process.cwd(), resolvedPath)
            .replace(/\\/g, "/");
        } else if (rawBase64) {
          const cleanBase64 = rawBase64.replace(
            /^data:application\/pdf;base64,/i,
            ""
          );
          pdfBuffer = Buffer.from(cleanBase64, "base64");
          assertValidPdfBuffer(pdfBuffer);
          fileName =
            typeof body?.fileName === "string" && body.fileName.trim()
              ? body.fileName.trim()
              : "epaper.pdf";
          sourceFilePath = saveEpaperPdfUpload(fileName, pdfBuffer);
        } else {
          throw new CaJobStoreError(
            "Provide either a multipart 'file' upload, 'storageRef'/'storageFileId', 'pdfBase64', or an allowed 'filePath'.",
            400,
            "MISSING_PDF_SOURCE"
          );
        }
      }

      let gateResult: Awaited<ReturnType<typeof extractAndGateEpaperBuffer>>;
      try {
        if (storedRecordToGate) {
          const materialized = await materializePdfToTempFile(
            storedRecordToGate
          );
          try {
            const diskBytes = await fs.promises.readFile(materialized.filePath);
            assertValidPdfBuffer(diskBytes);
            gateResult = await extractAndGateEpaperBuffer(
              new Uint8Array(diskBytes),
              gateOptions
            );
          } finally {
            await materialized.cleanup();
          }
        } else {
          gateResult = await extractAndGateEpaperBuffer(
            new Uint8Array(pdfBuffer!),
            gateOptions
          );
        }
      } catch (err) {
        if (
          err instanceof CaJobStoreError ||
          err instanceof ReconsentRequiredError ||
          err instanceof DriveFileUnavailableError ||
          err instanceof StorageError
        ) {
          throw err;
        }
        const msg =
          err instanceof Error ? err.message : "Failed to parse e-paper PDF.";
        throw new CaJobStoreError(msg, 400, "PDF_GATE_FAILED");
      }

      const job = await createCaIngestionJob({
        userId,
        subjectId,
        fileName,
        sourceFilePath,
        storageRef,
        pageMap: gateResult.pageMap,
        options: gateOptions,
        gateMs: gateResult.gateMs,
      });

      return NextResponse.json(
        { job, pageMap: job.page_map },
        { status: 201 }
      );
    });
  } catch (err) {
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
    if (err instanceof DriveFileUnavailableError) {
      return NextResponse.json(
        {
          error: err.message,
          code: "DRIVE_FILE_UNAVAILABLE",
          reason: err.reason,
          reconnectUrl: DRIVE_RECONNECT_URL,
        },
        { status: err.status }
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
}
