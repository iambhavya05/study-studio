import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import {
  IntakeChunkError,
  deleteIntakeChunks,
  saveIntakeChunk,
} from "@/lib/exam/intake-chunk-store";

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

function isAllowedUploadFormat(fileName: string, mimeType: string): boolean {
  const ext = getExtension(fileName);
  const normMime = mimeType.split(";")[0].trim().toLowerCase();
  const isGeneric = !normMime || normMime === "application/octet-stream";

  const isPdf = normMime === "application/pdf" || (isGeneric && ext === "pdf");
  const isImage =
    ALLOWED_IMAGE_MIMES.has(normMime) ||
    (isGeneric && ALLOWED_IMAGE_EXTS.has(ext));

  return isPdf || isImage;
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async (ctx) => {
      const userId = ctx.scope ?? LOCAL_GUEST_USER_ID;
      const contentType = (req.headers.get("content-type") || "").toLowerCase();

      let uploadId = "";
      let chunkIndex = -1;
      let totalChunks = 0;
      let fileName = "upload.pdf";
      let mimeType = "application/pdf";
      let chunkBuffer: Buffer | null = null;

      if (contentType.includes("multipart/form-data")) {
        const formData = await req.formData();
        uploadId = String(formData.get("uploadId") ?? "").trim();
        chunkIndex = Number(formData.get("chunkIndex"));
        totalChunks = Number(formData.get("totalChunks"));
        fileName = String(formData.get("fileName") ?? "upload.pdf").trim() || "upload.pdf";
        mimeType =
          String(formData.get("mimeType") ?? "application/octet-stream").trim() ||
          "application/octet-stream";

        const rawChunk = formData.get("chunk") ?? formData.get("file");
        if (rawChunk instanceof Blob && rawChunk.size > 0) {
          chunkBuffer = Buffer.from(await rawChunk.arrayBuffer());
        }
      } else {
        const body = (await req.json().catch(() => null)) as {
          uploadId?: unknown;
          chunkIndex?: unknown;
          totalChunks?: unknown;
          fileName?: unknown;
          mimeType?: unknown;
          dataB64?: unknown;
        } | null;

        if (!body || typeof body !== "object") {
          return NextResponse.json(
            { error: "Invalid request body for chunk upload." },
            { status: 400 }
          );
        }

        uploadId = typeof body.uploadId === "string" ? body.uploadId.trim() : "";
        chunkIndex = Number(body.chunkIndex);
        totalChunks = Number(body.totalChunks);
        fileName =
          typeof body.fileName === "string" && body.fileName.trim()
            ? body.fileName.trim()
            : "upload.pdf";
        mimeType =
          typeof body.mimeType === "string" && body.mimeType.trim()
            ? body.mimeType.trim()
            : "application/octet-stream";

        if (typeof body.dataB64 === "string" && body.dataB64.trim()) {
          chunkBuffer = Buffer.from(body.dataB64.trim(), "base64");
        }
      }

      if (!isAllowedUploadFormat(fileName, mimeType)) {
        return NextResponse.json(
          {
            error:
              "Unsupported file format. Upload a PNG, JPG, WebP image or PDF.",
          },
          { status: 400 }
        );
      }

      if (!chunkBuffer || chunkBuffer.byteLength === 0) {
        return NextResponse.json(
          { error: "Chunk payload is empty." },
          { status: 400 }
        );
      }

      const saved = await saveIntakeChunk({
        userId,
        uploadId,
        chunkIndex,
        totalChunks,
        fileName,
        mimeType,
        chunkBuffer,
      });

      return NextResponse.json({
        ok: true,
        uploadId,
        chunkIndex,
        totalChunks,
        receivedBytes: saved.receivedBytes,
        existingBytes: saved.existingBytes,
      });
    });
  } catch (err) {
    if (err instanceof IntakeChunkError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 400);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    return await withUserScope(req, async (ctx) => {
      const userId = ctx.scope ?? LOCAL_GUEST_USER_ID;
      const uploadId =
        req.nextUrl.searchParams.get("uploadId")?.trim() ?? "";
      await deleteIntakeChunks(uploadId, userId);
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
