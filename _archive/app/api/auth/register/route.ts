import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  AuthValidationError,
  EmailConflictError,
  createUserSession,
  registerUser,
  setSessionCookie,
} from "@/lib/auth/session";

export async function POST(req: NextRequest) {
  try {
    let body: {
      email?: unknown;
      displayName?: unknown;
      display_name?: unknown;
      password?: unknown;
    };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const email = typeof body.email === "string" ? body.email : "";
    const displayName =
      typeof body.displayName === "string"
        ? body.displayName
        : typeof body.display_name === "string"
          ? body.display_name
          : "";
    const password = typeof body.password === "string" ? body.password : "";

    const user = await registerUser({ email, displayName, password });
    const { rawToken, expiresAt } = createUserSession(user.id);

    const res = NextResponse.json({ user }, { status: 201 });
    setSessionCookie(res, rawToken, expiresAt);
    return res;
  } catch (err) {
    if (err instanceof EmailConflictError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 409 }
      );
    }
    if (err instanceof AuthValidationError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400 }
      );
    }
    return errorResponse(err, 500);
  }
}
