import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  deleteSubject,
  getSubject,
  listAnomaliesBySubject,
  listChunksBySubject,
  listNotesBySubject,
  listSourcesBySubject,
  updateSubject,
} from "@/lib/db";
import { listMaterialsBySubject } from "@/lib/materials/store";
import { listHighlights } from "@/lib/highlights/store";
import { isValidDomain } from "@/lib/domains";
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

  return NextResponse.json({
    subject,
    sources: listSourcesBySubject(id),
    chunks: listChunksBySubject(id),
    anomalies: listAnomaliesBySubject(id),
    notes: listNotesBySubject(id),
    materials: listMaterialsBySubject(id),
    highlights: listHighlights({ subjectId: id }),
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as {
      title?: string;
      objective?: string;
      domain_category?: string;
      active_chunk_id?: string | null;
    };

    if (
      body.domain_category !== undefined &&
      !isValidDomain(body.domain_category)
    ) {
      return NextResponse.json(
        { error: "Invalid domain category." },
        { status: 400 }
      );
    }

    const updated = updateSubject(id, {
      title: body.title,
      objective: body.objective,
      domain_category: body.domain_category,
      active_chunk_id: body.active_chunk_id,
    });
    if (!updated) {
      return NextResponse.json({ error: "Subject not found." }, { status: 404 });
    }
    return NextResponse.json({ subject: updated });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const ok = deleteSubject(id);
  if (!ok) {
    return NextResponse.json({ error: "Subject not found." }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
