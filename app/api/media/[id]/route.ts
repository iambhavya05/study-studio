import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { getChunk } from "@/lib/db";
import { assertMediaAssetOwnership, withUserScope } from "@/lib/auth/guards";
import {
  deleteMediaAsset,
  getMediaAsset,
  updateMediaAsset,
} from "@/lib/media/store";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertMediaAssetOwnership(id, scope);
      const asset = await getMediaAsset(id);
      if (!asset) {
        return NextResponse.json(
          { error: "Media asset not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({ asset });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertMediaAssetOwnership(id, scope);
      const existing = await getMediaAsset(id);
      if (!existing) {
        return NextResponse.json(
          { error: "Media asset not found." },
          { status: 404 }
        );
      }

    let body: Record<string, unknown>;
    try {
      const parsed = (await req.json()) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json(
          { error: "Request body must be a JSON object." },
          { status: 400 }
        );
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const patch: {
      caption?: string;
      alt_text?: string;
      chunk_id?: string | null;
    } = {};

    if (body.caption !== undefined) {
      if (typeof body.caption !== "string") {
        return NextResponse.json(
          { error: "caption must be a string." },
          { status: 400 }
        );
      }
      patch.caption = body.caption;
    }

    const rawAltText = body.alt_text ?? body.altText;
    if (rawAltText !== undefined) {
      if (typeof rawAltText !== "string") {
        return NextResponse.json(
          { error: "alt_text must be a string." },
          { status: 400 }
        );
      }
      patch.alt_text = rawAltText;
    }

    const rawChunkId =
      body.chunk_id !== undefined ? body.chunk_id : body.chunkId;
    if (rawChunkId !== undefined) {
      if (rawChunkId !== null && typeof rawChunkId !== "string") {
        return NextResponse.json(
          { error: "chunk_id must be a string or null." },
          { status: 400 }
        );
      }
      if (typeof rawChunkId === "string" && rawChunkId.trim()) {
        const chunk = await getChunk(rawChunkId.trim());
        if (!chunk || chunk.subject_id !== existing.subject_id) {
          return NextResponse.json(
            { error: "chunk_id does not belong to this asset's subject." },
            { status: 400 }
          );
        }
        patch.chunk_id = chunk.id;
      } else {
        patch.chunk_id = null;
      }
    }

    const asset = await updateMediaAsset(id, patch);
    if (!asset) {
      return NextResponse.json(
        { error: "Media asset not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({ asset });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertMediaAssetOwnership(id, scope);
      const deleted = await deleteMediaAsset(id);
      if (!deleted) {
        return NextResponse.json(
          { error: "Media asset not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({ deleted: true, id }, { status: 200 });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
