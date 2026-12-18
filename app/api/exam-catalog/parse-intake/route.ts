import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  assertTrackOwnership,
  withUserScope,
} from "@/lib/auth/guards";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import {
  MAX_INTAKE_FILE_BYTES,
  parseMultimodalIntake,
} from "@/lib/agents/multimodal-intake-parser";
import { buildFileTooLargeMessage } from "@/lib/exam/intake-constants";
import {
  IntakeChunkError,
  assembleAndDeleteIntakeChunks,
} from "@/lib/exam/intake-chunk-store";
import type { IntakeKind, IntakeSourceType } from "@/types/study-studio-v6-5";

const VALID_INTAKE_KINDS = new Set<IntakeKind>([
  "syllabus",
  "past_paper",
  "timetable",
  "notification",
]);

const VALID_SOURCE_TYPES = new Set<IntakeSourceType>([
  "image",
  "pdf",
  "url",
  "text",
]);

const ALLOWED_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp"]);
const ALLOWED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
]);

function getExtension(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() || "";
  const idx = base.lastIndexOf(".");
  if (idx <= 0 || idx === base.length - 1) return "";
  return base.slice(idx + 1).toLowerCase();
}

function parseOptionalStringArray(raw: unknown): string[] | undefined {
  if (Array.isArray(raw)) {
    return raw.filter(
      (x): x is string => typeof x === "string" && x.trim().length > 0
    );
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (x): x is string => typeof x === "string" && x.trim().length > 0
        );
      }
    } catch {
      return raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return undefined;
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async (ctx) => {
      const contentType = (req.headers.get("content-type") || "").toLowerCase();

      let trackId: string | null = null;
      let rawIntakeKind = "syllabus";
      let explicitSourceType: IntakeSourceType | null = null;
      let fileName: string | null = null;
      let mimeType: string | null = null;
      let base64Data: string | null = null;
      let pdfBuffer: Buffer | null = null;
      let sourceUrl: string | null = null;
      let rawText: string | null = null;
      let existingNodeTitles: string[] | undefined;
      let examName: string | null = null;
      let useAi: boolean | undefined;
      let persistUpload: boolean | undefined;

      if (contentType.includes("multipart/form-data")) {
        const formData = await req.formData();

        const rawTrackId = formData.get("trackId");
        trackId =
          typeof rawTrackId === "string" && rawTrackId.trim()
            ? rawTrackId.trim()
            : null;

        const formKind = formData.get("intakeKind");
        if (typeof formKind === "string" && formKind.trim()) {
          rawIntakeKind = formKind.trim();
        }

        const rawUrl = formData.get("sourceUrl");
        sourceUrl =
          typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : null;

        const formText = formData.get("rawText");
        rawText =
          typeof formText === "string" && formText.trim()
            ? formText.trim()
            : null;

        const rawExamName = formData.get("examName");
        examName =
          typeof rawExamName === "string" && rawExamName.trim()
            ? rawExamName.trim()
            : null;

        const rawUseAi = formData.get("useAi");
        if (typeof rawUseAi === "string") {
          if (rawUseAi === "false") useAi = false;
          else if (rawUseAi === "true") useAi = true;
        }

        const rawPersist = formData.get("persistUpload");
        if (typeof rawPersist === "string" && rawPersist === "false") {
          persistUpload = false;
        }

        existingNodeTitles = parseOptionalStringArray(
          formData.get("existingNodeTitles")
        );

        const file = formData.get("file");
        if (file instanceof File && file.size > 0) {
          fileName = file.name || "upload";
          if (file.size > MAX_INTAKE_FILE_BYTES) {
            return NextResponse.json(
              { error: buildFileTooLargeMessage(fileName, file.size) },
              { status: 413 }
            );
          }

          const ext = getExtension(fileName);
          const normMime = (file.type || "").split(";")[0].trim().toLowerCase();
          const isGeneric = !normMime || normMime === "application/octet-stream";

          const isPdf =
            normMime === "application/pdf" || (isGeneric && ext === "pdf");
          const isImage =
            ALLOWED_IMAGE_MIMES.has(normMime) ||
            (isGeneric && ALLOWED_IMAGE_EXTS.has(ext));

          if (!isPdf && !isImage) {
            return NextResponse.json(
              {
                error:
                  "Unsupported file format. Upload a PNG, JPG, WebP image or PDF.",
              },
              { status: 400 }
            );
          }

          const buffer = Buffer.from(await file.arrayBuffer());
          if (buffer.byteLength > MAX_INTAKE_FILE_BYTES) {
            return NextResponse.json(
              { error: buildFileTooLargeMessage(fileName, buffer.byteLength) },
              { status: 413 }
            );
          }

          if (isPdf) {
            explicitSourceType = "pdf";
            mimeType = "application/pdf";
            pdfBuffer = buffer;
          } else {
            explicitSourceType = "image";
            mimeType =
              normMime === "image/png" || ext === "png"
                ? "image/png"
                : normMime === "image/webp" || ext === "webp"
                  ? "image/webp"
                  : "image/jpeg";
            base64Data = buffer.toString("base64");
          }
        }
      } else {
        const rawBody = (await req.json().catch(() => null)) as {
          trackId?: unknown;
          intakeKind?: unknown;
          sourceType?: unknown;
          fileName?: unknown;
          mimeType?: unknown;
          base64Data?: unknown;
          stagedUploadId?: unknown;
          sourceUrl?: unknown;
          rawText?: unknown;
          existingNodeTitles?: unknown;
          examName?: unknown;
          useAi?: unknown;
          persistUpload?: unknown;
        } | null;

        if (!rawBody || typeof rawBody !== "object") {
          return NextResponse.json(
            { error: "Invalid JSON request body." },
            { status: 400 }
          );
        }

        trackId =
          typeof rawBody.trackId === "string" && rawBody.trackId.trim()
            ? rawBody.trackId.trim()
            : null;
        if (typeof rawBody.intakeKind === "string" && rawBody.intakeKind.trim()) {
          rawIntakeKind = rawBody.intakeKind.trim();
        }
        if (
          typeof rawBody.sourceType === "string" &&
          VALID_SOURCE_TYPES.has(rawBody.sourceType as IntakeSourceType)
        ) {
          explicitSourceType = rawBody.sourceType as IntakeSourceType;
        }
        fileName =
          typeof rawBody.fileName === "string" && rawBody.fileName.trim()
            ? rawBody.fileName.trim()
            : null;
        mimeType =
          typeof rawBody.mimeType === "string" && rawBody.mimeType.trim()
            ? rawBody.mimeType.trim()
            : null;
        base64Data =
          typeof rawBody.base64Data === "string" && rawBody.base64Data.trim()
            ? rawBody.base64Data.trim()
            : null;
        const stagedUploadId =
          typeof rawBody.stagedUploadId === "string" &&
          rawBody.stagedUploadId.trim()
            ? rawBody.stagedUploadId.trim()
            : null;
        sourceUrl =
          typeof rawBody.sourceUrl === "string" && rawBody.sourceUrl.trim()
            ? rawBody.sourceUrl.trim()
            : null;
        rawText =
          typeof rawBody.rawText === "string" && rawBody.rawText.trim()
            ? rawBody.rawText.trim()
            : null;
        examName =
          typeof rawBody.examName === "string" && rawBody.examName.trim()
            ? rawBody.examName.trim()
            : null;
        existingNodeTitles = parseOptionalStringArray(rawBody.existingNodeTitles);
        useAi =
          typeof rawBody.useAi === "boolean" ? rawBody.useAi : undefined;
        persistUpload =
          typeof rawBody.persistUpload === "boolean"
            ? rawBody.persistUpload
            : undefined;

        if (stagedUploadId) {
          const assembled = await assembleAndDeleteIntakeChunks(
            stagedUploadId,
            ctx.scope ?? LOCAL_GUEST_USER_ID
          );
          fileName = fileName || assembled.fileName;
          const resolvedMime = (mimeType || assembled.mimeType || "")
            .split(";")[0]
            .trim()
            .toLowerCase();
          const ext = getExtension(fileName);
          const isGeneric =
            !resolvedMime || resolvedMime === "application/octet-stream";
          const isPdf =
            resolvedMime === "application/pdf" || (isGeneric && ext === "pdf");
          const isImage =
            ALLOWED_IMAGE_MIMES.has(resolvedMime) ||
            (isGeneric && ALLOWED_IMAGE_EXTS.has(ext));

          if (!isPdf && !isImage) {
            return NextResponse.json(
              {
                error:
                  "Unsupported file format. Upload a PNG, JPG, WebP image or PDF.",
              },
              { status: 400 }
            );
          }

          if (isPdf) {
            explicitSourceType = "pdf";
            mimeType = "application/pdf";
            pdfBuffer = assembled.buffer;
          } else {
            explicitSourceType = "image";
            mimeType =
              resolvedMime === "image/png" || ext === "png"
                ? "image/png"
                : resolvedMime === "image/webp" || ext === "webp"
                  ? "image/webp"
                  : "image/jpeg";
            base64Data = assembled.buffer.toString("base64");
          }
        } else if (base64Data) {
          const cleanB64 = base64Data.replace(/^data:[^;]+;base64,/i, "");
          const decodedBytes = Buffer.byteLength(cleanB64, "base64");
          if (decodedBytes > MAX_INTAKE_FILE_BYTES) {
            return NextResponse.json(
              {
                error: buildFileTooLargeMessage(
                  fileName || "upload",
                  decodedBytes
                ),
              },
              { status: 413 }
            );
          }
        }
      }

      if (!VALID_INTAKE_KINDS.has(rawIntakeKind as IntakeKind)) {
        return NextResponse.json(
          {
            error:
              "Invalid intakeKind. Expected 'syllabus', 'past_paper', 'timetable', or 'notification'.",
          },
          { status: 400 }
        );
      }
      const intakeKind = rawIntakeKind as IntakeKind;

      if (trackId) {
        await assertTrackOwnership(trackId, ctx.scope ?? LOCAL_GUEST_USER_ID);
      }

      let sourceType: IntakeSourceType | null = explicitSourceType;
      if (!sourceType) {
        if (pdfBuffer) {
          sourceType = "pdf";
        } else if (base64Data) {
          const isPdf =
            mimeType?.toLowerCase() === "application/pdf" ||
            (fileName ? getExtension(fileName) === "pdf" : false) ||
            base64Data.toLowerCase().startsWith("data:application/pdf");
          sourceType = isPdf ? "pdf" : "image";
        } else if (sourceUrl) {
          sourceType = "url";
        } else if (rawText) {
          sourceType = "text";
        }
      }

      if (!sourceType) {
        return NextResponse.json(
          {
            error:
              "Provide an uploaded file (PNG/JPG/WebP/PDF), base64Data, sourceUrl, or rawText.",
          },
          { status: 400 }
        );
      }

      const result = await parseMultimodalIntake({
        trackId,
        intakeKind,
        sourceType,
        fileName,
        mimeType,
        base64Data,
        pdfBuffer,
        sourceUrl,
        rawText,
        existingNodeTitles,
        examName,
        useAi,
        persistUpload,
      });

      return NextResponse.json({ result });
    });
  } catch (err) {
    if (err instanceof IntakeChunkError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 400);
  }
}
