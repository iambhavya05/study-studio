import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { EntityNotFoundError, withTrackAccess } from "@/lib/auth/guards";
import {
  CorrectiveActionError,
  getCorrectiveActionById,
  listTrackCorrectiveActions,
  openCorrectiveActionFromAutopsy,
  updateCorrectiveActionStatus,
} from "@/lib/exam/corrective-actions";
import type {
  CorrectiveActionRemediationPlan,
  CorrectiveActionStatus,
  ErrorBucket,
} from "@/types/study-studio-v6-7";

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const statusParam = req.nextUrl.searchParams.get("status")?.trim() as
        | CorrectiveActionStatus
        | "all"
        | undefined;
      const bucketParam = (
        req.nextUrl.searchParams.get("errorBucket") ??
        req.nextUrl.searchParams.get("error_bucket")
      )?.trim() as ErrorBucket | "all" | undefined;

      const actions = await listTrackCorrectiveActions(id, {
        status: statusParam || "all",
        errorBucket: bucketParam || "all",
      });

      const allActions =
        statusParam && statusParam !== "all"
          ? await listTrackCorrectiveActions(id, {
              status: "all",
              errorBucket: "all",
            })
          : actions;

      const counts = {
        total: allActions.length,
        open: allActions.filter((a) => a.status === "open").length,
        inProgress: allActions.filter((a) => a.status === "in_progress").length,
        awaitingVerification: allActions.filter(
          (a) => a.status === "awaiting_verification"
        ).length,
        verifiedClosed: allActions.filter((a) => a.status === "verified_closed")
          .length,
      };

      return NextResponse.json({ actions, counts });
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
      const body = (await req.json().catch(() => ({}))) as {
        stageId?: string | null;
        stage_id?: string | null;
        syllabusNodeId?: string | null;
        syllabus_node_id?: string | null;
        sourceAttemptId?: string | null;
        source_attempt_id?: string | null;
        errorBucket?: ErrorBucket;
        error_bucket?: ErrorBucket;
        rootCauseNote?: string;
        root_cause_note?: string;
        remediationPlan?: unknown;
        remediation_plan?: unknown;
        deadlineDate?: string | null;
        deadline_date?: string | null;
      };

      const rawPlan = body.remediationPlan ?? body.remediation_plan;
      const remediationPlan = isPlainRecord(rawPlan)
        ? (rawPlan as Partial<CorrectiveActionRemediationPlan>)
        : undefined;

      const action = await openCorrectiveActionFromAutopsy({
        trackId: id,
        stageId:
          body.stageId !== undefined ? body.stageId : body.stage_id,
        syllabusNodeId:
          body.syllabusNodeId !== undefined
            ? body.syllabusNodeId
            : body.syllabus_node_id,
        sourceAttemptId:
          body.sourceAttemptId !== undefined
            ? body.sourceAttemptId
            : body.source_attempt_id,
        errorBucket: (body.errorBucket ?? body.error_bucket) as ErrorBucket,
        rootCauseNote: String(
          body.rootCauseNote ?? body.root_cause_note ?? ""
        ),
        remediationPlan,
        deadlineDate:
          body.deadlineDate !== undefined
            ? body.deadlineDate
            : body.deadline_date,
      });

      return NextResponse.json({ action }, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const body = (await req.json().catch(() => ({}))) as {
        actionId?: string;
        id?: string;
        status?: string;
      };

      const actionId = (body.actionId || body.id || "").trim();
      if (!actionId) {
        throw new CorrectiveActionError(
          "actionId is required.",
          400,
          "MISSING_ACTION_ID"
        );
      }

      const existing = await getCorrectiveActionById(actionId);
      if (!existing || existing.track_id !== id) {
        throw new EntityNotFoundError(
          "Corrective action not found for this track."
        );
      }

      const action = await updateCorrectiveActionStatus(
        actionId,
        body.status as Exclude<CorrectiveActionStatus, "verified_closed">
      );

      return NextResponse.json({ action });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
