import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  clearSessionCookie,
  deleteSessionByRawToken,
  extractSessionToken,
} from "@/lib/auth/session";

export async function POST(req: NextRequest) {
  try {
    const rawToken = await extractSessionToken(req);
    if (rawToken) {
      deleteSessionByRawToken(rawToken);
    }

    const res = NextResponse.json({ ok: true }, { status: 200 });
    clearSessionCookie(res);
    return res;
  } catch (err) {
    return errorResponse(err, 500);
  }
}
