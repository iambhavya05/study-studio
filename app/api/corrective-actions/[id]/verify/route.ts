import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  assertTrackOwnership,
  EntityNotFoundError,
  withUserScope,
} from "@/lib/auth/guards";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import {
  CorrectiveActionError,
  getCorrectiveActionById,
  verifyAndCloseCorrectiveAction,
} from "@/lib/exam/corrective-actions";
import type { MaturityLevel } from "@/types/study-studio-v6-5";

function toOptionalNumber(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const existing = await getCorrectiveActionById(id);
      if (!existing) {
        throw new EntityNotFoundError("Corrective action not found.");
      }
      await assertTrackOwnership(existing.track_id, scope ?? LOCAL_GUEST_USER_ID);

      const body = (await req.json().catch(() => ({}))) as {
        verificationEvidenceId?: unknown;
        verification_evidence_id?: unknown;
        evidenceType?: unknown;
        evidence_type?: unknown;
        accuracyPercent?: unknown;
        accuracy_percent?: unknown;
        totalQuestions?: unknown;
        total_questions?: unknown;
        stageId?: unknown;
        stage_id?: unknown;
        promotedMaturityLevel?: unknown;
        promoted_maturity_level?: unknown;
        notes?: unknown;
      };

      const verificationEvidenceId = String(
        body.verificationEvidenceId ?? body.verification_evidence_id ?? ""
      );
      const evidenceType = String(
        body.evidenceType ?? body.evidence_type ?? "verification_drill"
      ) as "verification_drill" | "timed_mock" | "oral_defense";

      const rawAcc = body.accuracyPercent ?? body.accuracy_percent;
      const accuracyPercent = toOptionalNumber(rawAcc) ?? Number.NaN;

      const totalQuestions = toOptionalNumber(
        body.totalQuestions ?? body.total_questions
      );
      const rawPromoted = toOptionalNumber(
        body.promotedMaturityLevel ?? body.promoted_maturity_level
      );
      const promotedMaturityLevel =
        rawPromoted !== undefined
          ? (Math.min(4, Math.max(0, Math.round(rawPromoted))) as MaturityLevel)
          : undefined;

      const rawStageId = body.stageId ?? body.stage_id;
      const stageId =
        typeof rawStageId === "string"
          ? rawStageId
          : rawStageId === null
            ? null
            : undefined;

      const result = await verifyAndCloseCorrectiveAction({
        actionId: id,
        verificationEvidenceId,
        evidenceType,
        accuracyPercent,
        totalQuestions,
        stageId,
        promotedMaturityLevel,
        notes: typeof body.notes === "string" ? body.notes : undefined,
      });

      return NextResponse.json(result);
    });
  } catch (err) {
    if (err instanceof CorrectiveActionError && err.status === 422) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          action: err.details?.action ?? null,
          requiredThreshold: err.details?.requiredThreshold ?? null,
          achievedAccuracy: err.details?.achievedAccuracy ?? null,
        },
        { status: 422 }
      );
    }
    return errorResponse(err, 400);
  }
}
