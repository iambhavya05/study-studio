import { nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { decryptSecret, encryptSecret } from "@/lib/auth/crypto";

const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

export class ReconsentRequiredError extends Error {
  status = 401;
  code = "DRIVE_RECONSENT_REQUIRED";

  constructor(
    message = "Google Drive access needs to be re-authorized. Please sign in with Google again."
  ) {
    super(message);
    this.name = "ReconsentRequiredError";
  }
}

interface GoogleTokenRow {
  user_id: string;
  google_sub: string;
  email: string;
  encrypted_refresh_token: string;
  scopes: string;
  access_token_expires_at: string | null;
  needs_reconsent: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export async function saveGoogleRefreshToken(input: {
  userId: string;
  googleSub: string;
  email: string;
  refreshToken: string;
  scopes: string;
  accessTokenExpiresAt?: string | null;
}): Promise<void> {
  const encrypted = encryptSecret(input.refreshToken);
  const ts = nowIso();
  const db = await getDbClient();
  await db.execute(
    `INSERT INTO user_google_tokens (
       user_id, google_sub, email, encrypted_refresh_token, scopes,
       access_token_expires_at, needs_reconsent, last_error, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       google_sub = excluded.google_sub,
       email = excluded.email,
       encrypted_refresh_token = excluded.encrypted_refresh_token,
       scopes = excluded.scopes,
       access_token_expires_at = excluded.access_token_expires_at,
       needs_reconsent = 0,
       last_error = NULL,
       updated_at = excluded.updated_at`,
    [
      input.userId,
      input.googleSub,
      input.email.trim().toLowerCase(),
      encrypted,
      input.scopes,
      input.accessTokenExpiresAt ?? null,
      ts,
      ts,
    ]
  );
}

export async function clearGoogleTokensForUser(
  userId: string,
  _reason?: string
): Promise<void> {
  void _reason;
  const db = await getDbClient();
  await db.execute("DELETE FROM user_google_tokens WHERE user_id = ?", [userId]);
}

export async function getGoogleTokenMeta(userId: string): Promise<{
  hasRefreshToken: boolean;
  needsReconsent: boolean;
  scopes: string | null;
  email: string | null;
  lastError: string | null;
}> {
  const db = await getDbClient();
  const row = await db.queryOne<
    Pick<
      GoogleTokenRow,
      | "encrypted_refresh_token"
      | "scopes"
      | "email"
      | "needs_reconsent"
      | "last_error"
    >
  >(
    `SELECT encrypted_refresh_token, scopes, email, needs_reconsent, last_error
     FROM user_google_tokens
     WHERE user_id = ?
     LIMIT 1`,
    [userId]
  );

  if (!row) {
    const userRow = await db.queryOne<{ google_sub: string | null }>(
      "SELECT google_sub FROM users WHERE id = ? LIMIT 1",
      [userId]
    );
    return {
      hasRefreshToken: false,
      needsReconsent: Boolean(userRow?.google_sub),
      scopes: null,
      email: null,
      lastError: null,
    };
  }

  const hasRefreshToken = Boolean(row.encrypted_refresh_token);
  return {
    hasRefreshToken,
    needsReconsent: Boolean(row.needs_reconsent) || !hasRefreshToken,
    scopes: row.scopes ?? null,
    email: row.email ?? null,
    lastError: row.last_error ?? null,
  };
}

export async function getValidGoogleAccessToken(
  userId: string,
  opts?: {
    fetchFn?: typeof fetch;
    clientId?: string;
    clientSecret?: string;
  }
): Promise<string> {
  const db = await getDbClient();
  const row = await db.queryOne<
    Pick<GoogleTokenRow, "encrypted_refresh_token" | "needs_reconsent">
  >(
    `SELECT encrypted_refresh_token, needs_reconsent
     FROM user_google_tokens
     WHERE user_id = ?
     LIMIT 1`,
    [userId]
  );

  if (!row || !row.encrypted_refresh_token || row.needs_reconsent === 1) {
    throw new ReconsentRequiredError();
  }

  const clientId =
    opts?.clientId ??
    process.env.AUTH_GOOGLE_ID ??
    process.env.GOOGLE_CLIENT_ID ??
    "";
  const clientSecret =
    opts?.clientSecret ??
    process.env.AUTH_GOOGLE_SECRET ??
    process.env.GOOGLE_CLIENT_SECRET ??
    "";
  if (!clientId || !clientSecret) {
    throw new Error(
      "AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET are required to refresh Google access tokens."
    );
  }

  const refreshToken = decryptSecret(row.encrypted_refresh_token);
  const fetchFn = opts?.fetchFn ?? fetch;

  const res = await fetchFn(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (payload.error === "invalid_grant") {
    await clearGoogleTokensForUser(userId, "invalid_grant");
    throw new ReconsentRequiredError(
      payload.error_description ||
        "Google Drive authorization expired or was revoked. Please sign in with Google again."
    );
  }

  if (!res.ok || !payload.access_token) {
    const errMsg =
      payload.error_description ||
      payload.error ||
      `Google token refresh failed with HTTP ${res.status}.`;
    await db.execute(
      "UPDATE user_google_tokens SET last_error = ?, updated_at = ? WHERE user_id = ?",
      [errMsg, nowIso(), userId]
    );
    throw new Error(errMsg);
  }

  const expiresAt =
    typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in)
      ? new Date(Date.now() + payload.expires_in * 1000).toISOString()
      : null;

  await db.execute(
    `UPDATE user_google_tokens
     SET access_token_expires_at = ?, last_error = NULL, needs_reconsent = 0, updated_at = ?
     WHERE user_id = ?`,
    [expiresAt, nowIso(), userId]
  );

  return payload.access_token;
}
