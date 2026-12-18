import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  VerificationTokenError,
  consumeEmailVerificationToken,
} from "@/lib/auth/email-verification";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json(
        { error: "Invalid request body.", code: "INVALID_TOKEN" },
        { status: 400 }
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body.", code: "INVALID_TOKEN" },
      { status: 400 }
    );
  }

  const token = typeof body.token === "string" ? body.token : "";

  try {
    const user = await consumeEmailVerificationToken(token);
    return NextResponse.json(
      { ok: true, verified: true, email: user.email },
      { status: 200 }
    );
  } catch (err) {
    if (err instanceof VerificationTokenError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400 }
      );
    }
    return errorResponse(err, 500);
  }
}

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token") ?? "";
  try {
    await consumeEmailVerificationToken(token);
    return NextResponse.redirect(new URL("/signin?verified=1", req.url));
  } catch (err) {
    const code =
      err instanceof VerificationTokenError ? err.code : "INVALID_TOKEN";
    return NextResponse.redirect(
      new URL(`/verify-email?error=${encodeURIComponent(code)}`, req.url)
    );
  }
}
