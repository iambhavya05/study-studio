import crypto from "node:crypto";
import { LOCAL_GUEST_USER_ID, newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import type { UserProfile } from "@/types/study-studio-v5";

export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export type VerificationTokenErrorCode =
  | "INVALID_TOKEN"
  | "EXPIRED_TOKEN"
  | "ALREADY_USED_TOKEN";

export class VerificationTokenError extends Error {
  status = 400;
  code: VerificationTokenErrorCode;

  constructor(message: string, code: VerificationTokenErrorCode) {
    super(message);
    this.name = "VerificationTokenError";
    this.code = code;
  }
}

export type VerifiedUserProfile = UserProfile & {
  email_verified_at?: string | null;
};

export interface SendVerificationEmailResult {
  delivered: boolean;
  mode: "resend" | "dev_preview" | "unconfigured";
  previewUrl?: string;
  error?: string;
}

interface VerificationTokenRow {
  id: string;
  user_id: string;
  email: string;
  expires_at: string;
  used_at: string | null;
}

interface UserProfileRow {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  role: string;
  email_verified_at: string | null;
  created_at: string;
  updated_at: string;
}

function hashVerificationToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseSafeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export async function createEmailVerificationToken(
  userId: string,
  email: string
): Promise<{ rawToken: string; expiresAt: string }> {
  const cleanUserId = (userId || "").trim();
  const cleanEmail = (email || "").trim().toLowerCase();
  if (!cleanUserId || cleanUserId === LOCAL_GUEST_USER_ID || !cleanEmail) {
    throw new Error("Valid userId and email are required for verification.");
  }

  const db = await getDbClient();
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashVerificationToken(rawToken);
  const createdAt = nowIso();
  const expiresAt = new Date(
    Date.now() + EMAIL_VERIFICATION_TTL_MS
  ).toISOString();

  await db.transaction(async (tx) => {
    await tx.execute(
      `UPDATE email_verification_tokens
       SET used_at = ?
       WHERE user_id = ? AND used_at IS NULL`,
      [createdAt, cleanUserId]
    );

    await tx.execute(
      `INSERT INTO email_verification_tokens (
         id, user_id, email, token_hash, expires_at, used_at, created_at
       ) VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      [newId(), cleanUserId, cleanEmail, tokenHash, expiresAt, createdAt]
    );
  });

  return { rawToken, expiresAt };
}

export async function consumeEmailVerificationToken(
  rawToken: string
): Promise<VerifiedUserProfile> {
  const trimmed = typeof rawToken === "string" ? rawToken.trim() : "";
  if (!trimmed) {
    throw new VerificationTokenError(
      "Verification token is missing or invalid.",
      "INVALID_TOKEN"
    );
  }

  const tokenHash = hashVerificationToken(trimmed);
  const db = await getDbClient();
  const now = nowIso();
  const nowMs = Date.now();

  return db.transaction(async (tx) => {
    const tokenRow = await tx.queryOne<VerificationTokenRow>(
      `SELECT id, user_id, email, expires_at, used_at
       FROM email_verification_tokens
       WHERE token_hash = ?
       LIMIT 1`,
      [tokenHash]
    );

    if (!tokenRow) {
      throw new VerificationTokenError(
        "This verification link is invalid.",
        "INVALID_TOKEN"
      );
    }

    if (tokenRow.used_at) {
      throw new VerificationTokenError(
        "This verification link has already been used.",
        "ALREADY_USED_TOKEN"
      );
    }

    const expiresMs = Date.parse(tokenRow.expires_at);
    if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
      throw new VerificationTokenError(
        "This verification link has expired. Please request a new one.",
        "EXPIRED_TOKEN"
      );
    }

    const existingUser = await tx.queryOne<{ id: string }>(
      `SELECT id
       FROM users
       WHERE id = ? AND id != ?
       LIMIT 1`,
      [tokenRow.user_id, LOCAL_GUEST_USER_ID]
    );

    if (!existingUser) {
      throw new VerificationTokenError(
        "This verification link is invalid.",
        "INVALID_TOKEN"
      );
    }

    await tx.execute(
      `UPDATE email_verification_tokens
       SET used_at = ?
       WHERE user_id = ? AND used_at IS NULL`,
      [now, tokenRow.user_id]
    );

    await tx.execute(
      `UPDATE users
       SET email_verified_at = ?, updated_at = ?
       WHERE id = ?`,
      [now, now, tokenRow.user_id]
    );

    const updated = await tx.queryOne<UserProfileRow>(
      `SELECT id, email, display_name, avatar_url, role, email_verified_at, created_at, updated_at
       FROM users
       WHERE id = ?
       LIMIT 1`,
      [tokenRow.user_id]
    );
    if (!updated) {
      throw new VerificationTokenError(
        "This verification link is invalid.",
        "INVALID_TOKEN"
      );
    }

    return {
      id: updated.id,
      email: updated.email,
      display_name: updated.display_name,
      avatar_url: updated.avatar_url ?? null,
      role: updated.role,
      email_verified_at: updated.email_verified_at ?? now,
      created_at: updated.created_at,
      updated_at: updated.updated_at,
    };
  });
}

export async function checkResendCooldown(
  email: string,
  cooldownSec = 60
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const cleanEmail = (email || "").trim().toLowerCase();
  if (!cleanEmail || cooldownSec <= 0) {
    return { allowed: true, retryAfterSec: 0 };
  }

  const db = await getDbClient();
  const row = await db.queryOne<{ created_at: string }>(
    `SELECT created_at
     FROM email_verification_tokens
     WHERE email = ?
     ORDER BY created_at DESC
     LIMIT 1`,
    [cleanEmail]
  );

  if (!row?.created_at) {
    return { allowed: true, retryAfterSec: 0 };
  }

  const createdMs = Date.parse(row.created_at);
  if (!Number.isFinite(createdMs)) {
    return { allowed: true, retryAfterSec: 0 };
  }

  const cooldownMs = cooldownSec * 1000;
  const elapsedMs = Date.now() - createdMs;
  if (elapsedMs < cooldownMs) {
    const remainingSec = Math.ceil((cooldownMs - elapsedMs) / 1000);
    return {
      allowed: false,
      retryAfterSec: Math.min(cooldownSec, Math.max(1, remainingSec)),
    };
  }

  return { allowed: true, retryAfterSec: 0 };
}

export function buildVerificationUrl(rawToken: string, req?: Request): string {
  const configured = parseSafeOrigin(
    process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? ""
  );
  let origin = configured;

  if (!origin && req) {
    const forwardedHost = req.headers
      .get("x-forwarded-host")
      ?.split(",")[0]
      ?.trim();
    const forwardedProto = req.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();

    if (forwardedHost) {
      let fallbackProto = "https";
      try {
        fallbackProto =
          new URL(req.url).protocol === "http:" ? "http" : "https";
      } catch {
        // default to https
      }
      const proto =
        forwardedProto === "http" || forwardedProto === "https"
          ? forwardedProto
          : fallbackProto;
      try {
        const candidate = new URL(`${proto}://${forwardedHost}`);
        if (
          candidate.host.toLowerCase() === forwardedHost.toLowerCase() &&
          candidate.pathname === "/" &&
          !candidate.search &&
          !candidate.hash
        ) {
          origin = candidate.origin;
        }
      } catch {
        // fall through to req.url origin
      }
    }

    if (!origin) {
      origin = parseSafeOrigin(req.url);
    }
  }

  const safeOrigin = origin ?? "http://localhost:3000";
  return `${safeOrigin}/verify-email?token=${encodeURIComponent(rawToken)}`;
}

export async function sendVerificationEmail(input: {
  email: string;
  displayName: string;
  verifyUrl: string;
  fetchFn?: typeof fetch;
}): Promise<SendVerificationEmailResult> {
  const apiKey = (process.env.RESEND_API_KEY ?? "").trim();
  const from = (process.env.EMAIL_FROM ?? "").trim();

  if (apiKey && from) {
    const fetchImpl = input.fetchFn ?? fetch;
    const safeName = escapeHtml(input.displayName.trim() || "Learner");
    const safeUrl = escapeHtml(input.verifyUrl);

    const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background-color:#faf8f5;color:#1c1917;font-family:Georgia,'Times New Roman',serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background-color:#ffffff;border:1px solid #e5dfd5;border-radius:12px;">
      <tr>
        <td style="padding:32px 28px;">
          <p style="margin:0 0 8px;font-family:system-ui,-apple-system,sans-serif;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#9a3412;font-weight:600;">
            Study Studio
          </p>
          <h1 style="margin:0 0 16px;font-size:24px;line-height:1.25;color:#1c1917;font-weight:600;">
            Verify your email address
          </h1>
          <p style="margin:0 0 16px;font-family:system-ui,-apple-system,sans-serif;font-size:15px;line-height:1.6;color:#57534e;">
            Hi ${safeName}, confirm your email address to activate your Study Studio account and start studying.
          </p>
          <p style="margin:24px 0;">
            <a href="${safeUrl}" style="display:inline-block;background-color:#9a3412;color:#ffffff;text-decoration:none;font-family:system-ui,-apple-system,sans-serif;font-size:14px;font-weight:600;padding:12px 22px;border-radius:8px;">
              Verify email address
            </a>
          </p>
          <p style="margin:0 0 8px;font-family:system-ui,-apple-system,sans-serif;font-size:13px;line-height:1.5;color:#57534e;">
            This link expires in 24 hours. If you did not create an account, you can safely ignore this email.
          </p>
          <p style="margin:16px 0 0;font-family:system-ui,-apple-system,sans-serif;font-size:12px;line-height:1.5;color:#78716c;word-break:break-all;">
            Or copy and paste this link into your browser:<br />
            <a href="${safeUrl}" style="color:#9a3412;">${safeUrl}</a>
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

    const text = [
      `Hi ${input.displayName.trim() || "Learner"},`,
      "",
      "Verify your email address to activate your Study Studio account:",
      input.verifyUrl,
      "",
      "This link expires in 24 hours. If you did not create an account, you can safely ignore this email.",
    ].join("\n");

    try {
      const response = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [input.email],
          subject: "Verify your Study Studio email",
          html,
          text,
        }),
      });

      if (response.ok) {
        return { delivered: true, mode: "resend" };
      }

      let detail = `HTTP ${response.status}`;
      try {
        const errBody = (await response.json()) as { message?: string };
        if (typeof errBody?.message === "string" && errBody.message.trim()) {
          detail = errBody.message.trim().slice(0, 200);
        }
      } catch {
        // ignore non-JSON error body
      }

      return {
        delivered: false,
        mode: "unconfigured",
        error: `Verification email could not be delivered (${detail}).`,
      };
    } catch (err) {
      const message =
        err instanceof Error ? err.message.slice(0, 200) : "network error";
      return {
        delivered: false,
        mode: "unconfigured",
        error: `Verification email could not be delivered (${message}).`,
      };
    }
  }

  if (
    process.env.EMAIL_VERIFICATION_DEV_PREVIEW === "true" ||
    process.env.ALLOW_LOCAL_GUEST === "true"
  ) {
    return {
      delivered: false,
      mode: "dev_preview",
      previewUrl: input.verifyUrl,
    };
  }

  return {
    delivered: false,
    mode: "unconfigured",
    error:
      "Email delivery is not configured on this server (missing RESEND_API_KEY / EMAIL_FROM).",
  };
}
