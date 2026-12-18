import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertChunkOwnership, withUserScope } from "@/lib/auth/guards";
import {
  listChunkDwellSegments,
  upsertChunkDwellSegments,
  type DwellSegmentDeltaInput,
} from "@/lib/analytics/knowledge-gaps";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ user, scope }) => {
      await assertChunkOwnership(id, scope);
      const segments = await listChunkDwellSegments(id, user.id);
      return NextResponse.json({ chunkId: id, segments });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ user, scope }) => {
      const chunk = await assertChunkOwnership(id, scope);

      const rawText = await req.text();
      let parsedBody: unknown;
      try {
        parsedBody = rawText ? JSON.parse(rawText) : {};
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON payload." },
          { status: 400 }
        );
      }

      if (
        !parsedBody ||
        typeof parsedBody !== "object" ||
        !Array.isArray((parsedBody as { segments?: unknown }).segments)
      ) {
        return NextResponse.json(
          { error: "Body must contain a 'segments' array." },
          { status: 400 }
        );
      }

      const rawSegments = (parsedBody as { segments: unknown[] }).segments;
      if (rawSegments.length > 250) {
        return NextResponse.json(
          { error: "Too many dwell segments in a single batch." },
          { status: 400 }
        );
      }

      const normalized: DwellSegmentDeltaInput[] = [];
      for (const item of rawSegments) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const blockIndex = Number(rec.block_index ?? rec.blockIndex);
        if (!Number.isInteger(blockIndex) || blockIndex < 0) continue;

        normalized.push({
          block_index: blockIndex,
          block_hash: String(rec.block_hash ?? rec.blockHash ?? ""),
          block_excerpt: String(rec.block_excerpt ?? rec.blockExcerpt ?? ""),
          dwell_ms_delta: Number(rec.dwell_ms_delta ?? rec.dwellMsDelta ?? 0),
          revisit_delta: Number(rec.revisit_delta ?? rec.revisitDelta ?? 0),
        });
      }

      const segments = await upsertChunkDwellSegments({
        userId: user.id,
        subjectId: chunk.subject_id,
        chunkId: id,
        segments: normalized,
      });

      return NextResponse.json({ chunkId: id, segments });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
