import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";
import {
  createObjective,
  listObjectivesWithMetrics,
  ObjectiveNotFoundError,
  ObjectiveValidationError,
  reorderObjectives,
  type CreateObjectiveItemInput,
} from "@/lib/objectives-store";
import type { BloomLevel } from "@/lib/types";
import type { ObjectiveStatus } from "@/types/study-studio-v5";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withSubjectAccess(req, id, async ({ subject }) => {
      const objectives = await listObjectivesWithMetrics(id);
      return NextResponse.json({
        objectives,
        activeObjectiveId: subject.active_objective_id ?? null,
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
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async () => {

    const body = (await req.json()) as {
      title?: unknown;
      description?: unknown;
      target_bloom_level?: unknown;
      status?: unknown;
      parent_id?: unknown;
      target_date?: unknown;
      order_index?: unknown;
      items?: unknown;
    };

    if (typeof body.title !== "string" || !body.title.trim()) {
      return NextResponse.json(
        { error: "Objective title is required." },
        { status: 400 }
      );
    }

    if (body.items !== undefined && !Array.isArray(body.items)) {
      return NextResponse.json(
        { error: "items must be an array." },
        { status: 400 }
      );
    }

    const objective = await createObjective({
      subject_id: subjectId,
      title: body.title,
      description:
        body.description !== undefined ? (body.description as string) : undefined,
      target_bloom_level:
        body.target_bloom_level !== undefined
          ? (body.target_bloom_level as BloomLevel)
          : undefined,
      status:
        body.status !== undefined ? (body.status as ObjectiveStatus) : undefined,
      parent_id:
        body.parent_id !== undefined
          ? (body.parent_id as string | null)
          : undefined,
      target_date:
        body.target_date !== undefined
          ? (body.target_date as string | null)
          : undefined,
      order_index:
        body.order_index !== undefined
          ? (body.order_index as number)
          : undefined,
      items: body.items as CreateObjectiveItemInput[] | undefined,
    });

    return NextResponse.json({ objective }, { status: 201 });
    });
  } catch (err) {
    if (err instanceof ObjectiveNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof ObjectiveValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 400);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async () => {
      const body = (await req.json()) as { orderedIds?: unknown };
      if (!Array.isArray(body.orderedIds)) {
        return NextResponse.json(
          { error: "orderedIds must be an array of objective IDs." },
          { status: 400 }
        );
      }

      const objectives = await reorderObjectives(
        subjectId,
        body.orderedIds as string[]
      );
      return NextResponse.json({ objectives });
    });
  } catch (err) {
    if (err instanceof ObjectiveNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof ObjectiveValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return errorResponse(err, 400);
  }
}
