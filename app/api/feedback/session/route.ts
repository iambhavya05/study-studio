import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { requireUser } from "@/lib/auth/session";
import { upsertFeedbackSession } from "@/lib/feedback/store";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json(
        { error: "Invalid request body.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body.", code: "VALIDATION_ERROR" },
      { status: 400 }
    );
  }

  try {
    const user = await requireUser(req);

    if (!Array.isArray(body.events)) {
      return NextResponse.json(
        { error: "events must be an array.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const result = await upsertFeedbackSession(user.id, {
      id: typeof body.id === "string" ? body.id : null,
      currentRoute:
        typeof body.currentRoute === "string" ? body.currentRoute : "/",
      userAgent: typeof body.userAgent === "string" ? body.userAgent : null,
      viewportJson:
        body.viewportJson === null || body.viewportJson === undefined
          ? null
          : (body.viewportJson as string),
      events: body.events,
    });

    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
