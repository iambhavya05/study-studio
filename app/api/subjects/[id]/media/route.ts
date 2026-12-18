import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { getChunk } from "@/lib/db";
import { withSubjectAccess } from "@/lib/auth/guards";
import {
  UploadValidationError,
  validateImageUpload,
} from "@/lib/ingestion/extractors";
import { getMaterial } from "@/lib/materials/store";
import {
  detectMimeTypeFromMagic,
  isValidMediaOriginType,
  listMediaAssetsBySubject,
  saveMediaAssetBuffer,
} from "@/lib/media/store";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async () => {
      const search = req.nextUrl.searchParams;
      const materialId = search.get("materialId")?.trim() || undefined;
      const chunkId = search.get("chunkId")?.trim() || undefined;
      const rawOrigin = search.get("originType")?.trim() || undefined;

      if (rawOrigin && !isValidMediaOriginType(rawOrigin)) {
        return NextResponse.json(
          { error: "Invalid originType filter." },
          { status: 400 }
        );
      }

      const assets = await listMediaAssetsBySubject(subjectId, {
        materialId,
        chunkId,
        originType: rawOrigin as
          | Parameters<typeof listMediaAssetsBySubject>[1] extends infer F
            ? F extends { originType?: infer O }
              ? O
              : never
            : never,
      });

      return NextResponse.json({ assets });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async () => {

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return NextResponse.json(
        { error: "Request body must be multipart/form-data." },
        { status: 400 }
      );
    }

    const fileEntry = formData.get("file");
    if (!(fileEntry instanceof File)) {
      return NextResponse.json(
        { error: "An image file field ('file') is required." },
        { status: 400 }
      );
    }

    const validated = validateImageUpload(fileEntry);
    const buffer = Buffer.from(await fileEntry.arrayBuffer());
    if (buffer.length === 0) {
      return NextResponse.json(
        { error: "Uploaded image file is empty." },
        { status: 400 }
      );
    }

    const detectedMime = detectMimeTypeFromMagic(buffer);
    if (!detectedMime) {
      return NextResponse.json(
        { error: "Uploaded file content is not a valid supported image." },
        { status: 400 }
      );
    }

    const rawChunkId = formData.get("chunkId");
    const chunkId =
      typeof rawChunkId === "string" && rawChunkId.trim()
        ? rawChunkId.trim()
        : null;
    if (chunkId) {
      const chunk = await getChunk(chunkId);
      if (!chunk || chunk.subject_id !== subjectId) {
        return NextResponse.json(
          { error: "Chunk does not belong to this subject." },
          { status: 400 }
        );
      }
    }

    const rawMaterialId = formData.get("materialId");
    const materialId =
      typeof rawMaterialId === "string" && rawMaterialId.trim()
        ? rawMaterialId.trim()
        : null;
    if (materialId) {
      const material = await getMaterial(materialId);
      if (!material || material.subject_id !== subjectId) {
        return NextResponse.json(
          { error: "Material does not belong to this subject." },
          { status: 400 }
        );
      }
    }

    const rawCaption = formData.get("caption");
    const caption =
      typeof rawCaption === "string" && rawCaption.trim()
        ? rawCaption.trim()
        : fileEntry.name;

    const rawAltText = formData.get("altText");
    const altText =
      typeof rawAltText === "string" && rawAltText.trim()
        ? rawAltText.trim()
        : caption;

    const asset = await saveMediaAssetBuffer({
      subjectId,
      materialId,
      chunkId,
      originType: "user_upload",
      buffer,
      mimeType: detectedMime || validated.mimeType,
      caption,
      altText,
    });

    return NextResponse.json({ asset }, { status: 201 });
    });
  } catch (err) {
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 500);
  }
}
