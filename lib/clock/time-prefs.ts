import type {
  ClockPreferences,
  DateFormatOption,
  TimeFormatOption,
} from "@/types/study-studio-v6-5";

export const CLOCK_PREFS_UPDATED_EVENT = "study-studio:clock-prefs-updated";

export const TIME_FORMAT_OPTIONS: readonly TimeFormatOption[] = [
  "12h",
  "24h",
  "compact",
];

export const DATE_FORMAT_OPTIONS: readonly DateFormatOption[] = [
  "DD/MM/YYYY",
  "MM/DD/YYYY",
  "DD MMM YYYY",
  "YYYY-MM-DD",
];

export const DEFAULT_CLOCK_PREFERENCES: ClockPreferences = {
  timeFormat: "12h",
  dateFormat: "DD/MM/YYYY",
  timezone: "auto",
  showSeconds: true,
  showExamCountdown: true,
};

export interface TimezoneOption {
  id: string;
  label: string;
  shortLabel: string;
  region: string;
  keywords: string;
}

export const CURATED_TIMEZONES: readonly TimezoneOption[] = [
  {
    id: "auto",
    label: "Auto (Device Local Timezone)",
    shortLabel: "Auto",
    region: "System",
    keywords: "auto local device browser system default",
  },
  {
    id: "Asia/Kolkata",
    label: "India — Kolkata (IST, UTC+05:30)",
    shortLabel: "IST",
    region: "Asia",
    keywords: "india ist kolkata delhi mumbai bengaluru chennai calcutta",
  },
  {
    id: "UTC",
    label: "UTC (Coordinated Universal Time)",
    shortLabel: "UTC",
    region: "Global",
    keywords: "utc gmt universal coordinated zulu",
  },
  {
    id: "America/New_York",
    label: "US Eastern — New York (ET)",
    shortLabel: "ET",
    region: "Americas",
    keywords: "usa us eastern est edt new york washington boston",
  },
  {
    id: "America/Los_Angeles",
    label: "US Pacific — Los Angeles (PT)",
    shortLabel: "PT",
    region: "Americas",
    keywords: "usa us pacific pst pdt los angeles san francisco seattle",
  },
  {
    id: "Europe/London",
    label: "UK — London (GMT / BST)",
    shortLabel: "GMT",
    region: "Europe",
    keywords: "uk united kingdom london gmt bst britain",
  },
  {
    id: "Asia/Singapore",
    label: "Singapore (SGT, UTC+08:00)",
    shortLabel: "SGT",
    region: "Asia",
    keywords: "singapore sgt asia",
  },
  {
    id: "Asia/Tokyo",
    label: "Japan — Tokyo (JST, UTC+09:00)",
    shortLabel: "JST",
    region: "Asia",
    keywords: "japan tokyo jst osaka",
  },
  {
    id: "Asia/Dubai",
    label: "UAE — Dubai (GST, UTC+04:00)",
    shortLabel: "GST",
    region: "Middle East",
    keywords: "uae dubai abu dhabi gst middle east",
  },
  {
    id: "Australia/Sydney",
    label: "Australia — Sydney (AET)",
    shortLabel: "AET",
    region: "Oceania",
    keywords: "australia sydney melbourne aest aedt",
  },
];

export interface FormattedClockDateTime {
  timeText: string;
  dateText: string;
  compactText: string;
  primaryText: string;
  timezone: string;
  timezoneAbbr: string;
  isoDate: string;
  weekdayShort: string;
}

const IANA_PATTERN = /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/;

export function isValidTimeFormat(val: unknown): val is TimeFormatOption {
  return (
    typeof val === "string" &&
    (TIME_FORMAT_OPTIONS as readonly string[]).includes(val)
  );
}

export function isValidDateFormat(val: unknown): val is DateFormatOption {
  return (
    typeof val === "string" &&
    (DATE_FORMAT_OPTIONS as readonly string[]).includes(val)
  );
}

