import {
  getActiveUserScope,
  getProviderKeySettingName,
  LOCAL_GUEST_USER_ID,
  nowIso,
} from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { isValidAIProvider, type AIProviderId } from "./models";

export const GLOBAL_QUOTA_SCOPE_KEY = "__global__";
export const DEFAULT_GLOBAL_DAILY_CALLS = 200;
export const DEFAULT_USER_DAILY_CALLS = 30;

export type QuotaErrorCode =
  | "AI_GLOBAL_QUOTA_EXCEEDED"
  | "AI_USER_QUOTA_EXCEEDED";

export class QuotaExceededError extends Error {
  readonly status = 429;
  readonly code: QuotaErrorCode;
  readonly scope: "global" | "user";
  readonly limit: number;
  readonly used: number;
  readonly usageDate: string;

  constructor(
    code: QuotaErrorCode,
    message: string,
    meta: {
      scope: "global" | "user";
      limit: number;
      used: number;
      usageDate: string;
    }
  ) {
    super(message);
    this.name = "QuotaExceededError";
    this.code = code;
    this.scope = meta.scope;
    this.limit = meta.limit;
    this.used = meta.used;
    this.usageDate = meta.usageDate;
  }
}

export interface QuotaLimits {
  globalDailyLimit: number;
  userDailyLimit: number;
}

export interface QuotaStatus {
  usageDate: string;
  userId: string;
  isByok: boolean;
  globalUsed: number;
  globalDailyLimit: number;
  globalRemaining: number;
  userUsed: number;
  userDailyLimit: number;
  userRemaining: number | null;
}

export interface ConsumeAiQuotaInput {
  userId?: string | null;
  isByok: boolean;
  calls?: number;
  usageDate?: string;
}

function parseNonNegativeIntEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.floor(parsed);
}

function normalizeUserId(userId?: string | null): string {
  const trimmed = typeof userId === "string" ? userId.trim() : "";
  return trimmed || LOCAL_GUEST_USER_ID;
}

function isScopedUserId(userId: string): boolean {
  return Boolean(userId && userId !== LOCAL_GUEST_USER_ID);
}

export function getQuotaUtcDate(date?: Date): string {
  return (date ?? new Date()).toISOString().slice(0, 10);
}

/**
 * Dynamically read quota limits from environment variables on every call
 * so runtime configuration and tests stay isolated without module reloads.
 */
export function getQuotaLimits(): QuotaLimits {
  return {
    globalDailyLimit: parseNonNegativeIntEnv(
      process.env.MANAGED_AI_DAILY_CALLS,
      DEFAULT_GLOBAL_DAILY_CALLS
    ),
    userDailyLimit: parseNonNegativeIntEnv(
      process.env.MANAGED_AI_USER_DAILY_CALLS,
      DEFAULT_USER_DAILY_CALLS
    ),
  };
}

/**
 * Returns the platform-managed Gemini API key from environment variables, if configured.
 */
export function getManagedGeminiApiKey(): string | null {
  const key = (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    ""
  ).trim();
  return key || null;
}

/**
 * Resolves the active Gemini API key for the explicit or ambient user scope:
 * prefers the user's BYOK `gemini_api_key` setting and falls back to the
 * platform-managed `GEMINI_API_KEY` / `GOOGLE_API_KEY` env secret.
 */
export async function resolveGeminiApiKey(
  explicitUserId?: string | null
): Promise<{ apiKey: string; isByok: boolean } | null> {
  const effectiveUserId =
    explicitUserId !== undefined ? explicitUserId : getActiveUserScope();
  const normalizedUserId = normalizeUserId(effectiveUserId);
  const byokKey = await readUserSettingValue(normalizedUserId, "gemini_api_key");
  if (byokKey) {
    return { apiKey: byokKey, isByok: true };
  }
  const managedKey = getManagedGeminiApiKey();
  if (managedKey) {
    return { apiKey: managedKey, isByok: false };
  }
  return null;
}

async function readUserSettingValue(
  userId: string,
  key: string
): Promise<string> {
  const db = await getDbClient();
  if (isScopedUserId(userId)) {
    const row = await db.queryOne<{ value?: string }>(
      "SELECT value FROM user_settings WHERE user_id = ? AND key = ?",
      [userId, key]
    );
    return typeof row?.value === "string" ? row.value.trim() : "";
  }
  const row = await db.queryOne<{ value?: string }>(
    "SELECT value FROM settings WHERE key = ?",
    [key]
  );
  return typeof row?.value === "string" ? row.value.trim() : "";
}

