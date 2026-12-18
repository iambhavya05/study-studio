import { NextRequest, NextResponse } from "next/server";
import { deleteNote, updateNote } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { assertNoteOwnership, withUserScope } from "@/lib/auth/guards";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertNoteOwnership(id, scope);
      const body = (await req.json()) as { content_markdown?: string };
      const updated = await updateNote(id, {
        content_markdown: body.content_markdown,
      });
      if (!updated) {
        return NextResponse.json({ error: "Note not found." }, { status: 404 });
      }
      return NextResponse.json({ note: updated });
    });
  } catch (err) {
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
      await assertNoteOwnership(id, scope);
      const ok = await deleteNote(id);
      if (!ok) {
        return NextResponse.json({ error: "Note not found." }, { status: 404 });
      }
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
