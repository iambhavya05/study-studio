import { connection, NextResponse } from "next/server";
import { checkDatabaseHealth } from "@/lib/db/postgres";

export async function GET() {
  await connection();
  const health = await checkDatabaseHealth();
  return NextResponse.json(health, {
    status: health.ok ? 200 : 503,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