/**
 * Checks whether the given user owns a non-empty provider API key in SQLite/Postgres
 * (`user_settings` for scoped users, `settings` for `__local__`).
 * Never treats platform env keys (GEMINI_API_KEY / GOOGLE_API_KEY) as BYOK.
 */
export async function isByokUser(
  userId?: string | null,
  provider?: string
): Promise<boolean> {
  const normalizedUserId = normalizeUserId(userId);
  let resolvedProvider: AIProviderId;
  if (provider && isValidAIProvider(provider)) {
    resolvedProvider = provider;
  } else {
    const saved = await readUserSettingValue(normalizedUserId, "ai_provider");
    resolvedProvider = isValidAIProvider(saved) ? saved : "gemini";
  }

  if (resolvedProvider === "openai_compatible") {
    const localKey = await readUserSettingValue(
      normalizedUserId,
      "local_api_key"
    );
    if (localKey) return true;
    const localBaseUrl = await readUserSettingValue(
      normalizedUserId,
      "local_base_url"
    );
    return Boolean(localBaseUrl);
  }

  const keySettingName = getProviderKeySettingName(resolvedProvider);
  return (await readUserSettingValue(normalizedUserId, keySettingName)).length > 0;
}

async function readUsageCount(
  usageDate: string,
  scopeKey: string
): Promise<number> {
  const db = await getDbClient();
  const row = await db.queryOne<{ call_count?: number }>(
    "SELECT call_count FROM ai_usage_daily WHERE usage_date = ? AND scope_key = ?",
    [usageDate, scopeKey]
  );
  return Math.max(0, Math.floor(Number(row?.call_count ?? 0)));
}

function buildQuotaStatus(params: {
  usageDate: string;
  userId: string;
  isByok: boolean;
  globalUsed: number;
  userUsed: number;
  limits: QuotaLimits;
}): QuotaStatus {
  const { usageDate, userId, isByok, globalUsed, userUsed, limits } = params;
  return {
    usageDate,
    userId,
    isByok,
    globalUsed,
    globalDailyLimit: limits.globalDailyLimit,
    globalRemaining: Math.max(0, limits.globalDailyLimit - globalUsed),
    userUsed,
    userDailyLimit: limits.userDailyLimit,
    userRemaining: isByok
      ? null
      : Math.max(0, limits.userDailyLimit - userUsed),
  };
}

/**
 * Atomically checks and consumes AI call quota inside a single DB transaction.
 * Global daily ceiling applies to ALL users (managed and BYOK).
 * Per-user daily cap applies only to non-BYOK (managed AI) users.
 * Neither counter is incremented if either check fails.
 */
