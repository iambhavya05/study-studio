import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  assertTrackOwnership,
  EntityNotFoundError,
  withUserScope,
} from "@/lib/auth/guards";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  createObjectiveRevision,
  listObjectiveRevisions,
} from "@/lib/accountability/objectives";
import type {
  FairReviewFactors,
  ObjectiveLifecycleState,
  ObjectiveRevisionImpactSummary,
  ObjectiveRevisionPivotStrategy,
  ObjectiveRevisionType,
} from "@/types/study-studio-v6-6";

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

function toFiniteNumberOrUndefined(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function toFiniteNumberOrNull(val: unknown): number | null | undefined {
  if (val === null) return null;
  return toFiniteNumberOrUndefined(val);
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const db = await getDbClient();
      const obj =
        (await db.queryOne<{ id: string; track_id: string }>(
          "SELECT id, track_id FROM objectives WHERE id = ?",
          [id]
        )) ?? undefined;
      if (!obj) {
        throw new EntityNotFoundError("Objective not found.");
      }

      await assertTrackOwnership(obj.track_id, scope ?? LOCAL_GUEST_USER_ID);
      return NextResponse.json(await listObjectiveRevisions(id, db));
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
    return await withUserScope(req, async ({ scope }) => {
      const db = await getDbClient();
      const obj =
        (await db.queryOne<{ id: string; track_id: string }>(
          "SELECT id, track_id FROM objectives WHERE id = ?",
          [id]
        )) ?? undefined;
      if (!obj) {
        throw new EntityNotFoundError("Objective not found.");
      }

      await assertTrackOwnership(obj.track_id, scope ?? LOCAL_GUEST_USER_ID);

      const body = (await req.json().catch(() => ({}))) as {
        revisionType?: unknown;
        pivotStrategy?: unknown;
        triggerReason?: unknown;
        startDate?: unknown;
        targetDate?: unknown;
        dailyMinutesWeekday?: unknown;
        dailyMinutesWeekend?: unknown;
        scopePatch?: unknown;
        measurementRulesPatch?: unknown;
        fairReviewFactors?: unknown;
        impactSummary?: unknown;
        cascadeToChildren?: unknown;
        nextLifecycleState?: unknown;
        historicalCutoff?: unknown;
        safetyBuffer?: unknown;
        targetScore?: unknown;
      };

      const result = await createObjectiveRevision(
        {
          objectiveId: id,
          revisionType: body.revisionType as ObjectiveRevisionType,
          pivotStrategy:
            typeof body.pivotStrategy === "string"
              ? (body.pivotStrategy as ObjectiveRevisionPivotStrategy)
              : undefined,
          triggerReason:
            typeof body.triggerReason === "string" ? body.triggerReason : "",
          startDate:
            typeof body.startDate === "string" ? body.startDate : undefined,
          targetDate:
            typeof body.targetDate === "string" ? body.targetDate : undefined,
          dailyMinutesWeekday: toFiniteNumberOrUndefined(
            body.dailyMinutesWeekday
          ),
          dailyMinutesWeekend: toFiniteNumberOrUndefined(
            body.dailyMinutesWeekend
          ),
          scopePatch: isPlainRecord(body.scopePatch)
            ? body.scopePatch
            : undefined,
          measurementRulesPatch: isPlainRecord(body.measurementRulesPatch)
            ? body.measurementRulesPatch
            : undefined,
          fairReviewFactors: isPlainRecord(body.fairReviewFactors)
            ? (body.fairReviewFactors as Partial<FairReviewFactors>)
            : undefined,
          impactSummary: isPlainRecord(body.impactSummary)
            ? (body.impactSummary as Partial<ObjectiveRevisionImpactSummary>)
            : undefined,
          cascadeToChildren:
            typeof body.cascadeToChildren === "boolean"
              ? body.cascadeToChildren
              : undefined,
          nextLifecycleState:
            typeof body.nextLifecycleState === "string"
              ? (body.nextLifecycleState as ObjectiveLifecycleState)
              : undefined,
          historicalCutoff: toFiniteNumberOrNull(body.historicalCutoff),
          safetyBuffer: toFiniteNumberOrUndefined(body.safetyBuffer),
          targetScore: toFiniteNumberOrNull(body.targetScore),
        },
        db
      );

      return NextResponse.json(result, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
