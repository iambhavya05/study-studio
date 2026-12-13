import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { getSubject } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import {
  HighlightNotFoundError,
  HighlightValidationError,
  createHighlight,
  isValidVibgyorColor,
  listHighlights,
} from "@/lib/highlights/store";
import type { VibgyorColor } from "@/types/study-studio-v4";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  try {
    const { id } = await context.params;
    const subject = getSubject(id);
    if (!subject) {
      return NextResponse.json(
        { error: "Subject not found." },
        { status: 404 }
      );
    }

    const chunkId = req.nextUrl.searchParams.get("chunkId") || undefined;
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

    const highlights = listHighlights({
      subjectId: id,
      chunkId,
      color,
    });
    return NextResponse.json({ highlights });
  } catch (err) {
    if (err instanceof HighlightValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 500);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const subject = getSubject(id);
    if (!subject) {
      return NextResponse.json(
        { error: "Subject not found." },
        { status: 404 }
      );
    }

    const body = (await req.json()) as Record<string, unknown>;
    const highlight = createHighlight({
      subject_id: id,
      chunk_id: (body.chunk_id ?? body.chunkId) as string,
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
