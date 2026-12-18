import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertObjectiveOwnership, withUserScope } from "@/lib/auth/guards";
import {
  addObjectiveItem,
  ObjectiveNotFoundError,
  ObjectiveValidationError,
} from "@/lib/objectives-store";
import type { ObjectiveItemType } from "@/types/study-studio-v5";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: objectiveId } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertObjectiveOwnership(objectiveId, scope);
      const body = (await req.json()) as {
      item_type?: unknown;
      chunk_id?: unknown;
      material_id?: unknown;
      start_sec?: unknown;
      end_sec?: unknown;
    };

    const item = await addObjectiveItem(objectiveId, {
      item_type: body.item_type as ObjectiveItemType,
      chunk_id:
        body.chunk_id !== undefined
          ? (body.chunk_id as string | null)
          : undefined,
      material_id:
        body.material_id !== undefined
          ? (body.material_id as string | null)
          : undefined,
      start_sec:
        body.start_sec !== undefined
          ? (body.start_sec as number | null)
          : undefined,
      end_sec:
        body.end_sec !== undefined
          ? (body.end_sec as number | null)
          : undefined,
    });

    return NextResponse.json({ item }, { status: 201 });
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
