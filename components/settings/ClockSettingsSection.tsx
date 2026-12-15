"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  CalendarClock,
  Check,
  Clock,
  Globe,
  Loader2,
  Search,
  Timer,
} from "lucide-react";
import {
  CLOCK_PREFS_UPDATED_EVENT,
  CURATED_TIMEZONES,
  DATE_FORMAT_OPTIONS,
  DEFAULT_CLOCK_PREFERENCES,
  formatClockDateTime,
  formatDateByPreference,
  formatExamCountdown,
  getSupportedIanaTimezones,
  isValidTimezone,
  normalizeClockPreferences,
  normalizeTimezonePreference,
  resolveEffectiveTimezone,
} from "@/lib/clock/time-prefs";
import type {
  ClockPreferences,
  DateFormatOption,
  TimeFormatOption,
} from "@/types/study-studio-v6-5";

export interface ClockSettingsSectionProps {
  initialPreferences?: ClockPreferences | null;
  onPreferencesChange?: (prefs: ClockPreferences) => void;
  activeExamTitle?: string | null;
  activeTargetDate?: string | null;
}

const emptySubscribe = () => () => {};

const TIME_FORMAT_CARDS: Array<{
  id: TimeFormatOption;
  label: string;
  hint: string;
}> = [
  { id: "12h", label: "12h", hint: "AM / PM" },
  { id: "24h", label: "24h", hint: "00:00 – 23:59" },
  { id: "compact", label: "Compact", hint: "Wed 16 Dec · 01:05" },
];

