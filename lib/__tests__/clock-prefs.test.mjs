import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const ORIGINAL_CWD = process.cwd();
const TEMP_WORKDIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "study-studio-clock-test-")
);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") {
      return nextResolve("next/server.js", context);
    }

    if (specifier.startsWith("@/")) {
      const target = path.join(ROOT_DIR, specifier.slice(2));
      for (const candidate of [
        target,
        `${target}.ts`,
        `${target}.tsx`,
        path.join(target, "index.ts"),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
    }

    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const base = path.resolve(parentDir, specifier);
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        path.join(base, "index.ts"),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
    }

    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      const source = fs.readFileSync(filePath, "utf8");
      const transpiled = ts.transpileModule(source, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
          isolatedModules: true,
        },
      });
      return {
        format: "module",
        source: transpiled.outputText,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

if (globalThis.__studyStudioDb) {
  try {
    globalThis.__studyStudioDb.close();
  } catch {
    // Ignore pre-existing DB close errors
  }
  delete globalThis.__studyStudioDb;
}

process.chdir(TEMP_WORKDIR);

const {
  CURATED_TIMEZONES,
  DEFAULT_CLOCK_PREFERENCES,
  formatClockDateTime,
  formatExamCountdown,
  isValidTimezone,
  normalize24HourTime,
  normalizeClockPreferences,
  resolveEffectiveTimezone,
} = await import("../clock/time-prefs.ts");

const { getDb, LOCAL_GUEST_USER_ID, nowIso } = await import("../db.ts");
const { SESSION_COOKIE_NAME, createUserSession, registerUser } = await import(
  "../auth/session.ts"
);
const { NextRequest } = await import("next/server.js");
const { PATCH } = await import("../../app/api/settings/clock/route.ts");

after(() => {
  try {
    if (globalThis.__studyStudioDb) {
      try {
        globalThis.__studyStudioDb.pragma("wal_checkpoint(TRUNCATE)");
      } catch {
        // Ignore checkpoint errors
      }
      globalThis.__studyStudioDb.close();
      delete globalThis.__studyStudioDb;
    }
  } catch {
    // Ignore close errors
  }
  try {
    process.chdir(ORIGINAL_CWD);
  } catch {
    // Ignore chdir errors
  }
  try {
    fs.rmSync(TEMP_WORKDIR, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
});

test("exposes expected defaults, curated timezones, and safe timezone resolution", () => {
  assert.deepEqual(DEFAULT_CLOCK_PREFERENCES, {
    timeFormat: "12h",
    dateFormat: "DD/MM/YYYY",
    timezone: "auto",
    showSeconds: true,
    showExamCountdown: true,
  });

  const ids = CURATED_TIMEZONES.map((z) => z.id);
  for (const expected of [
    "auto",
    "Asia/Kolkata",
    "UTC",
    "America/New_York",
    "America/Los_Angeles",
    "Europe/London",
    "Asia/Singapore",
    "Asia/Tokyo",
    "Asia/Dubai",
    "Australia/Sydney",
  ]) {
    assert.ok(ids.includes(expected), `Missing curated timezone '${expected}'`);
  }

  assert.equal(isValidTimezone("auto"), true);
  assert.equal(isValidTimezone("Asia/Kolkata"), true);
  assert.equal(isValidTimezone("Europe/Berlin"), true);
  assert.equal(isValidTimezone("Mars/Olympus"), false);
  assert.equal(isValidTimezone("Not A Timezone"), false);
  assert.equal(isValidTimezone(""), false);

  const autoResolved = resolveEffectiveTimezone("auto");
  assert.ok(autoResolved && autoResolved !== "auto");
  assert.equal(isValidTimezone(autoResolved), true);
  assert.equal(resolveEffectiveTimezone("Asia/Kolkata"), "Asia/Kolkata");
  assert.equal(resolveEffectiveTimezone("UTC"), "UTC");
});

test("formats 12h, 24h, compact, seconds toggle, and midnight 24: edge case accurately", () => {
  // 2026-12-15T19:35:28Z is Wed 16 Dec 2026 01:05:28 in Asia/Kolkata (UTC+05:30).
  const kolkataInstant = Date.parse("2026-12-15T19:35:28Z");

  const f12 = formatClockDateTime(kolkataInstant, {
    ...DEFAULT_CLOCK_PREFERENCES,
    timeFormat: "12h",
    timezone: "Asia/Kolkata",
    showSeconds: true,
  });
  assert.equal(f12.timeText, "01:05:28 AM");
  assert.equal(f12.primaryText, "01:05:28 AM");
  assert.ok(!f12.timeText.includes("\u202f"));

  const f12NoSec = formatClockDateTime(kolkataInstant, {
    ...DEFAULT_CLOCK_PREFERENCES,
    timeFormat: "12h",
    timezone: "Asia/Kolkata",
    showSeconds: false,
  });
  assert.equal(f12NoSec.timeText, "01:05 AM");

  const f24 = formatClockDateTime(kolkataInstant, {
    ...DEFAULT_CLOCK_PREFERENCES,
    timeFormat: "24h",
    timezone: "Asia/Kolkata",
    showSeconds: true,
  });
  assert.equal(f24.timeText, "01:05:28");

  const f24NoSec = formatClockDateTime(kolkataInstant, {
    ...DEFAULT_CLOCK_PREFERENCES,
    timeFormat: "24h",
    timezone: "Asia/Kolkata",
    showSeconds: false,
  });
  assert.equal(f24NoSec.timeText, "01:05");

  const fCompact = formatClockDateTime(kolkataInstant, {
    ...DEFAULT_CLOCK_PREFERENCES,
    timeFormat: "compact",
    timezone: "Asia/Kolkata",
    showSeconds: true,
  });
  assert.equal(fCompact.compactText, "Wed 16 Dec · 01:05:28");
  assert.equal(fCompact.primaryText, "Wed 16 Dec · 01:05:28");

  const fCompactNoSec = formatClockDateTime(kolkataInstant, {
    ...DEFAULT_CLOCK_PREFERENCES,
    timeFormat: "compact",
    timezone: "Asia/Kolkata",
    showSeconds: false,
  });
  assert.equal(fCompactNoSec.compactText, "Wed 16 Dec · 01:05");

  // Midnight & noon checks in UTC
  assert.equal(normalize24HourTime("24:05:28"), "00:05:28");
  const midnightUtc = Date.parse("2026-12-16T00:05:28Z");
  assert.equal(
    formatClockDateTime(midnightUtc, {
      ...DEFAULT_CLOCK_PREFERENCES,
      timeFormat: "24h",
      timezone: "UTC",
    }).timeText,
    "00:05:28"
  );
  assert.equal(
    formatClockDateTime(midnightUtc, {
      ...DEFAULT_CLOCK_PREFERENCES,
      timeFormat: "12h",
      timezone: "UTC",
    }).timeText,
    "12:05:28 AM"
  );

  const noonUtc = Date.parse("2026-12-16T12:05:28Z");
  assert.equal(
    formatClockDateTime(noonUtc, {
      ...DEFAULT_CLOCK_PREFERENCES,
      timeFormat: "12h",
      timezone: "UTC",
    }).timeText,
    "12:05:28 PM"
  );
});

test("formats all 4 date formats across Asia/Kolkata, UTC, and America/New_York", () => {
  // At 2026-12-15T19:35:28Z:
  // - Asia/Kolkata is 2026-12-16 01:05:28 (Wed)
  // - UTC is 2026-12-15 19:35:28 (Tue)
  // - America/New_York (EST UTC-5) is 2026-12-15 14:35:28 (Tue)
  const instant = Date.parse("2026-12-15T19:35:28Z");

  const dateFormats = [
    ["DD/MM/YYYY", "16/12/2026", "15/12/2026"],
    ["MM/DD/YYYY", "12/16/2026", "12/15/2026"],
    ["DD MMM YYYY", "16 Dec 2026", "15 Dec 2026"],
    ["YYYY-MM-DD", "2026-12-16", "2026-12-15"],
  ];

  for (const [dateFormat, expectedIst, expectedUtcAndNy] of dateFormats) {
    assert.equal(
      formatClockDateTime(instant, {
        ...DEFAULT_CLOCK_PREFERENCES,
        dateFormat,
        timezone: "Asia/Kolkata",
      }).dateText,
      expectedIst
    );
    assert.equal(
      formatClockDateTime(instant, {
        ...DEFAULT_CLOCK_PREFERENCES,
        dateFormat,
        timezone: "UTC",
      }).dateText,
      expectedUtcAndNy
    );
    assert.equal(
      formatClockDateTime(instant, {
        ...DEFAULT_CLOCK_PREFERENCES,
        dateFormat,
        timezone: "America/New_York",
      }).dateText,
      expectedUtcAndNy
    );
  }

  const utc12 = formatClockDateTime(instant, {
    ...DEFAULT_CLOCK_PREFERENCES,
    timeFormat: "12h",
    timezone: "UTC",
  });
  assert.equal(utc12.timeText, "07:35:28 PM");

  const nyCompact = formatClockDateTime(instant, {
    ...DEFAULT_CLOCK_PREFERENCES,
    timeFormat: "compact",
    timezone: "America/New_York",
  });
  assert.equal(nyCompact.compactText, "Tue 15 Dec · 14:35:28");
});

test("computes formatExamCountdown accurately for >=7d, <7d, timezone boundaries, today, and past", () => {
  // Exactly 130 days and 8 hours before 2027-04-25T00:00:00Z
  const now130d = Date.parse("2026-12-15T16:00:00Z");
  assert.equal(formatExamCountdown(now130d, "2027-04-25", "UTC"), "130d 08h");

  // Exactly 6 days, 14 hours, 22 minutes before 2027-04-25T00:00:00Z
  const now6d = Date.parse("2027-04-18T09:38:00Z");
  assert.equal(formatExamCountdown(now6d, "2027-04-25", "UTC"), "6d 14h 22m");

  // Timezone boundary: 2026-12-15T18:30:00Z is 2026-12-16 00:00:00 in Asia/Kolkata
  const boundaryMs = Date.parse("2026-12-15T18:30:00Z");
  assert.equal(
    formatExamCountdown(boundaryMs, "2026-12-23", "Asia/Kolkata"),
    "7d 00h"
  );
  assert.equal(
    formatExamCountdown(boundaryMs, "2026-12-23", "UTC"),
    "7d 05h"
  );
  assert.equal(
    formatExamCountdown(boundaryMs + 60_000, "2026-12-23", "Asia/Kolkata"),
    "6d 23h 59m"
  );

  // Same calendar day vs past vs invalid
  assert.equal(
    formatExamCountdown(
      Date.parse("2027-04-25T10:00:00Z"),
      "2027-04-25",
      "UTC"
    ),
    "Today"
  );
  assert.equal(
    formatExamCountdown(
      Date.parse("2027-04-26T00:00:00Z"),
      "2027-04-25",
      "UTC"
    ),
    "Passed"
  );
  assert.equal(formatExamCountdown(now130d, "", "UTC"), null);
  assert.equal(formatExamCountdown(now130d, null, "UTC"), null);
  assert.equal(formatExamCountdown(now130d, "2027-02-30", "UTC"), null);
});

test("persists clock preferences in SQLite user_clock_preferences and validates PATCH requests", async () => {
  const db = getDb();

  // Verify SQLite CHECK constraints directly
  assert.throws(() => {
    db.prepare(
      `INSERT INTO user_clock_preferences (
        user_id, time_format, date_format, timezone, show_seconds, show_exam_countdown, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run("bad-row-1", "99h", "DD/MM/YYYY", "UTC", 1, 1, nowIso());
  }, /CHECK constraint failed/i);

  assert.throws(() => {
    db.prepare(
      `INSERT INTO user_clock_preferences (
        user_id, time_format, date_format, timezone, show_seconds, show_exam_countdown, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run("bad-row-2", "24h", "YYYY/MM/DD", "UTC", 1, 1, nowIso());
  }, /CHECK constraint failed/i);

  // Local guest PATCH round-trip
  process.env.ALLOW_LOCAL_GUEST = "true";
  const patchReq1 = new NextRequest("http://localhost:3000/api/settings/clock", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      timeFormat: "compact",
      dateFormat: "DD MMM YYYY",
      timezone: "Asia/Kolkata",
      showSeconds: false,
      showExamCountdown: true,
    }),
  });
  const res1 = await PATCH(patchReq1);
  assert.equal(res1.status, 200);
  const body1 = await res1.json();
  assert.equal(body1.preferences.timeFormat, "compact");
  assert.equal(body1.preferences.dateFormat, "DD MMM YYYY");
  assert.equal(body1.preferences.timezone, "Asia/Kolkata");
  assert.equal(body1.preferences.showSeconds, false);
  assert.equal(body1.preferences.showExamCountdown, true);
  assert.ok(typeof body1.preferences.updatedAt === "string");

  // Verify SQLite row for LOCAL_GUEST_USER_ID
  const guestRow = db
    .prepare("SELECT * FROM user_clock_preferences WHERE user_id = ?")
    .get(LOCAL_GUEST_USER_ID);
  assert.ok(guestRow);
  assert.equal(guestRow.time_format, "compact");
  assert.equal(guestRow.date_format, "DD MMM YYYY");
  assert.equal(guestRow.timezone, "Asia/Kolkata");
  assert.equal(guestRow.show_seconds, 0);
  assert.equal(guestRow.show_exam_countdown, 1);

  // Partial PATCH preserves unmodified fields
  const patchReq2 = new NextRequest("http://localhost:3000/api/settings/clock", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      showSeconds: true,
      showExamCountdown: false,
    }),
  });
  const res2 = await PATCH(patchReq2);
  assert.equal(res2.status, 200);
  const body2 = await res2.json();
  assert.equal(body2.preferences.timeFormat, "compact");
  assert.equal(body2.preferences.dateFormat, "DD MMM YYYY");
  assert.equal(body2.preferences.timezone, "Asia/Kolkata");
  assert.equal(body2.preferences.showSeconds, true);
  assert.equal(body2.preferences.showExamCountdown, false);

  // Invalid fields rejected with 400
  for (const invalidPayload of [
    { timeFormat: "99h" },
    { dateFormat: "YYYY/MM/DD" },
    { timezone: "Mars/Phobos" },
    { showSeconds: "true" },
    { showExamCountdown: 1 },
  ]) {
    const badReq = new NextRequest("http://localhost:3000/api/settings/clock", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(invalidPayload),
    });
    const badRes = await PATCH(badReq);
    assert.equal(badRes.status, 400);
  }

  // Authenticated user scope is stored independently of local guest
  const user = await registerUser({
    email: "clock-user@example.com",
    displayName: "Clock User",
    password: "correct horse battery staple",
  });
  const { rawToken } = await createUserSession(user.id);
  const userPatchReq = new NextRequest(
    "http://localhost:3000/api/settings/clock",
    {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${rawToken}`,
      },
      body: JSON.stringify({
        timeFormat: "24h",
        dateFormat: "YYYY-MM-DD",
        timezone: "America/New_York",
      }),
    }
  );
  const userRes = await PATCH(userPatchReq);
  assert.equal(userRes.status, 200);
  const userBody = await userRes.json();
  assert.deepEqual(
    normalizeClockPreferences(userBody.preferences),
    normalizeClockPreferences({
      timeFormat: "24h",
      dateFormat: "YYYY-MM-DD",
      timezone: "America/New_York",
      showSeconds: true,
      showExamCountdown: true,
      updatedAt: userBody.preferences.updatedAt,
    })
  );

  const guestAfterUser = db
    .prepare("SELECT time_format, timezone FROM user_clock_preferences WHERE user_id = ?")
    .get(LOCAL_GUEST_USER_ID);
  assert.equal(guestAfterUser.time_format, "compact");
  assert.equal(guestAfterUser.timezone, "Asia/Kolkata");
});
