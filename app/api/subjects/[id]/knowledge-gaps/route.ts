import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import {
  listSubjectKnowledgeGaps,
  recomputeSubjectKnowledgeGaps,
  updateKnowledgeGapStatus,
} from "@/lib/analytics/knowledge-gaps";
import type { KnowledgeGap, KnowledgeGapStatus } from "@/types/study-studio-v5";

function summarizeCounts(gaps: KnowledgeGap[]) {
  let active = 0;
  let resolved = 0;
  for (const gap of gaps) {
    if (gap.status === "resolved") resolved += 1;
    else active += 1;
  }
  return { active, resolved, total: gaps.length };
}

function isValidStatus(value: unknown): value is KnowledgeGapStatus {
  return value === "open" || value === "practicing" || value === "resolved";
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  try {
    const { id } = await context.params;
    return await withSubjectAccess(req, id, async ({ user }) => {
      const recomputeParam = req.nextUrl.searchParams.get("recompute");
      const allGaps =
        recomputeParam === "true" || recomputeParam === "1"
          ? await recomputeSubjectKnowledgeGaps(id, user.id)
          : await listSubjectKnowledgeGaps(id, user.id);

      const statusParam = req.nextUrl.searchParams.get("status");
      let gaps = allGaps;
      if (statusParam === "active") {
        gaps = allGaps.filter((g) => g.status !== "resolved");
      } else if (isValidStatus(statusParam)) {
        gaps = allGaps.filter((g) => g.status === statusParam);
      }

      return NextResponse.json({
        gaps,
        counts: summarizeCounts(allGaps),
      });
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
    return await withSubjectAccess(req, id, async ({ user }) => {
      const gaps = await recomputeSubjectKnowledgeGaps(id, user.id);
      return NextResponse.json({
        gaps,
        counts: summarizeCounts(gaps),
      });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withSubjectAccess(req, id, async ({ user }) => {
      const body = (await req.json()) as Record<string, unknown>;
      const gapId = String(body.gapId ?? body.gap_id ?? "").trim();
      const status = body.status;

      if (!gapId) {
        return NextResponse.json(
          { error: "gapId is required." },
          { status: 400 }
        );
      }
      if (!isValidStatus(status)) {
        return NextResponse.json(
          { error: "status must be 'open', 'practicing', or 'resolved'." },
          { status: 400 }
        );
      }

      const updated = await updateKnowledgeGapStatus({
        gapId,
        userId: user.id,
        status,
        subjectId: id,
      });

      if (!updated) {
        return NextResponse.json(
          { error: "Knowledge gap not found." },
          { status: 404 }
        );
      }

      return NextResponse.json({ gap: updated });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
