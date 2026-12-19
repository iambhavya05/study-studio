import crypto from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { getToken } from "@auth/core/jwt";
import {
  LOCAL_GUEST_USER_ID,
  claimLegacyWorkspaceForFirstUser,
  countUsers,
  newId,
  nowIso,
} from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { ReconsentRequiredError } from "@/lib/auth/google-tokens";
import {
  hashPassword,
  validatePasswordInput,
  verifyPassword,
} from "@/lib/auth/password";
import type { UserProfile } from "@/types/study-studio-v5";

export const SESSION_COOKIE_NAME = "study_studio_session";
export const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days
export const GUEST_SESSION_TTL_SEC = 60 * 60 * 24; // 24 hours

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DUMMY_SCRYPT_HASH = `scrypt:${"0".repeat(32)}:${"0".repeat(128)}`;

export class UnauthorizedError extends Error {
  status = 401;
  code = "UNAUTHORIZED";

  constructor(message = "Sign in required.") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class AuthValidationError extends Error {
  status = 400;
  code = "VALIDATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "AuthValidationError";
  }
}

export class EmailConflictError extends Error {
  status = 409;
  code = "EMAIL_EXISTS";

  constructor(message = "An account with this email already exists.") {
    super(message);
    this.name = "EmailConflictError";
  }
}

export class EmailNotVerifiedError extends Error {
  status = 403;
  code = "EMAIL_NOT_VERIFIED";
  email: string;

  constructor(
    email: string,
    message = "Please verify your email address before signing in."
  ) {
    super(message);
    this.name = "EmailNotVerifiedError";
    this.email = email;
  }
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  password_hash?: string | null;
  google_sub?: string | null;
  email_verified_at?: string | null;
  role: string;
  created_at: string;
  updated_at: string;
}

type UserProfileWithVerification = UserProfile & {
  email_verified_at?: string | null;
};

function mapUserRow(row: UserRow): UserProfileWithVerification {
  const profile: UserProfileWithVerification = {
    id: row.id,
    email: row.email,
    display_name: row.display_name,
    avatar_url: row.avatar_url ?? null,
    role: row.role,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.email_verified_at !== undefined) {
    profile.email_verified_at = row.email_verified_at;
  }
  return profile;
}

function hashSessionToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function normalizeEmail(rawEmail: unknown): string {
  if (typeof rawEmail !== "string") return "";
  return rawEmail.trim().toLowerCase();
}

function validateEmailOrThrow(rawEmail: unknown): string {
  const email = normalizeEmail(rawEmail);
  if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
    throw new AuthValidationError("Please enter a valid email address.");
  }
  return email;
}

function validateDisplayNameOrThrow(rawName: unknown): string {
  if (typeof rawName !== "string") {
    throw new AuthValidationError("Display name is required.");
  }
  const trimmed = rawName.trim();
  if (!trimmed) {
    throw new AuthValidationError("Display name is required.");
  }
  if (trimmed.length > 120) {
    throw new AuthValidationError(
      "Display name must be 120 characters or fewer."
    );
  }
  return trimmed;
}

function parseCookieHeader(
  cookieHeader: string | null,
  cookieName: string
): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name !== cookieName) continue;
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!rawVal) return null;
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return rawVal;
    }
  }
  return null;
}

export async function extractSessionToken(
  req?: Request | NextRequest
): Promise<string | null> {
  if (req) {
    const fromHeader = parseCookieHeader(
      req.headers.get("cookie"),
      SESSION_COOKIE_NAME
    );
    if (fromHeader) return fromHeader;

    const maybeNextReq = req as Partial<NextRequest>;
    if (maybeNextReq.cookies && typeof maybeNextReq.cookies.get === "function") {
      return maybeNextReq.cookies.get(SESSION_COOKIE_NAME)?.value ?? null;
    }
    return null;
  }

  try {
    const { cookies } = await import("next/headers");
    const cookieStore = await cookies();
    return cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null;
  } catch {
    return null;
  }
}

