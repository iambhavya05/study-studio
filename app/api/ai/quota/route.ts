import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { getAiQuotaStatus } from "@/lib/ai/quota";
import { withUserScope } from "@/lib/auth/guards";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";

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

    return await withUserScope(req, async ({ scope }) => {
      const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;
      const status = await getAiQuotaStatus(effectiveUserId);
      return NextResponse.json(status);
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
