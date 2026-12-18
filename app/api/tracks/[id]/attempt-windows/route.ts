import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import { getDbClient } from "@/lib/db/client";
import {
  deleteAttemptWindow,
  listTrackAttemptWindows,
  PrepPlannerError,
  seedDefaultAttemptWindows,
  upsertAttemptWindow,
} from "@/lib/exam/prep-planner";
import type { ExamStage } from "@/types/study-studio-v6";
import type { AttemptAggregationRule, AttemptWindow } from "@/types/study-studio-v6-6";

interface AttemptWindowBody {
  id?: unknown;
  windowId?: unknown;
  window_id?: unknown;
  stageId?: unknown;
  stage_id?: unknown;
  label?: unknown;
  registrationStart?: unknown;
  registration_start?: unknown;
  registrationEnd?: unknown;
  registration_end?: unknown;
  examDate?: unknown;
  exam_date?: unknown;
  aggregationRule?: unknown;
  aggregation_rule?: unknown;
  exemptionMinPercent?: unknown;
  exemption_min_percent?: unknown;
  exemptionValidAttempts?: unknown;
  exemption_valid_attempts?: unknown;
  orderIndex?: unknown;
  order_index?: unknown;
  applyRuleToStage?: unknown;
  apply_rule_to_stage?: unknown;
}

function parseOptionalNullableNumber(
  value: unknown,
  fieldName: string
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || String(value).trim() === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new PrepPlannerError(
      `Invalid numeric value for ${fieldName}.`,
      400,
      "INVALID_NUMBER"
    );
  }
  return num;
}

