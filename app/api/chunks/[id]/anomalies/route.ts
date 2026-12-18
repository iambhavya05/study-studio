import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { createAnomaly, listAnomaliesByChunk } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { assertChunkOwnership, withUserScope } from "@/lib/auth/guards";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertChunkOwnership(id, scope);
      return NextResponse.json({ anomalies: await listAnomaliesByChunk(id) });
    });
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
    return await withUserScope(req, async ({ scope }) => {
      const chunk = await assertChunkOwnership(id, scope);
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

      const anomaly = await createAnomaly({
        subject_id: chunk.subject_id,
        chunk_id: id,
        quoted_text: quotedText,
        user_note: userNote,
      });
      return NextResponse.json({ anomaly }, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
