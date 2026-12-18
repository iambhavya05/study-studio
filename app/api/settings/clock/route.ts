import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import {
  DEFAULT_CLOCK_PREFERENCES,
  isValidDateFormat,
  isValidTimeFormat,
  isValidTimezone,
  normalizeClockPreferences,
  normalizeTimezonePreference,
} from "@/lib/clock/time-prefs";
import { LOCAL_GUEST_USER_ID, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import type { ClockPreferences } from "@/types/study-studio-v6-5";

interface UserClockPrefRow {
  user_id: string;
  time_format: string;
  date_format: string;
  timezone: string;
  show_seconds: number;
  show_exam_countdown: number;
  updated_at: string;
}

class ClockPrefValidationError extends Error {
  status = 400;
  code = "VALIDATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "ClockPrefValidationError";
  }
}

function rowToClockPreferences(row: UserClockPrefRow): ClockPreferences {
  return normalizeClockPreferences({
    timeFormat: row.time_format as ClockPreferences["timeFormat"],
    dateFormat: row.date_format as ClockPreferences["dateFormat"],
    timezone: row.timezone,
    showSeconds: Boolean(row.show_seconds),
    showExamCountdown: Boolean(row.show_exam_countdown),
    updatedAt: row.updated_at,
  });
}

async function readUserClockPrefs(userId: string): Promise<ClockPreferences> {
  const effectiveUserId = userId.trim() || LOCAL_GUEST_USER_ID;
  const db = await getDbClient();
  const row =
    (await db.queryOne<UserClockPrefRow>(
      `SELECT user_id, time_format, date_format, timezone, show_seconds, show_exam_countdown, updated_at
       FROM user_clock_preferences
       WHERE user_id = ?
       LIMIT 1`,
      [effectiveUserId]
    )) ?? undefined;

  if (!row) {
    return { ...DEFAULT_CLOCK_PREFERENCES };
  }
  return rowToClockPreferences(row);
}

function validateClockPatch(
  rawBody: unknown
): Partial<Omit<ClockPreferences, "updatedAt">> {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ClockPrefValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  const patch: Partial<Omit<ClockPreferences, "updatedAt">> = {};

  if (body.timeFormat !== undefined) {
    if (!isValidTimeFormat(body.timeFormat)) {
      throw new ClockPrefValidationError(
        "Invalid timeFormat. Expected '12h', '24h', or 'compact'."
      );
    }
    patch.timeFormat = body.timeFormat;
  }

  if (body.dateFormat !== undefined) {
    if (!isValidDateFormat(body.dateFormat)) {
      throw new ClockPrefValidationError(
        "Invalid dateFormat. Expected 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD MMM YYYY', or 'YYYY-MM-DD'."
      );
    }
    patch.dateFormat = body.dateFormat;
  }

  if (body.timezone !== undefined) {
    if (!isValidTimezone(body.timezone)) {
      throw new ClockPrefValidationError(
        "Invalid timezone. Expected 'auto' or a valid IANA timezone."
      );
    }
    patch.timezone = normalizeTimezonePreference(body.timezone);
  }

  if (body.showSeconds !== undefined) {
    if (typeof body.showSeconds !== "boolean") {
      throw new ClockPrefValidationError(
        "Invalid showSeconds. Expected a boolean."
      );
    }
    patch.showSeconds = body.showSeconds;
  }

  if (body.showExamCountdown !== undefined) {
    if (typeof body.showExamCountdown !== "boolean") {
      throw new ClockPrefValidationError(
        "Invalid showExamCountdown. Expected a boolean."
      );
    }
    patch.showExamCountdown = body.showExamCountdown;
  }

  return patch;
}

async function saveUserClockPrefs(
  userId: string,
  patch: Partial<Omit<ClockPreferences, "updatedAt">>
): Promise<ClockPreferences> {
  const effectiveUserId = userId.trim() || LOCAL_GUEST_USER_ID;
  const current = await readUserClockPrefs(effectiveUserId);
  const next = normalizeClockPreferences({
    ...current,
    ...patch,
  });
  const ts = nowIso();

  const db = await getDbClient();
  await db.execute(
    `INSERT INTO user_clock_preferences (
        user_id, time_format, date_format, timezone, show_seconds, show_exam_countdown, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        time_format = excluded.time_format,
        date_format = excluded.date_format,
        timezone = excluded.timezone,
        show_seconds = excluded.show_seconds,
        show_exam_countdown = excluded.show_exam_countdown,
        updated_at = excluded.updated_at`,
    [
      effectiveUserId,
      next.timeFormat,
      next.dateFormat,
      next.timezone,
      next.showSeconds ? 1 : 0,
      next.showExamCountdown ? 1 : 0,
      ts,
    ]
  );

  return {
    ...next,
    updatedAt: ts,
  };
}

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, async ({ scope }) => {
      const userId = scope ?? LOCAL_GUEST_USER_ID;
      const preferences = await readUserClockPrefs(userId);
      return NextResponse.json({ preferences });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    return await withUserScope(req, async ({ scope }) => {
      let rawBody: unknown;
      try {
        rawBody = await req.json();
      } catch {
        throw new ClockPrefValidationError("Invalid JSON request body.");
      }

      const patch = validateClockPatch(rawBody);
      const userId = scope ?? LOCAL_GUEST_USER_ID;
      const preferences = await saveUserClockPrefs(userId, patch);
      return NextResponse.json({ preferences });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
