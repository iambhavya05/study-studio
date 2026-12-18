import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertMaterialOwnership, withUserScope } from "@/lib/auth/guards";
import {
  YoutubeValidationError,
  createVideoBookmark,
  listVideoBookmarks,
} from "@/lib/youtube-store";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertMaterialOwnership(id, scope);
      const bookmarks = await listVideoBookmarks(id);
      return NextResponse.json({ bookmarks });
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
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertMaterialOwnership(id, scope);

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

    const rawTimestamp = body.timestampSec ?? body.timestamp_sec;
    if (
      typeof rawTimestamp !== "number" ||
      !Number.isFinite(rawTimestamp) ||
      rawTimestamp < 0
    ) {
      return NextResponse.json(
        { error: "timestampSec must be a finite number >= 0." },
        { status: 400 }
      );
    }

    const rawLabel = body.label;
    if (typeof rawLabel !== "string" || !rawLabel.trim()) {
      return NextResponse.json(
        { error: "Bookmark label must be a non-empty string." },
        { status: 400 }
      );
    }

    const rawChunkId = body.chunkId ?? body.chunk_id;
    if (
      rawChunkId !== undefined &&
      rawChunkId !== null &&
      typeof rawChunkId !== "string"
    ) {
      return NextResponse.json(
        { error: "chunkId must be a string or null." },
        { status: 400 }
      );
    }

    const rawNote = body.noteMarkdown ?? body.note_markdown;
    if (rawNote !== undefined && rawNote !== null && typeof rawNote !== "string") {
      return NextResponse.json(
        { error: "noteMarkdown must be a string." },
        { status: 400 }
      );
    }

    const bookmark = await createVideoBookmark({
      materialId: id,
      chunkId: rawChunkId ?? null,
      timestampSec: rawTimestamp,
      label: rawLabel.trim(),
      noteMarkdown: typeof rawNote === "string" ? rawNote : "",
    });

    if (!bookmark) {
      return NextResponse.json(
        { error: "Study material not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({ bookmark }, { status: 201 });
    });
  } catch (err) {
    if (err instanceof YoutubeValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 400);
  }
}
