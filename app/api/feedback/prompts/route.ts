import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { requireFeedbackOwner } from "@/lib/auth/feedback-owner";
import { requireUser } from "@/lib/auth/session";
import { listFeedbackPrompts } from "@/lib/feedback/store";

export async function GET(req: NextRequest) {
  try {
    try {
      await connection();
    } catch (err) {
      if (
        !(err instanceof Error && err.message.includes("outside a request scope"))
      ) {
        throw err;
      }
    }
    const user = await requireUser(req);
    requireFeedbackOwner(user);
    return NextResponse.json({ prompts: await listFeedbackPrompts() });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
