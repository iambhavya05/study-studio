import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  buildVerificationUrl,
  createEmailVerificationToken,
  sendVerificationEmail,
} from "@/lib/auth/email-verification";
import { registerUser } from "@/lib/auth/session";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json(
        { error: "Invalid request body.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body.", code: "VALIDATION_ERROR" },
      { status: 400 }
    );
  }

  try {
    const user = await registerUser({
      displayName: typeof body.displayName === "string" ? body.displayName : "",
      email: typeof body.email === "string" ? body.email : "",
      password: typeof body.password === "string" ? body.password : "",
    });

    const { rawToken } = await createEmailVerificationToken(user.id, user.email);
    const verifyUrl = buildVerificationUrl(rawToken, req);
    const delivery = await sendVerificationEmail({
      email: user.email,
      displayName: user.display_name,
      verifyUrl,
    });

    // Never set a session cookie before email verification completes.
    return NextResponse.json(
      {
        ok: true,
        requiresVerification: true,
        email: user.email,
        deliveryMode: delivery.mode,
        ...(delivery.previewUrl ? { previewUrl: delivery.previewUrl } : {}),
        ...(delivery.error ? { warning: delivery.error } : {}),
      },
      { status: 201 }
    );
  } catch (err) {
    return errorResponse(err, 500);
  }
}
