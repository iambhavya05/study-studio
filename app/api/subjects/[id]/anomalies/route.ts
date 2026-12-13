import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { getSubject, listAnomaliesBySubject } from "@/lib/db";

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
  return NextResponse.json({ anomalies: listAnomaliesBySubject(id) });
}
