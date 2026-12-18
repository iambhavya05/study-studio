import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import {
  getEffortToYieldReport,
  listEffortLedgerEvents,
  recordEffortLedgerEvent,
} from "@/lib/exam/effort-ledger";
import type { EffortBucket } from "@/types/study-studio-v6-6";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const limitParam = Number(req.nextUrl.searchParams.get("limit"));
      const limit =
        Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 50;

      const report = await getEffortToYieldReport(id);
      const events = await listEffortLedgerEvents(id, limit);

      return NextResponse.json({
        ...report,
        report,
        events,
      });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const body = (await req.json()) as {
        syllabusNodeId?: string | null;
        syllabus_node_id?: string | null;
        cadenceBlockId?: string | null;
        cadence_block_id?: string | null;
        effortBucket?: EffortBucket;
        effort_bucket?: EffortBucket;
        activeSeconds?: number;
        active_seconds?: number;
        questionsAttempted?: number;
        questions_attempted?: number;
        avgSecPerQ?: number | null;
        avg_sec_per_q?: number | null;
        examBenchmarkSecPerQ?: number | null;
        exam_benchmark_sec_per_q?: number | null;
        recordedAt?: string;
      };

      const event = await recordEffortLedgerEvent({
        trackId: id,
        syllabusNodeId:
          body.syllabusNodeId !== undefined
            ? body.syllabusNodeId
            : body.syllabus_node_id,
        cadenceBlockId:
          body.cadenceBlockId !== undefined
            ? body.cadenceBlockId
            : body.cadence_block_id,
        effortBucket: (body.effortBucket ?? body.effort_bucket) as EffortBucket,
        activeSeconds: Number(body.activeSeconds ?? body.active_seconds ?? 0),
        questionsAttempted:
          body.questionsAttempted !== undefined
            ? body.questionsAttempted
            : body.questions_attempted,
        avgSecPerQ:
          body.avgSecPerQ !== undefined ? body.avgSecPerQ : body.avg_sec_per_q,
        examBenchmarkSecPerQ:
          body.examBenchmarkSecPerQ !== undefined
            ? body.examBenchmarkSecPerQ
            : body.exam_benchmark_sec_per_q,
        recordedAt: body.recordedAt,
      });

      const report = await getEffortToYieldReport(id);
      return NextResponse.json({ event, report }, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
