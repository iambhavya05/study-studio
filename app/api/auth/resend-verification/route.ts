import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  buildVerificationUrl,
  checkResendCooldown,
  createEmailVerificationToken,
  sendVerificationEmail,
} from "@/lib/auth/email-verification";
import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface ResendUserRow {
  id: string;
  email: string;
  display_name: string;
  email_verified_at: string | null;
}

function getDefaultDeliveryMode(): "resend" | "dev_preview" | "unconfigured" {
  if (process.env.RESEND_API_KEY?.trim() && process.env.EMAIL_FROM?.trim()) {
    return "resend";
  }
  if (
    process.env.EMAIL_VERIFICATION_DEV_PREVIEW === "true" ||
    process.env.ALLOW_LOCAL_GUEST === "true"
  ) {
    return "dev_preview";
  }
  return "unconfigured";
}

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

  const email =
    typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
    return NextResponse.json(
      { error: "Please enter a valid email address.", code: "VALIDATION_ERROR" },
      { status: 400 }
    );
  }

  try {
    const cooldown = await checkResendCooldown(email, 60);
    if (!cooldown.allowed) {
      return NextResponse.json(
        {
          error: `Please wait ${cooldown.retryAfterSec} seconds before requesting another verification email.`,
          code: "RATE_LIMITED",
          retryAfterSec: cooldown.retryAfterSec,
        },
        {
          status: 429,
          headers: { "Retry-After": String(cooldown.retryAfterSec) },
        }
      );
    }

    const db = await getDbClient();
    const user = await db.queryOne<ResendUserRow>(
      `SELECT id, email, display_name, email_verified_at
       FROM users
       WHERE email = ? AND id != ?
       LIMIT 1`,
      [email, LOCAL_GUEST_USER_ID]
    );

    const alreadyVerified = Boolean(
      user?.email_verified_at && user.email_verified_at.trim().length > 0
    );
    if (!user || alreadyVerified) {
      return NextResponse.json(
        { ok: true, deliveryMode: getDefaultDeliveryMode() },
        { status: 200 }
      );
    }

    const { rawToken } = await createEmailVerificationToken(user.id, user.email);
    const verifyUrl = buildVerificationUrl(rawToken, req);
    const delivery = await sendVerificationEmail({
      email: user.email,
      displayName: user.display_name,
      verifyUrl,
    });

    return NextResponse.json(
      {
        ok: true,
        deliveryMode: delivery.mode,
        ...(delivery.previewUrl ? { previewUrl: delivery.previewUrl } : {}),
        ...(delivery.error ? { warning: delivery.error } : {}),
      },
      { status: 200 }
    );
  } catch (err) {
    return errorResponse(err, 500);
  }
}
