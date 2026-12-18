import { NextRequest, NextResponse } from "next/server";
import { metric } from "@vercel/functions";
import { errorResponse } from "@/lib/api-helpers";
import {
  EmailNotVerifiedError,
  authenticateVerifiedUser,
  createUserSession,
  isRequestHttps,
  setSessionCookie,
} from "@/lib/auth/session";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      metric("auth.login", 1, { outcome: "validation_error" });
      return NextResponse.json(
        { error: "Invalid request body.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    metric("auth.login", 1, { outcome: "validation_error" });
    return NextResponse.json(
      { error: "Invalid JSON body.", code: "VALIDATION_ERROR" },
      { status: 400 }
    );
  }

  const email = typeof body.email === "string" ? body.email : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!email.trim() || !password) {
    metric("auth.login", 1, { outcome: "invalid_credentials" });
    return NextResponse.json(
      { error: "Invalid email or password.", code: "INVALID_CREDENTIALS" },
      { status: 401 }
    );
  }

  try {
    const user = await authenticateVerifiedUser({ email, password });
    if (!user) {
      metric("auth.login", 1, { outcome: "invalid_credentials" });
      return NextResponse.json(
        { error: "Invalid email or password.", code: "INVALID_CREDENTIALS" },
        { status: 401 }
      );
    }

    const { rawToken, expiresAt } = await createUserSession(user.id);
    const res = NextResponse.json({ ok: true, user }, { status: 200 });
    setSessionCookie(res, rawToken, expiresAt, {
      secure: isRequestHttps(req),
    });
    metric("auth.login", 1, { outcome: "success" });
    return res;
  } catch (err) {
    if (err instanceof EmailNotVerifiedError) {
      metric("auth.login", 1, { outcome: "email_not_verified" });
      return NextResponse.json(
        {
          error: err.message,
          code: "EMAIL_NOT_VERIFIED",
          email: err.email,
        },
        { status: 403 }
      );
    }
    metric("auth.login", 1, { outcome: "error" });
    return errorResponse(err, 500);
  }
}
