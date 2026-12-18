import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { listMaterialsBySubject } from "@/lib/materials/store";
import { withSubjectAccess } from "@/lib/auth/guards";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id: subjectId } = await context.params;
    return await withSubjectAccess(req, subjectId, async () => {
      const materials = await listMaterialsBySubject(subjectId);
      return NextResponse.json({ materials });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
