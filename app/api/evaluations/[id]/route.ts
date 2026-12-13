import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  getEvaluationWithQuestions,
  updateEvaluationElapsedTime,
} from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  const { id } = await context.params;
  const data = getEvaluationWithQuestions(id);
  if (!data) {
    return NextResponse.json(
      { error: "Evaluation not found." },
      { status: 404 }
    );
  }
  return NextResponse.json(data);
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as { actual_duration_sec?: number };
    if (typeof body.actual_duration_sec === "number") {
      updateEvaluationElapsedTime(id, body.actual_duration_sec);
    }
    const data = getEvaluationWithQuestions(id);
    if (!data) {
      return NextResponse.json(
        { error: "Evaluation not found." },
        { status: 404 }
      );
    }
    return NextResponse.json(data);
  } catch (err) {
    return errorResponse(err, 400);
  }
}