export function ClockSettingsSection({
  initialPreferences,
  onPreferencesChange,
  activeExamTitle,
  activeTargetDate,
}: ClockSettingsSectionProps) {
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const [nowMs, setNowMs] = useState<number | null>(null);
  const [fetchedPrefs, setFetchedPrefs] = useState<ClockPreferences | null>(
    null
  );
  const [localPrefs, setLocalPrefs] = useState<ClockPreferences | null>(null);
  const [timezoneQuery, setTimezoneQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const patchSeqRef = useRef(0);
  const savedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const prefs = useMemo(
    () =>
      normalizeClockPreferences(
        localPrefs ??
          initialPreferences ??
          fetchedPrefs ??
          DEFAULT_CLOCK_PREFERENCES
      ),
    [localPrefs, initialPreferences, fetchedPrefs]
  );

  useEffect(() => {
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const tick = () => {
      if (cancelled) return;
      const current = Date.now();
      setNowMs(current);
      const delay = 1000 - (current % 1000) + 15;
      timerId = setTimeout(tick, delay);
    };

    timerId = setTimeout(tick, 0);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      if (savedTimeoutRef.current !== null) {
        clearTimeout(savedTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (initialPreferences != null) {
      return;
    }
    const controller = new AbortController();
    fetch("/api/settings/clock", {
      signal: controller.signal,
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { preferences?: ClockPreferences } | null) => {
        if (data?.preferences) {
          setFetchedPrefs(normalizeClockPreferences(data.preferences));
        }
      })
      .catch(() => {});

    return () => controller.abort();
  }, [initialPreferences]);

  const allIanaZones = useMemo(() => {
    if (!mounted) return [];
    return getSupportedIanaTimezones();
  }, [mounted]);

  const curatedIdSet = useMemo(
    () => new Set(CURATED_TIMEZONES.map((z) => z.id.toLowerCase())),
    []
  );

  const filteredTimezones = useMemo(() => {
    const q = timezoneQuery.trim().toLowerCase();
    const curatedMatches = CURATED_TIMEZONES.filter((tz) => {
      if (!q) return true;
      return (
        tz.id.toLowerCase().includes(q) ||
        tz.label.toLowerCase().includes(q) ||
        tz.shortLabel.toLowerCase().includes(q) ||
        tz.region.toLowerCase().includes(q) ||
        tz.keywords.toLowerCase().includes(q)
      );
    }).map((tz) => ({
      id: tz.id,
      label: tz.label,
      badge: tz.shortLabel,
      isCustom: false,
    }));

    if (!q) {
      if (
        prefs.timezone !== "auto" &&
        !curatedIdSet.has(prefs.timezone.toLowerCase())
      ) {
        return [
          {
            id: prefs.timezone,
            label: `${prefs.timezone} (Custom IANA)`,
            badge: "Custom",
            isCustom: true,
          },
          ...curatedMatches,
        ];
      }
      return curatedMatches;
    }

    const extraIanaMatches = allIanaZones
      .filter(
        (zone) =>
          !curatedIdSet.has(zone.toLowerCase()) &&
          zone.toLowerCase().includes(q)
      )
      .slice(0, 18)
      .map((zone) => ({
        id: zone,
        label: zone,
        badge: "IANA",
        isCustom: true,
      }));

    return [...curatedMatches, ...extraIanaMatches];
  }, [timezoneQuery, allIanaZones, curatedIdSet, prefs.timezone]);

  const trimmedQuery = timezoneQuery.trim();
  const canApplyCustomQuery =
    trimmedQuery.length > 0 &&
    trimmedQuery.toLowerCase() !== prefs.timezone.toLowerCase() &&
    isValidTimezone(trimmedQuery);

  const effectiveTimezone = useMemo(
    () => (mounted ? resolveEffectiveTimezone(prefs.timezone) : "UTC"),
    [mounted, prefs.timezone]
  );

  const preview = useMemo(() => {
    if (!mounted || nowMs === null) return null;
    return formatClockDateTime(nowMs, prefs);
  }, [mounted, nowMs, prefs]);

  const countdownPreview = useMemo(() => {
    if (!mounted || nowMs === null || !prefs.showExamCountdown) return null;
    if (!activeTargetDate) return null;
    return formatExamCountdown(nowMs, activeTargetDate, prefs.timezone);
  }, [mounted, nowMs, prefs.showExamCountdown, prefs.timezone, activeTargetDate]);

  async function persistPatch(
    patch: Partial<Omit<ClockPreferences, "updatedAt">>
  ) {
    const previous = prefs;
    const optimistic = normalizeClockPreferences({
      ...previous,
      ...patch,
    });

    const seq = ++patchSeqRef.current;
    setError(null);
    setSavedNotice(false);
    setSaving(true);
    setLocalPrefs(optimistic);
    onPreferencesChange?.(optimistic);

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent<ClockPreferences>(CLOCK_PREFS_UPDATED_EVENT, {
          detail: optimistic,
        })
      );
    }

    try {
      const res = await fetch("/api/settings/clock", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as {
        preferences?: ClockPreferences;
        error?: string;
      };
      if (!res.ok || !data.preferences) {
        throw new Error(data.error || "Failed to save clock settings.");
      }

      if (seq === patchSeqRef.current) {
        const persisted = normalizeClockPreferences(data.preferences);
        setLocalPrefs(persisted);
        onPreferencesChange?.(persisted);
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent<ClockPreferences>(CLOCK_PREFS_UPDATED_EVENT, {
              detail: persisted,
            })
          );
        }
        setSavedNotice(true);
        if (savedTimeoutRef.current !== null) {
          clearTimeout(savedTimeoutRef.current);
        }
        savedTimeoutRef.current = setTimeout(() => {
          setSavedNotice(false);
        }, 2000);
      }
    } catch (err) {
      if (seq === patchSeqRef.current) {
        setLocalPrefs(previous);
        onPreferencesChange?.(previous);
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent<ClockPreferences>(CLOCK_PREFS_UPDATED_EVENT, {
              detail: previous,
            })
          );
        }
        setError(
          err instanceof Error ? err.message : "Failed to save clock settings."
        );
      }
    } finally {
      if (seq === patchSeqRef.current) {
        setSaving(false);
      }
    }
  }

  function handleApplyCustomTimezone() {
    const candidate = timezoneQuery.trim();
    if (!candidate) return;
    if (!isValidTimezone(candidate)) {
      setError(
        `Invalid timezone "${candidate}". Enter 'auto' or a valid IANA zone like 'Asia/Kolkata' or 'Europe/Berlin'.`
      );
      return;
    }
    const normalized = normalizeTimezonePreference(candidate);
    setTimezoneQuery("");
    void persistPatch({ timezone: normalized });
  }

  return (
    <section
      aria-labelledby="clock-settings-heading"
      className="space-y-4 rounded-xl border border-[#e5dfd5] bg-white p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 text-[#9a3412]" aria-hidden="true" />
          <h3
            id="clock-settings-heading"
            className="text-sm font-semibold text-[#1c1917]"
          >
            Live Digital Clock, Date &amp; Timezone
          </h3>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          {saving && (
            <span className="inline-flex items-center gap-1 text-[#57534e]">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              Saving…
            </span>
          )}
          {!saving && savedNotice && (
            <span className="inline-flex items-center gap-1 font-medium text-[#0f766e]">
              <Check className="h-3 w-3" aria-hidden="true" />
              Saved
            </span>
          )}
        </div>
      </div>

      {/* Live Preview Card */}
      <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#78716c]">
              Live Clock Preview
            </span>
            <div className="mt-1 flex flex-wrap items-baseline gap-2">
              <span className="font-mono text-base font-semibold tabular-nums text-[#1c1917]">
                {preview ? preview.primaryText : "--:--:--"}
              </span>
              {preview && prefs.timeFormat !== "compact" && (
                <span className="text-xs tabular-nums text-[#57534e]">
                  {preview.dateText}
                </span>
              )}
              <span className="rounded border border-[#e5dfd5] bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#57534e]">
                {preview ? `${effectiveTimezone} · ${preview.timezoneAbbr}` : effectiveTimezone}
              </span>
            </div>
          </div>

          {prefs.showExamCountdown && (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#0f766e]/25 bg-[#f0fdfa] px-2.5 py-1 text-[11px] font-medium text-[#0f766e] tabular-nums">
              <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {countdownPreview ? (
                <span>
                  {activeExamTitle ? `${activeExamTitle}: ` : "Target: "}
                  <strong className="font-mono">{countdownPreview}</strong>
                </span>
              ) : (
                <span>Countdown active on dated tracks</span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Time Format */}
      <div>
        <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-[#57534e]">
          Time Format
        </span>
        <div className="grid grid-cols-3 gap-2">
          {TIME_FORMAT_CARDS.map((option) => {
            const selected = prefs.timeFormat === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={selected}
                onClick={() => void persistPatch({ timeFormat: option.id })}
                className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                  selected
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                <span className="block text-xs font-semibold">{option.label}</span>
                <span className="mt-0.5 block font-mono text-[10px] opacity-80">
                  {option.hint}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Date Format */}
      <div>
        <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-[#57534e]">
          Date Format
        </span>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {DATE_FORMAT_OPTIONS.map((fmt: DateFormatOption) => {
            const selected = prefs.dateFormat === fmt;
            const sample = preview
              ? formatClockDateTime(nowMs ?? 0, {
                  ...prefs,
                  dateFormat: fmt,
                }).dateText
              : formatDateByPreference("2026", "12", "16", "Dec", fmt);
            return (
              <button
                key={fmt}
                type="button"
                aria-pressed={selected}
                onClick={() => void persistPatch({ dateFormat: fmt })}
                className={`rounded-lg border px-2.5 py-2 text-left transition-colors ${
                  selected
                    ? "border-[#0f766e] bg-[#f0fdfa] text-[#0f766e]"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                <span className="block text-[11px] font-semibold">{fmt}</span>
                <span className="mt-0.5 block font-mono text-[10px] tabular-nums opacity-85">
                  {sample}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Timezone Selector */}
      <div>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <label
            htmlFor="clock-timezone-search"
            className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#57534e]"
          >
            <Globe className="h-3.5 w-3.5 text-[#0f766e]" aria-hidden="true" />
            Timezone
          </label>
          <span className="font-mono text-[11px] text-[#57534e]">
            Selected: <strong className="text-[#1c1917]">{prefs.timezone}</strong>
            {prefs.timezone === "auto" ? ` (${effectiveTimezone})` : ""}
          </span>
        </div>

        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#78716c]"
              aria-hidden="true"
            />
            <input
              id="clock-timezone-search"
              type="text"
              value={timezoneQuery}
              onChange={(e) => {
                setTimezoneQuery(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleApplyCustomTimezone();
                }
              }}
              placeholder="Search city or IANA zone (e.g. Kolkata, New York, Europe/Berlin)…"
              className="w-full rounded-lg border border-[#d6cbbd] bg-white py-1.5 pl-8 pr-3 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#0f766e] focus:outline-none"
            />
          </div>

          {canApplyCustomQuery && (
            <button
              type="button"
              onClick={handleApplyCustomTimezone}
              className="shrink-0 rounded-lg border border-[#0f766e] bg-[#0f766e] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0d655e]"
            >
              Use {normalizeTimezonePreference(trimmedQuery)}
            </button>
          )}
        </div>

        <div
          role="listbox"
          aria-label="Timezone options"
          className="mt-2 max-h-44 space-y-1 overflow-y-auto rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-1.5"
        >
          {filteredTimezones.length === 0 ? (
            <div className="px-2.5 py-2 text-xs text-[#57534e]">
              No matching timezones found. Enter a valid IANA name (e.g.{" "}
              <code className="font-mono">Europe/Paris</code>) to apply it.
            </div>
          ) : (
            filteredTimezones.map((tz) => {
              const selected =
                prefs.timezone.toLowerCase() === tz.id.toLowerCase();
              return (
                <button
                  key={tz.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    setTimezoneQuery("");
                    void persistPatch({ timezone: tz.id });
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                    selected
                      ? "bg-[#0f766e] font-medium text-white"
                      : "text-[#1c1917] hover:bg-white"
                  }`}
                >
                  <span className="truncate">{tz.label}</span>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      selected
                        ? "bg-white/20 text-white"
                        : "border border-[#e5dfd5] bg-white text-[#57534e]"
                    }`}
                  >
                    {tz.badge}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Toggles */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2.5">
          <div className="min-w-0">
            <span className="flex items-center gap-1.5 text-xs font-medium text-[#1c1917]">
              <Timer className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
              Show Seconds
            </span>
            <span className="block text-[11px] text-[#57534e]">
              Tick every second in header clock
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.showSeconds}
            aria-label="Show Seconds"
            onClick={() =>
              void persistPatch({ showSeconds: !prefs.showSeconds })
            }
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0f766e]/50 ${
              prefs.showSeconds ? "bg-[#0f766e]" : "bg-[#d6cbbd]"
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                prefs.showSeconds ? "translate-x-[18px]" : "translate-x-[3px]"
              }`}
            />
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2.5">
          <div className="min-w-0">
            <span className="flex items-center gap-1.5 text-xs font-medium text-[#1c1917]">
              <CalendarClock
                className="h-3.5 w-3.5 text-[#0f766e]"
                aria-hidden="true"
              />
              Show Exam Countdown
            </span>
            <span className="block text-[11px] text-[#57534e]">
              Display target countdown badge
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.showExamCountdown}
            aria-label="Show Exam Countdown"
            onClick={() =>
              void persistPatch({
                showExamCountdown: !prefs.showExamCountdown,
              })
            }
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0f766e]/50 ${
              prefs.showExamCountdown ? "bg-[#0f766e]" : "bg-[#d6cbbd]"
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                prefs.showExamCountdown
                  ? "translate-x-[18px]"
                  : "translate-x-[3px]"
              }`}
            />
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          {error}
        </div>
      )}
    </section>
  );
}