export async function createUserSession(
  userId: string,
  opts?: { ttlSec?: number }
): Promise<{
  rawToken: string;
  expiresAt: string;
}> {
  const db = await getDbClient();
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(rawToken);
  const createdAt = nowIso();
  const ttlSec =
    typeof opts?.ttlSec === "number" &&
    Number.isFinite(opts.ttlSec) &&
    opts.ttlSec > 0
      ? opts.ttlSec
      : SESSION_MAX_AGE_SEC;
  const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString();

  await db.execute(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [newId(), userId, tokenHash, expiresAt, createdAt]
  );

  // Opportunistic cleanup of expired sessions for this user.
  await db.execute(
    "DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?",
    [userId, createdAt]
  );

  return { rawToken, expiresAt };
}

export function isRequestHttps(req?: Request | NextRequest): boolean {
  if (!req) return false;
  const forwardedProto = req.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedProto === "https") return true;
  if (forwardedProto === "http") return false;
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function setSessionCookie(
  res: NextResponse,
  rawToken: string,
  expiresAt?: string,
  options?: { secure?: boolean; maxAgeSec?: number }
): void {
  const parsedExpires = expiresAt ? new Date(expiresAt) : undefined;
  const isSecure = options?.secure ?? process.env.VERCEL === "1";
  const maxAge =
    typeof options?.maxAgeSec === "number" &&
    Number.isFinite(options.maxAgeSec) &&
    options.maxAgeSec > 0
      ? options.maxAgeSec
      : SESSION_MAX_AGE_SEC;
  res.cookies.set(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure,
    path: "/",
    maxAge,
    ...(parsedExpires && !Number.isNaN(parsedExpires.getTime())
      ? { expires: parsedExpires }
      : {}),
  });
}

export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
    expires: new Date(0),
  });
}

export function clearAuthCookies(res: NextResponse): void {
  clearSessionCookie(res);
  res.cookies.set("authjs.session-token", "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
    expires: new Date(0),
  });
  res.cookies.set("__Secure-authjs.session-token", "", {
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    path: "/",
    maxAge: 0,
    expires: new Date(0),
  });
}

export async function deleteSessionByRawToken(rawToken: string): Promise<void> {
  const trimmed = (rawToken || "").trim();
  if (!trimmed) return;
  const tokenHash = hashSessionToken(trimmed);
  const db = await getDbClient();
  await db.execute("DELETE FROM sessions WHERE token_hash = ?", [tokenHash]);
}

export function isLocalGuestAllowed(): boolean {
  return process.env.ALLOW_LOCAL_GUEST === "true";
}

export function getEffectiveUserId(user: { id: string }): string {
  return getDbUserScope(user.id) ?? LOCAL_GUEST_USER_ID;
}

