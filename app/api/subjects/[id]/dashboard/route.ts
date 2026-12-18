import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { getSubjectDashboardData } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { withSubjectAccess } from "@/lib/auth/guards";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withSubjectAccess(req, id, async ({ subject }) => {
      const dashboard = await getSubjectDashboardData(id);
      return NextResponse.json({ subject, dashboard });
    });
  } catch (err) {
    return errorResponse(err, 401);
  }
}
