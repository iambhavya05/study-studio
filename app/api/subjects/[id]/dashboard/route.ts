import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { getSubject, getSubjectDashboardData } from "@/lib/db";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  const { id } = await context.params;
  const subject = getSubject(id);
  if (!subject) {
    return NextResponse.json({ error: "Subject not found." }, { status: 404 });
  }
  const dashboard = getSubjectDashboardData(id);
  return NextResponse.json({ subject, dashboard });
}
