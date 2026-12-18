import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { EntityNotFoundError, withTrackAccess } from "@/lib/auth/guards";
import { getDbClient } from "@/lib/db/client";
import { getExamCatalogEntryBySlug } from "@/lib/exam/catalog";
import {
  createChildObjective,
  listTrackObjectiveHierarchy,
  seedTrackObjectiveHierarchy,
  transitionObjectiveState,
  type SeedTrackObjectiveSectionInput,
  type SeedTrackObjectiveStageInput,
} from "@/lib/accountability/objectives";
import type { ExamCatalogEntry } from "@/types/study-studio-v6-5";
import type {
  ObjectiveLifecycleState,
  ObjectiveWithHierarchy,
} from "@/types/study-studio-v6-6";

function flattenObjectives(
  roots: ObjectiveWithHierarchy[]
): ObjectiveWithHierarchy[] {
  const out: ObjectiveWithHierarchy[] = [];
  const walk = (nodes: ObjectiveWithHierarchy[]) => {
    for (const node of nodes) {
      out.push(node);
      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(roots);
  return out;
}

function buildObjectivesSummary(
  trackId: string,
  objectives: ObjectiveWithHierarchy[]
) {
  const flat = flattenObjectives(objectives);
  const byLifecycleState: Record<ObjectiveLifecycleState, number> = {
    draft: 0,
    defined: 0,
    awaiting_agreement: 0,
    active: 0,
    under_review: 0,
    revision_proposed: 0,
    closed: 0,
  };
  for (const obj of flat) {
    if (obj.lifecycle_state in byLifecycleState) {
      byLifecycleState[obj.lifecycle_state] += 1;
    }
  }

  const primaryRoot =
    objectives.find((o) => o.parent_objective_id === null) ??
    objectives[0] ??
    null;

  const rootTargetScore = primaryRoot?.target_score ?? null;
  const rootProjectedScore = primaryRoot?.current_projected_score ?? 0;

  return {
    trackId,
    totalObjectives: flat.length,
    rootObjectiveId: primaryRoot?.id ?? null,
    stageObjectivesCount: flat.filter((o) => Boolean(o.stage_id)).length,
    customObjectivesCount: flat.filter(
      (o) => o.parent_objective_id !== null && !o.stage_id
    ).length,
    totalRevisions: flat.reduce((acc, o) => acc + o.revisions_count, 0),
    byLifecycleState,
    rootHistoricalCutoff: primaryRoot?.historical_cutoff ?? null,
    rootSafetyBuffer: primaryRoot?.safety_buffer ?? 0,
    rootTargetScore,
    rootProjectedScore,
    rootMargin:
      rootTargetScore !== null
        ? Math.round((rootProjectedScore - rootTargetScore) * 100) / 100
        : null,
  };
}

function resolveCatalogEntryFromTrackConfig(
  configJson: string
): ExamCatalogEntry | null {
  try {
    const parsed = JSON.parse(configJson) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return null;
    const slug =
      typeof parsed.catalogSlug === "string"
        ? parsed.catalogSlug.trim()
        : typeof parsed.catalog_slug === "string"
          ? parsed.catalog_slug.trim()
          : "";
    if (!slug) return null;
    return getExamCatalogEntryBySlug(slug) ?? null;
  } catch {
    return null;
  }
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
    return await withTrackAccess(req, id, async ({ track }) => {
      const db = await getDbClient();
      let objectives = await listTrackObjectiveHierarchy(track.id, db);

      if (objectives.length === 0) {
        const stages = await db.query<SeedTrackObjectiveStageInput>(
          `SELECT id, title, stage_kind, stage_date, duration_minutes, gate_rules_json, order_index
           FROM exam_stages
           WHERE track_id = ?
           ORDER BY order_index ASC`,
          [track.id]
        );

        const sections = await db.query<SeedTrackObjectiveSectionInput>(
          `SELECT id, stage_id, marks_weight, scoring_rules_json
           FROM exam_sections
           WHERE track_id = ?
           ORDER BY order_index ASC`,
          [track.id]
        );

        const catalogEntry = resolveCatalogEntryFromTrackConfig(
          track.config_json
        );

        objectives = await seedTrackObjectiveHierarchy(
          {
            trackId: track.id,
            trackTitle: track.title,
            objectiveStatement: track.objective_statement,
            targetDate: track.target_date,
            dailyMinutes: track.daily_minutes,
            stages,
            sections,
            catalogEntry,
          },
          db
        );
      }

      return NextResponse.json({
        objectives,
        summary: buildObjectivesSummary(track.id, objectives),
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
    return await withTrackAccess(req, id, async ({ track }) => {
      const body = (await req.json().catch(() => ({}))) as {
        action?: unknown;
        objectiveId?: unknown;
        nextState?: unknown;
        parentObjectiveId?: unknown;
        stageId?: unknown;
        syllabusNodeId?: unknown;
        title?: unknown;
        intent?: unknown;
        ownerRole?: unknown;
        historicalCutoff?: unknown;
        safetyBuffer?: unknown;
        targetScore?: unknown;
        dailyMinutesWeekday?: unknown;
        dailyMinutesWeekend?: unknown;
        startDate?: unknown;
        targetDate?: unknown;
        lifecycleState?: unknown;
      };

      const db = await getDbClient();

      if (body.action === "transition") {
        const objectiveId =
          typeof body.objectiveId === "string" ? body.objectiveId.trim() : "";
        if (!objectiveId) {
          return NextResponse.json(
            { error: "objectiveId is required for lifecycle transition." },
            { status: 400 }
          );
        }
        const existing =
          (await db.queryOne<{ id: string; track_id: string }>(
            "SELECT id, track_id FROM objectives WHERE id = ?",
            [objectiveId]
          )) ?? undefined;
        if (!existing || existing.track_id !== track.id) {
          throw new EntityNotFoundError("Objective not found for this track.");
        }

        const objective = await transitionObjectiveState(
          objectiveId,
          body.nextState as ObjectiveLifecycleState,
          db
        );
        const objectives = await listTrackObjectiveHierarchy(track.id, db);
        return NextResponse.json({
          objective,
          objectives,
          summary: buildObjectivesSummary(track.id, objectives),
        });
      }

      const created = await createChildObjective(
        {
          trackId: track.id,
          parentObjectiveId:
            body.parentObjectiveId === null
              ? null
              : typeof body.parentObjectiveId === "string" &&
                  body.parentObjectiveId.trim()
                ? body.parentObjectiveId.trim()
                : undefined,
          stageId:
            typeof body.stageId === "string" && body.stageId.trim()
              ? body.stageId.trim()
              : null,
          syllabusNodeId:
            typeof body.syllabusNodeId === "string" &&
            body.syllabusNodeId.trim()
              ? body.syllabusNodeId.trim()
              : null,
          title: typeof body.title === "string" ? body.title : "",
          intent: typeof body.intent === "string" ? body.intent : null,
          ownerRole:
            typeof body.ownerRole === "string" ? body.ownerRole : undefined,
          historicalCutoff: toFiniteNumberOrNull(body.historicalCutoff),
          safetyBuffer: toFiniteNumberOrUndefined(body.safetyBuffer),
          targetScore: toFiniteNumberOrNull(body.targetScore),
          dailyMinutesWeekday: toFiniteNumberOrUndefined(
            body.dailyMinutesWeekday
          ),
          dailyMinutesWeekend: toFiniteNumberOrUndefined(
            body.dailyMinutesWeekend
          ),
          startDate:
            typeof body.startDate === "string" ? body.startDate : undefined,
          targetDate:
            typeof body.targetDate === "string" ? body.targetDate : undefined,
          lifecycleState:
            typeof body.lifecycleState === "string"
              ? (body.lifecycleState as ObjectiveLifecycleState)
              : undefined,
        },
        db
      );

      const objectives = await listTrackObjectiveHierarchy(track.id, db);
      return NextResponse.json(
        {
          objective: created,
          objectives,
          summary: buildObjectivesSummary(track.id, objectives),
        },
        { status: 201 }
      );
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
