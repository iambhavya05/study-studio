import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  authenticateUser,
  createUserSession,
  setSessionCookie,
} from "@/lib/auth/session";

export async function POST(req: NextRequest) {
  try {
    let body: { email?: unknown; password?: unknown };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const email = typeof body.email === "string" ? body.email.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password are required.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const user = await authenticateUser({ email, password });
    if (!user) {
      return NextResponse.json(
        { error: "Invalid email or password.", code: "INVALID_CREDENTIALS" },
        { status: 401 }
      );
    }

    const { rawToken, expiresAt } = createUserSession(user.id);
    const res = NextResponse.json({ user }, { status: 200 });
    setSessionCookie(res, rawToken, expiresAt);
    return res;
  } catch (err) {
    return errorResponse(err, 500);
  }
}
