import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { assertVideoBookmarkOwnership, withUserScope } from "@/lib/auth/guards";
import { deleteVideoBookmark } from "@/lib/youtube-store";

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertVideoBookmarkOwnership(id, scope);
      const ok = await deleteVideoBookmark(id);
      if (!ok) {
        return NextResponse.json(
          { error: "Video bookmark not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
