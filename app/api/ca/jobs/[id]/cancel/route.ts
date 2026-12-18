import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { cancelCaIngestionJob } from "@/lib/current-affairs/epaper-store";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const userId = scope ?? LOCAL_GUEST_USER_ID;
      const job = await cancelCaIngestionJob(id, userId);
      return NextResponse.json({ job });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
