import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  assertChunkOwnership,
  assertSubjectOwnership,
  withUserScope,
} from "@/lib/auth/guards";
import {
  HighlightNotFoundError,
  HighlightValidationError,
  createHighlight,
  isValidVibgyorColor,
  listHighlights,
} from "@/lib/highlights/store";
import type { VibgyorColor } from "@/types/study-studio-v4";

export async function GET(req: NextRequest) {
  await connection();
  try {
    return await withUserScope(req, async ({ scope }) => {
      const subjectId = req.nextUrl.searchParams.get("subjectId") || undefined;
      const chunkId = req.nextUrl.searchParams.get("chunkId") || undefined;
      if (subjectId) {
        await assertSubjectOwnership(subjectId, scope);
      }
      if (chunkId) {
        await assertChunkOwnership(chunkId, scope);
      }
      if (!subjectId && !chunkId) {
        return NextResponse.json(
          { error: "subjectId or chunkId is required." },
          { status: 400 }
        );
      }
      const rawColor = req.nextUrl.searchParams.get("color");

      let color: VibgyorColor | undefined;
      if (rawColor) {
        if (!isValidVibgyorColor(rawColor)) {
          return NextResponse.json(
            { error: `Invalid highlight color "${rawColor}".` },
            { status: 400 }
          );
        }
        color = rawColor;
      }

      const highlights = await listHighlights({
        subjectId,
        chunkId,
        color,
      });
      return NextResponse.json({ highlights });
    });
  } catch (err) {
    if (err instanceof HighlightValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async ({ scope }) => {
      const body = (await req.json()) as Record<string, unknown>;
      const targetChunkId = (body.chunk_id ?? body.chunkId) as string;
      const chunk = await assertChunkOwnership(targetChunkId, scope);
      const requestedSubject = (body.subject_id ?? body.subjectId) as
        | string
        | undefined;
      if (requestedSubject) {
        await assertSubjectOwnership(requestedSubject, scope);
      }
      const highlight = await createHighlight({
        subject_id: requestedSubject ?? chunk.subject_id,
        chunk_id: targetChunkId,
      color: body.color as VibgyorColor,
      exact_text: (body.exact_text ?? body.exactText) as string,
      prefix_context: (body.prefix_context ?? body.prefixContext ?? null) as
        | string
        | null,
      suffix_context: (body.suffix_context ?? body.suffixContext ?? null) as
        | string
        | null,
      start_offset: (body.start_offset ?? body.startOffset) as number,
      end_offset: (body.end_offset ?? body.endOffset) as number,
      note: (body.note ?? null) as string | null,
    });

    return NextResponse.json({ highlight }, { status: 201 });
    });
  } catch (err) {
    if (err instanceof HighlightNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof HighlightValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 400);
  }
}
