import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { requireUser } from "@/lib/auth/session";

export async function GET(req: NextRequest) {
  await connection();
  try {
    const user = await requireUser(req);
    return NextResponse.json({
      user,
      userCount: 1,
      requiresLogin: false,
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function PATCH() {
  return NextResponse.json(
    { error: "Profile editing is disabled in local single-user mode." },
    { status: 400 }
  );
}
