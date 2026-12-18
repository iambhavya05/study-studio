import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const AUTH_SESSION_COOKIE_NAMES = [
  "study_studio_session",
  "__Secure-authjs.session-token",
  "authjs.session-token",
];

function hasAnySessionCookie(request: NextRequest): boolean {
  return AUTH_SESSION_COOKIE_NAMES.some((name) => {
    const val = request.cookies.get(name)?.value;
    return typeof val === "string" && val.trim().length > 0;
  });
}

export function proxy(request: NextRequest) {
  if (process.env.ALLOW_LOCAL_GUEST === "true") {
    return NextResponse.next();
  }

  const { pathname, search } = request.nextUrl;

  // API handlers enforce authentication themselves and return 401 JSON (never redirect).
  if (pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  if (
    pathname === "/signin" ||
    pathname.startsWith("/signin/") ||
    pathname === "/verify-email" ||
    pathname.startsWith("/verify-email/")
  ) {
    return NextResponse.next();
  }

  if (!hasAnySessionCookie(request)) {
    const signInUrl = new URL("/signin", request.url);
    const callbackUrl = `${pathname}${search}`;
    if (callbackUrl && callbackUrl !== "/") {
      signInUrl.searchParams.set("callbackUrl", callbackUrl);
    }
    return NextResponse.redirect(signInUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
