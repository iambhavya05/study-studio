import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  assertTrackOwnership,
  EntityNotFoundError,
  withUserScope,
} from "@/lib/auth/guards";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import {
  getOfficialNoticeDiffById,
  resolveNoticeDiff,
} from "@/lib/agents/official-exam-scout";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;
      const existing = await getOfficialNoticeDiffById(id);
      if (!existing) {
        throw new EntityNotFoundError("Official notice diff not found.");
      }

      await assertTrackOwnership(existing.track_id, effectiveUserId);

      const body = (await req.json().catch(() => ({}))) as {
        action?: unknown;
      };
      if (body.action !== "apply" && body.action !== "dismiss") {
        return NextResponse.json(
          { error: "Action must be 'apply' or 'dismiss'." },
          { status: 400 }
        );
      }

      const result = await resolveNoticeDiff({
        diffId: id,
        action: body.action,
        userId: effectiveUserId,
      });

      return NextResponse.json(result);
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
