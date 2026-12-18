import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import { computeCutoffRoiSummary } from "@/lib/exam/cutoff-roi";
import { evaluateCriticalRisks } from "@/lib/exam/effort-ledger";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const focusStageId =
        req.nextUrl.searchParams.get("focusStageId")?.trim() || null;
      const asOfDate =
        req.nextUrl.searchParams.get("asOfDate")?.trim() || undefined;

      const summary = await computeCutoffRoiSummary(id, {
        focusStageId,
        asOfDate,
      });
      const criticalRisks = await evaluateCriticalRisks(id, { asOfDate });

      return NextResponse.json({ summary, criticalRisks });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
