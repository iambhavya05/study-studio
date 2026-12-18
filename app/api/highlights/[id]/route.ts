import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertHighlightOwnership, withUserScope } from "@/lib/auth/guards";
import {
  HighlightValidationError,
  deleteHighlight,
  updateHighlight,
} from "@/lib/highlights/store";
import type { VibgyorColor } from "@/types/study-studio-v4";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertHighlightOwnership(id, scope);
      const body = (await req.json()) as {
        color?: VibgyorColor;
        note?: string | null;
      };

      if (body.color === undefined && body.note === undefined) {
        return NextResponse.json(
          { error: "Provide at least one of 'color' or 'note' to update." },
          { status: 400 }
        );
      }

      const updated = await updateHighlight(id, {
        color: body.color,
        note: body.note,
      });
      if (!updated) {
        return NextResponse.json(
          { error: "Highlight not found." },
          { status: 404 }
        );
      }

      return NextResponse.json({ highlight: updated });
    });
  } catch (err) {
    if (err instanceof HighlightValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertHighlightOwnership(id, scope);
      const ok = await deleteHighlight(id);
      if (!ok) {
        return NextResponse.json(
          { error: "Highlight not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
