import crypto from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import {
  LOCAL_GUEST_USER_ID,
  claimLegacyWorkspaceForFirstUser,
  countUsers,
  getDb,
  newId,
  nowIso,
} from "@/lib/db";
import {
  hashPassword,
  validatePasswordInput,
  verifyPassword,
} from "@/lib/auth/password";
import type { UserProfile } from "@/types/study-studio-v5";

export const SESSION_COOKIE_NAME = "study_studio_session";
export const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days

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

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  password_hash?: string | null;
  google_sub?: string | null;
  role: string;
  created_at: string;
  updated_at: string;
}

function mapUserRow(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    display_name: row.display_name,
    avatar_url: row.avatar_url ?? null,
    role: row.role,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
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

export function createUserSession(userId: string): {
  rawToken: string;
  expiresAt: string;
} {
  const db = getDb();
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(rawToken);
  const createdAt = nowIso();
  const expiresAt = new Date(
    Date.now() + SESSION_MAX_AGE_SEC * 1000
  ).toISOString();

  db.prepare(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(newId(), userId, tokenHash, expiresAt, createdAt);

  // Opportunistic cleanup of expired sessions for this user.
  db.prepare(
    "DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?"
  ).run(userId, createdAt);

  return { rawToken, expiresAt };
}

export function setSessionCookie(
  res: NextResponse,
  rawToken: string,
  expiresAt?: string
): void {
  const parsedExpires = expiresAt ? new Date(expiresAt) : undefined;
  res.cookies.set(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC,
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

export function deleteSessionByRawToken(rawToken: string): void {
  const trimmed = (rawToken || "").trim();
  if (!trimmed) return;
  const tokenHash = hashSessionToken(trimmed);
  getDb().prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
}

export async function getSessionUser(
  req?: Request | NextRequest
): Promise<UserProfile | null> {
  try {
    const rawToken = await extractSessionToken(req);
    if (!rawToken) return null;

    const tokenHash = hashSessionToken(rawToken);
    const db = getDb();
    const row = db
      .prepare(
        `SELECT
          u.id,
          u.email,
          u.display_name,
          u.avatar_url,
          u.role,
          u.created_at,
          u.updated_at,
          s.id AS session_id,
          s.expires_at AS session_expires_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?
         LIMIT 1`
      )
      .get(tokenHash) as
      | (UserRow & { session_id: string; session_expires_at: string })
      | undefined;

    if (!row) return null;

    const expiresMs = Date.parse(row.session_expires_at);
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      db.prepare("DELETE FROM sessions WHERE id = ?").run(row.session_id);
      return null;
    }

    return mapUserRow(row);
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
    return sessionUser;
  }

  // Strictly local-first single-user mode: never gate with multi-user OAuth/login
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

  const db = getDb();
  const existing = db
    .prepare("SELECT id FROM users WHERE email = ? LIMIT 1")
    .get(email) as { id: string } | undefined;
  if (existing) {
    throw new EmailConflictError();
  }

  const passwordHash = await hashPassword(input.password);
  const id = newId();
  const ts = nowIso();

  const tx = db.transaction(() => {
    const existingInsideTx = db
      .prepare("SELECT id FROM users WHERE email = ? LIMIT 1")
      .get(email) as { id: string } | undefined;
    if (existingInsideTx) {
      throw new EmailConflictError();
    }

    const wasEmpty = countUsers() === 0;
    db.prepare(
      `INSERT INTO users (id, email, display_name, avatar_url, password_hash, google_sub, role, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, NULL, 'learner', ?, ?)`
    ).run(id, email, displayName, passwordHash, ts, ts);

    if (wasEmpty) {
      claimLegacyWorkspaceForFirstUser(id);
    }

    const row = db
      .prepare(
        `SELECT id, email, display_name, avatar_url, role, created_at, updated_at
         FROM users
         WHERE id = ?
         LIMIT 1`
      )
      .get(id) as UserRow;
    return mapUserRow(row);
  });

  try {
    return tx();
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes("UNIQUE constraint failed: users.email")
    ) {
      throw new EmailConflictError();
    }
    throw err;
  }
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

  const row = getDb()
    .prepare(
      `SELECT id, email, display_name, avatar_url, password_hash, role, created_at, updated_at
       FROM users
       WHERE email = ?
       LIMIT 1`
    )
    .get(email) as UserRow | undefined;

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

export function upsertGoogleUser(input: {
  googleSub: string;
  email: string;
  displayName: string;
  avatarUrl?: string | null;
}): UserProfile {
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

  const db = getDb();
  const ts = nowIso();

  const tx = db.transaction(() => {
    const bySub = db
      .prepare(
        `SELECT id, email, display_name, avatar_url, google_sub, role, created_at, updated_at
         FROM users
         WHERE google_sub = ?
         LIMIT 1`
      )
      .get(sub) as UserRow | undefined;

    if (bySub) {
      const nextName = bySub.display_name.trim() ? bySub.display_name : cleanName;
      const nextAvatar = cleanAvatar ?? bySub.avatar_url;
      db.prepare(
        `UPDATE users
         SET display_name = ?, avatar_url = ?, updated_at = ?
         WHERE id = ?`
      ).run(nextName, nextAvatar, ts, bySub.id);

      const refreshed = db
        .prepare(
          `SELECT id, email, display_name, avatar_url, role, created_at, updated_at
           FROM users
           WHERE id = ?`
        )
        .get(bySub.id) as UserRow;
      return mapUserRow(refreshed);
    }

    const byEmail = db
      .prepare(
        `SELECT id, email, display_name, avatar_url, google_sub, role, created_at, updated_at
         FROM users
         WHERE email = ?
         LIMIT 1`
      )
      .get(email) as UserRow | undefined;

    if (byEmail) {
      if (byEmail.google_sub && byEmail.google_sub !== sub) {
        throw new EmailConflictError(
          "This email is already linked to a different Google account."
        );
      }
      const nextName = byEmail.display_name.trim()
        ? byEmail.display_name
        : cleanName;
      const nextAvatar = byEmail.avatar_url ?? cleanAvatar;
      db.prepare(
        `UPDATE users
         SET google_sub = ?, display_name = ?, avatar_url = ?, updated_at = ?
         WHERE id = ?`
      ).run(sub, nextName, nextAvatar, ts, byEmail.id);

      const refreshed = db
        .prepare(
          `SELECT id, email, display_name, avatar_url, role, created_at, updated_at
           FROM users
           WHERE id = ?`
        )
        .get(byEmail.id) as UserRow;
      return mapUserRow(refreshed);
    }

    const wasEmpty = countUsers() === 0;
    const id = newId();
    db.prepare(
      `INSERT INTO users (id, email, display_name, avatar_url, password_hash, google_sub, role, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, 'learner', ?, ?)`
    ).run(id, email, cleanName, cleanAvatar, sub, ts, ts);

    if (wasEmpty) {
      claimLegacyWorkspaceForFirstUser(id);
    }

    const created = db
      .prepare(
        `SELECT id, email, display_name, avatar_url, role, created_at, updated_at
         FROM users
         WHERE id = ?`
      )
      .get(id) as UserRow;
    return mapUserRow(created);
  });

  return tx();
}

export function updateUserDisplayName(
  userId: string,
  displayName: string
): UserProfile {
  const cleanName = validateDisplayNameOrThrow(displayName);
  const db = getDb();
  const ts = nowIso();
  const res = db
    .prepare(
      `UPDATE users
       SET display_name = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(cleanName, ts, userId);

  if (res.changes === 0) {
    throw new UnauthorizedError("User account not found.");
  }

  const updated = db
    .prepare(
      `SELECT id, email, display_name, avatar_url, role, created_at, updated_at
       FROM users
       WHERE id = ?
       LIMIT 1`
    )
    .get(userId) as UserRow;

  return mapUserRow(updated);
}
