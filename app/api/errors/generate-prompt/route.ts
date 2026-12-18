import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { requireFeedbackOwner } from "@/lib/auth/feedback-owner";
import { requireUser } from "@/lib/auth/session";
import { FeedbackAiError } from "@/lib/feedback/helium-prompt";
import { generateErrorFixPrompt } from "@/lib/errors/helium-prompt";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.trim()) {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    }
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body.", code: "VALIDATION_ERROR" },
      { status: 400 }
    );
  }

  try {
    const user = await requireUser(req);
    requireFeedbackOwner(user);

    const itemIds = Array.isArray(body.itemIds)
      ? body.itemIds.filter((x): x is string => typeof x === "string")
      : undefined;

    const result = await generateErrorFixPrompt(user.id, {
      itemIds,
      statusFilter:
        typeof body.statusFilter === "string" ? body.statusFilter : undefined,
      focusNote:
        typeof body.focusNote === "string" ? body.focusNote : undefined,
      markAsAcknowledged: body.markAsAcknowledged === true,
    });

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof FeedbackAiError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          rawContext: err.rawContext,
        },
        { status: err.status }
      );
    }
    return errorResponse(err, 500);
  }
}