export async function consumeAiQuotaOrThrow(
  input: ConsumeAiQuotaInput
): Promise<QuotaStatus> {
  const userId = normalizeUserId(input.userId);
  const isByok = Boolean(input.isByok);
  const calls = input.calls === undefined ? 1 : Math.floor(input.calls);
  if (!Number.isFinite(calls) || calls < 0) {
    throw new Error("Quota calls count must be a non-negative integer.");
  }

  const usageDate = (input.usageDate || "").trim() || getQuotaUtcDate();
  const limits = getQuotaLimits();
  const db = await getDbClient();
  const ts = nowIso();

  return db.transaction(async (tx) => {
    const ensureSql = `INSERT OR IGNORE INTO ai_usage_daily (usage_date, scope_key, call_count, updated_at)
       VALUES (?, ?, 0, ?)`;
    const rowLock = tx.dialect === "postgres" ? " FOR UPDATE" : "";
    const getSql = `SELECT call_count FROM ai_usage_daily
       WHERE usage_date = ? AND scope_key = ?${rowLock}`;

    await tx.execute(ensureSql, [usageDate, GLOBAL_QUOTA_SCOPE_KEY, ts]);
    if (!isByok) {
      await tx.execute(ensureSql, [usageDate, userId, ts]);
    }

    const globalRow = await tx.queryOne<{ call_count?: number }>(getSql, [
      usageDate,
      GLOBAL_QUOTA_SCOPE_KEY,
    ]);
    const globalCount = Math.max(
      0,
      Math.floor(Number(globalRow?.call_count ?? 0))
    );

    const userRow = await tx.queryOne<{ call_count?: number }>(getSql, [
      usageDate,
      userId,
    ]);
    const userCount = Math.max(0, Math.floor(Number(userRow?.call_count ?? 0)));

    if (calls === 0) {
      return buildQuotaStatus({
        usageDate,
        userId,
        isByok,
        globalUsed: globalCount,
        userUsed: userCount,
        limits,
      });
    }

    if (globalCount + calls > limits.globalDailyLimit) {
      throw new QuotaExceededError(
        "AI_GLOBAL_QUOTA_EXCEEDED",
        `Daily global AI quota exceeded (${globalCount}/${limits.globalDailyLimit} calls used on ${usageDate}). Please try again tomorrow UTC.`,
        {
          scope: "global",
          limit: limits.globalDailyLimit,
          used: globalCount,
          usageDate,
        }
      );
    }

    if (!isByok && userCount + calls > limits.userDailyLimit) {
      throw new QuotaExceededError(
        "AI_USER_QUOTA_EXCEEDED",
        `Daily managed AI quota exceeded for your account (${userCount}/${limits.userDailyLimit} calls used on ${usageDate}). Add your own API key in Settings or try again tomorrow UTC.`,
        {
          scope: "user",
          limit: limits.userDailyLimit,
          used: userCount,
          usageDate,
        }
      );
    }

    const incrementSql = `UPDATE ai_usage_daily
       SET call_count = call_count + ?, updated_at = ?
       WHERE usage_date = ? AND scope_key = ? AND call_count + ? <= ?`;

    const globalInc = await tx.execute(incrementSql, [
      calls,
      ts,
      usageDate,
      GLOBAL_QUOTA_SCOPE_KEY,
      calls,
      limits.globalDailyLimit,
    ]);
    if (globalInc.changes === 0) {
      const latestGlobal = await tx.queryOne<{ call_count?: number }>(getSql, [
        usageDate,
        GLOBAL_QUOTA_SCOPE_KEY,
      ]);
      const latestCount = Math.max(
        0,
        Math.floor(Number(latestGlobal?.call_count ?? 0))
      );
      throw new QuotaExceededError(
        "AI_GLOBAL_QUOTA_EXCEEDED",
        `Daily global AI quota exceeded (${latestCount}/${limits.globalDailyLimit} calls used on ${usageDate}). Please try again tomorrow UTC.`,
        {
          scope: "global",
          limit: limits.globalDailyLimit,
          used: latestCount,
          usageDate,
        }
      );
    }

    if (!isByok) {
      const userInc = await tx.execute(incrementSql, [
        calls,
        ts,
        usageDate,
        userId,
        calls,
        limits.userDailyLimit,
      ]);
      if (userInc.changes === 0) {
        const latestUser = await tx.queryOne<{ call_count?: number }>(getSql, [
          usageDate,
          userId,
        ]);
        const latestCount = Math.max(
          0,
          Math.floor(Number(latestUser?.call_count ?? 0))
        );
        throw new QuotaExceededError(
          "AI_USER_QUOTA_EXCEEDED",
          `Daily managed AI quota exceeded for your account (${latestCount}/${limits.userDailyLimit} calls used on ${usageDate}). Add your own API key in Settings or try again tomorrow UTC.`,
          {
            scope: "user",
            limit: limits.userDailyLimit,
            used: latestCount,
            usageDate,
          }
        );
      }
    }

    return buildQuotaStatus({
      usageDate,
      userId,
      isByok,
      globalUsed: globalCount + calls,
      userUsed: isByok ? userCount : userCount + calls,
      limits,
    });
  });
}

/**
 * Reads the current UTC daily AI quota usage and limits without mutating rows.
 */
export async function getAiQuotaStatus(
  userId?: string | null,
  opts?: { isByok?: boolean; usageDate?: string; provider?: string }
): Promise<QuotaStatus> {
  const normalizedUserId = normalizeUserId(userId);
  const usageDate = (opts?.usageDate || "").trim() || getQuotaUtcDate();
  const isByok =
    opts?.isByok !== undefined
      ? Boolean(opts.isByok)
      : await isByokUser(normalizedUserId, opts?.provider);
  const limits = getQuotaLimits();
  const globalUsed = await readUsageCount(usageDate, GLOBAL_QUOTA_SCOPE_KEY);
  const userUsed = await readUsageCount(usageDate, normalizedUserId);

  return buildQuotaStatus({
    usageDate,
    userId: normalizedUserId,
    isByok,
    globalUsed,
    userUsed,
    limits,
  });
}