export function isValidTimezone(tz: unknown): boolean {
  if (typeof tz !== "string") return false;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 100) return false;
  if (trimmed.toLowerCase() === "auto") return true;
  if (!IANA_PATTERN.test(trimmed)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function normalizeTimezonePreference(tz: unknown): string {
  if (typeof tz !== "string") return "auto";
  const trimmed = tz.trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") return "auto";
  if (!isValidTimezone(trimmed)) return "auto";
  const canonicalMatch = getSupportedIanaTimezones().find(
    (zone) => zone.toLowerCase() === trimmed.toLowerCase()
  );
  return canonicalMatch ?? trimmed;
}

export function resolveEffectiveTimezone(tz?: string | null): string {
  const trimmed = typeof tz === "string" ? tz.trim() : "";
  if (trimmed && trimmed.toLowerCase() !== "auto" && isValidTimezone(trimmed)) {
    return normalizeTimezonePreference(trimmed);
  }
  try {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (detected && isValidTimezone(detected)) {
      return detected;
    }
  } catch {
    // Fall back to UTC if runtime has no local timezone metadata.
  }
  return "UTC";
}

export function normalizeClockPreferences(
  raw?: Partial<ClockPreferences> | null
): ClockPreferences {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_CLOCK_PREFERENCES };
  }
  return {
    timeFormat: isValidTimeFormat(raw.timeFormat)
      ? raw.timeFormat
      : DEFAULT_CLOCK_PREFERENCES.timeFormat,
    dateFormat: isValidDateFormat(raw.dateFormat)
      ? raw.dateFormat
      : DEFAULT_CLOCK_PREFERENCES.dateFormat,
    timezone:
      typeof raw.timezone === "string" && isValidTimezone(raw.timezone)
        ? normalizeTimezonePreference(raw.timezone)
        : DEFAULT_CLOCK_PREFERENCES.timezone,
    showSeconds:
      typeof raw.showSeconds === "boolean"
        ? raw.showSeconds
        : DEFAULT_CLOCK_PREFERENCES.showSeconds,
    showExamCountdown:
      typeof raw.showExamCountdown === "boolean"
        ? raw.showExamCountdown
        : DEFAULT_CLOCK_PREFERENCES.showExamCountdown,
    ...(typeof raw.updatedAt === "string" && raw.updatedAt
      ? { updatedAt: raw.updatedAt }
      : {}),
  };
}

export function normalize24HourTime(value: string): string {
  return value.replace(/^24:/, "00:");
}

export function getSupportedIanaTimezones(): string[] {
  try {
    const intlWithSupported = Intl as typeof Intl & {
      supportedValuesOf?: (key: string) => string[];
    };
    if (typeof intlWithSupported.supportedValuesOf === "function") {
      return intlWithSupported.supportedValuesOf("timeZone");
    }
  } catch {
    // Ignore unsupported runtime environments.
  }
  return CURATED_TIMEZONES.filter((z) => z.id !== "auto").map((z) => z.id);
}

function partsToRecord(
  parts: Intl.DateTimeFormatPart[]
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      out[part.type] = part.value;
    }
  }
  return out;
}

function formatZonedParts(date: Date, timeZone: string) {
  const dateParts = partsToRecord(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date)
  );

  const monthShortParts = partsToRecord(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      month: "short",
    }).formatToParts(date)
  );

  const time24Parts = partsToRecord(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date)
  );

  const time12Parts = partsToRecord(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    }).formatToParts(date)
  );

  const tzParts = partsToRecord(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "short",
    }).formatToParts(date)
  );

  const year = dateParts.year ?? "1970";
  const month2 = (dateParts.month ?? "01").padStart(2, "0");
  const day2 = (dateParts.day ?? "01").padStart(2, "0");
  const weekdayShort = dateParts.weekday ?? "";
  const monthShort = monthShortParts.month ?? month2;

  const rawHour24 = (time24Parts.hour ?? "00").padStart(2, "0");
  const hour24 = rawHour24 === "24" ? "00" : rawHour24;
  const minute24 = (time24Parts.minute ?? "00").padStart(2, "0");
  const second24 = (time24Parts.second ?? "00").padStart(2, "0");

  const hour12 = (time12Parts.hour ?? "12").padStart(2, "0");
  const minute12 = (time12Parts.minute ?? minute24).padStart(2, "0");
  const second12 = (time12Parts.second ?? second24).padStart(2, "0");
  const period = (
    time12Parts.dayPeriod ?? (Number(hour24) >= 12 ? "PM" : "AM")
  )
    .replace(/\s+/g, "")
    .toUpperCase();

  return {
    year,
    month2,
    day2,
    weekdayShort,
    monthShort,
    hour24,
    minute24,
    second24,
    hour12,
    minute12,
    second12,
    period,
    timezoneAbbr: tzParts.timeZoneName ?? timeZone,
  };
}

export function formatDateByPreference(
  year: string,
  month2: string,
  day2: string,
  monthShort: string,
  dateFormat: DateFormatOption
): string {
  switch (dateFormat) {
    case "MM/DD/YYYY":
      return `${month2}/${day2}/${year}`;
    case "DD MMM YYYY":
      return `${day2} ${monthShort} ${year}`;
    case "YYYY-MM-DD":
      return `${year}-${month2}-${day2}`;
    case "DD/MM/YYYY":
    default:
      return `${day2}/${month2}/${year}`;
  }
}

