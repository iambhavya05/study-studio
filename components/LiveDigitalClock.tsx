"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { CalendarClock, Clock } from "lucide-react";
import {
  CLOCK_PREFS_UPDATED_EVENT,
  DEFAULT_CLOCK_PREFERENCES,
  formatClockDateTime,
  formatExamCountdown,
  normalizeClockPreferences,
} from "@/lib/clock/time-prefs";
import type { ClockPreferences } from "@/types/study-studio-v6-5";

export interface LiveDigitalClockProps {
  initialPreferences?: ClockPreferences | null;
  activeExamTitle?: string | null;
  activeTargetDate?: string | null;
  onOpenClockSettings?: () => void;
  className?: string;
}

const emptySubscribe = () => () => {};

export function LiveDigitalClock({
  initialPreferences,
  activeExamTitle,
  activeTargetDate,
  onOpenClockSettings,
  className = "",
}: LiveDigitalClockProps) {
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const [nowMs, setNowMs] = useState<number | null>(null);
  const [fetchedPrefs, setFetchedPrefs] = useState<ClockPreferences | null>(
    null
  );
  const [eventPrefs, setEventPrefs] = useState<ClockPreferences | null>(null);

  const prefs = useMemo(
    () =>
      normalizeClockPreferences(
        eventPrefs ??
          initialPreferences ??
          fetchedPrefs ??
          DEFAULT_CLOCK_PREFERENCES
      ),
    [eventPrefs, initialPreferences, fetchedPrefs]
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

  useEffect(() => {
    const handlePrefsUpdate = (event: Event) => {
      const customEvent = event as CustomEvent<ClockPreferences>;
      if (customEvent.detail) {
        setEventPrefs(normalizeClockPreferences(customEvent.detail));
      }
    };

    window.addEventListener(CLOCK_PREFS_UPDATED_EVENT, handlePrefsUpdate);
    return () => {
      window.removeEventListener(CLOCK_PREFS_UPDATED_EVENT, handlePrefsUpdate);
    };
  }, []);

  const formatted = useMemo(() => {
    if (!mounted || nowMs === null) return null;
    return formatClockDateTime(nowMs, prefs);
  }, [mounted, nowMs, prefs]);

  const countdownText = useMemo(() => {
    if (!mounted || nowMs === null) return null;
    if (!prefs.showExamCountdown || !activeTargetDate) return null;
    return formatExamCountdown(nowMs, activeTargetDate, prefs.timezone);
  }, [mounted, nowMs, prefs.showExamCountdown, prefs.timezone, activeTargetDate]);

  const baseClassName = `inline-flex items-center gap-2 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] transition-colors ${
    onOpenClockSettings
      ? "cursor-pointer hover:border-[#9a3412]/50 hover:bg-[#f3efe9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9a3412]/40"
      : ""
  } ${className}`.trim();

  const content =
    formatted === null ? (
      <>
        <Clock
          className="h-3.5 w-3.5 shrink-0 text-[#9a3412]"
          aria-hidden="true"
        />
        <span className="font-mono text-xs font-semibold tabular-nums text-[#78716c]">
          --:--:--
        </span>
      </>
    ) : (
      <>
        <Clock
          className="h-3.5 w-3.5 shrink-0 text-[#9a3412]"
          aria-hidden="true"
        />
        {prefs.timeFormat === "compact" ? (
          <span className="font-mono text-xs font-semibold tabular-nums text-[#1c1917]">
            {formatted.compactText}
          </span>
        ) : (
          <>
            <span className="font-mono text-xs font-semibold tabular-nums text-[#1c1917]">
              {formatted.timeText}
            </span>
            <span className="hidden items-center gap-1 whitespace-nowrap text-[11px] text-[#57534e] xl:inline-flex">
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{formatted.dateText}</span>
            </span>
          </>
        )}

        <span className="hidden rounded border border-[#e5dfd5] bg-[#faf8f5] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#57534e] 2xl:inline">
          {formatted.timezoneAbbr}
        </span>

        {countdownText && (
          <span
            className="hidden items-center gap-1 whitespace-nowrap rounded-full border border-[#0f766e]/25 bg-[#f0fdfa] px-2 py-0.5 text-[11px] font-medium text-[#0f766e] tabular-nums xl:inline-flex"
            title={
              activeExamTitle
                ? `${activeExamTitle} target (${activeTargetDate}): ${countdownText}`
                : `Target (${activeTargetDate}): ${countdownText}`
            }
          >
            <CalendarClock className="h-3 w-3 shrink-0" aria-hidden="true" />
            {activeExamTitle && (
              <span className="max-w-[96px] truncate">{activeExamTitle}</span>
            )}
            <span className="font-mono font-semibold tabular-nums">
              {countdownText}
            </span>
          </span>
        )}
      </>
    );

  const tooltip = formatted
    ? `${formatted.primaryText} · ${formatted.dateText} (${formatted.timezone})${
        countdownText
          ? ` · ${activeExamTitle ? `${activeExamTitle}: ` : ""}${countdownText}`
          : ""
      }${onOpenClockSettings ? " — Click to configure clock & timezone" : ""}`
    : "Live clock";

  if (onOpenClockSettings) {
    return (
      <button
        type="button"
        onClick={onOpenClockSettings}
        title={tooltip}
        aria-label={
          formatted
            ? `Clock ${formatted.primaryText}, ${formatted.dateText}. Open clock and timezone settings`
            : "Open clock and timezone settings"
        }
        className={baseClassName}
      >
        {content}
      </button>
    );
  }

  return (
    <div title={tooltip} aria-live="off" className={baseClassName}>
      {content}
    </div>
  );
}
