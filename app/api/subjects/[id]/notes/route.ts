import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { createNote, getSubject, listNotesBySubject } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  const { id } = await context.params;
  const subject = getSubject(id);
  if (!subject) {
    return NextResponse.json({ error: "Subject not found." }, { status: 404 });
  }
  return NextResponse.json({ notes: listNotesBySubject(id) });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const subject = getSubject(id);
    if (!subject) {
      return NextResponse.json({ error: "Subject not found." }, { status: 404 });
    }
    const body = (await req.json()) as { content_markdown?: string };
    const note = createNote({
      subject_id: id,
      chunk_id: null,
      note_type: "manual",
      content_markdown: body.content_markdown ?? "",
    });
    return NextResponse.json({ note }, { status: 201 });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
