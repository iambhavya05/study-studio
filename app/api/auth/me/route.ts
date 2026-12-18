import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { getGoogleTokenMeta } from "@/lib/auth/google-tokens";
import { isLocalGuestAllowed, requireUser } from "@/lib/auth/session";
import { countUsers } from "@/lib/db";

export async function GET(req: NextRequest) {
  try {
    await connection();
  } catch (err) {
    if (
      !(err instanceof Error && err.message.includes("outside a request scope"))
    ) {
      throw err;
    }
  }
  try {
    const user = await requireUser(req);
    const googleToken = user.isLocalGuest
      ? null
      : await getGoogleTokenMeta(user.id);
    return NextResponse.json({
      user,
      userCount: await countUsers(),
      requiresLogin: !isLocalGuestAllowed(),
      googleToken,
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function PATCH() {
  return NextResponse.json(
    { error: "Profile editing is disabled." },
    { status: 400 }
  );
}
