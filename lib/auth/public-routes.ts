export const PUBLIC_API_ROUTES: readonly string[] = [
  "app/api/auth/[...nextauth]/route.ts",
  "app/api/auth/register/route.ts",
  "app/api/auth/login/route.ts",
  "app/api/auth/guest/route.ts",
  "app/api/auth/logout/route.ts",
  "app/api/auth/verify-email/route.ts",
  "app/api/auth/resend-verification/route.ts",
  "app/api/health/route.ts",
];

export function isPublicApiRoute(routePath: string): boolean {
  const normalized = routePath.replace(/\\/g, "/");
  return PUBLIC_API_ROUTES.includes(normalized);
}
