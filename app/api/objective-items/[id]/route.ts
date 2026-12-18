import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertObjectiveItemOwnership, withUserScope } from "@/lib/auth/guards";
import { deleteObjectiveItem } from "@/lib/objectives-store";

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertObjectiveItemOwnership(id, scope);
      const ok = await deleteObjectiveItem(id);
      if (!ok) {
        return NextResponse.json(
          { error: "Objective item not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