export function formatClockDateTime(
  nowMs: number,
  prefs?: Partial<ClockPreferences> | null
): FormattedClockDateTime {
  const normalized = normalizeClockPreferences(prefs);
  const resolvedTz = resolveEffectiveTimezone(normalized.timezone);
  const safeMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const date = new Date(safeMs);
  const p = formatZonedParts(date, resolvedTz);

  const time24 = normalize24HourTime(
    normalized.showSeconds
      ? `${p.hour24}:${p.minute24}:${p.second24}`
      : `${p.hour24}:${p.minute24}`
  );
  const time12 = normalized.showSeconds
    ? `${p.hour12}:${p.minute12}:${p.second12} ${p.period}`
    : `${p.hour12}:${p.minute12} ${p.period}`;

  const dateText = formatDateByPreference(
    p.year,
    p.month2,
    p.day2,
    p.monthShort,
    normalized.dateFormat
  );
  const compactText = `${p.weekdayShort} ${p.day2} ${p.monthShort} · ${time24}`;
  const timeText = normalized.timeFormat === "12h" ? time12 : time24;
  const primaryText =
    normalized.timeFormat === "compact" ? compactText : timeText;

  return {
    timeText,
    dateText,
    compactText,
    primaryText,
    timezone: resolvedTz,
    timezoneAbbr: p.timezoneAbbr,
    isoDate: `${p.year}-${p.month2}-${p.day2}`,
    weekdayShort: p.weekdayShort,
  };
}

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = partsToRecord(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(utcMs))
  );

  const y = Number(parts.year);
  const m = Number(parts.month);
  const d = Number(parts.day);
  const rawH = Number(parts.hour);
  const h = rawH === 24 ? 0 : rawH;
  const min = Number(parts.minute);
  const s = Number(parts.second);

  const zonedAsUtc = Date.UTC(y, m - 1, d, h, min, s);
  return zonedAsUtc - utcMs;
}

function zonedDateTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string
): number {
  const targetLocalUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  let candidate = targetLocalUtc - getTimeZoneOffsetMs(targetLocalUtc, timeZone);
  // Second pass handles DST boundaries accurately.
  candidate = targetLocalUtc - getTimeZoneOffsetMs(candidate, timeZone);
  return candidate;
}

function parseTargetInstantMs(
  targetIsoDate: string,
  timeZone: string
): { targetMs: number; calendarDate: string | null } | null {
  const trimmed = targetIsoDate.trim();
  if (!trimmed) return null;

  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    // Validate calendar overflow (e.g. Feb 30).
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (
      probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() !== month - 1 ||
      probe.getUTCDate() !== day
    ) {
      return null;
    }
    return {
      targetMs: zonedDateTimeToUtcMs(year, month, day, 0, 0, 0, timeZone),
      calendarDate: trimmed,
    };
  }

  const naiveDateTimeMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/
  );
  if (naiveDateTimeMatch) {
    const year = Number(naiveDateTimeMatch[1]);
    const month = Number(naiveDateTimeMatch[2]);
    const day = Number(naiveDateTimeMatch[3]);
    const hour = Number(naiveDateTimeMatch[4]);
    const minute = Number(naiveDateTimeMatch[5]);
    const second = Number(naiveDateTimeMatch[6] ?? "0");
    if (
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > 31 ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    ) {
      return null;
    }
    return {
      targetMs: zonedDateTimeToUtcMs(
        year,
        month,
        day,
        hour,
        minute,
        second,
        timeZone
      ),
      calendarDate: `${naiveDateTimeMatch[1]}-${naiveDateTimeMatch[2]}-${naiveDateTimeMatch[3]}`,
    };
  }

  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return null;
  const formatted = formatZonedParts(new Date(parsedMs), timeZone);
  return {
    targetMs: parsedMs,
    calendarDate: `${formatted.year}-${formatted.month2}-${formatted.day2}`,
  };
}

export function formatExamCountdown(
  nowMs: number,
  targetIsoDate: string | null | undefined,
  timezone?: string | null
): string | null {
  if (!Number.isFinite(nowMs) || typeof targetIsoDate !== "string") {
    return null;
  }
  const resolvedTz = resolveEffectiveTimezone(timezone);
  const parsed = parseTargetInstantMs(targetIsoDate, resolvedTz);
  if (!parsed) return null;

  const diffMs = parsed.targetMs - nowMs;
  if (diffMs <= 0) {
    const nowParts = formatZonedParts(new Date(nowMs), resolvedTz);
    const todayInTz = `${nowParts.year}-${nowParts.month2}-${nowParts.day2}`;
    if (parsed.calendarDate && parsed.calendarDate === todayInTz) {
      return "Today";
    }
    return "Passed";
  }

  const totalMinutes = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  const hh = String(hours).padStart(2, "0");
  const mm = String(minutes).padStart(2, "0");

  if (days >= 7) {
    return `${days}d ${hh}h`;
  }
  if (days === 0 && totalMinutes === 0) {
    return "< 1m";
  }
  return `${days}d ${hh}h ${mm}m`;
}
