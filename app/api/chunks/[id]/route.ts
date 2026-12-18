import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  listAnomaliesByChunk,
  listDoubtsByChunk,
  listExplanationsByChunk,
  listNotesByChunk,
  listVisualExplanationsByChunk,
  updateChunk,
} from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { assertChunkOwnership, withUserScope } from "@/lib/auth/guards";
import type { ChunkStatus } from "@/lib/types";

const VALID_STATUSES: ChunkStatus[] = [
  "unopened",
  "in_progress",
  "supposedly_consumed",
  "needs_review",
  "verified",
];

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const chunk = await assertChunkOwnership(id, scope);
      const [explanations, doubts, anomalies, notes, visuals] =
        await Promise.all([
          listExplanationsByChunk(id),
          listDoubtsByChunk(id),
          listAnomaliesByChunk(id),
          listNotesByChunk(id),
          listVisualExplanationsByChunk(id),
        ]);
      return NextResponse.json({
        chunk,
        explanations,
        doubts,
        anomalies,
        notes,
        visuals,
      });
    });
  } catch (err) {
    return errorResponse(err, 401);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertChunkOwnership(id, scope);
      const body = (await req.json()) as {
      chapter_title?: string;
      topic_title?: string;
      content_markdown?: string;
      status?: ChunkStatus;
      scroll_progress?: number;
      setAsActive?: boolean;
    };

    if (body.status !== undefined && !VALID_STATUSES.includes(body.status)) {
      return NextResponse.json(
        { error: "Invalid chunk status." },
        { status: 400 }
      );
    }

    if (
      body.scroll_progress !== undefined &&
      (typeof body.scroll_progress !== "number" ||
        !Number.isFinite(body.scroll_progress) ||
        body.scroll_progress < 0 ||
        body.scroll_progress > 1)
    ) {
      return NextResponse.json(
        { error: "scroll_progress must be a finite number between 0 and 1." },
        { status: 400 }
      );
    }

    if (
      (body.chapter_title !== undefined && typeof body.chapter_title !== "string") ||
      (body.topic_title !== undefined && typeof body.topic_title !== "string") ||
      (body.content_markdown !== undefined &&
        typeof body.content_markdown !== "string") ||
      (body.setAsActive !== undefined && typeof body.setAsActive !== "boolean")
    ) {
      return NextResponse.json(
        { error: "Invalid field type in chunk update payload." },
        { status: 400 }
      );
    }

    const updated = await updateChunk(id, {
      chapter_title: body.chapter_title,
      topic_title: body.topic_title,
      content_markdown: body.content_markdown,
      status: body.status,
      scroll_progress: body.scroll_progress,
      setAsActive: body.setAsActive,
    });
    if (!updated) {
      return NextResponse.json({ error: "Chunk not found." }, { status: 404 });
    }
    return NextResponse.json({ chunk: updated });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
