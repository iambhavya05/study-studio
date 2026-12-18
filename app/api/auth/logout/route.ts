import { NextRequest, NextResponse } from "next/server";
import {
  clearAuthCookies,
  deleteSessionByRawToken,
  extractSessionToken,
} from "@/lib/auth/session";

export async function POST(req: NextRequest) {
  const rawToken = await extractSessionToken(req);
  if (rawToken) {
    await deleteSessionByRawToken(rawToken);
  }

  const res = NextResponse.json({ ok: true }, { status: 200 });
  clearAuthCookies(res);
  return res;
}
