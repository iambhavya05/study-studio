import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { getSetting } from "@/lib/db";
import {
  AuthValidationError,
  EmailConflictError,
  createUserSession,
  setSessionCookie,
  upsertGoogleUser,
} from "@/lib/auth/session";

interface GoogleTokenInfoPayload {
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
  aud?: string;
  exp?: string | number;
}

interface GoogleUserInfoPayload {
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
}

function getConfiguredGoogleClientId(): string {
  return (
    process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
    process.env.GOOGLE_CLIENT_ID ||
    getSetting("google_oauth_client_id") ||
    ""
  ).trim();
}

function isEmailVerified(val: boolean | string | undefined): boolean {
  return val === true || val === "true";
}

export async function POST(req: NextRequest) {
  try {
    let body: { idToken?: unknown; accessToken?: unknown };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const idToken = typeof body.idToken === "string" ? body.idToken.trim() : "";
    const accessToken =
      typeof body.accessToken === "string" ? body.accessToken.trim() : "";

    if (!idToken && !accessToken) {
      return NextResponse.json(
        {
          error: "A Google idToken or accessToken is required.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }

    const expectedClientId = getConfiguredGoogleClientId();
    let googleSub = "";
    let email = "";
    let displayName = "";
    let avatarUrl: string | null = null;

    if (idToken) {
      const verifyRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
        { cache: "no-store" }
      );
      if (!verifyRes.ok) {
        return NextResponse.json(
          { error: "Google ID token verification failed.", code: "UNAUTHORIZED" },
          { status: 401 }
        );
      }

      const info = (await verifyRes.json()) as GoogleTokenInfoPayload;
      if (expectedClientId && info.aud !== expectedClientId) {
        return NextResponse.json(
          { error: "Google token audience mismatch.", code: "UNAUTHORIZED" },
          { status: 401 }
        );
      }

      if (info.exp !== undefined) {
        const expSec = Number(info.exp);
        if (!Number.isFinite(expSec) || expSec * 1000 <= Date.now()) {
          return NextResponse.json(
            { error: "Google ID token has expired.", code: "UNAUTHORIZED" },
            { status: 401 }
          );
        }
      }

      if (!info.sub || !info.email || !isEmailVerified(info.email_verified)) {
        return NextResponse.json(
          {
            error: "Google account email must be present and verified.",
            code: "UNAUTHORIZED",
          },
          { status: 401 }
        );
      }

      googleSub = info.sub;
      email = info.email;
      displayName = info.name || info.email.split("@")[0] || "Learner";
      avatarUrl = info.picture || null;
    } else {
      const userInfoRes = await fetch(
        "https://www.googleapis.com/oauth2/v3/userinfo",
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: "no-store",
        }
      );
      if (!userInfoRes.ok) {
        return NextResponse.json(
          {
            error: "Google access token verification failed.",
            code: "UNAUTHORIZED",
          },
          { status: 401 }
        );
      }

      const info = (await userInfoRes.json()) as GoogleUserInfoPayload;
      if (!info.sub || !info.email || !isEmailVerified(info.email_verified)) {
        return NextResponse.json(
          {
            error: "Google account email must be present and verified.",
            code: "UNAUTHORIZED",
          },
          { status: 401 }
        );
      }

      googleSub = info.sub;
      email = info.email;
      displayName = info.name || info.email.split("@")[0] || "Learner";
      avatarUrl = info.picture || null;
    }

    const user = upsertGoogleUser({
      googleSub,
      email,
      displayName,
      avatarUrl,
    });
    const { rawToken, expiresAt } = createUserSession(user.id);

    const res = NextResponse.json({ user }, { status: 200 });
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
