import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { createNote, listNotesBySubject } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withSubjectAccess(req, id, async () =>
      NextResponse.json({ notes: await listNotesBySubject(id) })
    );
  } catch (err) {
    return errorResponse(err, 401);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withSubjectAccess(req, id, async () => {
      const body = (await req.json()) as { content_markdown?: string };
      const note = await createNote({
        subject_id: id,
        chunk_id: null,
        note_type: "manual",
        content_markdown: body.content_markdown ?? "",
      });
      return NextResponse.json({ note }, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
