import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  getEvaluationWithQuestions,
  updateEvaluationElapsedTime,
} from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";
import { assertEvaluationOwnership, withUserScope } from "@/lib/auth/guards";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertEvaluationOwnership(id, scope);
      const data = await getEvaluationWithQuestions(id);
      if (!data) {
        return NextResponse.json(
          { error: "Evaluation not found." },
          { status: 404 }
        );
      }
      return NextResponse.json(data);
    });
  } catch (err) {
    return errorResponse(err, 401);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertEvaluationOwnership(id, scope);
      const body = (await req.json()) as { actual_duration_sec?: number };
      if (typeof body.actual_duration_sec === "number") {
        await updateEvaluationElapsedTime(id, body.actual_duration_sec);
      }
      const data = await getEvaluationWithQuestions(id);
      if (!data) {
        return NextResponse.json(
          { error: "Evaluation not found." },
          { status: 404 }
        );
      }
      return NextResponse.json(data);
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
