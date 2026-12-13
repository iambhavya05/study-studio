import { NextRequest, NextResponse } from "next/server";
import { deleteNote, updateNote } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as { content_markdown?: string };
    const updated = updateNote(id, {
      content_markdown: body.content_markdown,
    });
    if (!updated) {
      return NextResponse.json({ error: "Note not found." }, { status: 404 });
    }
    return NextResponse.json({ note: updated });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const ok = deleteNote(id);
  if (!ok) {
    return NextResponse.json({ error: "Note not found." }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
