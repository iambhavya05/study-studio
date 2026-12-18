import { connection, NextRequest, NextResponse } from "next/server";
import { searchFts } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { assertSubjectOwnership, withUserScope } from "@/lib/auth/guards";

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, async ({ scope }) => {
      const q = req.nextUrl.searchParams.get("q") || "";
      const subjectId = req.nextUrl.searchParams.get("subjectId") || undefined;
      if (subjectId) {
        await assertSubjectOwnership(subjectId, scope);
      }
      const results = await searchFts(q, subjectId, 30, scope);
      return NextResponse.json({ results });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
