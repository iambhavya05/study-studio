import { connection, NextRequest, NextResponse } from "next/server";
import { searchFts } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";

export async function GET(req: NextRequest) {
  try {
    await connection();
    const q = req.nextUrl.searchParams.get("q") || "";
    const subjectId = req.nextUrl.searchParams.get("subjectId") || undefined;
    const results = searchFts(q, subjectId, 30);
    return NextResponse.json({ results });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