async function resolveCookieHeader(
  req?: Request | NextRequest
): Promise<string | null> {
  if (req) {
    return req.headers.get("cookie");
  }
  try {
    const { cookies } = await import("next/headers");
    const cookieStore = await cookies();
    const pairs = cookieStore
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`);
    return pairs.length > 0 ? pairs.join("; ") : null;
  } catch {
    return null;
  }
}

async function getAuthJsUser(
  req?: Request | NextRequest
): Promise<UserProfile | null> {
  const secret = (
    process.env.AUTH_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    ""
  ).trim();
  if (!secret) return null;

  const cookieHeader = await resolveCookieHeader(req);
  if (!cookieHeader) return null;

  const secureCookie = cookieHeader.includes("__Secure-authjs.session-token=");
  const plainCookie = cookieHeader.includes("authjs.session-token=");
  if (!secureCookie && !plainCookie) return null;

  const token = await getToken({
    req: { headers: { cookie: cookieHeader } },
    secret,
    secureCookie,
    salt: secureCookie
      ? "__Secure-authjs.session-token"
      : "authjs.session-token",
  }).catch(() => null);

  if (!token) return null;

  const db = await getDbClient();
  let row: UserRow | undefined;

  if (typeof token.uid === "string" && token.uid.trim()) {
    row =
      (await db.queryOne<UserRow>(
        `SELECT id, email, display_name, avatar_url, email_verified_at, role, created_at, updated_at
         FROM users
         WHERE id = ?
         LIMIT 1`,
        [token.uid.trim()]
      )) ?? undefined;
  }

  if (!row && typeof token.sub === "string" && token.sub.trim()) {
    row =
      (await db.queryOne<UserRow>(
        `SELECT id, email, display_name, avatar_url, email_verified_at, role, created_at, updated_at
         FROM users
         WHERE google_sub = ?
         LIMIT 1`,
        [token.sub.trim()]
      )) ?? undefined;
  }

  if (!row && typeof token.email === "string" && token.email.trim()) {
    row =
      (await db.queryOne<UserRow>(
        `SELECT id, email, display_name, avatar_url, email_verified_at, role, created_at, updated_at
         FROM users
         WHERE email = ?
         LIMIT 1`,
        [token.email.trim().toLowerCase()]
      )) ?? undefined;
  }

  return row && row.id !== LOCAL_GUEST_USER_ID ? mapUserRow(row) : null;
}

export async function getSessionUser(
  req?: Request | NextRequest
): Promise<UserProfile | null> {
  try {
    const rawToken = await extractSessionToken(req);
    if (rawToken) {
      const tokenHash = hashSessionToken(rawToken);
      const db = await getDbClient();
      const row =
        (await db.queryOne<
          UserRow & { session_id: string; session_expires_at: string }
        >(
          `SELECT
            u.id,
            u.email,
            u.display_name,
            u.avatar_url,
            u.email_verified_at,
            u.role,
            u.created_at,
            u.updated_at,
            s.id AS session_id,
            s.expires_at AS session_expires_at
           FROM sessions s
           JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ? AND u.id != ?
           LIMIT 1`,
          [tokenHash, LOCAL_GUEST_USER_ID]
        )) ?? undefined;

      if (row) {
        const expiresMs = Date.parse(row.session_expires_at);
        if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
          await db.execute("DELETE FROM sessions WHERE id = ?", [
            row.session_id,
          ]);
        } else {
          return mapUserRow(row);
        }
      }
    }

    return await getAuthJsUser(req);
  } catch {
    return null;
  }
}

export function getDbUserScope(userId: string): string | null {
  const trimmed = (userId || "").trim();
  if (!trimmed || trimmed === LOCAL_GUEST_USER_ID) {
    return null;
  }
  return trimmed;
}

export async function requireUser(
  req?: Request | NextRequest
): Promise<UserProfile & { isLocalGuest?: boolean }> {
  const sessionUser = await getSessionUser(req);
  if (sessionUser) {
    const db = await getDbClient();
    const tokenRow = await db.queryOne<{ needs_reconsent: number }>(
      "SELECT needs_reconsent FROM user_google_tokens WHERE user_id = ? LIMIT 1",
      [sessionUser.id]
    );
    if (tokenRow && tokenRow.needs_reconsent === 1) {
      throw new ReconsentRequiredError();
    }
    return sessionUser;
  }

  if (isLocalGuestAllowed()) {
    const ts = nowIso();
    return {
      id: LOCAL_GUEST_USER_ID,
      email: "local@localhost",
      display_name: "Local Learner",
      avatar_url: null,
      role: "local",
      isLocalGuest: true,
      created_at: ts,
      updated_at: ts,
    };
  }

  throw new UnauthorizedError("Sign in required.");
}

export async function requireAuthenticatedUser(
  req?: Request | NextRequest
): Promise<UserProfile> {
  const sessionUser = await getSessionUser(req);
  if (!sessionUser) {
    throw new UnauthorizedError("Sign in required.");
  }
  return sessionUser;
}

export async function registerUser(input: {
  email: string;
  displayName: string;
  password: string;
}): Promise<UserProfile> {
  const email = validateEmailOrThrow(input.email);
  const displayName = validateDisplayNameOrThrow(input.displayName);
  const pwErr = validatePasswordInput(input.password);
  if (pwErr) {
    throw new AuthValidationError(pwErr);
  }

  const db = await getDbClient();
  const existing = await db.queryOne<{ id: string }>(
    "SELECT id FROM users WHERE email = ? LIMIT 1",
    [email]
  );
  if (existing) {
    throw new EmailConflictError();
  }

  const passwordHash = await hashPassword(input.password);
  const id = newId();
  const ts = nowIso();

  try {
    return await db.transaction(async (tx) => {
      const existingInsideTx = await tx.queryOne<{ id: string }>(
        "SELECT id FROM users WHERE email = ? LIMIT 1",
        [email]
      );
      if (existingInsideTx) {
        throw new EmailConflictError();
      }

      const wasEmpty = (await countUsers()) === 0;
      await tx.execute(
        `INSERT INTO users (id, email, display_name, avatar_url, password_hash, google_sub, role, created_at, updated_at)
         VALUES (?, ?, ?, NULL, ?, NULL, 'learner', ?, ?)`,
        [id, email, displayName, passwordHash, ts, ts]
      );

      if (wasEmpty) {
        await claimLegacyWorkspaceForFirstUser(id);
      }

      const row = await tx.queryOne<UserRow>(
        `SELECT id, email, display_name, avatar_url, email_verified_at, role, created_at, updated_at
         FROM users
         WHERE id = ?
         LIMIT 1`,
        [id]
      );
      if (!row) {
        throw new Error("Failed to read newly registered user.");
      }
      return mapUserRow(row);
    });
  } catch (err) {
    const pgCode =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (
      pgCode === "23505" ||
      (err instanceof Error &&
        (err.message.includes("UNIQUE constraint failed: users.email") ||
          /duplicate key value violates unique constraint/i.test(err.message)))
    ) {
      throw new EmailConflictError();
    }
    throw err;
  }
}

export async function isEmailVerified(userId: string): Promise<boolean> {
  const trimmed = (userId || "").trim();
  if (!trimmed || trimmed === LOCAL_GUEST_USER_ID) {
    return false;
  }
  const db = await getDbClient();
  const row = await db.queryOne<{ email_verified_at: string | null }>(
    "SELECT email_verified_at FROM users WHERE id = ? LIMIT 1",
    [trimmed]
  );
  return Boolean(
    row?.email_verified_at && row.email_verified_at.trim().length > 0
  );
}

export async function authenticateUser(input: {
  email: string;
  password: string;
}): Promise<UserProfile | null> {
  const email = normalizeEmail(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  if (!email || !password) {
    return null;
  }

  const db = await getDbClient();
  const row = await db.queryOne<UserRow>(
    `SELECT id, email, display_name, avatar_url, password_hash, email_verified_at, role, created_at, updated_at
     FROM users
     WHERE email = ? AND id != ?
     LIMIT 1`,
    [email, LOCAL_GUEST_USER_ID]
  );

  if (!row || !row.password_hash) {
    await verifyPassword(password, DUMMY_SCRYPT_HASH);
    return null;
  }

  const valid = await verifyPassword(password, row.password_hash);
  if (!valid) {
    return null;
  }

  return mapUserRow(row);
}

export async function authenticateVerifiedUser(input: {
  email: string;
  password: string;
}): Promise<UserProfile | null> {
  const user = await authenticateUser(input);
  if (!user) {
    return null;
  }
  if (!(await isEmailVerified(user.id))) {
    throw new EmailNotVerifiedError(user.email);
  }
  return user;
}

export async function upsertGoogleUser(input: {
  googleSub: string;
  email: string;
  displayName: string;
  avatarUrl?: string | null;
}): Promise<UserProfile> {
  const sub = typeof input.googleSub === "string" ? input.googleSub.trim() : "";
  if (!sub) {
    throw new AuthValidationError("Google subject identifier is required.");
  }

  const email = validateEmailOrThrow(input.email);
  const fallbackName = email.split("@")[0] || "Learner";
  const rawName =
    typeof input.displayName === "string" && input.displayName.trim()
      ? input.displayName.trim()
      : fallbackName;
  const cleanName = rawName.slice(0, 120);
  const cleanAvatar =
    typeof input.avatarUrl === "string" && input.avatarUrl.trim()
      ? input.avatarUrl.trim()
      : null;

  const db = await getDbClient();
  const ts = nowIso();

  return db.transaction(async (tx) => {
    const bySub = await tx.queryOne<UserRow>(
      `SELECT id, email, display_name, avatar_url, google_sub, role, created_at, updated_at
       FROM users
       WHERE google_sub = ?
       LIMIT 1`,
      [sub]
    );

    if (bySub) {
      const nextName = bySub.display_name.trim() ? bySub.display_name : cleanName;
      const nextAvatar = cleanAvatar ?? bySub.avatar_url;
      await tx.execute(
        `UPDATE users
         SET display_name = ?,
             avatar_url = ?,
             email_verified_at = COALESCE(NULLIF(TRIM(email_verified_at), ''), ?),
             updated_at = ?
         WHERE id = ?`,
        [nextName, nextAvatar, ts, ts, bySub.id]
      );

      const refreshed = await tx.queryOne<UserRow>(
        `SELECT id, email, display_name, avatar_url, email_verified_at, role, created_at, updated_at
         FROM users
         WHERE id = ?`,
        [bySub.id]
      );
      if (!refreshed) {
        throw new Error("Failed to read updated Google user.");
      }
      return mapUserRow(refreshed);
    }

    const byEmail = await tx.queryOne<UserRow>(
      `SELECT id, email, display_name, avatar_url, google_sub, email_verified_at, role, created_at, updated_at
       FROM users
       WHERE email = ?
       LIMIT 1`,
      [email]
    );

    if (byEmail) {
      if (byEmail.id === LOCAL_GUEST_USER_ID) {
        throw new AuthValidationError("Reserved local guest email cannot be used.");
      }
      if (byEmail.google_sub && byEmail.google_sub !== sub) {
        throw new EmailConflictError(
          "This email is already linked to a different Google account."
        );
      }
      const nextName = byEmail.display_name.trim()
        ? byEmail.display_name
        : cleanName;
      const nextAvatar = byEmail.avatar_url ?? cleanAvatar;
      await tx.execute(
        `UPDATE users
         SET google_sub = ?,
             display_name = ?,
             avatar_url = ?,
             email_verified_at = COALESCE(NULLIF(TRIM(email_verified_at), ''), ?),
             updated_at = ?
         WHERE id = ?`,
        [sub, nextName, nextAvatar, ts, ts, byEmail.id]
      );

      const refreshed = await tx.queryOne<UserRow>(
        `SELECT id, email, display_name, avatar_url, email_verified_at, role, created_at, updated_at
         FROM users
         WHERE id = ?`,
        [byEmail.id]
      );
      if (!refreshed) {
        throw new Error("Failed to read linked Google user.");
      }
      return mapUserRow(refreshed);
    }

    const wasEmpty = (await countUsers()) === 0;
    const id = newId();
    await tx.execute(
      `INSERT INTO users (id, email, display_name, avatar_url, password_hash, google_sub, email_verified_at, role, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, 'learner', ?, ?)`,
      [id, email, cleanName, cleanAvatar, sub, ts, ts, ts]
    );

    if (wasEmpty) {
      await claimLegacyWorkspaceForFirstUser(id);
    }

    const created = await tx.queryOne<UserRow>(
      `SELECT id, email, display_name, avatar_url, email_verified_at, role, created_at, updated_at
       FROM users
       WHERE id = ?`,
      [id]
    );
    if (!created) {
      throw new Error("Failed to read newly created Google user.");
    }
    return mapUserRow(created);
  });
}

export async function updateUserDisplayName(
  userId: string,
  displayName: string
): Promise<UserProfile> {
  const cleanName = validateDisplayNameOrThrow(displayName);
  const db = await getDbClient();
  const ts = nowIso();
  const res = await db.execute(
    `UPDATE users
     SET display_name = ?, updated_at = ?
     WHERE id = ?`,
    [cleanName, ts, userId]
  );

  if (res.changes === 0) {
    throw new UnauthorizedError("User account not found.");
  }

  const updated = await db.queryOne<UserRow>(
    `SELECT id, email, display_name, avatar_url, email_verified_at, role, created_at, updated_at
     FROM users
     WHERE id = ?
     LIMIT 1`,
    [userId]
  );
  if (!updated) {
    throw new UnauthorizedError("User account not found.");
  }

  return mapUserRow(updated);
}

/**
 * Deletes expired temporary guest workspaces (including stored PDF assets in
 * local disk or the workspace owner's temporary Drive folder).
 */
export async function cleanupExpiredGuestUsers(
  maxAgeMs: number = GUEST_SESSION_TTL_SEC * 1000
): Promise<number> {
  const db = await getDbClient();
  const cutoffIso = new Date(Date.now() - Math.max(0, maxAgeMs)).toISOString();
  const expiredRows = await db.query<{ id: string }>(
    `SELECT id
     FROM users
     WHERE role = 'guest' AND id != ? AND created_at <= ?
     ORDER BY created_at ASC
     LIMIT 20`,
    [LOCAL_GUEST_USER_ID, cutoffIso]
  );
  if (expiredRows.length === 0) {
    return 0;
  }

  const { deleteStoredPdfAssetQuietly, listStoredPdfFilesByUser } = await import(
    "@/lib/storage"
  );

  let cleaned = 0;
  for (const guest of expiredRows) {
    const pdfRows = await listStoredPdfFilesByUser(guest.id).catch(() => []);
    for (const pdf of pdfRows) {
      await deleteStoredPdfAssetQuietly(pdf).catch(() => {});
    }

    await db.transaction(async (tx) => {
      await tx.execute("DELETE FROM stored_pdf_files WHERE user_id = ?", [
        guest.id,
      ]);
      await tx.execute("DELETE FROM ca_clippings WHERE user_id = ?", [guest.id]);
      await tx.execute("DELETE FROM ca_ingestion_jobs WHERE user_id = ?", [
        guest.id,
      ]);
      await tx.execute("DELETE FROM blueprint_intake_uploads WHERE user_id = ?", [
        guest.id,
      ]);
      await tx.execute("DELETE FROM time_events WHERE user_id = ?", [guest.id]);
      await tx.execute("DELETE FROM goal_tracks WHERE user_id = ?", [guest.id]);
      await tx.execute("DELETE FROM exam_profiles WHERE user_id = ?", [
        guest.id,
      ]);
      await tx.execute("DELETE FROM subjects WHERE user_id = ?", [guest.id]);
      await tx.execute("DELETE FROM storage_egress_daily WHERE user_id = ?", [
        guest.id,
      ]);
      await tx.execute(
        "DELETE FROM users WHERE id = ? AND role = 'guest'",
        [guest.id]
      );
    });
    cleaned += 1;
  }

  return cleaned;
}

/**
 * Provisions a fresh, isolated 24-hour temporary guest account and session so
 * testers can try all Study Studio features without registering.
 */
export async function createGuestTestingSession(opts?: {
  ttlSec?: number;
}): Promise<{
  user: UserProfile;
  rawToken: string;
  expiresAt: string;
}> {
  await cleanupExpiredGuestUsers().catch(() => 0);

  const db = await getDbClient();
  const rawUuid = crypto.randomUUID();
  const id = `guest_${rawUuid}`;
  const shortTag = rawUuid.replace(/-/g, "").slice(0, 12);
  const email = `guest+${shortTag}@temp.study-studio.local`;
  const ts = nowIso();
  const ttlSec =
    typeof opts?.ttlSec === "number" &&
    Number.isFinite(opts.ttlSec) &&
    opts.ttlSec > 0
      ? opts.ttlSec
      : GUEST_SESSION_TTL_SEC;

  await db.execute(
    `INSERT INTO users (id, email, display_name, avatar_url, password_hash, google_sub, email_verified_at, role, created_at, updated_at)
     VALUES (?, ?, 'Guest Tester', NULL, NULL, NULL, ?, 'guest', ?, ?)`,
    [id, email, ts, ts, ts]
  );

  const row = await db.queryOne<UserRow>(
    `SELECT id, email, display_name, avatar_url, email_verified_at, role, created_at, updated_at
     FROM users
     WHERE id = ?
     LIMIT 1`,
    [id]
  );
  if (!row) {
    throw new Error("Failed to read newly created guest session user.");
  }

  const { rawToken, expiresAt } = await createUserSession(id, { ttlSec });
  return {
    user: mapUserRow(row),
    rawToken,
    expiresAt,
  };
}
