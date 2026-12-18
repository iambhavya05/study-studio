import { connection, NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import { evaluateLeisureGate } from "@/lib/exam/leisure-gate";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withTrackAccess(req, id, async () => {
      const asOfDate =
        req.nextUrl.searchParams.get("asOfDate")?.trim() || undefined;
      const offer = await evaluateLeisureGate(id, { asOfDate });
      return NextResponse.json({ ...offer, offer });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
