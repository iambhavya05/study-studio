import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { requireFeedbackOwner } from "@/lib/auth/feedback-owner";
import { requireUser } from "@/lib/auth/session";
import {
  FeedbackAiError,
  generateFeedbackPrompt,
} from "@/lib/feedback/helium-prompt";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    const rawText = await req.text();
    if (rawText.trim()) {
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json(
          { error: "Invalid request body.", code: "VALIDATION_ERROR" },
          { status: 400 }
        );
      }
      body = parsed as Record<string, unknown>;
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
      ? body.itemIds.filter((v): v is string => typeof v === "string")
      : undefined;

    const result = await generateFeedbackPrompt(user.id, {
      itemIds,
      statusFilter:
        typeof body.statusFilter === "string" ? body.statusFilter : undefined,
      focusNote:
        typeof body.focusNote === "string" ? body.focusNote : undefined,
      markAsPrompted: Boolean(body.markAsPrompted),
    });

    return NextResponse.json(result, { status: 200 });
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
