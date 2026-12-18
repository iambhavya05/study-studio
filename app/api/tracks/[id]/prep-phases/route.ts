import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import { nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import {
  getTrackPrepOverview,
  normalizeIsoDate,
  persistTrackPrepPhases,
  PrepPlannerError,
} from "@/lib/exam/prep-planner";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const rawAsOf = req.nextUrl.searchParams.get("asOfDate")?.trim();
      let asOfDate: string | undefined;
      if (rawAsOf) {
        const normalized = normalizeIsoDate(rawAsOf);
        if (!normalized) {
          throw new PrepPlannerError(
            `Invalid asOfDate "${rawAsOf}". Expected YYYY-MM-DD.`,
            400,
            "INVALID_DATE"
          );
        }
        asOfDate = normalized;
      }

      const overview = await getTrackPrepOverview(id, {
        asOfDate,
        autoSeed: true,
      });
      return NextResponse.json(overview);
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
        startDate?: unknown;
        start_date?: unknown;
        targetDate?: unknown;
        target_date?: unknown;
        asOfDate?: unknown;
        as_of_date?: unknown;
        stageDates?: unknown;
      };

      const rawStart = body.startDate ?? body.start_date;
      let startDate: string | undefined;
      if (rawStart !== undefined && rawStart !== null && String(rawStart).trim() !== "") {
        const norm = normalizeIsoDate(String(rawStart));
        if (!norm) {
          throw new PrepPlannerError(
            `Invalid startDate "${String(rawStart)}". Expected YYYY-MM-DD.`,
            400,
            "INVALID_DATE"
          );
        }
        startDate = norm;
      }

      const rawAsOf = body.asOfDate ?? body.as_of_date;
      let asOfDate: string | undefined;
      if (rawAsOf !== undefined && rawAsOf !== null && String(rawAsOf).trim() !== "") {
        const norm = normalizeIsoDate(String(rawAsOf));
        if (!norm) {
          throw new PrepPlannerError(
            `Invalid asOfDate "${String(rawAsOf)}". Expected YYYY-MM-DD.`,
            400,
            "INVALID_DATE"
          );
        }
        asOfDate = norm;
      }

      const hasTargetDateField =
        body.targetDate !== undefined || body.target_date !== undefined;
      const rawTarget =
        body.targetDate !== undefined ? body.targetDate : body.target_date;
      let targetDate: string | null | undefined;
      if (hasTargetDateField) {
        if (rawTarget === null || String(rawTarget).trim() === "") {
          targetDate = null;
        } else {
          const norm = normalizeIsoDate(String(rawTarget));
          if (!norm) {
            throw new PrepPlannerError(
              `Invalid targetDate "${String(rawTarget)}". Expected YYYY-MM-DD.`,
              400,
              "INVALID_DATE"
            );
          }
          targetDate = norm;
        }
      }

      const db = await getDbClient();
      await db.transaction(async (tx) => {
        if (hasTargetDateField) {
          await tx.execute(
            "UPDATE goal_tracks SET target_date = ?, updated_at = ? WHERE id = ?",
            [targetDate ?? null, nowIso(), id]
          );
        }

        if (
          body.stageDates &&
          typeof body.stageDates === "object" &&
          !Array.isArray(body.stageDates)
        ) {
          const updateStageSql =
            "UPDATE exam_stages SET stage_date = ? WHERE id = ? AND track_id = ?";
          for (const [stageId, rawDate] of Object.entries(
            body.stageDates as Record<string, unknown>
          )) {
            if (rawDate === null || String(rawDate ?? "").trim() === "") {
              await tx.execute(updateStageSql, [null, stageId, id]);
            } else {
              const norm = normalizeIsoDate(String(rawDate));
              if (!norm) {
                throw new PrepPlannerError(
                  `Invalid stage_date "${String(rawDate)}" for stage ${stageId}.`,
                  400,
                  "INVALID_DATE"
                );
              }
              await tx.execute(updateStageSql, [norm, stageId, id]);
            }
          }
        }

        await persistTrackPrepPhases(
          {
            trackId: id,
            startDate,
            targetDate,
            asOfDate,
          },
          tx
        );
      });

      const overview = await getTrackPrepOverview(id, {
        asOfDate,
        autoSeed: false,
      });
      return NextResponse.json(overview);
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
