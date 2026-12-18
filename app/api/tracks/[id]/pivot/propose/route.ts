import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import { proposeDynamicPivots } from "@/lib/exam/dynamic-pivot";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withTrackAccess(req, id, async ({ track }) => {
      const rawBody = (await req.json().catch(() => ({}))) as {
        triggerReason?: unknown;
        asOfDate?: unknown;
      };

      const triggerReason =
        typeof rawBody.triggerReason === "string" &&
        rawBody.triggerReason.trim().length > 0
          ? rawBody.triggerReason.trim()
          : undefined;

      let asOfDate: string | undefined;
      if (rawBody.asOfDate !== undefined && rawBody.asOfDate !== null) {
        if (typeof rawBody.asOfDate !== "string") {
          return NextResponse.json(
            { error: "asOfDate must be an ISO YYYY-MM-DD date string." },
            { status: 400 }
          );
        }
        const trimmed = rawBody.asOfDate.trim();
        if (trimmed.length > 0) {
          if (!/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
            return NextResponse.json(
              { error: "asOfDate must be a valid YYYY-MM-DD date." },
              { status: 400 }
            );
          }
          asOfDate = trimmed.slice(0, 10);
        }
      }

      const bundle = await proposeDynamicPivots(track.id, {
        triggerReason,
        asOfDate,
      });
      return NextResponse.json(bundle, { status: 200 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
