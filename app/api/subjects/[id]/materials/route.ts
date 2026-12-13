import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { getSubject } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { listMaterialsBySubject } from "@/lib/materials/store";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id: subjectId } = await context.params;
    const subject = getSubject(subjectId);
    if (!subject) {
      return NextResponse.json(
        { error: "Subject not found." },
        { status: 404 }
      );
    }

    const materials = listMaterialsBySubject(subjectId);
    return NextResponse.json({ materials });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
