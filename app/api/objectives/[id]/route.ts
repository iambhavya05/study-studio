import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertObjectiveOwnership, withUserScope } from "@/lib/auth/guards";
import {
  deleteObjective,
  getObjectiveWithMetrics,
  ObjectiveNotFoundError,
  ObjectiveValidationError,
  updateObjective,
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
    return await withUserScope(req, async ({ scope }) => {
      await assertObjectiveOwnership(id, scope);
      const objective = await getObjectiveWithMetrics(id);
      if (!objective) {
        return NextResponse.json(
          { error: "Objective not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({ objective });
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
    return await withUserScope(req, async ({ scope }) => {
      await assertObjectiveOwnership(id, scope);
      const body = (await req.json()) as {
      title?: unknown;
      description?: unknown;
      target_bloom_level?: unknown;
      status?: unknown;
      parent_id?: unknown;
      target_date?: unknown;
      order_index?: unknown;
    };

    const hasPatch =
      body.title !== undefined ||
      body.description !== undefined ||
      body.target_bloom_level !== undefined ||
      body.status !== undefined ||
      body.parent_id !== undefined ||
      body.target_date !== undefined ||
      body.order_index !== undefined;

    if (!hasPatch) {
      return NextResponse.json(
        { error: "Provide at least one objective field to update." },
        { status: 400 }
      );
    }

    const objective = await updateObjective(id, {
      title: body.title !== undefined ? (body.title as string) : undefined,
      description:
        body.description !== undefined
          ? (body.description as string)
          : undefined,
      target_bloom_level:
        body.target_bloom_level !== undefined
          ? (body.target_bloom_level as BloomLevel)
          : undefined,
      status:
        body.status !== undefined
          ? (body.status as ObjectiveStatus)
          : undefined,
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
    });

    if (!objective) {
      return NextResponse.json(
        { error: "Objective not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({ objective });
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

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertObjectiveOwnership(id, scope);
      const ok = await deleteObjective(id);
      if (!ok) {
        return NextResponse.json(
          { error: "Objective not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
