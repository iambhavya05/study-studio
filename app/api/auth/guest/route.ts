import { NextRequest, NextResponse } from "next/server";
import { metric } from "@vercel/functions";
import { errorResponse } from "@/lib/api-helpers";
import {
  GUEST_SESSION_TTL_SEC,
  createGuestTestingSession,
  isRequestHttps,
  setSessionCookie,
} from "@/lib/auth/session";

export async function POST(req: NextRequest) {
  try {
    const { user, rawToken, expiresAt } = await createGuestTestingSession();
    const res = NextResponse.json(
      {
        ok: true,
        user: {
          id: user.id,
          display_name: user.display_name,
          role: user.role,
          expiresAt,
        },
      },
      { status: 201 }
    );
    setSessionCookie(res, rawToken, expiresAt, {
      secure: isRequestHttps(req),
      maxAgeSec: GUEST_SESSION_TTL_SEC,
    });
    metric("auth.guest", 1, { outcome: "created" });
    return res;
  } catch (err) {
    metric("auth.guest", 1, { outcome: "error" });
    return errorResponse(err, 500);
  }
}
