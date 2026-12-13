import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { createAnomaly, getChunk, listAnomaliesByChunk } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  const { id } = await context.params;
  const chunk = getChunk(id);
  if (!chunk) {
    return NextResponse.json({ error: "Chunk not found." }, { status: 404 });
  }
  return NextResponse.json({ anomalies: listAnomaliesByChunk(id) });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const chunk = getChunk(id);
    if (!chunk) {
      return NextResponse.json({ error: "Chunk not found." }, { status: 404 });
    }
    const body = (await req.json()) as {
      quoted_text?: string;
      user_note?: string;
    };
    const quotedText = (body.quoted_text || "").trim();
    const userNote = (body.user_note || "").trim();
    if (!quotedText || !userNote) {
      return NextResponse.json(
        { error: "Both quoted passage and anomaly note are required." },
        { status: 400 }
      );
    }

    const anomaly = createAnomaly({
      subject_id: chunk.subject_id,
      chunk_id: id,
      quoted_text: quotedText,
      user_note: userNote,
    });
    return NextResponse.json({ anomaly }, { status: 201 });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