function parseOptionalNullableString(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return String(value);
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const payload = await listTrackAttemptWindows(id, { autoSeed: true });
      return NextResponse.json(payload);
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
      const body = (await req.json()) as AttemptWindowBody;
      const stageId = String(body.stageId ?? body.stage_id ?? "").trim();
      if (!stageId) {
        return NextResponse.json(
          { error: "stageId is required." },
          { status: 400 }
        );
      }

      const label = String(body.label ?? "").trim();
      if (!label) {
        return NextResponse.json(
          { error: "label is required." },
          { status: 400 }
        );
      }

      const rawRule = body.aggregationRule ?? body.aggregation_rule;
      const aggregationRule =
        rawRule !== undefined
          ? (String(rawRule).trim() as AttemptAggregationRule)
          : undefined;

      const rawOrder = body.orderIndex ?? body.order_index;
      const orderIndex =
        rawOrder !== undefined && rawOrder !== null && String(rawOrder).trim() !== ""
          ? Number(rawOrder)
          : undefined;

      const created = await upsertAttemptWindow({
        trackId: id,
        stageId,
        label,
        registrationStart: parseOptionalNullableString(
          body.registrationStart ?? body.registration_start
        ),
        registrationEnd: parseOptionalNullableString(
          body.registrationEnd ?? body.registration_end
        ),
        examDate: parseOptionalNullableString(body.examDate ?? body.exam_date),
        aggregationRule,
        exemptionMinPercent: parseOptionalNullableNumber(
          body.exemptionMinPercent ?? body.exemption_min_percent,
          "exemption_min_percent"
        ),
        exemptionValidAttempts: parseOptionalNullableNumber(
          body.exemptionValidAttempts ?? body.exemption_valid_attempts,
          "exemption_valid_attempts"
        ),
        orderIndex,
        applyRuleToStage: Boolean(
          body.applyRuleToStage ?? body.apply_rule_to_stage
        ),
      });

      const overview = await listTrackAttemptWindows(id);
      return NextResponse.json(
        { window: created, ...overview },
        { status: 201 }
      );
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
      const body = (await req.json()) as AttemptWindowBody;
      const windowId = String(
        body.windowId ?? body.window_id ?? body.id ?? ""
      ).trim();
      const rawStageId = String(body.stageId ?? body.stage_id ?? "").trim();

      const rawRule = body.aggregationRule ?? body.aggregation_rule;
      const aggregationRule =
        rawRule !== undefined
          ? (String(rawRule).trim() as AttemptAggregationRule)
          : undefined;

      const regStart = parseOptionalNullableString(
        body.registrationStart ?? body.registration_start
      );
      const regEnd = parseOptionalNullableString(
        body.registrationEnd ?? body.registration_end
      );
      const examDate = parseOptionalNullableString(
        body.examDate ?? body.exam_date
      );
      const exemptionMinPercent = parseOptionalNullableNumber(
        body.exemptionMinPercent ?? body.exemption_min_percent,
        "exemption_min_percent"
      );
      const exemptionValidAttempts = parseOptionalNullableNumber(
        body.exemptionValidAttempts ?? body.exemption_valid_attempts,
        "exemption_valid_attempts"
      );
      const rawOrder = body.orderIndex ?? body.order_index;
      const orderIndex =
        rawOrder !== undefined && rawOrder !== null && String(rawOrder).trim() !== ""
          ? Number(rawOrder)
          : undefined;
      const applyRuleToStage = Boolean(
        body.applyRuleToStage ?? body.apply_rule_to_stage
      );

      const db = await getDbClient();

      if (windowId) {
        const existing =
          (await db.queryOne<AttemptWindow>(
            `SELECT aw.*
             FROM attempt_windows aw
             JOIN exam_stages es ON es.id = aw.stage_id
             WHERE aw.id = ? AND es.track_id = ?`,
            [windowId, id]
          )) ?? undefined;
        if (!existing) {
          throw new PrepPlannerError(
            "Attempt window not found for this track.",
            404,
            "WINDOW_NOT_FOUND"
          );
        }

        const saved = await upsertAttemptWindow({
          id: windowId,
          trackId: id,
          stageId: rawStageId || existing.stage_id,
          label:
            body.label !== undefined ? String(body.label) : existing.label,
          registrationStart: regStart,
          registrationEnd: regEnd,
          examDate,
          aggregationRule,
          exemptionMinPercent,
          exemptionValidAttempts,
          orderIndex,
          applyRuleToStage,
        });

        const overview = await listTrackAttemptWindows(id);
        return NextResponse.json({ window: saved, ...overview });
      }

      if (!rawStageId) {
        return NextResponse.json(
          { error: "windowId or stageId is required." },
          { status: 400 }
        );
      }

      const stage =
        (await db.queryOne<ExamStage>(
          "SELECT * FROM exam_stages WHERE id = ? AND track_id = ?",
          [rawStageId, id]
        )) ?? undefined;
      if (!stage) {
        throw new PrepPlannerError(
          "Exam stage not found for this track.",
          404,
          "STAGE_NOT_FOUND"
        );
      }

      // Stage-level policy update across all windows for that stage
      let stageWindows = await db.query<AttemptWindow>(
        "SELECT * FROM attempt_windows WHERE stage_id = ? ORDER BY order_index ASC",
        [rawStageId]
      );
      if (stageWindows.length === 0) {
        await seedDefaultAttemptWindows({ trackId: id, stages: [stage] }, db);
        stageWindows = await db.query<AttemptWindow>(
          "SELECT * FROM attempt_windows WHERE stage_id = ? ORDER BY order_index ASC",
          [rawStageId]
        );
      }

      let lastUpdated: AttemptWindow = stageWindows[0];
      for (const win of stageWindows) {
        lastUpdated = await upsertAttemptWindow(
          {
            id: win.id,
            trackId: id,
            stageId: rawStageId,
            label: win.label,
            aggregationRule,
            exemptionMinPercent,
            exemptionValidAttempts,
          },
          db
        );
      }

      const overview = await listTrackAttemptWindows(id);
      return NextResponse.json({ window: lastUpdated, ...overview });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      let windowId =
        req.nextUrl.searchParams.get("windowId")?.trim() ||
        req.nextUrl.searchParams.get("id")?.trim() ||
        "";

      if (!windowId) {
        const body = (await req.json().catch(() => null)) as {
          windowId?: unknown;
          id?: unknown;
        } | null;
        windowId = String(body?.windowId ?? body?.id ?? "").trim();
      }

      if (!windowId) {
        return NextResponse.json(
          { error: "windowId is required." },
          { status: 400 }
        );
      }

      const result = await deleteAttemptWindow(windowId, id);
      const overview = await listTrackAttemptWindows(id);
      return NextResponse.json({ ...result, ...overview });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
